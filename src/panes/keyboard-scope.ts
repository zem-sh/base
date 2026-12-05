/**
 * Pane-private keybinding scopes.
 *
 * The ENGINE owns scope activation: the host reports the focused pane via
 * `engine.setFocusedPane(paneId)`, which activates exactly that pane's
 * `local:<paneId>` scope, and `engine.forgetPane(paneId)` prunes everything a
 * closed pane registered. Panes therefore only *register* bindings into their
 * own scope — they never push or pop, and never need an `isFocused` gate. A
 * forgotten cleanup in any pane (first- or third-party) can at worst leave
 * inert registrations, never an active scope shadowing another pane's keys.
 *
 * Each pane gets its own `local:<paneId>` scope, so a leaked binding is
 * unreachable from another pane even before the host prunes it. Clearing on
 * registration guards against the host reusing a pane id after an unclean
 * teardown. The engine/registry create tries for dynamic scope names on demand
 * and rank `local:*` exactly like the old shared `local` scope.
 */

export function paneScopeName(paneId: number): string {
  return `local:${paneId}`
}

export interface PaneKeybindingScope {
  /** Scope name to pass to `registry.register({ scope, ... })`. */
  scope: string
  /** Prefix all binding ids of this pane must start with. */
  idPrefix: string
  /** Unregister this pane's bindings. Activation is engine-owned. Idempotent. */
  close: () => void
}

/** Prepare a pane-private binding scope on the host's keybinding engine. */
export function registerPaneKeybindingScope(engine: any, paneId: number): PaneKeybindingScope {
  const scope = paneScopeName(paneId)
  const idPrefix = `${scope}:`
  // Drop bindings a previous pane with the same id may have leaked.
  engine.registry.unregisterByPrefix(idPrefix)
  let closed = false
  return {
    scope,
    idPrefix,
    close: () => {
      if (closed) return
      closed = true
      engine.registry.unregisterByPrefix(idPrefix)
    },
  }
}
