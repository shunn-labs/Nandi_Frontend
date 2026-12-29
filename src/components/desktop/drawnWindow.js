// ═══════════════════════════════════════════════════════════
//  drawnWindow.js  –  a window of the desktop app that this page draws
//
//  The desktop shell turns window.open('', <its name>) into a frameless,
//  see-through window above every app, and places and shows it when this page
//  asks. This page draws into it with a React portal, so what is in it is part
//  of this app: the same Live, the same sign-in. The window's document starts
//  empty, so the app's styles and theme (the attributes on <html>) are copied
//  in and kept in step.
//
//  A reload, a server switch or a crash of this page ends the window; it is
//  opened again the next time something is drawn. Two of them: Live's card
//  (popupWindow.js) and the PC agent's caption (PcCaption.jsx).
// ═══════════════════════════════════════════════════════════

const COPY = 'data-nandi-copy'

/**
 * One such window: { root() } → the element to draw into, opening the window (hidden: the shell shows it) when
 * there is none. Null when it can't be opened, or `can` is false (a browser, an app too old for it).
 */
export function drawnWindow({ name, rootId, features, can }) {
  let win = null
  let observers = []

  function open() {
    if (!can) return null
    if (win && !win.closed) return win
    observers.forEach(o => o.disconnect())
    observers = []
    win = window.open('', name, features)
    if (!win) return null
    setup(win)
    return win
  }

  function setup(w) {
    const d = w.document
    d.open()
    d.write(`<!doctype html><html><head><meta charset="utf-8"><title>Nandi</title></head><body><div id="${rootId}"></div></body></html>`)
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

  return {
    root() {
      const w = open()
      try {
        return w ? w.document.getElementById(rootId) : null
      } catch {
        return null
      }
    },
  }
}

/** The app's stylesheets, again in the window (Vite adds and updates <style> tags while developing). */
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

/** <html>'s theme attributes, plus these windows' own class (a transparent page). */
function syncRoot(d) {
  const from = document.documentElement
  const to = d.documentElement
  for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name)
  for (const { name, value } of [...from.attributes]) to.setAttribute(name, value)
  to.classList.add('nandi-popup-doc')
}
