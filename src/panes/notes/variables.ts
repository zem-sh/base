let _serverUrl = ''
let _userUuid = ''

export function setServerUrl(url: string): void {
  _serverUrl = url
}

export function setUserUuid(uuid: string): void {
  _userUuid = uuid
}

/** Resolved variables for the pane's session, as `KEY → value`. The server
 *  derives the session from the pane itself, so a pane can never read another
 *  session's variables. */
export async function fetchVariables(paneId: number): Promise<Map<string, string>> {
  if (!_serverUrl || !_userUuid) throw new Error('variable resolve: server url or user uuid not set yet')
  const res = await fetch(`${_serverUrl}/api/variable/resolve?pane=${paneId}`, {
    headers: { 'X-User-UUID': _userUuid },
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
