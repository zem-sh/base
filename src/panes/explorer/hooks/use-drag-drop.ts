import { useEffect, useCallback, useState, type RefObject } from 'react'
import { getGlobalDragState, subscribeGlobalDragState } from './global-drag-state'
import { MAX_UPLOAD_BYTES } from '@zem-sh/pane'

interface UseDragDropOptions {
  enabled: boolean
  currentPath: string | null
  rootRef: RefObject<HTMLDivElement | null>
  dropTargetRef: RefObject<HTMLDivElement | null>
  paneId: number
  connectionType: string
  onDrop?: (paths: string[]) => void
  onFilesDropped?: (files: File[]) => void
}

export function useDragDrop({ enabled, currentPath, rootRef, dropTargetRef, paneId, connectionType, onDrop, onFilesDropped }: UseDragDropOptions) {
  const [dragVersion, setDragVersion] = useState(0)

  useEffect(() => {
    return subscribeGlobalDragState(() => setDragVersion(v => v + 1))
  }, [])

  const handleDrop = useCallback(async (paths: string[]) => {
    if (!currentPath) return
    onDrop?.(paths)
  }, [currentPath, onDrop])

  // Internal drop handler — only intercept internal pane-to-pane drags;
  // native OS file drops must bubble to the root's native handler.
  const handleInternalDrop = useCallback(async (e: DragEvent) => {
    const state = getGlobalDragState()
    if (!state || state.sourcePaneId === paneId) return
    e.preventDefault()
    e.stopPropagation()
    await handleDrop(state.paths)
  }, [paneId, handleDrop])

  // Native OS file drop handler (dataTransfer.files)
  const handleNativeFileDrop = useCallback(async (e: DragEvent) => {
    if (!onFilesDropped || !currentPath) return
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    const oversize = files.find(f => f.size > MAX_UPLOAD_BYTES)
    if (oversize) {
      console.error(`File "${oversize.name}" exceeds the ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB upload limit`)
      return
    }
    onFilesDropped(files)
  }, [currentPath, onFilesDropped])

  const handleNativeFileDragOver = useCallback((e: DragEvent) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    }
  }, [])

  // Internal dragover handler
  const handleDragOver = useCallback((e: DragEvent) => {
    const state = getGlobalDragState()
    if (!state || state.sourcePaneId === paneId) return
    e.preventDefault()
    e.dataTransfer!.dropEffect = 'copy'
  }, [paneId])

  // Listen for internal drag and drop on the scroll container
  useEffect(() => {
    if (!enabled || !currentPath) return
    const el = dropTargetRef.current
    if (!el) return

    el.addEventListener('dragover', handleDragOver)
    el.addEventListener('drop', handleInternalDrop)
    return () => {
      el.removeEventListener('dragover', handleDragOver)
      el.removeEventListener('drop', handleInternalDrop)
    }
  }, [enabled, currentPath, dropTargetRef, handleDragOver, handleInternalDrop])

  // Listen for native OS file drops on the root container (works even when
  // internal-drag listeners are disabled, e.g. no directory open yet)
  useEffect(() => {
    if (!enabled && !onFilesDropped) return
    const el = rootRef.current
    if (!el) return
    el.addEventListener('dragover', handleNativeFileDragOver)
    el.addEventListener('drop', handleNativeFileDrop)
    return () => {
      el.removeEventListener('dragover', handleNativeFileDragOver)
      el.removeEventListener('drop', handleNativeFileDrop)
    }
  }, [enabled, rootRef, handleNativeFileDragOver, handleNativeFileDrop])
}
