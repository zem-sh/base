import { useEffect, useMemo, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { CircleQuestionMarkIcon } from '@hugeicons/core-free-icons'
import { Button, Dialog, DialogContent, DialogTitle, Kbd, KbdGroup } from '@zem-sh/ui'

// Display formatting mirrored from the host's @zem-sh/keybinding (which is not
// part of the pane bundle's shared runtime), so shortcuts render the same way
// the host help dialog shows them.
const SPEC_KEY_NAMES: Record<string, string> = {
  ' ': 'Space',
  tab: 'Tab',
  enter: 'Return',
  escape: 'Esc',
  backspace: '⌫',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  delete: 'Del',
  home: 'Home',
  end: 'End',
  pageup: 'PgUp',
  pagedown: 'PgDn',
}

function prettyKey(key: string): string {
  return SPEC_KEY_NAMES[key] ?? (key.length === 1 && /[a-z]/.test(key) ? key.toUpperCase() : key)
}

function formatChord(chord: HelpChord): string[] {
  const mac = /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')
  const parts: string[] = []
  if (chord.ctrl) parts.push(mac ? '⌃' : 'Ctrl')
  if (chord.meta) parts.push(mac ? '⌘' : 'Super')
  if (chord.alt) parts.push(mac ? '⌥' : 'Alt')
  if (chord.shift) parts.push('⇧')
  parts.push(prettyKey(chord.key))
  return parts
}

interface HelpChord {
  key: string
  ctrl?: boolean
  shift?: boolean
  alt?: boolean
  meta?: boolean
}

interface HostBinding {
  keys: HelpChord[]
  description: string
}

interface HostKeybindingEngine {
  registry?: {
    groups?: () => { label: string; bindings: { binding: HostBinding }[] }[]
  }
}

interface HelpRow {
  keys: string[]
  description: string
}

interface HelpGroup {
  label: string
  rows: HelpRow[]
}

/** Read one group's keybindings from the host engine's live registry. */
function readGroup(label: string): HelpRow[] {
  const engine = (window as unknown as { __zemKeybindingEngine?: HostKeybindingEngine }).__zemKeybindingEngine
  const groups = engine?.registry?.groups?.() ?? []
  return groups
    .filter((g) => g.label === label)
    .flatMap((g) => g.bindings.map(({ binding }) => ({
      keys: binding.keys.flatMap(formatChord),
      description: binding.description,
    })))
}

interface KeybindingsHelpButtonProps {
  /** Registry group to display, e.g. 'Version Control', 'Explorer' or 'Notes'. */
  group: string
  /** When set, the pane's keybinding can open this dialog via the
   *  `open-keybindings-help` event carrying its paneId (other panes ignore it). */
  paneId?: number
}

export function KeybindingsHelpButton({ group, paneId }: KeybindingsHelpButtonProps) {
  const [open, setOpen] = useState(false)
  // Read at open time: a pane's bindings re-register on every focus, so a
  // live subscription would only add churn while the dialog is up.
  const rows = useMemo(() => (open ? readGroup(group) : []), [open, group])

  useEffect(() => {
    if (paneId === undefined) return
    const handler = (e: Event) => {
      if ((e as CustomEvent).detail?.paneId === paneId) setOpen(true)
    }
    window.addEventListener('open-keybindings-help', handler)
    return () => window.removeEventListener('open-keybindings-help', handler)
  }, [paneId])

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-5 w-5 px-0 shrink-0"
        onClick={() => setOpen(true)}
        title="Keybindings help"
        aria-label="Keybindings help"
      >
        <HugeiconsIcon icon={CircleQuestionMarkIcon} className="size-3.5" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl h-[calc(60vh)] overflow-hidden flex flex-col p-0 gap-0 bg-background" showCloseButton>
          <DialogTitle className="sr-only">Keybindings</DialogTitle>
          <h2 className="text-sm font-semibold p-4 pb-2 shrink-0">Keyboard Shortcuts</h2>
          <div className="flex-1 overflow-auto px-4 pb-4">
            <div className="bg-card border border-border rounded-xl divide-y divide-border">
              {rows.map((row, j) => (
                <div key={j} className="flex items-center justify-between px-3 py-1">
                  <span className="text-xs text-foreground">{row.description}</span>
                  <KbdGroup>
                    {row.keys.map((key, k) => (
                      <Kbd key={k}>{key}</Kbd>
                    ))}
                  </KbdGroup>
                </div>
              ))}
            </div>
            {rows.length === 0 && (
              <p className="text-xs text-muted-foreground text-center mt-8">No keybindings registered.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
