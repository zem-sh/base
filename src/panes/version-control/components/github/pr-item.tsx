import { useState } from 'react'
import { Button, Icon } from '@zem-sh/pane'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, CheckIcon, CircleIcon, ExternalLinkIcon, GitMergeIcon, GitPullRequestIcon } from '@hugeicons/core-free-icons'
import { cn } from '../../utils'
import type { GithubPullRequest } from '../../types'

interface PrItemProps {
  pr: GithubPullRequest
  busy: boolean
  onCheckout: (number: number) => void
  onMerge: (number: number) => void
  onClose: (number: number) => void
}

function StateBadge({ state, draft }: { state: string; draft: boolean }) {
  const isMerged = state === 'merged'
  const isClosed = state === 'closed'
  return (
    <span
      className={cn(
        'flex items-center gap-0.5 rounded px-1 py-px text-[9px] font-medium uppercase tracking-wide border',
        isMerged && 'border-purple-400/30 text-purple-400',
        isClosed && 'border-red-400/30 text-red-400',
        !isMerged && !isClosed && draft && 'border-muted-foreground/30 text-muted-foreground',
        !isMerged && !isClosed && !draft && 'border-green-400/30 text-green-400'
      )}
    >
      {isMerged ? (
        <Icon icon={GitMergeIcon} size="xs" />
      ) : isClosed ? (
        <Icon icon={CheckIcon} size="xs" />
      ) : (
        <Icon icon={CircleIcon} size="xs" className="fill-current" />
      )}
      {isMerged ? 'Merged' : isClosed ? 'Closed' : draft ? 'Draft' : 'Open'}
    </span>
  )
}

export function PrItem({ pr, busy, onCheckout, onMerge, onClose }: PrItemProps) {
  const [hovered, setHovered] = useState(false)

  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 cursor-pointer transition-colors hover:bg-accent/30"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <Icon icon={GitPullRequestIcon} size="md" className="text-muted-foreground flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs text-foreground truncate">{pr.title}</span>
          <StateBadge state={pr.state} draft={pr.draft} />
        </div>
        <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <span className="text-muted-foreground/70">#{pr.number}</span>
          {pr.author && <span>by {pr.author}</span>}
          <Icon icon={ArrowRight01Icon} size="xs" />
          <span className="truncate">{pr.head} → {pr.base}</span>
        </div>
      </div>

      {pr.additions !== undefined && (
        <span className="flex-shrink-0 text-[10px]">
          {pr.additions > 0 && <span className="text-green-500">+{pr.additions}</span>}
          {pr.deletions !== undefined && pr.deletions > 0 && (
            <span className="text-red-500"> -{pr.deletions}</span>
          )}
        </span>
      )}

      {hovered && (
        <div className="flex items-center gap-1 flex-shrink-0">
          {pr.state === 'open' && (
            <>
              <Button variant="ghost" size="xs"
                onClick={(e) => { e.stopPropagation(); onCheckout(pr.number) }}
                disabled={busy}
                className="text-muted-foreground"
                title={`Checkout PR #${pr.number} locally`}
              >
                Checkout
              </Button>
              <Button variant="ghost" size="xs"
                onClick={(e) => { e.stopPropagation(); onMerge(pr.number) }}
                disabled={busy}
                className="text-purple-400"
                title={`Merge PR #${pr.number}`}
              >
                Merge
              </Button>
              <Button variant="ghost" size="xs"
                onClick={(e) => { e.stopPropagation(); onClose(pr.number) }}
                disabled={busy}
                className="text-red-400"
                title={`Close PR #${pr.number}`}
              >
                Close
              </Button>
            </>
          )}
          <a
            href={pr.html_url}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="p-0.5 rounded text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            title="Open on GitHub"
          >
            <HugeiconsIcon icon={ExternalLinkIcon} className="w-3 h-3" />
          </a>
        </div>
      )}
    </div>
  )
}
