/**
 * Pane-private keyboard scopes.
 *
 * Every pane's single-letter bindings used to live in the one shared `local`
 * scope. Because the registry's trie is global, a pane whose cleanup never ran
 * (closed while focused, error-boundary teardown, …) left ghost bindings behind
 * that shadowed the *live* pane's identical chords — e.g. the explorer's `j`
 * hijacking the version-control pane's `j`. Refreshing "fixed" it only because
 * a fresh page starts with an empty registry.
 *
 * Each pane instead opens its own `local:<paneId>` scope: the engine only
 * resolves bindings from active scopes, so a ghost binding is unreachable from
 * another pane, leaked or not. Clearing the scope on open additionally guards
 * against the host reusing a pane id after an unclean teardown.
 *
 * The engine/registry create tries for dynamic scope names on demand and rank
 * `local:*` exactly like the old shared `local` scope.
 */

export function paneScopeName(paneId: number): string {
  return `local:${paneId}`
}

export interface PaneKeybindingScope {
  /** Scope name to pass to `registry.register({ scope, ... })`. */
  scope: string
  /** Prefix all binding ids of this pane must start with. */
  idPrefix: string
  /** Unregister this pane's bindings and deactivate the scope. Idempotent. */
  close: () => void
}

/** Activate a pane-private binding scope on the host's keybinding engine. */
export function openPaneKeybindingScope(engine: any, paneId: number): PaneKeybindingScope {
  const scope = paneScopeName(paneId)
  const idPrefix = `${scope}:`
  // Drop bindings a previous pane with the same id may have leaked.
  engine.registry.unregisterByPrefix(idPrefix)
  engine.pushScope(scope)
  let closed = false
  return {
    scope,
    idPrefix,
    close: () => {
      if (closed) return
      closed = true
      engine.registry.unregisterByPrefix(idPrefix)
      engine.popScope(scope)
      engine.resetBuffer()
    },
  }
}
