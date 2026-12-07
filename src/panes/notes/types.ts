export type StorageKind = 'database' | 'disk'

/** Database notes are visible in every session on the server (`global`) or
 *  only in the session they were created in (`session`). Disk notes are files
 *  in a directory and carry no scope. */
export type NoteScope = 'global' | 'session'

/** Client-side view filter over scoped database notes. */
export type ScopeFilter = 'all' | NoteScope

export interface NoteSummary {
  id: string
  name: string
  updated_at?: number
  path?: string
  scope?: NoteScope
}

/** A persisted scope, or undefined for anything unrecognised. Pane state saved
 *  before scopes became global/session carried `workspace` / `project`; those
 *  notes now live as `global`, so an unknown value must not be trusted. */
export function normalizeScope(value: unknown): NoteScope | undefined {
  return value === 'global' || value === 'session' ? value : undefined
}

/** A persisted scope filter, falling back to `all` for unrecognised values. */
export function normalizeScopeFilter(value: unknown): ScopeFilter {
  return normalizeScope(value) ?? 'all'
}
