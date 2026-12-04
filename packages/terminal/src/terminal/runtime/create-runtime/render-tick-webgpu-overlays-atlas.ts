import type { AugmentWebGPUFrameParams } from "./render-tick-webgpu.types";

export function augmentWebGPUFrameWithOverlaysAndAtlas(params: AugmentWebGPUFrameParams) {
  const { deps, state, frame, cursor, cursorImeAnchor, cursorCell, cols, cellW, cellH, yPad, baselineOffset, underlineOffsetPx, underlineThicknessPx, primaryScale, fontSizePx } = params;
  const {
    fontState, imeState, pickFontIndexForText, shapeClusterWithFont, noteColorGlyphText,
    fitTextTailToWidth, PREEDIT_BG, PREEDIT_UL, PREEDIT_ACTIVE_BG, PREEDIT_CARET, PREEDIT_FG,
    clamp, pushRect, ensureAtlasForFont,
  } = deps;

  if (cursor && imeState.preedit) {
    const preeditText = imeState.preedit;
    const preeditFontIndex = pickFontIndexForText(preeditText, 1);
    const preeditEntry = fontState.fonts[preeditFontIndex] ?? fontState.fonts[0];
    const preeditScale = frame.scaleByFont[preeditFontIndex] ?? primaryScale;
    const preeditRow = cursorImeAnchor?.row ?? cursorCell?.row ?? cursor.row;
    const preeditCol = cursorImeAnchor?.col ?? cursorCell?.col ?? cursor.col;
    const maxPreeditWidthPx = Math.max(cellW, (cols - preeditCol) * cellW);
    const fittedPreedit = fitTextTailToWidth(preeditText, maxPreeditWidthPx, (value) => {
      if (!value) return 0;
      return shapeClusterWithFont(preeditEntry, value).advance * preeditScale;
    });
    const visiblePreeditText = fittedPreedit.text;
    if (visiblePreeditText) {
      const shaped = shapeClusterWithFont(preeditEntry, visiblePreeditText);
      noteColorGlyphText(preeditEntry, visiblePreeditText, shaped);
      const glyphSet = frame.getGlyphSet(preeditFontIndex);
      for (const glyph of shaped.glyphs) glyphSet.add(glyph.glyphId);
      const baseY = preeditRow * cellH + yPad + baselineOffset;
      const x = preeditCol * cellW;
      const advancePx = shaped.advance * preeditScale;
      const widthPx = Math.max(cellW, Math.min(maxPreeditWidthPx, Math.max(fittedPreedit.widthPx, advancePx)));
      const rowY = preeditRow * cellH;
      pushRect(frame.bgRects.tail, x, rowY, widthPx, cellH, PREEDIT_BG);
      const thickness = underlineThicknessPx;
      const underlineBaseY = clamp(baseY + underlineOffsetPx, rowY + 1, rowY + cellH - thickness - 1);
      pushRect(frame.underlineRects.tail, x, underlineBaseY, widthPx, thickness, PREEDIT_UL);
      const selectionOffset = fittedPreedit.offset;
      const rawSelStart = imeState.selectionStart || 0;
      const rawSelEnd = imeState.selectionEnd || 0;
      const selStart = Math.max(0, Math.min(visiblePreeditText.length, rawSelStart - selectionOffset));
      const selEnd = Math.max(selStart, Math.min(visiblePreeditText.length, rawSelEnd - selectionOffset));
      if (selEnd > selStart) {
        const leftWidth = shapeClusterWithFont(preeditEntry, visiblePreeditText.slice(0, selStart)).advance * preeditScale;
        const selWidth = shapeClusterWithFont(preeditEntry, visiblePreeditText.slice(selStart, selEnd)).advance * preeditScale;
        pushRect(frame.bgRects.tail, x + leftWidth, rowY, selWidth, cellH, PREEDIT_ACTIVE_BG);
        pushRect(frame.underlineRects.tail, x + leftWidth, underlineBaseY, selWidth, thickness, PREEDIT_UL);
      } else {
        const caretWidth = Math.max(1, Math.floor(cellW * 0.1));
        const caretX = x + shapeClusterWithFont(preeditEntry, visiblePreeditText.slice(0, selStart)).advance * preeditScale;
        pushRect(frame.cursorData, caretX, rowY + 2, caretWidth, cellH - 4, PREEDIT_CARET);
      }
      frame.getGlyphQueue(preeditFontIndex).push({
        x, baseY, xPad: 0, fg: PREEDIT_FG, bg: PREEDIT_BG, shaped,
        fontIndex: preeditFontIndex, scale: preeditScale, cellWidth: widthPx, symbolLike: false,
      });
    }
  }


  for (const [fontIndex, neededSet] of frame.neededGlyphIdsByFont.entries()) {
    const entry = fontState.fonts[fontIndex];
    if (!entry) continue;
    const atlasScale = frame.bitmapScaleByFont[fontIndex] ?? 1;
    const meta = frame.neededGlyphMetaByFont.get(fontIndex);
    const constraintContext = meta ? {
      cellW, cellH, yPad, baselineOffset,
      baselineAdjust: frame.baselineAdjustByFont[fontIndex] ?? 0,
      fontScale: frame.scaleByFont[fontIndex] ?? primaryScale,
      nerdMetrics: frame.nerdMetrics,
      fontEntry: entry,
    } : null;
    ensureAtlasForFont(state.device, state, entry, neededSet, fontSizePx, fontIndex, atlasScale, meta, constraintContext);
  }
}
