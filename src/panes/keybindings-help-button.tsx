import { HugeiconsIcon } from '@hugeicons/react'
import { CircleQuestionMarkIcon } from '@hugeicons/core-free-icons'
import { openPaneKeybindings } from '@zem-sh/pane'
import { Button } from '@zem-sh/ui'

/**
 * Opens the host's keybinding reference scoped to this pane's own bindings.
 * The dialog itself belongs to the app, so every pane gets the same one.
 */
export function KeybindingsHelpButton({ paneId }: { paneId: number }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-5 w-5 px-0 shrink-0"
      onClick={() => openPaneKeybindings(paneId)}
      title="Keybindings help"
      aria-label="Keybindings help"
    >
      <HugeiconsIcon icon={CircleQuestionMarkIcon} className="size-3.5" />
    </Button>
  )
}
