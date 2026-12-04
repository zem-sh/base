import type { Color } from "../../renderer";
import type { GlyphConstraintMeta } from "../atlas-builder";
import type { GlyphQueueItem, WebGPURenderInput } from "./render-tick-webgpu.types";

/** Rect instance data for one row, already in the float layout the GPU wants. */
export type RowRects = {
  bg: Float32Array;
  selection: Float32Array;
  underline: Float32Array;
  fgRect: Float32Array;
};

/** Copies of one row's cell buffers, used to detect an unchanged row. */
export type RowInputs = {
  codepoints: Uint32Array;
  contentTags: Uint8Array | null;
  wide: Uint8Array | null;
  styleFlags: Uint16Array | null;
  linkIds: Uint32Array | null;
  fgBytes: Uint8Array;
  bgBytes: Uint8Array | null;
  ulBytes: Uint8Array | null;
  ulStyle: Uint8Array | null;
  graphemeOffset: Uint32Array | null;
  graphemeLen: Uint32Array | null;
  /** The grapheme-buffer range this row references. */
  graphemeData: Uint32Array | null;
};

/** Per-row state outside the cell buffers that still changes what is emitted. */
export type RowExtras = {
  selStart: number;
  selEnd: number;
  searchStart: number;
  searchEnd: number;
  /** Fingerprint of the search matches that fall in this row. */
  searchHash: number;
  cursorAffects: boolean;
  cursorCol: number;
  cursorWide: boolean;
  hoverId: number;
  blinkVisible: boolean;
};

export type RowCacheEntry = {
  inputs: RowInputs;
  extras: RowExtras;
  rects: RowRects;
  queue: Map<number, GlyphQueueItem[]>;
  neededGlyphs: Map<number, Set<number>>;
  neededMeta: Map<number, Map<number, GlyphConstraintMeta>>;
  /** Whether any cell in the row uses the blink style. */
  hasBlink: boolean;
  /** Whether any cell's link id matched the hovered id at capture time. */
  hoverRendered: boolean;
};

/**
 * Frame-wide inputs. When any of these change every row must be re-emitted,
 * because they alter glyph geometry, colours or the atlas UVs.
 */
export type RowCacheFrameKey = {
  rows: number;
  cols: number;
  cellW: number;
  cellH: number;
  fontSizePx: number;
  primaryScale: number;
  lineHeight: number;
  baselineOffset: number;
  yPad: number;
  underlineOffsetPx: number;
  underlineThicknessPx: number;
  defaultBgKey: string;
  /**
   * Toggling transparency changes which cells emit a background rect without
   * changing any colour, so it has to invalidate every cached row.
   */
  transparentBackground: boolean;
  ligatures: boolean;
  nerdIconScale: number;
  sizeMode: unknown;
  selectionActive: boolean;
  selectionDragging: boolean;
  /** Font entry identities. */
  fonts: readonly unknown[];
  /** `entry.atlas` identities — a rebuilt atlas moves every glyph's UVs. */
  atlases: readonly unknown[];
  /** Value keys for the selection/search colour objects. */
  colors: readonly string[];
};

export type WebGPURowCache = {
  frameKey: RowCacheFrameKey | null;
  entries: (RowCacheEntry | null)[];
  /** Scratch masks reused across frames; only the current row's slice is live. */
  mergedEmojiSkip: Uint8Array;
  mergedLigatureSkip: Uint8Array;
  /** Packed-colour decode caches; keyed by colour value, so safe to keep. */
  fgColorCache: Map<number, Color>;
  bgColorCache: Map<number, Color>;
  ulColorCache: Map<number, Color>;
};

export function createWebGPURowCache(): WebGPURowCache {
  return {
    frameKey: null,
    entries: [],
    mergedEmojiSkip: new Uint8Array(0),
    mergedLigatureSkip: new Uint8Array(0),
    fgColorCache: new Map(),
    bgColorCache: new Map(),
    ulColorCache: new Map(),
  };
}

