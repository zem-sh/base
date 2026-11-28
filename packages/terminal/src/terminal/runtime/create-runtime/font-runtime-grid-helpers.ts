import { resetFontEntry, type FontEntry, type FontManagerState } from "../../fonts";
import { fontHeightUnits } from "../../grid";
import type { WebGLState, WebGPUState } from "../../renderer";
import type { PtyTransport } from "../../pty";
import type { TerminalWasm } from "../../wasm";
import type { TerminalAppCallbacks } from "../types";
import type { CellMetrics, FontConfigRef, GridStateRef } from "./font-runtime-helpers.types";

type CreateFontRuntimeGridHelpersOptions = {
  fontState: FontManagerState;
  fontConfig: FontConfigRef;
  gridState: GridStateRef;
  callbacks?: TerminalAppCallbacks;
  gridEl: HTMLElement | null;
  cellEl: HTMLElement | null;
  getCanvas: () => HTMLCanvasElement;
  getCurrentDpr: () => number;
  getActiveState: () => WebGPUState | WebGLState | null;
  getWasmReady: () => boolean;
  getWasm: () => TerminalWasm | null;
  getWasmHandle: () => number;
  ptyTransport: PtyTransport;
  setNeedsRender: () => void;
  markSearchDirty?: () => void;
  shapeClusterWithFont: (entry: FontEntry, text: string) => { advance: number };
  getLineHeightMultiplier?: () => number;
};

export function createFontRuntimeGridHelpers(options: CreateFontRuntimeGridHelpersOptions) {
  const {
    fontState,
    fontConfig,
    gridState,
    callbacks,
    gridEl,
    cellEl,
    getCanvas,
    getCurrentDpr,
    getActiveState,
    getWasmReady,
    getWasm,
    getWasmHandle,
    ptyTransport,
    setNeedsRender,
    markSearchDirty,
    shapeClusterWithFont,
  } = options;

  let lastWasmCols = 0;
  let lastWasmRows = 0;

  function computeCellMetrics(): CellMetrics | null {
    const primary = fontState.fonts[0];
    if (!primary) return null;
    const fontSizePx = Math.max(1, Math.round(fontConfig.sizePx * getCurrentDpr()));
    const scale = primary.font.scaleForSize(fontSizePx, fontState.sizeMode);
    const glyphId = primary.font.glyphIdForChar("M");
    const advanceUnits =
      glyphId !== undefined && glyphId !== null
        ? primary.font.advanceWidth(glyphId)
        : shapeClusterWithFont(primary, "M").advance;
    const cellW = Math.max(1, Math.round(advanceUnits * scale));
    const lineHeight = fontHeightUnits(primary.font) * scale * (options.getLineHeightMultiplier?.() ?? 1.0);
    const cellH = Math.max(1, Math.round(lineHeight));
    const baselineOffset = primary.font.ascender * scale;
    const yPad = Math.max(0, (cellH - lineHeight) * 0.5);
    return { cellW, cellH, fontSizePx, scale, lineHeight, baselineOffset, yPad };
  }

  function commitTerminalResize(cols: number, rows: number): void {
    const wasmReady = getWasmReady();
    const wasm = getWasm();
    const wasmHandle = getWasmHandle();
    const canvas = getCanvas();
    if (wasmReady && wasm && wasmHandle) {
      wasm.resize(wasmHandle, cols, rows);
      wasm.renderUpdate(wasmHandle);
      markSearchDirty?.();
      lastWasmCols = cols;
      lastWasmRows = rows;
    }
    if (ptyTransport.isConnected()) {
      ptyTransport.resize(cols, rows, {
        widthPx: canvas.width,
        heightPx: canvas.height,
        cellW: gridState.cellW,
        cellH: gridState.cellH,
      });
    }
    setNeedsRender();
  }

  function updateGrid(): void {
    if (!fontState.fonts.length) return;
    const metrics = computeCellMetrics();
    if (!metrics) return;
    const canvas = getCanvas();
    const cellSizeChanged = metrics.cellW !== gridState.cellW || metrics.cellH !== gridState.cellH;

    // The grid is derived from the canvas backing store, so a change in the cell
    // metric silently invents a new grid: a 733px store that measured 38 columns
    // at cellW 19 becomes 66 columns the moment cellW collapses to 11, and the
    // pane is then sized to a grid its surface cannot actually hold. Re-measure
    // the CSS box when the cell changes so `cols` always describes the pixels
    // that are really available. A hidden surface measures 0x0, so it is left
    // alone rather than collapsed to a 1x1 grid.
    if (cellSizeChanged && gridState.cellW > 0 && gridState.cellH > 0) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dpr = window.devicePixelRatio || 1;
        const nextWidth = Math.floor(rect.width * dpr);
        const nextHeight = Math.floor(rect.height * dpr);
        if (nextWidth > 0 && nextHeight > 0
          && (nextWidth !== canvas.width || nextHeight !== canvas.height)) {
          canvas.width = nextWidth;
          canvas.height = nextHeight;
          callbacks?.onCanvasSize?.(nextWidth, nextHeight);
        }
      }
    }

    const cols = Math.max(1, Math.floor(canvas.width / metrics.cellW));
    const rows = Math.max(1, Math.floor(canvas.height / metrics.cellH));
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
    const gridSizeChanged = cols !== gridState.cols || rows !== gridState.rows;
    if (gridSizeChanged) {
      if (gridEl) gridEl.textContent = `${cols}x${rows}`;
      callbacks?.onGridSize?.(cols, rows);
    }
    if (cellSizeChanged) {
      if (cellEl) cellEl.textContent = `${Math.round(metrics.cellW)}x${Math.round(metrics.cellH)}`;
      callbacks?.onCellSize?.(metrics.cellW, metrics.cellH);
    }
    const changed =
      gridSizeChanged || metrics.fontSizePx !== gridState.fontSizePx || cellSizeChanged;

    if (metrics.fontSizePx !== gridState.fontSizePx) {
      for (const entry of fontState.fonts) resetFontEntry(entry);
      const activeState = getActiveState();
      if (activeState && activeState.glyphAtlases) {
        activeState.glyphAtlases = new Map();
      }
    }

    Object.assign(gridState, metrics, { cols, rows });

    const wasmReady = getWasmReady();
    const wasm = getWasm();
    const wasmHandle = getWasmHandle();
    const wasmAvailable = wasmReady && wasm && wasmHandle;
    if (wasmAvailable) {
      wasm.setPixelSize(wasmHandle, canvas.width, canvas.height);
    }

    const wasmNeedsResize = wasmAvailable && (cols !== lastWasmCols || rows !== lastWasmRows);
    if (changed || wasmNeedsResize) {
      commitTerminalResize(cols, rows);
    }
  }

  return {
    computeCellMetrics,
    updateGrid,
  };
}
