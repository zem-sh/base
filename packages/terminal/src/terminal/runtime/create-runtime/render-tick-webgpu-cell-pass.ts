import type { Color } from "../../renderer";
import type { Font, FontEntry } from "../../fonts";
import type { GlyphConstraintMeta } from "../atlas-builder";
import { resolveLigatureRun, resolveRenderableLigatureRun } from "./ligature-runs";
import type { CollectWebGPUCellPassParams, GlyphQueueItem } from "./render-tick-webgpu.types";
import {
  captureRowInputs,
  colorArrayKey,
  createRectChunkList,
  frameKeyEqual,
  mergeGlyphMeta,
  rebaseRowEntry,
  rowExtrasEqual,
  rowInputsEqual,
  runtimeColorKey,
  type RowCacheEntry,
  type RowExtras,
} from "./render-tick-webgpu-row-cache";
import {
  resolveHighlightBackgroundColor,
  resolveHighlightForegroundColor,
} from "./highlight-terminal-color-utils";
import { searchHighlightForColumn } from "./search-highlight-utils";

export function collectWebGPUCellPass(params: CollectWebGPUCellPassParams) {
  const {
    deps,
    render,
    cellW,
    cellH,
    fontSizePx,
    primaryScale,
    lineHeight,
    baselineOffset,
    yPad,
    underlineOffsetPx,
    underlineThicknessPx,
    cursorBlock,
    cursorCell,
    blinkVisible,
    defaultBg,
  } = params;
  const {
    rows,
    cols,
    codepoints,
    contentTags,
    wide,
    styleFlags,
    linkIds,
    fgBytes,
    bgBytes,
    ulBytes,
    ulStyle,
    graphemeOffset,
    graphemeLen,
    graphemeBuffer,
  } = render;
  const {
    fontState,
    fontHeightUnits,
    transparentBackground,
    fontScaleOverride,
    FONT_SCALE_OVERRIDES,
    isSymbolFont,
    isAppleSymbolsFont,
    isColorEmojiFont,
    fontAdvanceUnits,
    shapeClusterWithFont,
    fontMaxCellSpan,
    clamp,
    buildNerdMetrics,
    nerdIconScale,
    selectionState,
    selectionForRow,
    getSearchViewportMatches,
    pushRect,
    selectionBackgroundColor,
    selectionForegroundColor,
    searchMatchBackgroundColor,
    searchCurrentMatchBackgroundColor,
    searchMatchTextColor,
    searchCurrentMatchTextColor,
    STYLE_BOLD,
    STYLE_ITALIC,
    STYLE_FAINT,
    STYLE_BLINK,
    STYLE_INVERSE,
    STYLE_INVISIBLE,
    STYLE_STRIKE,
    STYLE_OVERLINE,
    STYLE_UNDERLINE_MASK,
    decodeRGBAWithCache,
    brighten,
    BOLD_BRIGHTEN,
    fade,
    FAINT_ALPHA,
    linkState,
    drawUnderlineStyle,
    drawStrikethrough,
    drawOverline,
    KITTY_PLACEHOLDER_CP,
    isSpaceCp,
    shouldMergeTrailingClusterCodepoint,
    isBlockElement,
    drawBlockElement,
    isBoxDrawing,
    drawBoxDrawing,
    isBraille,
    drawBraille,
    isPowerline,
    drawPowerline,
    pickFontIndexForText,
    stylePreferenceFromFlags,
    noteColorGlyphText,
    isRenderSymbolLike,
    resolveSymbolConstraint,
    isGraphicsElement,
    glyphWidthUnits,
  } = deps;

  const bgRects = createRectChunkList();
  const selectionRects = createRectChunkList();
  const underlineRects = createRectChunkList();
  const fgRects = createRectChunkList();
  const cursorData: number[] = [];
  const overlayData: number[] = [];
  const glyphDataNearestByFont = new Map<number, number[]>();
  const glyphDataLinearByFont = new Map<number, number[]>();
  const glyphQueueByFont = new Map<number, GlyphQueueItem[]>();
  const overlayGlyphDataNearestByFont = new Map<number, number[]>();
  const overlayGlyphDataLinearByFont = new Map<number, number[]>();
  const overlayGlyphQueueByFont = new Map<number, GlyphQueueItem[]>();
  const neededGlyphIdsByFont = new Map<number, Set<number>>();
  const neededGlyphMetaByFont = new Map<number, Map<number, GlyphConstraintMeta>>();

  // Per-row emit targets. Reassigned for every row that has to be re-emitted;
  // rows whose inputs are unchanged reuse their cached entry instead.
  let bgData: number[] = [];
  let selectionData: number[] = [];
  let underlineData: number[] = [];
  let fgRectData: number[] = [];
  let rowGlyphQueueByFont = new Map<number, GlyphQueueItem[]>();
  let rowNeededGlyphIdsByFont = new Map<number, Set<number>>();
  let rowNeededGlyphMetaByFont = new Map<number, Map<number, GlyphConstraintMeta>>();
  let rowHasBlink = false;
  let rowHoverRendered = false;

  const rowCache = deps.rowCache;
  const { fgColorCache, bgColorCache, ulColorCache } = rowCache;
  const cellCount = rows * cols;
  if (rowCache.mergedEmojiSkip.length < cellCount) {
    rowCache.mergedEmojiSkip = new Uint8Array(cellCount);
    rowCache.mergedLigatureSkip = new Uint8Array(cellCount);
  }
  const mergedLigatureSkip = rowCache.mergedLigatureSkip;
  const mergedEmojiSkip = rowCache.mergedEmojiSkip;

  // Frame-wide inputs: when any of them change, every row has to be re-emitted.
  const frameKey = {
    rows,
    cols,
    cellW,
    cellH,
    fontSizePx,
    primaryScale,
    lineHeight,
    baselineOffset,
    yPad,
    underlineOffsetPx,
    underlineThicknessPx,
    defaultBgKey: colorArrayKey(defaultBg),
    transparentBackground,
    ligatures: deps.getLigatures(),
    nerdIconScale,
    sizeMode: fontState.sizeMode,
    selectionActive: selectionState.active,
    selectionDragging: selectionState.dragging,
    fonts: fontState.fonts,
    atlases: fontState.fonts.map((entry) => entry?.atlas ?? null),
    colors: [
      runtimeColorKey(selectionBackgroundColor),
      runtimeColorKey(selectionForegroundColor),
      runtimeColorKey(searchMatchBackgroundColor),
      runtimeColorKey(searchCurrentMatchBackgroundColor),
      runtimeColorKey(searchMatchTextColor),
      runtimeColorKey(searchCurrentMatchTextColor),
    ],
  };
  const frameKeyUnchanged = frameKeyEqual(rowCache.frameKey, frameKey);
  if (!frameKeyUnchanged) rowCache.entries.length = 0;
  rowCache.frameKey = frameKey;

  const primaryEntry = fontState.fonts[0];
  type FallbackScaleMetric = "ic_width" | "ex_height" | "cap_height" | "line_height";
  const resolveFallbackMetric = (font: Font | null | undefined, metric: FallbackScaleMetric) => {
    if (!font) return 0;
    if (metric === "ic_width") {
      const glyphId = font.glyphIdForChar("水");
      if (!glyphId) return 0;
      const advance = font.advanceWidth(glyphId);
      if (!Number.isFinite(advance) || advance <= 0) return 0;
      const bounds = font.getGlyphBounds(glyphId);
      if (bounds) {
        const width = bounds.xMax - bounds.xMin;
        if (Number.isFinite(width) && width > advance) return 0;
      }
      return advance;
    }
    if (metric === "ex_height") {
      const exHeight = font.os2?.sxHeight ?? 0;
      return Number.isFinite(exHeight) && exHeight > 0 ? exHeight : 0;
    }
    if (metric === "cap_height") {
      const capHeight = font.os2?.sCapHeight ?? 0;
      return Number.isFinite(capHeight) && capHeight > 0 ? capHeight : 0;
    }
    const lineHeightUnits = font.height;
    return Number.isFinite(lineHeightUnits) && lineHeightUnits > 0 ? lineHeightUnits : 0;
  };
  const fallbackScaleAdjustment = (
    primary: FontEntry | undefined,
    entry: FontEntry | undefined,
  ): number => {
    if (!primary?.font || !entry?.font) return 1;
    const metricOrder: FallbackScaleMetric[] = ["ic_width", "ex_height", "cap_height", "line_height"];
    for (let i = 0; i < metricOrder.length; i += 1) {
      const metric = metricOrder[i];
      const primaryMetric = resolveFallbackMetric(primary.font, metric);
      const fallbackMetric = resolveFallbackMetric(entry.font, metric);
      if (primaryMetric <= 0 || fallbackMetric <= 0) continue;
      const factor = primaryMetric / fallbackMetric;
      if (Number.isFinite(factor) && factor > 0) return factor;
    }
    return 1;
  };
  const fallbackMetricAnchorUnits = (
    primary: FontEntry | undefined,
    entry: FontEntry | undefined,
  ): { primary: number; fallback: number } | null => {
    if (!primary?.font || !entry?.font) return null;
    const metricOrder: FallbackScaleMetric[] = ["ic_width", "ex_height", "cap_height", "line_height"];
    for (let i = 0; i < metricOrder.length; i += 1) {
      const metric = metricOrder[i];
      const primaryMetric = resolveFallbackMetric(primary.font, metric);
      const fallbackMetric = resolveFallbackMetric(entry.font, metric);
      if (primaryMetric > 0 && fallbackMetric > 0) {
        return { primary: primaryMetric, fallback: fallbackMetric };
      }
    }
    return null;
  };

  const baseScaleByFont = fontState.fonts.map((entry, idx) => {
    if (!entry?.font) return primaryScale;
    if (idx === 0) return primaryScale;
    return entry.font.scaleForSize(fontSizePx, fontState.sizeMode) * fontScaleOverride(entry, FONT_SCALE_OVERRIDES);
  });

  const scaleByFont = fontState.fonts.map((entry, idx) => {
    if (!entry?.font) return primaryScale;
    if (idx === 0) return primaryScale;
    const baseScale = baseScaleByFont[idx] ?? primaryScale;
    const preserveNaturalSymbolScale = isSymbolFont(entry) && !isAppleSymbolsFont(entry);
    if (preserveNaturalSymbolScale || isColorEmojiFont(entry)) return baseScale;
    const metricAdjust = clamp(fallbackScaleAdjustment(primaryEntry, entry), 1, 2);
    let adjustedScale = baseScale * metricAdjust;
    const maxSpan = fontMaxCellSpan(entry);
    if (maxSpan > 1) {
      const advanceUnits = fontAdvanceUnits(entry, shapeClusterWithFont);
      const widthPx = advanceUnits * adjustedScale;
      const widthAdjustRaw = widthPx > 0 ? (cellW * maxSpan) / widthPx : 1;
      const widthAdjust = clamp(widthAdjustRaw, 0.5, 2);
      adjustedScale *= widthAdjust;
    }
    const adjustedHeightPx = fontHeightUnits(entry.font) * adjustedScale;
    if (adjustedHeightPx > lineHeight && adjustedHeightPx > 0) {
      adjustedScale *= lineHeight / adjustedHeightPx;
    }
    return adjustedScale;
  });

  const bitmapScaleByFont = fontState.fonts.map((entry, idx) => {
    if (!entry?.font || idx === 0) return 1;
    if (isSymbolFont(entry) && !isAppleSymbolsFont(entry)) return 1;
    const baseScale = baseScaleByFont[idx] ?? 0;
    if (baseScale <= 0) return 1;
    const targetScale = scaleByFont[idx] ?? baseScale;
    return clamp(targetScale / baseScale, 0.5, 2);
  });

  const baselineAdjustByFont = fontState.fonts.map((entry, idx) => {
    if (!entry?.font || idx === 0 || !primaryEntry?.font) return 0;
    const scale = scaleByFont[idx] ?? primaryScale;
    const preserveNaturalSymbolScale = isSymbolFont(entry) && !isAppleSymbolsFont(entry);
    if (!preserveNaturalSymbolScale && !isColorEmojiFont(entry)) {
      const metricAnchor = fallbackMetricAnchorUnits(primaryEntry, entry);
      if (metricAnchor) {
        return metricAnchor.primary * primaryScale - metricAnchor.fallback * scale;
      }
    }
    return primaryEntry.font.ascender * primaryScale - entry.font.ascender * scale;
  });

  const nerdMetrics = buildNerdMetrics(cellW, cellH, lineHeight, primaryEntry?.font, primaryScale, nerdIconScale);

  const getGlyphQueue = (fontIndex: number) => {
    if (!glyphQueueByFont.has(fontIndex)) glyphQueueByFont.set(fontIndex, []);
    return glyphQueueByFont.get(fontIndex)!;
  };
  const getOverlayGlyphQueue = (fontIndex: number) => {
    if (!overlayGlyphQueueByFont.has(fontIndex)) overlayGlyphQueueByFont.set(fontIndex, []);
    return overlayGlyphQueueByFont.get(fontIndex)!;
  };
  const getGlyphSet = (fontIndex: number) => {
    if (!neededGlyphIdsByFont.has(fontIndex)) neededGlyphIdsByFont.set(fontIndex, new Set());
    return neededGlyphIdsByFont.get(fontIndex)!;
  };
  const getRowGlyphQueue = (fontIndex: number) => {
    if (!rowGlyphQueueByFont.has(fontIndex)) rowGlyphQueueByFont.set(fontIndex, []);
    return rowGlyphQueueByFont.get(fontIndex)!;
  };
  const getRowGlyphSet = (fontIndex: number) => {
    if (!rowNeededGlyphIdsByFont.has(fontIndex)) rowNeededGlyphIdsByFont.set(fontIndex, new Set());
    return rowNeededGlyphIdsByFont.get(fontIndex)!;
  };
  const noteGlyphMeta = (fontIndex: number, glyphId: number, cp: number, constraintWidth: number) => {
    if (!glyphId || !cp) return;
    if (!rowNeededGlyphMetaByFont.has(fontIndex)) rowNeededGlyphMetaByFont.set(fontIndex, new Map());
    const meta = rowNeededGlyphMetaByFont.get(fontIndex)!;
    const prev = meta.get(glyphId);
    if (!prev) {
      const width = Math.max(1, constraintWidth || 1);
      meta.set(glyphId, { cp, constraintWidth: width, widths: new Set([width]), variable: false });
      return;
    }
    if (prev.constraintWidth !== constraintWidth) {
      prev.widths?.add(Math.max(1, constraintWidth || 1));
      meta.set(glyphId, {
        ...prev,
        constraintWidth: Math.min(prev.constraintWidth, Math.max(1, constraintWidth || 1)),
        variable: true,
      });
    }
  };

  const searchMatches = getSearchViewportMatches();
  let searchMatchIndex = 0;
  const isRegionalIndicator = (value: number) => value >= 0x1f1e6 && value <= 0x1f1ff;


  const readCellCluster = (cellIndex: number): { cp: number; text: string; span: number } | null => {
    const flag = wide ? (wide[cellIndex] ?? 0) : 0;
    if (flag === 2 || flag === 3) return null;
    const cp = codepoints[cellIndex] ?? 0;
    if (!cp) return null;
    let text = String.fromCodePoint(cp);
    const extra = graphemeLen && graphemeOffset && graphemeBuffer ? (graphemeLen[cellIndex] ?? 0) : 0;
    if (extra > 0 && graphemeOffset && graphemeBuffer) {
      const start = graphemeOffset[cellIndex] ?? 0;
      const cps = [cp];
      for (let j = 0; j < extra; j += 1) {
        const extraCp = graphemeBuffer[start + j];
        if (extraCp) cps.push(extraCp);
      }
      text = String.fromCodePoint(...cps);
    }
    return { cp, text, span: flag === 1 ? 2 : 1 };
  };

  let emittedRows = 0;

  // Scroll detection: when the viewport content moved up by k lines, row r now
  // holds what cached row r+k held, so those entries can be reused with a
  // y-rebase instead of being re-shaped. Probe with row 0 against every
  // candidate offset; each per-row reuse is still fully verified below, so a
  // wrong probe only costs a missed optimization.
  let shiftRows = 0;
  if (frameKeyUnchanged && rows > 1) {
    const ownRow0 = rowCache.entries[0];
    const ownMatches =
      !!ownRow0 && rowInputsEqual(ownRow0.inputs, render, 0, cols);
    if (!ownMatches) {
      for (let k = 1; k < rows; k += 1) {
        const candidate = rowCache.entries[k];
        if (candidate && rowInputsEqual(candidate.inputs, render, 0, cols)) {
          shiftRows = k;
          break;
        }
      }
    }
  }

  // A cached row stays valid while its cell buffers match and its per-row
  // state is unchanged. The blink phase is only relevant to rows that
  // actually contain blink-style cells, and the link hover only to rows
  // whose hovered-link membership changed (client link ids are reassigned
  // by every URL rescan, so their absolute values are not comparable).
  const rowHasHoveredLink = (entry: RowCacheEntry, rowExtras: RowExtras, row: number): boolean => {
    if (!rowExtras.hoverId && !entry.hoverRendered) return false;
    if (!rowExtras.hoverId) return false;
    const linkIds = render.linkIds;
    if (!linkIds) return false;
    const rowStart = row * cols;
    for (let i = 0; i < cols; i += 1) {
      if ((linkIds[rowStart + i] ?? 0) === rowExtras.hoverId) return true;
    }
    return false;
  };
  const rowUsable = (entry: RowCacheEntry, rowExtras: RowExtras, row: number): boolean =>
    rowInputsEqual(entry.inputs, render, row, cols) &&
    rowExtrasEqual(entry.extras, rowExtras) &&
    (!entry.hasBlink || entry.extras.blinkVisible === rowExtras.blinkVisible) &&
    rowHasHoveredLink(entry, rowExtras, row) === entry.hoverRendered;

  // Every row — cached or freshly emitted — contributes its rect chunks, glyph
  // queue items and glyph requirements to the frame outputs. Without this the
  // draw pass would render an empty grid whenever every row came from the
  // cache. Queue items are shared with the cache so their emitted instance
  // data is reused across frames.
  const appendRowToFrame = (entry: RowCacheEntry) => {
    if (entry.rects.bg.length) bgRects.chunks.push(entry.rects.bg);
    if (entry.rects.selection.length) selectionRects.chunks.push(entry.rects.selection);
    if (entry.rects.underline.length) underlineRects.chunks.push(entry.rects.underline);
    if (entry.rects.fgRect.length) fgRects.chunks.push(entry.rects.fgRect);
    for (const [fontIndex, items] of entry.queue) {
      if (!items.length) continue;
      const target = getGlyphQueue(fontIndex);
      for (let i = 0; i < items.length; i += 1) target.push(items[i]!);
    }
    for (const [fontIndex, glyphIds] of entry.neededGlyphs) {
      const target = getGlyphSet(fontIndex);
      for (const id of glyphIds) target.add(id);
    }
    for (const [fontIndex, meta] of entry.neededMeta) {
      let target = neededGlyphMetaByFont.get(fontIndex);
      if (!target) {
        target = new Map();
        neededGlyphMetaByFont.set(fontIndex, target);
      }
      for (const [glyphId, m] of meta) mergeGlyphMeta(target, glyphId, m);
    }
  };

  for (let row = 0; row < rows; row += 1) {
    const rowY = row * cellH;
    const baseY = rowY + yPad + baselineOffset;
    const localSel = selectionState.active ? selectionForRow(row, cols) : null;
    const selStart = localSel?.start ?? -1;
    const selEnd = localSel?.end ?? -1;
    const rowSearchStartIndex = searchMatchIndex;
    while (searchMatchIndex < searchMatches.length) {
      const match = searchMatches[searchMatchIndex]!;
      if (match.row < row) { searchMatchIndex += 1; continue; }
      if (match.row > row) break;
      searchMatchIndex += 1;
    }
    const rowSearchEndIndex = searchMatchIndex;

    let searchHash = 0;
    for (let i = rowSearchStartIndex; i < rowSearchEndIndex; i += 1) {
      const match = searchMatches[i]!;
      searchHash =
        (Math.imul(searchHash, 31) +
          match.row * 4096 +
          match.startCol * 64 +
          match.endCol +
          (match.selected ? 1 : 0)) |
        0;
    }

    const cursorAffectsRow = cursorBlock && !!cursorCell && cursorCell.row === row;
    const extras: RowExtras = {
      selStart,
      selEnd,
      searchStart: rowSearchStartIndex,
      searchEnd: rowSearchEndIndex,
      searchHash,
      cursorAffects: cursorAffectsRow,
      cursorCol: cursorAffectsRow ? cursorCell!.col : -1,
      cursorWide: cursorAffectsRow ? cursorCell!.wide : false,
      hoverId: linkState.hoverId,
      blinkVisible,
    };

    // Skip rows whose cell buffers and per-row state are unchanged: their
    // emitted rects, glyph queue and glyph sets are already in the cache.
    // On a scroll, fall back to the entry k lines below (what this row
    // showed before the scroll) and rebase its positions.
    let cachedRow =
      frameKeyUnchanged && rowCache.entries[row]
        ? rowCache.entries[row]!
        : null;
    if (cachedRow && !rowUsable(cachedRow, extras, row)) cachedRow = null;
    let reusedFrom = -1;
    if (!cachedRow && shiftRows > 0) {
      const sourceRow = row + shiftRows;
      const candidate =
        frameKeyUnchanged && sourceRow < rows ? rowCache.entries[sourceRow] ?? null : null;
      if (candidate && rowUsable(candidate, extras, row)) {
        cachedRow = candidate;
        reusedFrom = sourceRow;
      }
    }
    if (cachedRow) {
      if (reusedFrom >= 0) {
        rowCache.entries[row] = cachedRow;
        rowCache.entries[reusedFrom] = null;
        rebaseRowEntry(cachedRow, reusedFrom, row, cellH);
      }
      appendRowToFrame(cachedRow);
      continue;
    }

    bgData = [];
    selectionData = [];
    underlineData = [];
    fgRectData = [];
    rowGlyphQueueByFont = new Map();
    rowNeededGlyphIdsByFont = new Map();
    rowNeededGlyphMetaByFont = new Map();
    rowHasBlink = false;
    rowHoverRendered = false;
    const rowStartIndex = row * cols;
    mergedEmojiSkip.fill(0, rowStartIndex, rowStartIndex + cols);
    mergedLigatureSkip.fill(0, rowStartIndex, rowStartIndex + cols);
    let rowSearchCursor = rowSearchStartIndex;

    for (let col = 0; col < cols; col += 1) {
      const idx = row * cols + col;
      const x = col * cellW;

      const tag = contentTags ? contentTags[idx] : 0;
      const bgOnly = tag === 2 || tag === 3;
      const flags = styleFlags ? styleFlags[idx] : 0;
      const bold = (flags & STYLE_BOLD) !== 0;
      const italic = (flags & STYLE_ITALIC) !== 0;
      const faint = (flags & STYLE_FAINT) !== 0;
      const blink = (flags & STYLE_BLINK) !== 0;
      if (blink) rowHasBlink = true;
      const inverse = (flags & STYLE_INVERSE) !== 0;
      const invisible = (flags & STYLE_INVISIBLE) !== 0;
      const strike = (flags & STYLE_STRIKE) !== 0;
      const overline = (flags & STYLE_OVERLINE) !== 0;
      const underlineStyle = ulStyle ? ulStyle[idx] : (flags & STYLE_UNDERLINE_MASK) >> 8;

      let fg = decodeRGBAWithCache(fgBytes, idx, fgColorCache);
      let bg = bgBytes ? decodeRGBAWithCache(bgBytes, idx, bgColorCache) : defaultBg;
      let ul = ulBytes ? decodeRGBAWithCache(ulBytes, idx, ulColorCache) : fg;
      const underlineUsesFg = ul[0] === fg[0] && ul[1] === fg[1] && ul[2] === fg[2] && ul[3] === fg[3];

      if (inverse) {
        const tmp = fg; fg = bg; bg = tmp;
        if (underlineUsesFg) ul = fg;
      }
      if (bold) { fg = brighten(fg, BOLD_BRIGHTEN); ul = brighten(ul, BOLD_BRIGHTEN); }
      if (faint) { fg = fade(fg, FAINT_ALPHA); ul = fade(ul, FAINT_ALPHA); }

      const selectionActiveForCell = selStart >= 0 && col >= selStart && col < selEnd;
      let searchHighlightKind = 0;
      if (!selectionActiveForCell && rowSearchCursor < rowSearchEndIndex) {
        const searchHighlight = searchHighlightForColumn(searchMatches, rowSearchCursor, rowSearchEndIndex, col, cols);
        rowSearchCursor = searchHighlight.nextIndex;
        searchHighlightKind = searchHighlight.kind;
      }

      if (selectionActiveForCell) {
        const selectionBg = resolveHighlightBackgroundColor(selectionBackgroundColor, fg, bg, inverse);
        pushRect(selectionData, x, rowY, cellW, cellH, selectionBg);
        if (selectionForegroundColor) {
          const selectionFg = resolveHighlightForegroundColor(selectionForegroundColor, fg, bg, inverse);
          fg = selectionFg; ul = selectionFg;
        }
      } else if (searchHighlightKind === 1 || searchHighlightKind === 2) {
        const searchBg = resolveHighlightBackgroundColor(
          searchHighlightKind === 2 ? searchCurrentMatchBackgroundColor : searchMatchBackgroundColor,
          fg, bg, inverse,
        );
        const searchFg = resolveHighlightForegroundColor(
          searchHighlightKind === 2 ? searchCurrentMatchTextColor : searchMatchTextColor,
          fg, bg, inverse,
        );
        pushRect(selectionData, x, rowY, cellW, cellH, searchBg);
        fg = searchFg; ul = searchFg;
      }

      const bgForText: Color = bg[3] < 1
        ? [bg[0] + defaultBg[0] * (1 - bg[3]), bg[1] + defaultBg[1] * (1 - bg[3]), bg[2] + defaultBg[2] * (1 - bg[3]), 1]
        : bg;
      // With a transparent canvas, a cell painted in the terminal's own default
      // background would cover the pane behind it. The wasm core writes alpha
      // 255 for every cell including default-background ones, so alpha cannot
      // express this — skip those rects instead and let the clear show through.
      const isDefaultBg =
        transparentBackground &&
        !inverse &&
        bg[0] === defaultBg[0] &&
        bg[1] === defaultBg[1] &&
        bg[2] === defaultBg[2];
      if ((bgBytes || inverse) && bg[3] > 0 && !isDefaultBg) pushRect(bgData, x, rowY, cellW, cellH, bg);

      const linkId = linkIds ? (linkIds[idx] ?? 0) : 0;
      const linkHovered = linkId && linkId === linkState.hoverId;
      if (linkHovered) rowHoverRendered = true;
      const blinkOff = blink && !blinkVisible;
      const textHidden = invisible || blinkOff;
      if (!textHidden && !bgOnly) {
        if (underlineStyle > 0 && ul[3] > 0) {
          drawUnderlineStyle(underlineData, underlineStyle, x, rowY, cellW, cellH, baseY, underlineOffsetPx, underlineThicknessPx, ul);
        }
        if (linkHovered && !selectionState.active && !selectionState.dragging) {
          drawUnderlineStyle(underlineData, 1, x, rowY, cellW, cellH, baseY, underlineOffsetPx, underlineThicknessPx, ul);
        }
        if (strike) drawStrikethrough(underlineData, x, rowY, cellW, cellH, fg);
        if (overline) drawOverline(underlineData, x, rowY, cellW, fg);
      }

      if (bgOnly || textHidden) continue;

      if (mergedEmojiSkip[idx] || mergedLigatureSkip[idx]) continue;
      const cluster = readCellCluster(idx);
      if (!cluster) continue;
      const cp = cluster.cp;
      if (cp === KITTY_PLACEHOLDER_CP) continue;
      let text = cluster.text;
      let baseSpan = cluster.span;
      const rowEnd = row * cols + cols;

      if (isRegionalIndicator(cp)) {
        const nextIdx = idx + baseSpan;
        if (nextIdx < rowEnd && !mergedEmojiSkip[nextIdx]) {
          const next = readCellCluster(nextIdx);
          if (next && isRegionalIndicator(next.cp)) {
            text += next.text;
            baseSpan += next.span;
            mergedEmojiSkip[nextIdx] = 1;
          }
        }
      }

      let nextSeqIdx = idx + baseSpan;
      let guard = 0;
      while (nextSeqIdx < rowEnd && guard < 12) {
        const next = readCellCluster(nextSeqIdx);
        if (!next || !next.cp || isSpaceCp(next.cp)) break;
        const shouldMerge = text.endsWith("\u200d") || shouldMergeTrailingClusterCodepoint(next.cp);
        if (!shouldMerge) break;
        text += next.text;
        baseSpan += next.span;
        mergedEmojiSkip[nextSeqIdx] = 1;
        nextSeqIdx += next.span;
        guard += 1;
      }

      const extra = text.length > String.fromCodePoint(cp).length ? 1 : 0;
      if (extra === 0 && isSpaceCp(cp)) continue;

      if (cursorBlock && cursorCell && row === cursorCell.row && col >= cursorCell.col && col < cursorCell.col + (cursorCell.wide ? 2 : 1)) {
        fg = [bgForText[0], bgForText[1], bgForText[2], 1];
      }

      if (isBlockElement(cp)) { if (drawBlockElement(cp, x, rowY, cellW, cellH, fg, fgRectData)) continue; }
      if (isBoxDrawing(cp)) { if (drawBoxDrawing(cp, x, rowY, cellW, cellH, fg, fgRectData, underlineThicknessPx)) continue; }
      if (isBraille(cp)) { if (drawBraille(cp, x, rowY, cellW, cellH, fg, fgRectData)) continue; }
      if (isPowerline(cp)) { if (drawPowerline(cp, x, rowY, cellW, cellH, fg, fgRectData)) continue; }

      if (extra > 0 && text.trim() === "") continue;

      const ligatureRun = deps.getLigatures()
        ? resolveLigatureRun({ idx, row, col, cols, contentTags, styleFlags, linkIds, fgBytes, bgBytes, ulBytes, ulStyle, cursorBlock, cursorCell, readCellCluster })
        : null;
      const renderableLigatureRun = ligatureRun
        ? resolveRenderableLigatureRun({ ligatureRun, stylePreference: stylePreferenceFromFlags(bold, italic), fonts: fontState.fonts, pickFontIndexForText, shapeClusterWithFont, readCellCluster })
        : null;
      if (renderableLigatureRun) {
        text = renderableLigatureRun.text;
        baseSpan = renderableLigatureRun.span;
        for (let i = 1; i < renderableLigatureRun.indices.length; i += 1) {
          mergedLigatureSkip[renderableLigatureRun.indices[i]] = 1;
        }
      }

      let fontIndex = pickFontIndexForText(text, baseSpan, stylePreferenceFromFlags(bold, italic));
      let fontEntry = fontState.fonts[fontIndex] ?? fontState.fonts[0];
      let shaped = shapeClusterWithFont(fontEntry, text);
      // Exhaustive fallback: try every font when the primary pick produces
      // no glyphs, then try direct glyph lookup bypassing the shaper.
      if (!shaped.glyphs.length) {
        for (let fi = 0; fi < fontState.fonts.length; fi += 1) {
          if (fi === fontIndex) continue;
          const fe = fontState.fonts[fi];
          if (!fe?.font) continue;
          const fallback = shapeClusterWithFont(fe, text);
          if (fallback.glyphs.length) {
            fontEntry = fe;
            fontIndex = fi;
            shaped = fallback;
            break;
          }
        }
      }
      // Last resort: bypass the shaper and use the font's glyph table
      // directly. The text-shaper may not support certain font formats
      // (sbix/CBDT color bitmaps), but the font still has valid glyph IDs.
      if (!shaped.glyphs.length) {
        for (let fi = 0; fi < fontState.fonts.length; fi += 1) {
          const fe = fontState.fonts[fi];
          if (!fe?.font) continue;
          // Try combined text first (for flag ligatures etc.), then fall
          // back to just the first codepoint.
          let directId = fe.font.glyphIdForChar(text);
          if (!directId || directId === 0) {
            const firstCh = String.fromCodePoint(cp);
            directId = fe.font.glyphIdForChar(firstCh);
          }
          if (directId && directId !== 0) {
            const adv = fe.font.advanceWidth(directId);
            if (adv && Number.isFinite(adv) && adv > 0) {
              fontEntry = fe;
              fontIndex = fi;
              shaped = {
                glyphs: [{ glyphId: directId, xAdvance: adv, xOffset: 0, yOffset: 0 }],
                advance: adv,
              };
              break;
            }
          }
        }
      }
      if (!shaped.glyphs.length) continue;
      noteColorGlyphText(fontEntry, text, shaped);
      const glyphSet = getRowGlyphSet(fontIndex);
      for (const glyph of shaped.glyphs) glyphSet.add(glyph.glyphId);

      const fontScale = scaleByFont[fontIndex] ?? primaryScale;
      // Color emoji drawn via Canvas have natural sizing; cap the cell
      // span to avoid empty columns from RI merging (flags span 4 cells
      // but the bitmap is only ~2 cells wide).
      const colorEmoji = isColorEmojiFont(fontEntry);
      let cellSpan = colorEmoji ? Math.min(baseSpan, 2) : baseSpan;
      const nerdConstraint = resolveSymbolConstraint(cp);
      const symbolLike = isRenderSymbolLike(cp) || !!nerdConstraint;
      const symbolConstraint = !!nerdConstraint;
      let constraintWidth = colorEmoji ? Math.min(baseSpan, 2) : baseSpan;
      let forceFit = false;
      let glyphWidthPx = 0;
      if (symbolLike) {
        if (baseSpan === 1) {
          constraintWidth = 1;
          if (col < cols - 1) {
            if (col > 0) {
              const prevCp = codepoints[idx - 1];
              if (!((isRenderSymbolLike(prevCp) || !!resolveSymbolConstraint(prevCp)) && !isGraphicsElement(prevCp))) {
                const nextCp = codepoints[idx + 1];
                if (!nextCp || isSpaceCp(nextCp)) constraintWidth = 2;
              }
            } else {
              const nextCp = codepoints[idx + 1];
              if (!nextCp || isSpaceCp(nextCp)) constraintWidth = 2;
            }
          }
          cellSpan = constraintWidth;
        }
        if (shaped.glyphs.length === 1) {
          const glyphId = shaped.glyphs[0].glyphId;
          const widthUnits = glyphWidthUnits(fontEntry, glyphId);
          glyphWidthPx = widthUnits > 0 ? widthUnits * fontScale : shaped.advance * fontScale;
        } else {
          glyphWidthPx = shaped.advance * fontScale;
        }
        if (glyphWidthPx > cellW * cellSpan * 1.05) forceFit = true;
      }
      if (symbolConstraint) {
        for (const glyph of shaped.glyphs) noteGlyphMeta(fontIndex, glyph.glyphId, cp, constraintWidth);
      }
      const cellWidthPx = cellW * cellSpan;
      getRowGlyphQueue(fontIndex).push({
        x, baseY, xPad: 0, fg, bg: bgForText, shaped, fontIndex,
        scale: fontScale, cellWidth: cellWidthPx, symbolLike, symbolConstraint,
        constraintWidth, forceFit, glyphWidthPx, cp, italic, bold,
      });
    }

    rowCache.entries[row] = {
      inputs: captureRowInputs(render, row, cols),
      extras,
      rects: {
        bg: new Float32Array(bgData),
        selection: new Float32Array(selectionData),
        underline: new Float32Array(underlineData),
        fgRect: new Float32Array(fgRectData),
      },
      queue: rowGlyphQueueByFont,
      neededGlyphs: rowNeededGlyphIdsByFont,
      neededMeta: rowNeededGlyphMetaByFont,
      hasBlink: rowHasBlink,
      hoverRendered: rowHoverRendered,
    };
    appendRowToFrame(rowCache.entries[row]!);
    emittedRows += 1;
  }
  return {
    bgRects, selectionRects, underlineRects, fgRects, cursorData, overlayData,
    glyphDataNearestByFont, glyphDataLinearByFont, glyphQueueByFont,
    overlayGlyphDataNearestByFont, overlayGlyphDataLinearByFont, overlayGlyphQueueByFont,
    neededGlyphIdsByFont, neededGlyphMetaByFont,
    scaleByFont, bitmapScaleByFont, baselineAdjustByFont, nerdMetrics,
    getGlyphQueue, getOverlayGlyphQueue, getGlyphSet,
    emittedRows,
  };
}
