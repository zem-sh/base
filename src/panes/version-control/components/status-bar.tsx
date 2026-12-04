import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, Loading01Icon, PlusIcon, TrashIcon } from '@hugeicons/core-free-icons'
import { cn } from '../utils'
import { Button, PaneFooter, PaneFooterPill, Icon } from '@zem-sh/ui'
import { KeybindingsHelpButton } from '../../keybindings-help'

interface StatusBarProps {
  paneId: number
  stagedCount: number
  unstagedCount: number
  untrackedCount: number
  deletedCount: number
  loading: boolean
  selectedCount: number
  busy: boolean
  onStageSelected: () => void
  onDiscardSelected: () => void
  onClearSelection: () => void
}

export function StatusBar({
  paneId,
  stagedCount,
  unstagedCount,
  untrackedCount,
  deletedCount,
  loading,
  selectedCount,
  busy,
  onStageSelected,
  onDiscardSelected,
  onClearSelection,
}: StatusBarProps) {
  const totalChanges = stagedCount + unstagedCount + untrackedCount + deletedCount

  return (
    <PaneFooter>
      <PaneFooterPill className="gap-2">
        {stagedCount > 0 && (
          <span className={cn('shrink-0')}>
            <span className="text-green-400">{stagedCount}</span> staged
          </span>
        )}
        {unstagedCount > 0 && (
          <span className={cn('shrink-0')}>
            <span className="text-yellow-400">{unstagedCount}</span> modified
          </span>
        )}
        {deletedCount > 0 && (
          <span className={cn('shrink-0')}>
            <span className="text-red-400">{deletedCount}</span> deleted
          </span>
        )}
        {untrackedCount > 0 && (
          <span className={cn('shrink-0')}>
            <span className="text-blue-400">{untrackedCount}</span> untracked
          </span>
        )}
      </PaneFooterPill>
      {!loading && totalChanges > 0 && (
        <PaneFooterPill>
          {totalChanges} file{totalChanges !== 1 ? 's' : ''}
        </PaneFooterPill>
      )}
      <div className="flex-1" />
      {selectedCount > 0 && (
        <PaneFooterPill className="gap-1.5 py-0.5 pl-2 pr-1">
          <span className="whitespace-nowrap">
            <span className="font-semibold text-primary">{selectedCount}</span> selected
          </span>
          <Button
            variant="outline"
            size="sm"
            className="h-5 px-1.5"
            onClick={onStageSelected}
            disabled={busy}
            title="Stage all selected items"
          >
            <HugeiconsIcon icon={PlusIcon} className="size-3" /> Stage
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-5 px-1.5 text-destructive"
            onClick={onDiscardSelected}
            disabled={busy}
            title="Discard all selected items"
          >
            <HugeiconsIcon icon={TrashIcon} className="size-3" /> Discard
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-5 w-5 px-0"
            onClick={onClearSelection}
            disabled={busy}
            title="Clear selection"
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
          </Button>
        </PaneFooterPill>
      )}
      {loading && (
        <Icon icon={Loading01Icon} className="shrink-0 animate-spin text-muted-foreground" />
      )}
      <KeybindingsHelpButton group="Version Control" paneId={paneId} />
    </PaneFooter>
  )
}
