import { Copy, FileCode2, Maximize, Minus, Plus, X } from 'lucide-react'
import { useState, useCallback, useEffect } from 'react'
import { Button, PaneHeader, PaneHeaderTitle, PanePreview, PanePreviewBody } from '@zem-sh/pane'
import type { DiffInfo, ChangedFile, FileContentsResult } from '../types'
import { ConflictResolver } from './diff/conflict-resolver'
import { CodemirrorDiff, type DiffViewSettings } from './diff/codemirror-diff'
import { DiffPage } from './diff/diff-page'

const INLINE_DIFF_SETTINGS: DiffViewSettings = {
  layout: 'stacked',
  showLineNumbers: true,
  wordWrap: false,
  showBackground: true,
  indicatorStyle: 'bars',
}

interface DiffViewProps {
  diff: DiffInfo | null
  file?: ChangedFile | null
  mode: 'dark' | 'light'
  onClose: () => void
  onStage?: (path: string) => void
  onUnstage?: (path: string) => void
  onDiscard?: (path: string) => void
  /** Fetches full file contents used to hydrate collapsed unchanged context. */
  getFileContents?: (filePath: string, staged: boolean) => Promise<FileContentsResult>
  /** Persists resolved conflict content back to disk (write + stage). */
  onResolveConflict?: (filePath: string, content: string) => void | Promise<void>
}

export function DiffView({
  diff,
  file,
  mode,
  onClose,
  onStage,
  onUnstage,
  onDiscard,
  getFileContents,
  onResolveConflict,
}: DiffViewProps) {
  const [isExpanded, setIsExpanded] = useState(false)
  const [contents, setContents] = useState<FileContentsResult | null>(null)

  const handleCopyDiff = useCallback(async () => {
    if (diff?.rawPatch) {
      await navigator.clipboard.writeText(diff.rawPatch)
    }
  }, [diff?.rawPatch])

  // Fetch full old/new contents for the CodeMirror diff view.
  useEffect(() => {
    let cancelled = false
    setContents(null)
    if (!diff || diff.isConflict || !getFileContents) return
    getFileContents(diff.filePath, diff.staged ?? false).then((res) => {
      if (!cancelled) setContents(res)
    })
    return () => {
      cancelled = true
    }
  }, [diff, getFileContents])

  if (!diff) return null

  // Full-page immersive view
  if (isExpanded) {
    return (
      <DiffPage
        diff={diff}
        file={file}
        mode={mode}
        onClose={() => {
          setIsExpanded(false)
          onClose()
        }}
        onBack={() => setIsExpanded(false)}
        onStage={onStage}
        onUnstage={onUnstage}
        onDiscard={onDiscard}
        getFileContents={getFileContents}
        onResolveConflict={onResolveConflict}
      />
    )
  }

  const isConflict = diff.isConflict && diff.conflictContent != null

  return (
    <PanePreview>
      <PaneHeader>
        <PaneHeaderTitle>
          <div className="flex items-center min-w-0 truncate">
            <FileCode2 className="size-3.5 inline-block mr-1.5 text-primary shrink-0 align-text-bottom" />
            <span className="truncate">{diff.filePath}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isConflict ? (
              <span className="text-[10px] px-1 py-0.5 rounded bg-red-500/20 text-red-400">
                Merge conflict
              </span>
            ) : (
              <>
                {diff.additions !== undefined && diff.deletions !== undefined && (
                  <span className="text-[10px] flex items-center gap-1 font-mono">
                    <span className="text-green-500">+{diff.additions}</span>
                    <span className="text-red-500">-{diff.deletions}</span>
                  </span>
                )}
                {file && (
                  <span className={`text-[10px] px-1 py-0.5 rounded ${file.staged ? 'bg-green-500/20 text-green-400' : 'bg-blue-500/20 text-blue-400'}`}>
                    {file.staged ? 'Staged' : 'Unstaged'}
                  </span>
                )}
              </>
            )}
          </div>
        </PaneHeaderTitle>

        {!isConflict && onStage && onUnstage && onDiscard && file && (
          file.staged ? (
            <Button
              onClick={() => onUnstage(file.path)}
              variant="outline"
              size="icon-lg"
              title="Unstage"
            >
              <Minus className="size-4" />
            </Button>
          ) : (
            <Button
              onClick={() => onStage(file.path)}
              variant="outline"
              size="icon-lg"
              title="Stage"
            >
              <Plus className="size-4" />
            </Button>
          )
        )}
        {diff.rawPatch && (
          <Button
            onClick={handleCopyDiff}
            variant="outline"
            size="icon-lg"
            title="Copy diff"
          >
            <Copy className="size-4" />
          </Button>
        )}
        {!isConflict && (
          <Button
            onClick={() => setIsExpanded(true)}
            variant="outline"
            size="icon-lg"
            title="Open full page"
          >
            <Maximize className="size-4" />
          </Button>
        )}
        <Button
          onClick={onClose}
          variant="outline"
          size="icon-lg"
          title="Close"
        >
          <X className="size-4" />
        </Button>
      </PaneHeader>

      <PanePreviewBody className="overflow-auto max-h-96">
        {isConflict ? (
          <ConflictResolver
            filePath={diff.filePath}
            content={diff.conflictContent!}
            onResolve={(content) => onResolveConflict?.(diff.filePath, content)}
            onResolved={onClose}
            onClose={onClose}
          />
        ) : contents && (contents.old != null || contents.new != null) ? (
          <CodemirrorDiff
            oldContent={contents.old ?? null}
            newContent={contents.new ?? null}
            filePath={diff.filePath}
            settings={INLINE_DIFF_SETTINGS}
            mode={mode}
          />
        ) : (
          <div className="p-3 text-[10px] text-muted-foreground font-mono whitespace-pre overflow-x-auto">
            {(diff.lines || [])
              .map((line) => {
                const prefix =
                  line.type === 'added' ? '+' :
                  line.type === 'removed' ? '-' : line.type === 'header' ? '' : ' '
                return `${prefix}${line.content}`
              })
              .join('\n')}
          </div>
        )}
      </PanePreviewBody>
    </PanePreview>
  )
}
