import {
  selectionForRow as selectionRangeForRow,
  getSelectionText as extractSelectionText,
} from "../../selection";
import type { CursorInfo, RenderState, TerminalWasm, TerminalWasmExports } from "../../wasm";
import type { TerminalAppCallbacks } from "../types";
import type { RuntimeSelectionState } from "./interaction-runtime/types";

export type CreateRuntimeReportingOptions = {
  selectionState: RuntimeSelectionState;
  getLastRenderState: () => RenderState | null;
  getWasmReady: () => boolean;
  getWasm: () => TerminalWasm | null;
  getWasmHandle: () => number;
  getWasmExports: () => TerminalWasmExports | null;
  callbacks?: TerminalAppCallbacks;
  termSizeEl: HTMLElement | null;
  cursorPosEl: HTMLElement | null;
  dbgEl: HTMLElement | null;
  setCursorForCpr: (pos: { row: number; col: number }) => void;
};

export function createRuntimeReporting(options: CreateRuntimeReportingOptions) {
  let lastReportedTermCols = -1;
  let lastReportedTermRows = -1;
  let lastReportedCursorCol = -1;
  let lastReportedCursorRow = -1;
  let lastResolvedCursor: { col: number; row: number; wideTail: boolean } | null = null;
  let lastReportedDebugText = "";

  function selectionForRow(row: number, cols: number) {
    return selectionRangeForRow(options.selectionState, row, cols);
  }

  function getCellText(render: RenderState, idx: number): string {
    const cp = render.codepoints[idx];
    if (!cp) return " ";
    let text = String.fromCodePoint(cp);
    if (render.graphemeLen && render.graphemeOffset && render.graphemeBuffer) {
      const extra = render.graphemeLen[idx] ?? 0;
      if (extra > 0) {
        const start = render.graphemeOffset[idx] ?? 0;
        const cps = [cp];
        for (let j = 0; j < extra; j += 1) {
          const extraCp = render.graphemeBuffer[start + j];
          if (extraCp) cps.push(extraCp);
        }
        text = String.fromCodePoint(...cps);
      }
    }
    return text;
  }

  function getSelectionText(): string {
    const lastRenderState = options.getLastRenderState();
    if (!lastRenderState) return "";
    const { rows, cols } = lastRenderState;
    const sel = options.selectionState;
    if (!sel.active || !sel.anchor || !sel.focus || !rows || !cols) return "";

    const startRow = Math.min(sel.anchor.row, sel.focus.row);
    const endRow = Math.max(sel.anchor.row, sel.focus.row);
    if (startRow >= 0 && endRow < rows) {
      return extractSelectionText(sel, rows, cols, (idx) => getCellText(lastRenderState, idx));
    }

    const wasmReady = options.getWasmReady();
    const wasm = options.getWasm();
    const handle = options.getWasmHandle();
    const ex = options.getWasmExports();
    if (!wasmReady || !wasm || !handle || !ex?.zemterm_scrollbar_offset) {
      return extractSelectionText(sel, rows, cols, (idx) => getCellText(lastRenderState, idx));
    }

    const savedOffset = ex.zemterm_scrollbar_offset(handle) ?? 0;
    const totalLines = ex.zemterm_scrollbar_total?.(handle) ?? rows;
    const absStart = Math.max(0, savedOffset + startRow);
    const absEnd = Math.min(Math.max(0, totalLines - 1), savedOffset + endRow);
    if (absStart > absEnd) return "";

    const lines: string[] = [];
    let nextAbsRow = absStart;
    let safety = 0;

    try {
      while (nextAbsRow <= absEnd && safety < 10000) {
        safety += 1;
        const currentOffset = ex.zemterm_scrollbar_offset(handle) ?? 0;
        if (currentOffset !== nextAbsRow) {
          wasm.scrollViewport(handle, nextAbsRow - currentOffset);
          wasm.renderUpdate(handle);
        }
        const actualOffset = ex.zemterm_scrollbar_offset(handle) ?? nextAbsRow;
        const rs = wasm.getRenderState(handle);
        if (!rs || !rs.rows || !rs.cols) break;

        const firstR = Math.max(0, nextAbsRow - actualOffset);
        const lastR = Math.min(rs.rows - 1, absEnd - actualOffset);
        if (firstR > lastR) break;

        for (let r = firstR; r <= lastR; r += 1) {
          const absRow = actualOffset + r;
          const viewportRow = absRow - savedOffset;
          const range = selectionRangeForRow(sel, viewportRow, rs.cols);
          if (!range) continue;
          let line = "";
          for (let col = range.start; col < range.end; col += 1) {
            line += getCellText(rs, r * rs.cols + col);
          }
          lines.push(line.replace(/[ \t]+$/g, ""));
        }

        nextAbsRow = actualOffset + lastR + 1;
      }
    } finally {
      const currentOffset = ex.zemterm_scrollbar_offset(handle) ?? 0;
      if (currentOffset !== savedOffset) {
        wasm.scrollViewport(handle, savedOffset - currentOffset);
        wasm.renderUpdate(handle);
      }
    }

    return lines.join("\n");
  }

  function getRenderState(): RenderState | null {
    const wasmReady = options.getWasmReady();
    const wasm = options.getWasm();
    const wasmHandle = options.getWasmHandle();
    if (!wasmReady || !wasm || !wasmHandle) return null;
    return wasm.getRenderState(wasmHandle);
  }

  function resolveCursorPosition(cursor: CursorInfo | null) {
    if (!cursor) return lastResolvedCursor;
    if (cursor.visible === 0 && lastResolvedCursor) {
      return lastResolvedCursor;
    }
    let col = Number(cursor.col);
    let row = Number(cursor.row);
    if (!Number.isFinite(col)) col = 0;
    if (!Number.isFinite(row)) row = 0;
    const render = options.getLastRenderState();
    const cols = render?.cols ?? 0;
    const rows = render?.rows ?? 0;
    const inBounds = (valueCol: number, valueRow: number): boolean => {
      if (!Number.isFinite(valueCol) || !Number.isFinite(valueRow)) return false;
      if (cols <= 0 || rows <= 0) return true;
      return valueCol >= 0 && valueRow >= 0 && valueCol < cols && valueRow < rows;
    };
    const wasmExports = options.getWasmExports();
    const wasmHandle = options.getWasmHandle();
    const getActiveCursor = (): { col: number; row: number } | null => {
      if (
        !wasmExports?.zemterm_active_cursor_x ||
        !wasmExports?.zemterm_active_cursor_y ||
        !wasmHandle
      ) {
        return null;
      }
      const activeCol = wasmExports.zemterm_active_cursor_x(wasmHandle);
      const activeRow = wasmExports.zemterm_active_cursor_y(wasmHandle);
      if (!inBounds(activeCol, activeRow)) return null;
      return { col: activeCol, row: activeRow };
    };
    if (cursor.visible === 0 && !lastResolvedCursor) {
      const active = getActiveCursor();
      if (active) {
        lastResolvedCursor = {
          col: active.col,
          row: active.row,
          wideTail: cursor.wideTail === 1,
        };
        return lastResolvedCursor;
      }
    }
    const activeFallback = !inBounds(col, row) ? getActiveCursor() : null;
    if (activeFallback) {
      col = activeFallback.col;
      row = activeFallback.row;
    }
    if (cols > 0 && rows > 0) {
      col = Math.max(0, Math.min(cols - 1, Math.floor(col)));
      row = Math.max(0, Math.min(rows - 1, Math.floor(row)));
    } else {
      col = Math.max(0, Math.floor(col));
      row = Math.max(0, Math.floor(row));
    }
    lastResolvedCursor = { col, row, wideTail: cursor.wideTail === 1 };
    return lastResolvedCursor;
  }

  function resolveCursorStyle(
    cursor: CursorInfo | null,
    opts: { focused: boolean; preedit: boolean; blinkVisible: boolean },
  ): number | null {
    if (!cursor) return null;
    const visible = cursor.visible !== 0;
    if (!visible || opts.preedit) return null;
    if (!opts.focused) return 3;
    if (cursor.blinking && !opts.blinkVisible) return null;
    return cursor.style ?? 0;
  }

  function reportTermSize(cols: number, rows: number): void {
    if (cols === lastReportedTermCols && rows === lastReportedTermRows) return;
    lastReportedTermCols = cols;
    lastReportedTermRows = rows;
    if (options.termSizeEl) options.termSizeEl.textContent = `${cols}x${rows}`;
    options.callbacks?.onTermSize?.(cols, rows);
  }

  function reportCursor(cursorPos: { col: number; row: number } | null): void {
    if (!cursorPos) return;
    const { col, row } = cursorPos;
    if (options.cursorPosEl && (col !== lastReportedCursorCol || row !== lastReportedCursorRow)) {
      options.cursorPosEl.textContent = `${col},${row}`;
    }
    if (col !== lastReportedCursorCol || row !== lastReportedCursorRow) {
      options.callbacks?.onCursor?.(col, row);
      lastReportedCursorCol = col;
      lastReportedCursorRow = row;
    }
    options.setCursorForCpr({ row: row + 1, col: col + 1 });
  }

  function reportDebugText(text: string): void {
    if (text === lastReportedDebugText) return;
    lastReportedDebugText = text;
    if (options.dbgEl) options.dbgEl.textContent = text;
    options.callbacks?.onDebug?.(text);
  }

  return {
    selectionForRow,
    getSelectionText,
    getRenderState,
    resolveCursorPosition,
    resolveCursorStyle,
    reportTermSize,
    reportCursor,
    reportDebugText,
  };
}
