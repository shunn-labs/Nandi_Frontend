import { canCopySecret, desktop } from './desktop.js'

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

/**
 * Copy a key. The desktop app does it itself (its contract 4): also while another window is in front, and it
 * wipes the clipboard five minutes later if the key is still in it. A browser copies only while this page is in
 * front, and nobody wipes it there.
 * → 'wiped' (copied, and wiped later) | 'copied' | '' (it was refused)
 */
export async function copySecret(text, shell = desktop, clipboard = globalThis.navigator?.clipboard) {
  try {
    if (canCopySecret(shell)) return (await shell.copySecret(text)) === true ? 'wiped' : ''
    if (!clipboard) return ''
    await clipboard.writeText(text)
    return 'copied'
  } catch {
    return ''
  }
}
