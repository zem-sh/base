import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, MinusIcon, PlusIcon } from '@hugeicons/core-free-icons'
import { FileIcon } from '../../../file-icons'
import type { ChangedFile } from '../types'
import { Button } from '@zem-sh/pane'

interface FileItemProps {
  file: ChangedFile
  depth: number
  multiSelected: boolean
  onSelect: (path: string) => void
  onStage: (path: string) => void
  onUnstage: (path: string) => void
  onDiscard: (path: string) => void
  onShowDiff: (path: string, staged: boolean) => void
}

// Filename colors based on file state
const nameColors: Record<string, string | undefined> = {
  modified: 'hsl(198, 78%, 63%)',
  added: 'hsl(168, 49%, 57%)',
  staged: 'hsl(168, 49%, 57%)',
  untracked: 'hsl(4, 79%, 67%)',
  deleted: 'hsl(4, 79%, 67%)',
  renamed: 'hsl(4, 79%, 67%)',
  conflict: 'hsl(4, 79%, 67%)',
  ignored: undefined, // inherits muted styling
}

// Status indicator: letter + color (displayed on the right side before actions)
const statusIndicators: Record<string, { label: string; color: string }> = {
  modified: { label: 'M', color: 'hsl(198, 78%, 63%)' },
  added: { label: 'A', color: 'hsl(168, 49%, 57%)' },
  staged: { label: 'A', color: 'hsl(168, 49%, 57%)' },
  deleted: { label: 'D', color: 'hsl(4, 79%, 67%)' },
  renamed: { label: 'R', color: 'hsl(4, 79%, 67%)' },
  untracked: { label: 'U', color: 'hsl(4, 79%, 67%)' },
  conflict: { label: 'C', color: 'hsl(4, 79%, 67%)' },
}

export function FileItem({
  file,
  depth,
  multiSelected,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
  onShowDiff,
}: FileItemProps) {
  const handleClick = () => {
    onSelect(file.path)
    onShowDiff(file.path, file.staged)
  }

  const isStaged = file.staged
  const effectiveStatus = isStaged && file.status === 'modified' ? 'staged' : file.status
  const nameColor = nameColors[effectiveStatus]
  const indicator = statusIndicators[effectiveStatus]
  const fileName = file.path.split('/').pop() || file.path

  return (
    <div
      data-path={file.path}
      style={{ paddingLeft: `${depth * 12 + 14}px` }}
      className={`group flex items-center gap-1.5 pr-3 py-1 cursor-pointer transition-colors hover:bg-accent/30 ${multiSelected ? 'bg-accent/30' : ''
        }`}
      onClick={handleClick}
    >
      <FileIcon name={file.path} />

      <span
        className="text-xs truncate flex-1"
        title={file.path}
        style={{ color: nameColor }}
      >
        {fileName}
      </span>

      {(file.additions !== undefined || file.deletions !== undefined) && (
        <span className="text-[10px] text-muted-foreground flex-shrink-0">
          {file.additions !== undefined && file.additions > 0 && (
            <span className="text-green-500">+{file.additions}</span>
          )}
          {file.deletions !== undefined && file.deletions > 0 && (
            <span className="text-red-500">-{file.deletions}</span>
          )}
        </span>
      )}

      <div className="flex items-center gap-2 shrink-0">
        {/* Action buttons: visible on hover */}
        <span
          className="inline-flex items-center gap-2 transition-opacity opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto"
        >
          {isStaged ? (
            <Button
              onClick={(e) => { e.stopPropagation(); onUnstage(file.path) }}
              variant={"outline"}
              size={"icon-xs"}
              title="Unstage"
            >
              <HugeiconsIcon icon={MinusIcon} className="size-3.5" />
            </Button>
          ) : (
            <Button
              onClick={(e) => { e.stopPropagation(); onStage(file.path) }}
              variant={"outline"}
              size={"icon-xs"}
              title="Stage"
            >
              <HugeiconsIcon icon={PlusIcon} className="size-3.5" />
            </Button>
          )}
          {(
            <Button
              onClick={(e) => { e.stopPropagation(); onDiscard(file.path) }}
              variant={"outline"}
              size={"icon-xs"}
              title={file.status === 'untracked' ? 'Delete file' : 'Discard changes'}
            >
              <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
            </Button>
          )}
        </span>
        {/* Status indicator: always visible, last element */}
        <span
          className="font-mono text-[11px] font-semibold w-4 text-center"
          style={{ color: indicator?.color, visibility: indicator ? 'visible' : 'hidden' }}
        >
          {indicator?.label ?? 'M'}
        </span>
      </div>
    </div>
  )
}
