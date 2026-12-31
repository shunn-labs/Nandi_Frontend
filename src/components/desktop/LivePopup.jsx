import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { appInFront, canCaption, desktop, desktopPopup, onWindowState } from '../../lib/desktop.js'
import {
  ENTER_MS, LEAVE_MS, badgeOf, initialPopup, levelOf, lightOf, liveAwake, needsApp, popupLines, popupStatus, popupStep,
  startingCard,
} from '../../lib/livePopup.js'
import { captionOn } from '../../lib/pcCaption.js'
import { popupRoot } from './popupWindow.js'
import './LivePopup.css'

// How often the card checks whether it may go (only while it is up).
const TICK_MS = 300

/**
 * Live's card over the other apps, in the desktop app (contract 3): the phone's Live pop-up.
 * When Live wakes ("hey Nandi", Ctrl+Alt+N) and the app's own window isn't in front, a card comes
 * up at the bottom of the screen without taking the keyboard: Live's state, the mic level, what is
 * being heard, what you said and Nandi's last words, then Sleep and Open Nandi. It slides away a
 * moment after Live falls asleep. When it comes and goes is lib/livePopup.js; this draws it.
 * In the PC agent mode the small globe with its one line takes its place (PcCaption.jsx, contract 5).
 *
 * Props:
 *   client   the Live client (lib/live.js)
 *   items    everything on the stage (useStageItems): a new one the card can't show (an Allow or a
 *            question, a plan, a picture, a file) opens the app instead
 *   workLine the task the brain is at and its step, one line (lib/work.js workLine), or ''
 * Ref: { summon({ starting }) } — the talk key: the card comes up (or stays up) unless the app is in
 *      front; starting: Live is only being switched on, so the card says so, and why when it takes long.
 */
