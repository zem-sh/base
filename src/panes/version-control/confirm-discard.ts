import { confirmDialog } from '@zem-sh/pane'

/** localStorage key backing the "don't show this again" opt-out of discard confirms. */
export const DISCARD_CONFIRM_KEY = 'zem:vc:skip-discard-confirm'

/**
 * Ask before throwing away working-tree changes. Goes through the host's
 * dialog: native `window.confirm()` returns false without showing anything in
 * the desktop webview, which would make every discard silently do nothing.
 */
export function confirmDiscardChanges(message: string): Promise<boolean> {
  return confirmDialog({
    title: 'Discard changes',
    message,
    confirmLabel: 'Discard',
    danger: true,
    dontShowAgainKey: DISCARD_CONFIRM_KEY,
  })
}
