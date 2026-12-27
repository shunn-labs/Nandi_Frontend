import React, { useEffect, useRef, useState } from 'react'
import { CORE_STATES } from './Core.jsx'
import { SCHEMES } from '../lib/themes.js'
import { bellTitle } from '../lib/dak.js'
import './DakBox.css'

function useClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 10000)
    return () => clearInterval(id)
  }, [])
  return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Ambient mode: only the core and a big clock stay on screen. */
export function AmbientClock() {
  const time = useClock()
  const date = new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
  return <div className="ambient-clock">{time}<small>{date}</small></div>
}

const SCHEME_ICON = {
  system: <><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" /></>,
  light: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" /></>,
  dark: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
}

/**
 * The quiet line at the top: name, a status dot, the clock, the appearance
 * switch (match system / light / dark) and one menu.
 *
 * menuItems  [{ label, hint, onSelect }]; a `null` entry draws a divider
 * notice     optional { label, title, onClick }: a pill that stays visible
 *            while something needs to be (this device's mic is being shared)
 * dak        optional { unseen, open, onToggle } — the bell left of the clock: the owner's Dak
 *            (lib/dak.js), a red dot while something new waits; a click opens or closes the box
 * pcAgent    optional { onOff }: the PC agent mode is on (spec L-024: every sentence is a command for the
 *            PC); a click ends it
 * live       optional { on, listening, asleep, onToggle } — the Live switch (lib/live.js): Nandi
 *            listens through this page's mic, always on, and hands commands to her brain;
 *            asleep (only “Hey Nandi” is listened for) it shows a hollow dot
 */
export default function TopBar({ coreState, menuItems, scheme, onScheme, notice, live, dak, pcAgent }) {
  const time = useClock()
  const [open, setOpen] = useState(false)
  const menuRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const onPointer = (e) => { if (!menuRef.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const label = (CORE_STATES[coreState] || CORE_STATES.idle).label

  return (
    <header className="topbar">
      <div className="topbar__brand">
        <span className="topbar__mark">NANDI</span>
        <span className={`topbar__dot topbar__dot--${coreState}`} title={label} aria-label={label} role="status" />
      </div>
      <div className="topbar__right" ref={menuRef}>
        {notice && (
          <button className="topbar__notice" onClick={notice.onClick} title={notice.title}>
            <i aria-hidden="true" />{notice.label}
          </button>
        )}
        {dak && (
          <button className="icon-btn dak-bell" onClick={dak.onToggle} aria-pressed={!!dak.open}
            title={dak.open ? 'Close your Dak' : bellTitle(dak.unseen)} aria-label={bellTitle(dak.unseen)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9" /><path d="M10 19a2 2 0 0 0 4 0" />
            </svg>
            {dak.unseen > 0 && (
              <span className={`dak-bell__dot${dak.unseen > 1 ? ' dak-bell__dot--count' : ''}`} aria-hidden="true">
                {dak.unseen > 1 ? (dak.unseen > 99 ? '99+' : dak.unseen) : ''}
              </span>
            )}
          </button>
        )}
        <span className="topbar__clock">{time}</span>
        <div className="seg" role="group" aria-label="Appearance">
          {Object.entries(SCHEMES).map(([key, label]) => (
            <button key={key} className="seg__btn" aria-pressed={scheme === key} title={label} aria-label={label}
              onClick={() => onScheme(key)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{SCHEME_ICON[key]}</svg>
            </button>
          ))}
        </div>
        {pcAgent && (
          <button className="topbar__pc" onClick={pcAgent.onOff} aria-label="The PC agent is on: end it"
            title="The PC agent is on: every sentence you say is a command for your PC. Click, or say “close the PC agent”, to end it">
            <i aria-hidden="true" />PC agent
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        )}
        {live && (
          <button
            className={`icon-btn live-toggle${live.listening ? (live.asleep ? ' live-toggle--asleep' : ' live-toggle--on') : ''}`}
            onClick={live.onToggle}
            aria-pressed={live.on}
            aria-label={live.on ? 'Turn Live off' : 'Turn Live on: Nandi listens through this page and acts on what is meant for her'}
            title={live.on ? (live.asleep ? 'Live is asleep: say “Hey Nandi” to wake it (click to turn Live off)'
              : 'Live is on: Nandi is listening (click to turn off)')
              : 'Live: Nandi listens all the time and works on your commands one by one'}
          >
            <span className="live-toggle__dot" aria-hidden="true" />LIVE
          </button>
        )}
        <button className="icon-btn" onClick={() => setOpen(o => !o)}
          aria-label="Menu" aria-expanded={open} aria-haspopup="menu">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
          </svg>
        </button>
        {open && (
          <div className="menu" role="menu">
            {menuItems.map((item, i) => item === null ? (
              <hr key={`d${i}`} className="menu__divider" />
            ) : (
              <button key={item.label} className="menu__item" role="menuitem"
                onClick={() => { setOpen(false); item.onSelect() }}>
                <span>{item.label}</span>
                {item.hint && <small>{item.hint}</small>}
              </button>
            ))}
          </div>
        )}
      </div>
    </header>
  )
}