const LivePopup = forwardRef(function LivePopup({ client, items, workLine = '' }, ref) {
  const popup = useRef(null)
  if (!popup.current) popup.current = desktopPopup()
  const machine = useRef(initialPopup())
  const viewRef = useRef({ open: false, leaving: false, shows: 0, root: null })
  const [view, setViewState] = useState(viewRef.current)
  const setView = useCallback((v) => { viewRef.current = v; setViewState(v) }, [])
  const [s, setS] = useState(() => client.getState())
  const [wait, setWaitState] = useState(null)        // the talk key waits for Live: { waited (whole s), failed } | null
  const setWait = useCallback((w) => setWaitState(prev => (
    prev === w || (prev && w && prev.waited === w.waited && prev.failed === w.failed) ? prev : w)), [])
  const heightRef = useRef(0)
  const hover = useRef({ on: false, at: 0 })
  const leaveTimer = useRef(null)
  const seen = useRef(new Set())
  const itemsRef = useRef(items)
  itemsRef.current = items
  const captionRef = useRef(false)                   // the PC agent's caption is up: no card

  const show = useCallback(() => {
    clearTimeout(leaveTimer.current)
    const v = viewRef.current
    const root = popupRoot()
    if (!root) {                                    // no window to draw in: as if it went
      machine.current = { ...machine.current, open: false, leaving: false, sleptAt: 0 }
      if (v.open) setView({ ...v, open: false, leaving: false })
      return
    }
    setS(client.getState())
    if (v.open && v.root === root) {                // up already, or sliding away: back up, in front
      if (v.leaving) setView({ ...v, leaving: false })
      if (heightRef.current) popup.current.show(heightRef.current)
      return
    }
    // A fresh card: it measures itself and asks to be shown (Card below). What is on the stage was seen before,
    // except when Live has just woken up to ask about a card there: then the app opens on it (below).
    const asking = client.getState().lastWake === 'card'
    seen.current = new Set((itemsRef.current || []).filter(i => !(asking && needsApp(i))).map(i => i.id))
    hover.current = { on: false, at: 0 }
    heightRef.current = 0
    setView({ open: true, leaving: false, shows: v.shows + 1, root })
  }, [client, setView])

  const hide = useCallback((tellShell) => {
    clearTimeout(leaveTimer.current)
    if (tellShell) popup.current.hide()
    const v = viewRef.current
    if (v.open) setView({ ...v, open: false, leaving: false })
  }, [setView])

  const dispatchRef = useRef(null)
  const dispatch = useCallback((ev) => {
    const [next, action] = popupStep(machine.current, ev)
    machine.current = next
    if (action === 'show') show()
    else if (action === 'leave') {
      const v = viewRef.current
      if (v.open) setView({ ...v, leaving: true })
      clearTimeout(leaveTimer.current)
      leaveTimer.current = setTimeout(() => dispatchRef.current({ type: 'left' }), LEAVE_MS)
    } else if (action === 'hide') hide(true)
    else if (!next.open && viewRef.current.open) hide(false)    // closed by the window manager: hidden already
  }, [show, hide, setView])
  dispatchRef.current = dispatch

  useImperativeHandle(ref, () => ({
    summon: ({ starting = false } = {}) => {
      dispatch({ type: 'summon', front: captionRef.current || appInFront(), now: Date.now(), starting })
      setWait(waitOf(machine.current))
    },
  }), [dispatch])

  // Live's state: the card's words while it is up, and when it comes and goes.
  useEffect(() => {
    const onLive = (st) => {
      if (viewRef.current.open) setS(st)
      const had = captionRef.current
      captionRef.current = canCaption && captionOn(st)
      if (captionRef.current && !had) dispatch({ type: 'away' })
      dispatch({ type: 'live', on: !!st.on, awake: liveAwake(st), front: captionRef.current || appInFront(), now: Date.now(), failed: !st.on && !!st.error })
      if (had && !captionRef.current && liveAwake(st)) dispatch({ type: 'summon', front: appInFront(), now: Date.now() })     // the mode ended, Live goes on
      setWait(waitOf(machine.current))
    }
    onLive(client.getState())
    return client.subscribe(onLive)
  }, [client, dispatch])

  // The app's own window in front: it takes over (its globe, captions and task cards show the same).
  useEffect(() => onWindowState((w) => {
    if (w && w.visible && w.focused) dispatch({ type: 'away' })
  }), [dispatch])

  // The window manager closed the card (the shell only hides it), or the window is gone.
  useEffect(() => popup.current.onState((st) => {
    if (st && (st.reason === 'closed' || !st.open)) dispatch({ type: 'closed' })
  }), [dispatch])

  // While it is up: may it go yet? (Nandi speaking, or the mouse on it, keeps it.)
  useEffect(() => {
    if (!view.open) return undefined
    const id = setInterval(() => {
      dispatchRef.current({
        type: 'tick', now: Date.now(), speaking: !!client.getState().speaking, hovering: hover.current.on, hoverAt: hover.current.at,
      })
      setWait(waitOf(machine.current))
    }, TICK_MS)
    return () => clearInterval(id)
  }, [view.open, client])

  // The mic level, while it is up (Live sends it ~8 times a second while awake).
  const [level, setLevel] = useState({ db: null, open: false })
  useEffect(() => {
    if (!view.open) return undefined
    setLevel({ db: null, open: false })
    return client.onLevel((l) => setLevel({ db: l && l.db, open: !!(l && l.open) }))
  }, [view.open, client])

  // Something the card can't show arrived: the app opens on it, and the card steps aside.
  useEffect(() => {
    if (!view.open) return
    let hit = null
    for (const it of items || []) {
      if (seen.current.has(it.id)) continue
      seen.current.add(it.id)
      if (!hit && needsApp(it)) hit = it
    }
    if (hit) {
      desktop?.showMain()
      dispatch({ type: 'away' })
    }
  }, [items, view.open, dispatch])

  useEffect(() => () => clearTimeout(leaveTimer.current), [])

  const sleep = useCallback(() => {                   // X, Sleep, Close, Esc: good night, and away
    if (liveAwake(client.getState())) client.sleep('popup')
    dispatch({ type: 'dismiss' })
  }, [client, dispatch])
  const endPc = useCallback(() => { client.pcModeOff() }, [client])        // the PC agent mode ends; Live stays awake
  const openApp = useCallback(() => {                 // Open Nandi: the app, Live stays awake
    desktop?.showMain()
    dispatch({ type: 'away' })
  }, [dispatch])

  if (!view.open || !view.root) return null
  const awake = liveAwake(s)
  return createPortal(
    <Card
      key={view.shows}
      s={s}
      level={awake ? levelOf(level.db) : 0}
      gateOpen={awake && level.open}
      leaving={view.leaving}
      popup={popup.current}
      heightRef={heightRef}
      hover={hover}
      work={workLine}
      starting={wait && startingCard(s, { waited: wait.waited * 1000, failed: wait.failed, online: navigator.onLine !== false })}
      onSleep={sleep}
      onEndPc={endPc}
      onOpenApp={openApp}
    />,
    view.root,
  )
})

