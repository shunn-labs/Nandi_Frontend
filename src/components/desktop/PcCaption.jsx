import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { canCaption, desktop, desktopCaption } from '../../lib/desktop.js'
import { TINT_RGB } from '../../lib/globe.js'
import { needsApp } from '../../lib/livePopup.js'
import { captionStep, captionView, globeState, initialCaption } from '../../lib/pcCaption.js'
import { CORE_STATES, drawCore } from '../Core.jsx'
import { drawnWindow } from './drawnWindow.js'
import './PcCaption.css'

const caption = drawnWindow({ name: 'nandi-caption', rootId: 'nandi-caption-root', features: 'width=460,height=56', can: canCaption })

const TICK_MS = 250                // how often a line's time is looked at (only while the mode is on)
const LEAVE_MS = 300               // the fade when the mode ends (PcCaption.css)
const FRAME_MS = 50                // the globe: 20 frames a second
const GLOBE_PX = 44                // its canvas; the ball itself is 28 px across
const BALL_R = 14
// Live's green and the attention amber, a little lighter: this small, over any app, the dots need it.
const GREEN_RGB = TINT_RGB.awake.map(v => Math.round(v + (255 - v) * 0.3))
const ATTENTION_RGB = [255, 200, 110]
const GLOW = 0.1

/**
 * The PC agent on the screen, in the desktop app (contract 5): Nandi's small globe at the bottom right with one
 * short line, over every app, without a box. It is there while the mode is on; clicks go through it. What the
 * line says and for how long is lib/pcCaption.js; this draws it.
 *
 * Props:
 *   client   the Live client (lib/live.js)
 *   items    everything on the stage (useStageItems): a new one that needs the app (an Allow, a question, a
 *            picture, a list) opens the app, as Live's card does
 */
export default function PcCaption({ client, items }) {
  const win = useRef(null)
  if (!win.current) win.current = desktopCaption()
  const machine = useRef(initialCaption())
  const [view, setView] = useState({ root: null, leaving: false, kind: 'idle', text: '', speaking: false })
  const itemsRef = useRef(items)
  itemsRef.current = items
  const seen = useRef(null)                          // what was on the stage when the mode started; null: the mode is off
  const leaveTimer = useRef(null)

  useEffect(() => {
    const look = (s) => {
      const was = machine.current
      const c = captionStep(was, s, Date.now())
      machine.current = c
      if (!c.on) {
        if (!was.on) return
        seen.current = null
        setView(v => ({ ...v, leaving: true, kind: 'idle', text: '' }))
        clearTimeout(leaveTimer.current)
        leaveTimer.current = setTimeout(() => {
          win.current.hide()
          setView(v => ({ ...v, root: null, leaving: false }))
        }, LEAVE_MS)
        return
      }
      if (!was.on) {
        clearTimeout(leaveTimer.current)
        seen.current = new Set((itemsRef.current || []).map(i => i.id))
      }
      const root = caption.root()
      // Up, and at each new sentence onto the screen the mouse is on (never while a line shows).
      if (root && (!was.on || (c.kind === 'hearing' && was.kind !== 'hearing'))) win.current.show()
      const { kind, text } = captionView(c, s)
      const speaking = !!s.speaking
      setView(v => (v.root === root && !v.leaving && v.kind === kind && v.text === text && v.speaking === speaking ? v
        : { root, leaving: false, kind, text, speaking }))
    }
    look(client.getState())
    const off = client.subscribe(look)
    const id = setInterval(() => { if (machine.current.on) look(client.getState()) }, TICK_MS)
    return () => {
      off()
      clearInterval(id)
      clearTimeout(leaveTimer.current)
      if (machine.current.on) win.current.hide()
      machine.current = initialCaption()
    }
  }, [client])

  // Something the line can't show arrived: the app opens on it. The globe stays.
  useEffect(() => {
    if (!seen.current) return
    let hit = false
    for (const it of items || []) {
      if (seen.current.has(it.id)) continue
      seen.current.add(it.id)
      hit = hit || needsApp(it)
    }
    if (hit) desktop?.showMain()
  }, [items])

  if (!view.root) return null
  return createPortal(<Caption {...view} />, view.root)
}

function Caption({ root, leaving, kind, text, speaking }) {
  // A line that goes keeps its words while it fades.
  const last = useRef({ kind: 'idle', text: '' })
  if (text) last.current = { kind, text }
  const shown = text ? { kind, text } : last.current
  return (
    <div className={`cap${leaving ? ' cap--out' : ''}`} role="status" aria-live="polite">
      <span className={`cap__line cap__line--${shown.kind}${text ? ' cap__line--in' : ''}`}>{shown.text}</span>
      <SmallGlobe state={globeState(kind, speaking)} win={root.ownerDocument.defaultView} />
    </div>
  )
}

/** Nandi's globe, small: the same dots, in Live's green (components/Core.jsx), on the caption window's own clock. */
function SmallGlobe({ state, win }) {
  const canvasRef = useRef(null)
  const stateRef = useRef(state)
  stateRef.current = state
  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    const dpr = Math.max(1, Math.min(2, win.devicePixelRatio || 1))
    canvas.width = canvas.height = Math.round(GLOBE_PX * dpr)
    const calm = !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const sim = { t: 0, rot: 0, spin: 0.12, level: 0, swirl: 0, hide: 0, x: GLOBE_PX / 2, y: GLOBE_PX / 2, r: BALL_R, col: GREEN_RGB.slice() }
    let last = Date.now()
    const frame = () => {
      const now = Date.now()
      const dt = Math.min(0.2, (now - last) / 1000)
      last = now
      const st = stateRef.current
      const k = 1 - Math.exp(-dt * 6)
      const target = st === 'needs' ? ATTENTION_RGB : GREEN_RGB
      for (let i = 0; i < 3; i++) sim.col[i] += (target[i] - sim.col[i]) * k
      const speed = calm ? 0.2 : 1
      sim.t += dt * speed
      sim.spin += ((calm ? 0.1 : 4 * CORE_STATES[st].spin) - sim.spin) * k          // small, it must turn faster to be seen turning
      sim.rot += dt * sim.spin * speed
      sim.level += ((st === 'speaking' && !calm ? 0.3 + 0.2 * Math.sin(sim.t * 9) : 0) - sim.level) * k
      drawCore(ctx, dpr, GLOBE_PX, GLOBE_PX, sim, st === 'thinking' ? 'idle' : st, GLOW)
    }
    frame()
    const id = win.setInterval(frame, calm ? 250 : FRAME_MS)
    return () => win.clearInterval(id)
  }, [win])
  return <canvas ref={canvasRef} className="cap__globe" style={{ width: GLOBE_PX, height: GLOBE_PX }} aria-hidden="true" />
}
