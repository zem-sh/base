import { PaneFooter, PaneFooterPill } from '@zem-sh/ui'
import { KeybindingsHelpButton } from '../../keybindings-help-button'

interface StatusBarProps {
  paneId: number
  showHidden: boolean
  notif: string | null
  selectedCount: number
  fileCount: number
  folderCount: number
}

export function StatusBar({
  paneId,
  showHidden,
  notif,
  selectedCount,
  fileCount,
  folderCount,
}: StatusBarProps) {
  return (
    <PaneFooter>
      {showHidden && <PaneFooterPill>Show hidden</PaneFooterPill>}
      <PaneFooterPill className="gap-2">
        {fileCount > 0 && (
          <span className="shrink-0">
            <span className="text-green-400">{fileCount}</span> files
          </span>
        )}
        {folderCount > 0 && (
          <span className="shrink-0">
            <span className="text-blue-400">{folderCount}</span> folders
          </span>
        )}
      </PaneFooterPill>
      {notif && <PaneFooterPill>{notif}</PaneFooterPill>}
      {selectedCount > 0 && (
        <PaneFooterPill>
          <span className="font-semibold text-primary">{selectedCount}</span> selected
        </PaneFooterPill>
      )}
      <div className="flex-1" />
      <KeybindingsHelpButton paneId={paneId} />
    </PaneFooter>
  )
}
