import { useMemo } from 'react'

import { AlertCircleIcon, DatabaseIcon, HardDriveIcon, Loading01Icon } from '@hugeicons/core-free-icons'
import type { StorageKind } from '../types'
import { PaneFooter, PaneFooterPill, Icon } from '@zem-sh/ui'
import { KeybindingsHelpButton } from '../../keybindings-help-button'

interface StatusBarProps {
  paneId: number
  storage: StorageKind
  error: string | null
  saving: boolean
  noteCount: number
  content: string
  backlinks: number
}

function countWords(content: string): number {
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
  return body ? body.split(/\s+/).length : 0
}

function documentMetrics(content: string, backlinks: number) {
  const words = countWords(content)
  return {
    words,
    characters: content.length,
    backlinks,
    minutes: Math.max(1, Math.round(words / 200)),
  }
}

export function StatusBar({ paneId, storage, error, saving, noteCount, content, backlinks }: StatusBarProps) {
  const metrics = useMemo(() => documentMetrics(content, backlinks), [content, backlinks])

  return (
    <PaneFooter className="justify-between overflow-x-auto notes-status-bar">
      <div className='flex items-center gap-2'>
        <PaneFooterPill className="gap-2">
          <span className="shrink-0" title="Total words">
            <span className="text-yellow-400">{metrics.words}</span> words
          </span>
          <span className="shrink-0" title="Total characters">
            <span className="text-blue-400">{metrics.characters}</span> characters
          </span>
          <span className="shrink-0" title="Estimated reading time">
            <span className="text-red-400">{metrics.minutes}</span> min read
          </span>
        </PaneFooterPill>

        <PaneFooterPill className="gap-2">
          <span className="shrink-0" title="Incoming backlinks">
            <span className="text-green-400">{metrics.backlinks}</span> backlink{metrics.backlinks === 1 ? '' : 's'}
          </span>
        </PaneFooterPill>
      </div>

      <div className='flex items-center gap-2 shrink-0 min-w-0'>
        {error ? (
          <span className="shrink-0 text-red-400 flex items-center gap-1" title={error}>
            <Icon icon={AlertCircleIcon} size="md" />
            <span className="notes-status-message max-w-[12rem]">{error}</span>
          </span>
        ) : saving ? (
          <span className="shrink-0 flex items-center gap-1.5">
            <Icon icon={Loading01Icon} size="md" className="animate-spin" />
          </span>
        ) : <></>}

        <PaneFooterPill className="gap-2">
          {storage === 'database' ? <Icon icon={DatabaseIcon} size="md" /> : <Icon
                                                                                                   icon={HardDriveIcon}
                                                                                                   size="md"
                                                                                                 />}
          <span className="text-foreground/50">·</span>
          <span><span className="text-primary">{noteCount}</span> note{noteCount === 1 ? '' : 's'}</span>
        </PaneFooterPill>

        <KeybindingsHelpButton paneId={paneId} />
      </div>
    </PaneFooter>
  )
}
