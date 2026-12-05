import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp01Icon, ChevronRightIcon, Home01Icon, RefreshIcon, UnplugIcon } from '@hugeicons/core-free-icons'
import { cn } from '../utils'
import type { RemoteConnectionType } from '../types'
import { Button, PaneHeader } from '@zem-sh/ui'

interface ToolbarProps {
  currentPath: string | null
  loading: boolean
  historyIndex: number
  historyLength: number
  canGoUp: boolean
  remoteType?: RemoteConnectionType
  remoteLabel?: string
  onBack: () => void
  onForward: () => void
  onUp: () => void
  onHome: () => void
  onRefresh: () => void
  onDisconnect?: () => void
}

export function Toolbar({
  currentPath,
  loading,
  historyIndex,
  historyLength,
  canGoUp,
  remoteType = 'local',
  remoteLabel,
  onBack,
  onForward,
  onUp,
  onHome,
  onRefresh,
  onDisconnect,
}: ToolbarProps) {
  const isRemote = remoteType !== 'local'

  return (
    <PaneHeader>
      <Button
        onClick={onBack}
        disabled={historyIndex <= 0}
        variant="outline"
        size="icon-sm"
        title="Back"
      >
        <HugeiconsIcon icon={ChevronRightIcon} className="size-4 rotate-180" />
      </Button>
      <Button
        onClick={onForward}
        disabled={historyIndex >= historyLength - 1}
        variant="outline"
        size="icon-sm"
        title="Forward"
      >
        <HugeiconsIcon icon={ChevronRightIcon} className="w-4 h-4" />
      </Button>
      <Button
        onClick={onUp}
        disabled={!canGoUp}
        variant="outline"
        size="icon-sm"
        title="Go up"
        className="@max-[480px]:hidden"
      >
        <HugeiconsIcon icon={ArrowUp01Icon} className="w-4 h-4" />
      </Button>
      <Button
        onClick={onHome}
        variant="outline"
        size="icon-sm"
        title="Home"
        className="@max-[480px]:hidden"
      >
        <HugeiconsIcon icon={Home01Icon} className="w-4 h-4" />
      </Button>


      <div className="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs p-2 rounded-lg border border-border hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:bg-input/20">
        {currentPath || 'Loading...'}
      </div>

      <Button
        onClick={onRefresh}
        variant="outline"
        size="icon-sm"
        title="Refresh"
      >
        <HugeiconsIcon icon={RefreshIcon} className={cn("w-4 h-4", loading && "animate-spin")} />
      </Button>

      {onDisconnect && (
        <Button
          onClick={onDisconnect}
          variant="outline"
          size={isRemote ? "lg" : "icon-sm"}
          className={cn(
            isRemote && "text-green-400")}
          title="Disconnect"
        >
          <HugeiconsIcon icon={UnplugIcon} className="size-4" strokeWidth={2.5} />
          {isRemote && (
            <span>{remoteLabel || remoteType.toUpperCase()}</span>
          )}
        </Button>
      )}
    </PaneHeader>
  )
}