function sameIdentityList(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Value key for a packed RGBA colour array. */
export function colorArrayKey(color: Color): string {
  return `${color[0]},${color[1]},${color[2]},${color[3]}`;
}

/** Value key for a selection/search colour, which may be cell-relative. */
export function runtimeColorKey(value: { kind: string; color?: Color } | null): string {
  if (!value) return "none";
  return value.kind === "color" && value.color ? `color:${colorArrayKey(value.color)}` : value.kind;
}

export function frameKeyEqual(a: RowCacheFrameKey | null, b: RowCacheFrameKey): boolean {
  if (!a) return false;
  return (
    a.rows === b.rows &&
    a.cols === b.cols &&
    a.cellW === b.cellW &&
    a.cellH === b.cellH &&
    a.fontSizePx === b.fontSizePx &&
    a.primaryScale === b.primaryScale &&
    a.lineHeight === b.lineHeight &&
    a.baselineOffset === b.baselineOffset &&
    a.yPad === b.yPad &&
    a.underlineOffsetPx === b.underlineOffsetPx &&
    a.underlineThicknessPx === b.underlineThicknessPx &&
    a.defaultBgKey === b.defaultBgKey &&
    a.transparentBackground === b.transparentBackground &&
    a.ligatures === b.ligatures &&
    a.nerdIconScale === b.nerdIconScale &&
    a.sizeMode === b.sizeMode &&
    a.selectionActive === b.selectionActive &&
    a.selectionDragging === b.selectionDragging &&
    sameIdentityList(a.fonts, b.fonts) &&
    sameIdentityList(a.atlases, b.atlases) &&
    sameStringList(a.colors, b.colors)
  );
}

/**
 * Per-row state comparison, excluding `blinkVisible`: the blink phase only
 * affects rows that actually contain blink-style cells, so callers gate it on
 * `RowCacheEntry.hasBlink` instead of letting a cursor-blink toggle invalidate
 * every row in the grid.
 */
export function rowExtrasEqual(a: RowExtras, b: RowExtras): boolean {
  return (
    a.selStart === b.selStart &&
    a.selEnd === b.selEnd &&
    a.searchStart === b.searchStart &&
    a.searchEnd === b.searchEnd &&
    a.searchHash === b.searchHash &&
    a.cursorAffects === b.cursorAffects &&
    a.cursorCol === b.cursorCol &&
    a.cursorWide === b.cursorWide &&
    a.hoverId === b.hoverId
  );
}

/**
 * Shift the y coordinate of every rect instance by `dy`. Instances are
 * 8 floats: `[x, y, w, h, r, g, b, a]`.
 */
function rebaseRectArray(arr: Float32Array, dy: number): void {
  for (let i = 1; i < arr.length; i += 8) arr[i] += dy;
}

/**
 * Shift the y coordinate of every glyph instance by `dy`. Instances are
 * 18 floats: `[x, y, w, h, u0, v0, u1, v1, fg*4, bg*4, slant, renderMode]`.
 */
function rebaseGlyphArray(arr: number[], dy: number): void {
  for (let i = 1; i < arr.length; i += 18) arr[i] += dy;
}

/**
 * Move a cached row's emitted data from `fromRow` to `toRow` (a scroll by
 * `toRow - fromRow` lines): rebase rect and glyph positions in place. The
 * entry must be applied exactly once per move; its stored inputs are
 * position-independent.
 */
export function rebaseRowEntry(
  entry: RowCacheEntry,
  fromRow: number,
  toRow: number,
  cellH: number,
): void {
  const dy = (toRow - fromRow) * cellH;
  if (!dy) return;
  rebaseRectArray(entry.rects.bg, dy);
  rebaseRectArray(entry.rects.selection, dy);
  rebaseRectArray(entry.rects.underline, dy);
  rebaseRectArray(entry.rects.fgRect, dy);
  for (const items of entry.queue.values()) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      item.baseY += dy;
      if (item.emittedNearest) rebaseGlyphArray(item.emittedNearest, dy);
      if (item.emittedLinear) rebaseGlyphArray(item.emittedLinear, dy);
    }
  }
}

/** Inclusive-start, exclusive-end range of `graphemeBuffer` a row references. */
function rowGraphemeRange(
  render: WebGPURenderInput,
  row: number,
  cols: number,
): { start: number; end: number } {
  const { graphemeOffset, graphemeLen } = render;
  if (!graphemeOffset || !graphemeLen) return { start: 0, end: 0 };
  const rowStart = row * cols;
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  for (let col = 0; col < cols; col += 1) {
    const len = graphemeLen[rowStart + col] ?? 0;
    if (!len) continue;
    const offset = graphemeOffset[rowStart + col] ?? 0;
    if (offset < start) start = offset;
    if (offset + len > end) end = offset + len;
  }
  return start > end ? { start: 0, end: 0 } : { start, end };
}

export function captureRowInputs(
  render: WebGPURenderInput,
  row: number,
  cols: number,
): RowInputs {
  const rowStart = row * cols;
  const rowEnd = rowStart + cols;
  const take = <T extends Uint8Array | Uint16Array | Uint32Array>(arr: T | null, stride = 1): T | null =>
    arr ? (arr.slice(rowStart * stride, rowEnd * stride) as T) : null;
  const range = rowGraphemeRange(render, row, cols);
  return {
    codepoints: render.codepoints.slice(rowStart, rowEnd),
    contentTags: take(render.contentTags),
    wide: take(render.wide),
    styleFlags: take(render.styleFlags),
    linkIds: take(render.linkIds),
    fgBytes: take(render.fgBytes, 4)!,
    bgBytes: take(render.bgBytes, 4),
    ulBytes: take(render.ulBytes, 4),
    ulStyle: take(render.ulStyle),
    graphemeOffset: take(render.graphemeOffset),
    graphemeLen: take(render.graphemeLen),
    graphemeData:
      render.graphemeBuffer && range.end > range.start
        ? render.graphemeBuffer.slice(range.start, range.end)
        : null,
  };
}

