/**
 * Copy to the clipboard: plain text, and with it `html` when the app he pastes into can take it
 * (a table stays a table). Resolves when it is there; rejects when the browser refuses.
 */
export async function copyText(text, html = '') {
  if (html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })])
      return
    } catch { /* plain text then */ }
  }
  await navigator.clipboard.writeText(text)
}
