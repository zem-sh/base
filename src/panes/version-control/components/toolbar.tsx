import { HugeiconsIcon } from '@hugeicons/react'
import { ArchiveIcon, ArrowDownFromLineIcon, ArrowUpToLineIcon, CheckIcon, Download01Icon, GitBranchIcon, MinusIcon, MoreHorizontalIcon, PlusIcon, RefreshIcon, TrashIcon } from '@hugeicons/core-free-icons'
import { cn } from '../utils'
import type { BranchInfo, StashInfo } from '../types'
import type { RemoteAction } from '../store'
import { buttonVariants, PaneHeader, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, MenuItem, DropdownMenuLabel, DropdownMenuGroup, DropdownMenuSeparator } from '@zem-sh/ui'

interface ToolbarProps {
  branch: string
  loading: boolean
  remoteAction?: RemoteAction
  ahead?: number
  behind?: number
  branches: BranchInfo[]
  stashes: StashInfo[]
  onRefresh: () => void
  onPush: () => void
  onPull: () => void
  onFetch: () => void
  onStash: () => void
  onCheckoutBranch: (name: string) => void
  onStageAll: () => void
  onUnstageAll: () => void
  onPopStash: (index: number) => void
  onDropStash: (index: number) => void
}

export function Toolbar({
  branch,
  loading,
  remoteAction = null,
  ahead,
  behind,
  branches,
  stashes,
  onRefresh,
  onPush,
  onPull,
  onFetch,
  onStash,
  onCheckoutBranch,
  onStageAll,
  onUnstageAll,
  onPopStash,
  onDropStash,
}: ToolbarProps) {
  return (
    <PaneHeader className="flex-wrap justify-end">
      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(buttonVariants({ variant: 'outline', size: 'default' }), 'min-w-0 max-w-48 justify-start rounded-lg')}
          title="Switch branch"
        >
          <HugeiconsIcon icon={GitBranchIcon} className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate text-xs flex-1 min-w-0 text-left">{branch || 'detached'}</span>
          {(ahead !== undefined || behind !== undefined) && (
            <span className="flex-shrink-0 text-[10px]">
              {ahead !== undefined && ahead > 0 && <span className="text-green-500">↑{ahead}</span>}
              {behind !== undefined && behind > 0 && <span className="text-red-500">↓{behind}</span>}
            </span>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Branches</DropdownMenuLabel>
            {(Array.isArray(branches) ? branches : []).length === 0 ? (
              <DropdownMenuItem disabled>No branches</DropdownMenuItem>
            ) : (
              (Array.isArray(branches) ? branches : []).map((b) => (
                <MenuItem
                  key={b.name}
                  onClick={() => onCheckoutBranch(b.name)}
                  label={b.name}
                  shortcut={b.current ? <HugeiconsIcon icon={CheckIcon} /> : undefined}
                />
              ))
            )}
          </DropdownMenuGroup>
          {stashes.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Stashes</DropdownMenuLabel>
                {stashes.map((s) => (
                  <div key={s.index} className="flex items-center gap-0.5 pr-1">
                    <DropdownMenuItem
                      className="flex-1 min-w-0"
                      onClick={() => onPopStash(s.index)}
                      title={`Pop stash@{${s.index}}`}
                    >
                      <span className="truncate">stash@{s.index}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => onDropStash(s.index)}
                      title={`Drop stash@{${s.index}}`}
                      className="px-1.5"
                    >
                      <HugeiconsIcon icon={TrashIcon} className="w-3 h-3" />
                    </DropdownMenuItem>
                  </div>
                ))}
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="flex-1" />

      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(buttonVariants({ variant: 'outline', size: 'icon-sm' }))}
          title="More actions"
        >
          <HugeiconsIcon icon={MoreHorizontalIcon} className="w-4 h-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuItem onClick={onFetch} disabled={remoteAction !== null}>
            <HugeiconsIcon icon={Download01Icon} className="w-3.5 h-3.5" />
            Fetch
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onPull} disabled={remoteAction !== null}>
            <HugeiconsIcon icon={ArrowDownFromLineIcon} className="w-3.5 h-3.5" />
            Pull
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onPush} disabled={remoteAction !== null}>
            <HugeiconsIcon icon={ArrowUpToLineIcon} className="w-3.5 h-3.5" />
            Push
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onStash}>
            <HugeiconsIcon icon={ArchiveIcon} className="w-3.5 h-3.5" />
            Stash Changes
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onRefresh} disabled={loading}>
            <HugeiconsIcon icon={RefreshIcon} className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
            Refresh
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onStageAll}>
            <HugeiconsIcon icon={PlusIcon} className="w-3.5 h-3.5" />
            Stage All Changes
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onUnstageAll}>
            <HugeiconsIcon icon={MinusIcon} className="w-3.5 h-3.5" />
            Unstage All
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </PaneHeader>
  )
}
