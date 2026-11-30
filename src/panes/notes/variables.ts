let _serverUrl = ''
let _userUuid = ''
let _authHeaders: (() => Record<string, string>) | null = null

export function setServerUrl(url: string): void {
  _serverUrl = url
}

/** Identity for display and for addon params; not a credential. */
export function setUserUuid(uuid: string): void {
  _userUuid = uuid
}

/** The host's credential for the focused server (see the explorer pane). */
export function setAuthHeaders(provider: () => Record<string, string>): void {
  _authHeaders = provider
}

/** Resolved variables for the pane's session, as `KEY → value`. The server
 *  derives the session from the pane itself, so a pane can never read another
 *  session's variables. */
export async function fetchVariables(paneId: number): Promise<Map<string, string>> {
  // A local server needs no credential, so only the URL is required here.
  if (!_serverUrl) throw new Error('variable resolve: server url not set yet')
  const res = await fetch(`${_serverUrl}/api/variable/resolve?pane=${paneId}`, {
    headers: _authHeaders?.() ?? {},
  })
  if (!res.ok) throw new Error(`variable resolve ${res.status}`)
  const body = await res.json()
  const data = body?.data
  const map = new Map<string, string>()
  if (data && typeof data === 'object') {
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (typeof value === 'string') map.set(key, value)
    }
  }
  return map
}
