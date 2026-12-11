// ═══════════════════════════════════════════════════════════
//  popupWindow.js  –  the window of the desktop app's Live card
//
//  The desktop shell (contract 3) turns window.open('', 'nandi-popup') into a
//  frameless, see-through window above every app, and places and shows it
//  when this page asks (desktopPopup() in lib/desktop.js). This page draws the
//  card into it with a React portal (LivePopup.jsx), so the card is part of
//  this app: the same Live, the same sign-in. The window's document starts
//  empty, so the app's styles and theme (the attributes on <html>) are copied
//  in and kept in step.
//
//  A reload, a server switch or a crash of this page ends the window; it is
//  opened again the next time the card comes up. Only a contract-3 shell gets
//  one: anywhere else this opens nothing.
// ═══════════════════════════════════════════════════════════

import { canPopup } from '../../lib/desktop.js'

export const POPUP_NAME = 'nandi-popup'
const COPY = 'data-nandi-copy'

let win = null
let observers = []

/** The pop-up window, opened (hidden: the shell shows it) on first use. Null if it can't be opened. */
export function popupWindow() {
  if (!canPopup) return null
  if (win && !win.closed) return win
  observers.forEach(o => o.disconnect())
  observers = []
  win = window.open('', POPUP_NAME, 'width=760,height=200')
  if (!win) return null
  setup(win)
  return win
}

/** The element the card renders into, or null (no window). */
export function popupRoot() {
  const w = popupWindow()
  try {
    return w ? w.document.getElementById('nandi-popup-root') : null
  } catch {
    return null
  }
}

function setup(w) {
  const d = w.document
  d.open()
  d.write('<!doctype html><html><head><meta charset="utf-8"><title>Nandi</title></head><body><div id="nandi-popup-root"></div></body></html>')
  d.close()
  const base = d.createElement('base')
  base.href = `${location.origin}/`
  d.head.prepend(base)

  copyStyles(d)
  const headObserver = new MutationObserver(() => copyStyles(d))
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true })

  syncRoot(d)
  const rootObserver = new MutationObserver(() => syncRoot(d))
  rootObserver.observe(document.documentElement, { attributes: true })

  observers = [headObserver, rootObserver]
  w.addEventListener('pagehide', () => { observers.forEach(o => o.disconnect()); observers = [] })
}

/** The app's stylesheets, again in the pop-up (Vite adds and updates <style> tags while developing). */
function copyStyles(d) {
  d.head.querySelectorAll(`[${COPY}]`).forEach(n => n.remove())
  for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    let copy
    if (node.tagName === 'LINK') {
      copy = d.createElement('link')
      copy.rel = 'stylesheet'
      copy.href = node.href          // absolute
    } else {
      copy = d.createElement('style')
      copy.textContent = node.textContent
    }
    copy.setAttribute(COPY, '')
    d.head.appendChild(copy)
  }
}

/** <html>'s theme attributes, plus the pop-up's own class (transparent page). */
function syncRoot(d) {
  const from = document.documentElement
  const to = d.documentElement
  for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name)
  for (const { name, value } of [...from.attributes]) to.setAttribute(name, value)
  to.classList.add('nandi-popup-doc')
}