export default LivePopup

/** How long the talk key has been waiting for Live, in whole seconds, and whether Live could not start; null = it isn't waiting. */
function waitOf(m) {
  return m.open && !m.leaving && m.startedAt ? { waited: Math.floor((Date.now() - m.startedAt) / 1000), failed: !!m.failedAt } : null
}

function Card({ s, level, gateOpen, leaving, popup, heightRef, hover, work, starting, onSleep, onEndPc, onOpenApp }) {
  const wrapRef = useRef(null)
  const [entered, setEntered] = useState(false)

  // The window is exactly the card's height: measure it, ask to be shown, follow its size.
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const win = wrap.ownerDocument.defaultView
    const measure = () => Math.ceil(wrap.getBoundingClientRect().height)
    heightRef.current = measure()
    popup.show(heightRef.current)
    const ro = new win.ResizeObserver(() => {
      const h = measure()
      if (h > 0 && h !== heightRef.current) {
        heightRef.current = h
        popup.resize(h)
      }
    })
    ro.observe(wrap)
    // Slide in once the window is on screen (its first frame); a timer in case no frame comes.
    const raf = win.requestAnimationFrame(() => setEntered(true))
    const late = setTimeout(() => setEntered(true), ENTER_MS)
    return () => { ro.disconnect(); win.cancelAnimationFrame(raf); clearTimeout(late) }
  }, [popup, heightRef])

  // Esc = Sleep (once the card has the keyboard: a click on it).
  useEffect(() => {
    const doc = wrapRef.current.ownerDocument
    const onKey = (e) => { if (e.key === 'Escape') onSleep() }
    doc.addEventListener('keydown', onKey)
    return () => doc.removeEventListener('keydown', onKey)
  }, [onSleep])

  const badge = starting ? starting.badge : badgeOf(s)
  const light = starting ? starting.light : lightOf(s)
  const lines = starting ? { heard: { kind: 'hint', text: starting.hint }, said: '', error: '' } : popupLines(s)
  return (
    <div className="lp-wrap" ref={wrapRef}>
      <div
        className={`lp${entered && !leaving ? ' lp--in' : ''}${leaving ? ' lp--out' : ''}`}
        role="dialog" aria-label="Nandi Live"
        onMouseEnter={() => { hover.current = { on: true, at: Date.now() } }}
        onMouseLeave={() => { hover.current = { on: false, at: Date.now() } }}>
        <div className="lp__head">
          <button type="button" className="lp__icon" onClick={onSleep} title="Sleep (Esc)" aria-label="Sleep">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
          <span className={`lp__badge lp__badge--${{ 'PC agent': 'pc', 'long listening': 'long' }[badge] ?? badge}`}>
            <i className={`lp__light lp__light--${light}`} aria-hidden="true" />{badge}
          </span>
          <span className="lp__status" role="status" aria-live="polite">{starting ? starting.status : popupStatus(s)}</span>
          <button type="button" className="lp__icon" onClick={onOpenApp} title="Open Nandi" aria-label="Open Nandi">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 4h6v6M20 4l-8 8M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5" /></svg>
          </button>
        </div>
        {/* the mic level, green while the speech gate is open (only then does audio leave this PC) */}
        <div className={`lp__level${gateOpen ? ' lp__level--open' : ''}`} aria-hidden="true">
          <i style={{ width: `${Math.round(level * 100)}%` }} />
        </div>
        <div className="lp__lines">
          {work && <p className="lp__work" title={work}><i className="lp__spin" aria-hidden="true" />{work}</p>}
          <p className={`lp__heard lp__heard--${lines.heard.kind}`}>{lines.heard.text}</p>
          {lines.said && <p className="lp__said">{lines.said}</p>}
          {lines.error && <p className="lp__error">{lines.error}</p>}
        </div>
        <div className="lp__foot">
          {s.pcMode && <button type="button" className="lp__btn" onClick={onEndPc}>End PC agent</button>}
          <button type="button" className="lp__btn" onClick={onSleep}>{s.asleep || starting ? 'Close' : 'Sleep'}</button>
          <button type="button" className="lp__btn" onClick={onOpenApp}>Open Nandi</button>
        </div>
      </div>
    </div>
  )
}
