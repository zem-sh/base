import { useEffect, useRef, useMemo, useState, useCallback } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, ChevronLeftIcon, CircleDotIcon, CopyIcon, Download01Icon, FileCodeIcon, FileTextIcon, HardDriveIcon, Maximize01Icon, MinimizeIcon, MusicNote01Icon, PanelRightIcon, SaveIcon } from '@hugeicons/core-free-icons'
import {
  Button,
  PaneHeader,
  PaneHeaderTitle,
  PanePreview,
  PanePreviewBody,
  PaneFooter,
  PaneFooterPill,
  Icon,
} from '@zem-sh/pane'
import { useCodeEditor } from './editor'
import { copyText } from './save'
import { inlineUrl, type NormalizedViewerPayload } from './types'

interface FilePreviewProps {
  payload: NormalizedViewerPayload
  content: string
  expanded: boolean
  mode: 'dark' | 'light'
  viewerOnly?: boolean
  onCopy: (ok: boolean) => void
  onDownload: () => void
  onClose: () => void
  onToggleExpand: () => void
  onOpenInNewPane?: () => void
  onOpenInNotes?: () => void
  onBack?: () => void
  onContentChange?: (content: string) => void
  onSave?: () => void
}

export function FilePreview({ payload, content, expanded, mode, viewerOnly, onCopy, onDownload, onClose, onToggleExpand, onOpenInNewPane, onOpenInNotes, onBack, onContentChange, onSave }: FilePreviewProps) {
  const editorHostRef = useRef<HTMLDivElement>(null)
  const [editedContent, setEditedContent] = useState(content)
  const isDirty = editedContent !== content

  // Sync when opening a new file
  useEffect(() => { setEditedContent(content) }, [content])

  const handleContentChange = useCallback((value: string) => {
    setEditedContent(value)
    onContentChange?.(value)
  }, [onContentChange])

  useCodeEditor(
    payload.kind === 'code' ? editorHostRef : { current: null },
    editedContent,
    payload.language,
    true, // always editable
    handleContentChange,
    onSave,
    onClose,
    mode,
  )

  // Escape closes non-code previews. Code previews handle Escape inside
  // the editor (respects vim mode — insert→normal before closing).
  useEffect(() => {
    if (viewerOnly) return
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (editorHostRef.current?.contains(document.activeElement)) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose, viewerOnly])

  const byteLength = useMemo(() => new TextEncoder().encode(editedContent).length, [editedContent])

  const renderBody = () => {
    if (payload.kind === 'image') {
      return (
        <div className="flex items-center justify-center w-full min-h-full p-6 bg-[repeating-conic-gradient(var(--muted)_0%_25%,transparent_0%_50%)] bg-[length:18px_18px]">
          <img className="max-w-full max-h-full object-contain rounded-lg shadow-2xl" src={inlineUrl(payload) ?? undefined} alt={payload.filename} />
        </div>
      )
    }
    if (payload.kind === 'audio') {
      return (
        <div className="flex items-center justify-center min-h-full p-8">
          <div className="space-y-3 text-center">
            <Icon icon={MusicNote01Icon} size="3xl" className="mx-auto text-primary/70" />
            <audio className="w-[min(34rem,100%)]" controls src={inlineUrl(payload) ?? undefined} />
          </div>
        </div>
      )
    }
    if (payload.kind === 'code') {
      return <div ref={editorHostRef} className="w-full h-full" />
    }
    return (
      <div className="w-full h-full overflow-auto">
        <pre className="m-0 px-4 py-4 pb-12 whitespace-pre-wrap overflow-x-auto font-mono text-[0.8rem] leading-relaxed">{content}</pre>
      </div>
    )
  }

  const isFullscreen = expanded || viewerOnly

  return (
    <PanePreview
      fullscreen={viewerOnly}
      expanded={expanded}
      style={!viewerOnly && !expanded ? { height: '40%', minHeight: 120 } : undefined}
    >
      {/* ── Toolbar ─────────────────────────────────────────────────── */}
      <PaneHeader className={isFullscreen ? 'border-b border-border bg-card' : undefined}>
        {onBack && (
          <Button onClick={onBack} variant="outline" size="icon-sm" title="Back to explorer">
            <HugeiconsIcon icon={ChevronLeftIcon} className="size-4" />
          </Button>
        )}
        <PaneHeaderTitle>
          <div className="flex items-center min-w-0 truncate">
            <Icon
              icon={FileCodeIcon}
              size="md"
              className="inline-block mr-1.5 text-primary shrink-0 align-text-bottom"
            />
            <span className="truncate">{payload.title}</span>
            {isDirty && <span className="ml-1.5 text-amber-400">●</span>}
          </div>
        </PaneHeaderTitle>
        {onSave && isDirty && (
          <Button onClick={onSave} variant="outline" size="icon-sm" title="Save (⌘S)">
            <HugeiconsIcon icon={SaveIcon} className="size-4" />
          </Button>
        )}
        <Button onClick={() => { copyText(editedContent).then(() => onCopy(true), () => onCopy(false)) }} variant="outline" size="icon-sm" title="Copy content">
          <HugeiconsIcon icon={CopyIcon} className="size-4" />
        </Button>
        <Button onClick={onDownload} variant="outline" size="icon-sm" title="Download">
          <HugeiconsIcon icon={Download01Icon} className="size-4" />
        </Button>
        {onOpenInNotes && (
          <Button onClick={onOpenInNotes} variant="outline" size="icon-sm" title="Open in Notes">
            <HugeiconsIcon icon={FileTextIcon} className="size-4" />
          </Button>
        )}
        {!viewerOnly && onOpenInNewPane && (
          <Button onClick={onOpenInNewPane} variant="outline" size="icon-sm" title="Open in new pane">
            <HugeiconsIcon icon={PanelRightIcon} className="size-4" />
          </Button>
        )}
        {!viewerOnly && (
          <Button onClick={onToggleExpand} variant="outline" size="icon-sm" title={expanded ? 'Collapse' : 'Expand'}>
            <HugeiconsIcon icon={expanded ? MinimizeIcon : Maximize01Icon} className="size-4" />
          </Button>
        )}
        {!viewerOnly && (
          <Button onClick={onClose} variant="outline" size="icon-sm" title="Close">
            <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
          </Button>
        )}
      </PaneHeader>

      {/* ── Body ────────────────────────────────────────────────────── */}
      <PanePreviewBody>
        {renderBody()}
      </PanePreviewBody>

      {/* ── Status bar ──────────────────────────────────────────────── */}
      <PaneFooter>
        <PaneFooterPill>
          <Icon icon={FileCodeIcon} size="md" className="inline-block mr-1 align-text-bottom" />{payload.kind}
        </PaneFooterPill>
        {payload.language && payload.kind === 'code' && (
          <PaneFooterPill>
            <Icon icon={CircleDotIcon} size="md" className="inline-block mr-1 text-primary align-text-bottom" />{payload.language}
          </PaneFooterPill>
        )}
        <PaneFooterPill>
          <Icon icon={HardDriveIcon} size="md" className="inline-block mr-1 align-text-bottom" />{byteLength.toLocaleString()} bytes
        </PaneFooterPill>
        {payload.path && (
          <PaneFooterPill className="truncate" title={payload.path}>
            {payload.path}
          </PaneFooterPill>
        )}
      </PaneFooter>
    </PanePreview>
  )
}
