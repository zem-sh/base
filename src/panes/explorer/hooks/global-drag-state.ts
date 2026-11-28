export interface DragState {
  paths: string[]
  sourcePaneId: number
  sourceConnectionType: string
}

declare global {
  interface Window {
    __explorerDragState: DragState | null
  }
}

if (typeof window !== 'undefined') {
  window.__explorerDragState = null
}

export function getGlobalDragState(): DragState | null {
  return window.__explorerDragState
}

export function setGlobalDragState(state: DragState | null) {
  window.__explorerDragState = state
}