function sliceEquals(
  src: ArrayLike<number> | null,
  start: number,
  len: number,
  cached: ArrayLike<number> | null,
): boolean {
  if (!src) return !cached || cached.length === 0;
  if (!cached || cached.length !== len) return false;
  for (let i = 0; i < len; i += 1) {
    if (src[start + i] !== cached[i]) return false;
  }
  return true;
}

/**
 * Compare one row's client link ids. Exact equality first; when it fails,
 * fall back to comparing the zero/non-zero pattern and the grouping of ids
 * (which cells share an id). The client URL rescan reassigns absolute ids on
 * every content change, but rendering only depends on the grouping (ligature
 * run boundaries) and on which cells match the hovered id, both of which the
 * equivalence comparison preserves.
 */
function linkIdsRowEqual(
  src: Uint32Array | null,
  cached: Uint32Array | null,
  start: number,
  len: number,
): boolean {
  if (!src || !cached) return !src && !cached;
  if (cached.length !== len) return false;
  let exact = true;
  for (let i = 0; i < len; i += 1) {
    if (src[start + i] !== cached[i]) { exact = false; break; }
  }
  if (exact) return true;
  const oldToNew = new Map<number, number>();
  const newToOld = new Map<number, number>();
  for (let i = 0; i < len; i += 1) {
    const now = src[start + i] ?? 0;
    const prev = cached[i] ?? 0;
    if ((now === 0) !== (prev === 0)) return false;
    if (now === 0) continue;
    const mapped = oldToNew.get(prev);
    if (mapped === undefined) {
      if (newToOld.has(now)) return false;
      oldToNew.set(prev, now);
      newToOld.set(now, prev);
    } else if (mapped !== now) {
      return false;
    }
  }
  return true;
}

/** Exact comparison of one row's cell buffers against a cached copy. */
export function rowInputsEqual(
  cached: RowInputs,
  render: WebGPURenderInput,
  row: number,
  cols: number,
): boolean {
  const rowStart = row * cols;
  if (!sliceEquals(render.codepoints, rowStart, cols, cached.codepoints)) return false;
  if (!sliceEquals(render.contentTags, rowStart, cols, cached.contentTags)) return false;
  if (!sliceEquals(render.wide, rowStart, cols, cached.wide)) return false;
  if (!sliceEquals(render.styleFlags, rowStart, cols, cached.styleFlags)) return false;
  if (!linkIdsRowEqual(render.linkIds, cached.linkIds, rowStart, cols)) return false;
  if (!sliceEquals(render.fgBytes, rowStart * 4, cols * 4, cached.fgBytes)) return false;
  if (!sliceEquals(render.bgBytes, rowStart * 4, cols * 4, cached.bgBytes)) return false;
  if (!sliceEquals(render.ulBytes, rowStart * 4, cols * 4, cached.ulBytes)) return false;
  if (!sliceEquals(render.ulStyle, rowStart, cols, cached.ulStyle)) return false;
  if (!sliceEquals(render.graphemeOffset, rowStart, cols, cached.graphemeOffset)) return false;
  if (!sliceEquals(render.graphemeLen, rowStart, cols, cached.graphemeLen)) return false;

  const range = rowGraphemeRange(render, row, cols);
  if (!cached.graphemeData) return range.end <= range.start;
  if (range.end <= range.start) return false;
  return sliceEquals(
    render.graphemeBuffer,
    range.start,
    range.end - range.start,
    cached.graphemeData,
  );
}

/** Rect instance data plus anything appended after the per-row chunks. */
export type RectChunkList = {
  chunks: Float32Array[];
  tail: number[];
};

export function createRectChunkList(): RectChunkList {
  return { chunks: [], tail: [] };
}

/**
 * Merge one row's glyph constraint metadata into the frame-wide map. Row
 * entries are never mutated, so the merge always produces a fresh object.
 */
export function mergeGlyphMeta(
  target: Map<number, GlyphConstraintMeta>,
  glyphId: number,
  incoming: GlyphConstraintMeta,
): void {
  const prev = target.get(glyphId);
  if (!prev) {
    target.set(glyphId, {
      cp: incoming.cp,
      constraintWidth: incoming.constraintWidth,
      widths: incoming.widths ? new Set(incoming.widths) : undefined,
      variable: incoming.variable,
    });
    return;
  }
  const widths = new Set(prev.widths ?? []);
  for (const width of incoming.widths ?? []) widths.add(width);
  target.set(glyphId, {
    cp: prev.cp,
    constraintWidth: Math.min(prev.constraintWidth, incoming.constraintWidth),
    widths,
    variable: Boolean(prev.variable || incoming.variable || widths.size > 1),
  });
}
