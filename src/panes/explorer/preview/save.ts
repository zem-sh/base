/** Clipboard and file-save helpers for the preview.

 *  The desktop shell (Tauri/WKWebView) rejects programmatic
 *  `navigator.clipboard` writes and silently drops `<a download>` clicks, so
 *  the host exposes `window.__zemCopyText` / `window.__zemSaveFile` bridges
 *  (see zem's main.tsx). Outside the desktop shell both fall back to the
 *  regular browser APIs, which work there. */

declare global {
  interface Window {
    __zemCopyText?: (text: string) => Promise<void>
    __zemSaveFile?: (
      data: string,
      defaultName?: string,
      opts?: { base64?: boolean },
    ) => Promise<string | null>
  }
}

export function copyText(text: string): Promise<void> {
  const bridge = window.__zemCopyText
  if (bridge) return bridge(text)
  return navigator.clipboard.writeText(text)
}

/** Save `data` (text, or base64 when `base64`) to a user-chosen file. */
export async function downloadContent(
  data: string,
  filename: string,
  opts?: { base64?: boolean; mimeType?: string },
): Promise<void> {
  const bridge = window.__zemSaveFile
  if (bridge) {
    await bridge(data, filename, { base64: opts?.base64 })
    return
  }
  const href = opts?.base64
    ? `data:${opts?.mimeType ?? 'application/octet-stream'};base64,${data}`
    : `data:${opts?.mimeType ?? 'text/plain'};charset=utf-8,${encodeURIComponent(data)}`
  downloadHref(href, filename)
}

/** Web-only fallback for content that only exists as a URL (e.g. an inline
 *  asset URL). No-op path resolution happens in the browser's downloader. */
export function downloadHref(href: string, filename: string): void {
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = filename
  anchor.click()
}
