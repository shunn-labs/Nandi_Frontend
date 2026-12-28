import React, {
  forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
} from 'react'
import Fit, { FitContext } from './Fit.jsx'
import { HEAD, LARGE, arrange, lettersIn } from '../lib/stage/layout.ts'
import { cardsFor, tileOf, withNeed } from '../lib/stage/looks.ts'
import { isSmall, ruleOf } from '../lib/stage/rules.ts'

const DRAG_PX = 4             // a press that moves less than this is a click
const MIN_W = 200             // the smallest a card can be made by hand
const MIN_H = HEAD + 90
const KEEP_VISIBLE = 80       // px of a dragged window that must stay on the stage
const TRAY_H = 44             // the row of small cards at the bottom right
const TOUCHED_MS = 3000       // a card he touched this lately keeps its place, as far as possible
// Narrower than this, a window's title bar keeps only its number and buttons (no room for a name).
const SLIM_W = 240

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

const Icon = ({ d }) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
)
const ICON = {
  close: 'M6 6l12 12M18 6L6 18',
  min: 'M6 17h12',
  max: 'M5 5h14v14H5z',
  unmax: 'M8 8h11v11H8zM5 15V5h10',
  full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  unfull: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  lock: 'M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6z',
  unlock: 'M8 11V8a4 4 0 0 1 7.6-1.7M6 11h12v9H6z',
}

/** The number he can say ("close card 2"), while two or more cards have one; else a dot. */
const Mark = ({ n }) => (n ? <b className="win__n" title={`Say “card ${n}”`}>{n}</b> : <i className="win__dot" />)

const winSelector = (id) => `[data-win="${CSS.escape(id)}"]`
// An item the desk has not seen yet (this render only).
const FRESH = { n: 0, state: 'open', locked: false }
/** A question that still waits is never closed: it is put aside as a chip. */
const waits = (item) => ruleOf(item.rule).waits && item.waiting

/**
 * The stage: everything Nandi shows, as cards that share the space.
 *
 * Where a card stands is the desk's (lib/stage/desk.ts, by the rule book): its number, open or small or
 * full, locked, what lies on top, when it closes. The stage draws that, and every button here is an act
 * on the desk, the same one his words and the brain use. What it keeps itself is only how things look:
 *
 *   auto        the cards share the whole stage, side by side and one above the other (lib/stage/layout.ts).
 *               What each is for that is in lib/stage/looks.ts: a picture keeps its shape, a text's letters
 *               grow with its box (components/Fit.jsx, which also measures it). Nothing moves while he holds
 *               the mouse button or his finger down.
 *   by hand     drag a title bar to move a card, its corner to resize it; it then stays where you put
 *               it, floating, while the others share the stage. Auto-arrange (O) puts every card back.
 *   small       a pill at the bottom right; a click brings it back. A question waits there as a chip.
 *   maximise    the button or a double-click on the title bar: the whole stage
 *   full screen the button: the browser's own full screen (the whole monitor; Esc leaves). By voice:
 *               the whole Nandi window (a browser gives the monitor only after a click); Esc leaves.
 *
 * Narrow screens get a scrolling list instead (the card in front first; no dragging).
 *
 * Why it does not blink: windows are memoised on their item (useStageItems keeps an unchanged item the
 * same object), keyed by id and rendered in the order they first appeared, never re-sorted, because
 * moving a DOM node reloads an iframe (a PDF) and restarts media. Front-to-back is z-index only. The
 * entrance is a CSS animation that runs once, when the node mounts.
 *
 * items           useStageItems; view: the desk's view (hooks/useDesk.js)
 * renderContent   item → the card's body (memoised per item)
 * act(acts)       do this with the cards (lib/stage/rules.ts Act); onRaise(id): he touched it
 * corner          { w, h } the Nandi box takes at the top right, or null
 * onUnder(yes)    cards stand under it (true), only beside it (false); null: there is no card
 * onRoom(n, one)  so many cards have room here; one: it is the narrow list
 * onArrangedChange(bool)  true while a card is moved/resized by hand, by a wish or maximised (so Auto-arrange is
 *                         worth offering)
 * ref             held(id) → he has his hand on it: hovered, moved by hand, focus inside, a clip playing
 *                 autoArrange(), reveal(id): scroll to it (the narrow list)
 */
const Stage = forwardRef(function Stage({
  items, view, renderContent, act, onRaise, narrow, corner = null, onUnder, onRoom, onArrangedChange,
}, ref) {
  const rootRef = useRef(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [manual, setManual] = useState({})          // id → { x, y, w, h, W, H } (px at stage size W×H)
  const [fsId, setFsId] = useState(null)            // the browser's own full screen (the button)
  const [whole, setWhole] = useState(null)          // the size of the window, while a card fills it
  const [measured, setMeasured] = useState({})      // id → what its text needs (lib/stage/looks.ts Measured)
  const [pressed, setPressed] = useState(false)     // the mouse button or his finger is down on a card
  const hovered = useRef(new Set())
  const touched = useRef(new Map())                 // id → when he last touched it

  const seatOf = (id) => view.seats.get(id) || view.closing.get(id) || FRESH

  // ── The order cards first appeared in (they are drawn, and laid out, in that order) ──
  const orderRef = useRef([])
  const byId = useMemo(() => new Map(items.map(i => [i.id, i])), [items])
  const ordered = useMemo(() => {
    const kept = orderRef.current.filter(id => byId.has(id))
    const seen = new Set(kept)
    for (const it of items) if (!seen.has(it.id)) { kept.push(it.id); seen.add(it.id) }
    orderRef.current = kept
    return kept.map(id => byId.get(id))
  }, [items, byId])
  const idsKey = ordered.map(i => i.id).join('\n')

  const inState = (state) => ordered.find(i => seatOf(i.id).state === state)?.id || null
  const maxId = inState('max')
  const fullId = inState('full')
  const fullwinId = fullId !== fsId ? fullId : null       // full by voice: the whole Nandi window
  const fullwinRef = useRef(false)
  fullwinRef.current = !!fullwinId

  // ── Stage size (not while a card fills the window: the others keep their boxes meanwhile) ──
  useLayoutEffect(() => {
    const el = rootRef.current
    const ro = new ResizeObserver(([entry]) => {
      if (fullwinRef.current) return
      const { width, height } = entry.contentRect
      setSize(s => (Math.abs(s.w - width) < 0.5 && Math.abs(s.h - height) < 0.5 ? s : { w: width, h: height }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // ── Cards that are gone leave nothing behind ──
  useLayoutEffect(() => {
    const here = new Set(ordered.map(i => i.id))
    const keep = (was) => (Object.keys(was).some(id => !here.has(id))
      ? Object.fromEntries(Object.entries(was).filter(([id]) => here.has(id))) : was)
    setMeasured(keep)
    setManual(keep)
    for (const id of [...hovered.current]) if (!here.has(id)) hovered.current.delete(id)
    for (const id of [...touched.current.keys()]) if (!here.has(id)) touched.current.delete(id)
  }, [idsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const manualKey = Object.keys(manual).sort().join('\n')
  const seenRef = useRef(null)                          // the arrangement he sees: the next one starts from it

  // ── What he asked for ("the camera larger, to the left"): the layout does it, also with a card he had moved by hand ──
  const wishKey = ordered.map(i => `${seatOf(i.id).size || ''} ${seatOf(i.id).side || ''}`).join('\n')
  const wishes = useRef(new Map())
  useLayoutEffect(() => {
    const now = new Map(ordered.map(i => [i.id, `${seatOf(i.id).size || ''} ${seatOf(i.id).side || ''}`]))
    const asked = [...now].filter(([id, wish]) => wish !== ' ' && wish !== wishes.current.get(id)).map(([id]) => id)
    wishes.current = now
    if (asked.length) setManual(was => (asked.some(id => was[id]) ? Object.fromEntries(Object.entries(was).filter(([id]) => !asked.includes(id))) : was))
  }, [idsKey, wishKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!view.arranged) return
    setManual({})
    seenRef.current = null
  }, [view.arranged])

  // ── The layout ──
  const tiles = useMemo(() => new Map(narrow ? [] : ordered.map((i) => {
    const { size: large, side } = seatOf(i.id)
    return [i.id, tileOf(i, measured[i.id], ruleOf(i.rule).weight, { words: i.words, size: large, side })]
  })), [narrow, ordered, measured, wishKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Small cards take no place; while there are any, their row at the bottom is kept free.
  const open = ordered.filter(i => !isSmall(seatOf(i.id)))
  const room = { w: size.w, h: open.length < ordered.length ? Math.max(0, size.h - TRAY_H) : size.h, corner }
  const besideW = corner ? Math.max(MIN_W, size.w - corner.w - LARGE.gap) : size.w      // what the Nandi box leaves beside it
  const planRef = useRef({ key: '', plan: null, arranged: view.arranged })     // the one in use
  const still = pressed || !!fullwinId                  // nothing moves now (or nothing of it shows)
  const auto = open.filter(i => !manual[i.id]).map(i => tiles.get(i.id)).filter(Boolean)
  const key = narrow || size.w <= 0 ? '' : JSON.stringify([auto, room, view.arranged])
  const plan = useMemo(() => {
    const had = planRef.current
    if (!key || key === had.key || (still && had.plan)) return key ? had.plan : null
    // "Arrange": as if they had all just come
    const was = view.arranged === had.arranged ? seenRef.current : null
    const since = Date.now() - TOUCHED_MS
    const now = arrange(auto.map(t => (was && touched.current.get(t.id) > since ? { ...t, held: true } : t)), room, LARGE, was)
    planRef.current = { key, plan: now, arranged: view.arranged }
    return now
  }, [key, still]) // eslint-disable-line react-hooks/exhaustive-deps
  // A new text is measured, and laid out again by that, before anything of it is painted.
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => { seenRef.current = plan })
    return () => cancelAnimationFrame(frame)
  }, [plan])

  const under = auto.length ? !!plan?.under : null
  useLayoutEffect(() => { onUnder?.(under) }, [under, onUnder])
  useEffect(() => {
    if (!fullwinId && size.w > 0) onRoom?.(narrow ? Infinity : cardsFor(size.w, size.h), !!narrow)
  }, [narrow, size, fullwinId, onRoom])
  useEffect(() => {
    if (!pressed) return undefined
    const up = () => setPressed(false)
    const ends = ['pointerup', 'pointercancel', 'blur']
    for (const e of ends) window.addEventListener(e, up)
    return () => { for (const e of ends) window.removeEventListener(e, up) }
  }, [pressed])

  // ── What the windows (memoised) call: one stable object ──
  const live = useRef({})
  live.current = { size, besideW, view, manual, fsId, narrow, act, onRaise }
  const api = useMemo(() => {
    const el = (id) => rootRef.current?.querySelector(winSelector(id))
    const seat = (id) => live.current.view.seats.get(id) || FRESH
    const say = (what, id) => live.current.act([{ do: what, ids: [id] }])
    return {
      el, seat, say,
      bounds: () => ({ w: live.current.besideW, h: live.current.size.h }),
      raise: (id) => { if (!live.current.narrow) live.current.onRaise(id) },   // in the list it would jump away from the finger
      touch: (id) => { touched.current.set(id, Date.now()) },
      hover: (id, on) => { if (on) hovered.current.add(id); else hovered.current.delete(id) },
      toggleMax: (id) => {
        say(seat(id).state === 'open' ? 'max' : 'restore', id)
        rootRef.current?.scrollTo?.({ top: 0 })
      },
      toggleLock: (id) => say(seat(id).locked ? 'unlock' : 'lock', id),
      // The button: the browser's own full screen (allowed after a click); again leaves it.
      toggleFull: (id) => {
        if (live.current.fsId === id) { document.exitFullscreen?.().catch(() => {}); return }
        if (seat(id).state === 'full') { say('restore', id); return }
        const node = el(id)
        if (typeof node?.requestFullscreen === 'function') node.requestFullscreen().catch(() => say('full', id))
        else say('full', id)
      },
      // Called when a drag or resize starts (the window becomes manual at the rect it has now, so a
      // re-tile mid-drag cannot move it), and when it ends.
      place: (id, r) => {
        const { besideW: W, size: { h: H } } = live.current
        setManual(m => ({ ...m, [id]: { ...r, W, H } }))
      },
      // Its text is this high at this width (components/Fit.jsx).
      measure: (id, need, about, fresh) => setMeasured((was) => {
        const now = withNeed(was[id], need, about, fresh)
        return now === was[id] ? was : { ...was, [id]: now }
      }),
    }
  }, [])

  // ── The browser's own full screen (Esc there is the browser's) ──
  // It and the desk say the same: entered or left here → an act; the desk says "no longer" (a question
  // came, "exit full screen" said) → the browser leaves.
  useEffect(() => {
    const onChange = () => {
      const node = document.fullscreenElement
      const id = node && rootRef.current?.contains(node) ? node.getAttribute('data-win') : null
      const was = live.current.fsId
      live.current.fsId = id
      setFsId(id)
      if (id && api.seat(id).state !== 'full') api.say('full', id)
      if (was && was !== id && api.seat(was).state === 'full') api.say('restore', was)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [api])
  const fills = fsId || fullwinId
  useLayoutEffect(() => {
    if (!fills) { setWhole(null); return undefined }
    const measure = () => setWhole({ w: window.innerWidth, h: window.innerHeight })
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [fills])
  const fsIsFull = !!fsId && seatOf(fsId).state === 'full'
  const fsWasFull = useRef(false)
  useEffect(() => {
    if (fsId && fsWasFull.current && !fsIsFull && document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    fsWasFull.current = fsIsFull
  }, [fsId, fsIsFull])

  const autoArrange = useCallback(() => { live.current.act([{ do: 'arrange' }]) }, [])

  useImperativeHandle(ref, () => ({
    held: (id) => {
      if (hovered.current.has(id) || live.current.manual[id]) return true
      const el = api.el(id)
      if (!el) return false
      const focus = document.activeElement
      if (focus && el !== focus && el.contains(focus)) return true
      return [...el.querySelectorAll('video, audio')].some(m => !m.paused && !m.ended && !m.loop && !m.srcObject)
    },
    autoArrange,
    reveal: (id) => api.el(id)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }),
  }), [api, autoArrange])

  const arranged = !!maxId || manualKey !== '' || wishKey.trim() !== ''
  useEffect(() => { onArrangedChange?.(arranged) }, [arranged, onArrangedChange])

  // A window's rect: the whole window (full by voice), all beside the Nandi box (maximised), by hand (scaled
  // to what the stage is now), or its box in the layout. null: it has none yet (he holds the button down).
  const rectOf = (item) => {
    const id = item.id
    if (fullwinId === id) return { x: 0, y: 0, ...(whole || size) }
    if (fullId === id || maxId === id) return { x: 0, y: 0, w: besideW, h: size.h }
    const m = manual[id]
    if (m) {
      const sx = m.W ? besideW / m.W : 1, sy = m.H ? size.h / m.H : 1
      const w = clamp(m.w * sx, MIN_W, Math.max(MIN_W, besideW))
      const h = clamp(m.h * sy, MIN_H, Math.max(MIN_H, size.h))
      return { x: clamp(m.x * sx, KEEP_VISIBLE - w, besideW - KEEP_VISIBLE), y: clamp(m.y * sy, 0, Math.max(0, size.h - HEAD)), w, h }
    }
    return plan?.boxes.get(id) || null
  }
  // How its text stands in that box. A PDF, and a file that is still loading, says nothing of itself: normal letters.
  const lettersOf = (item, r) => {
    const tile = tiles.get(item.id)
    if (!r || !tile || tile.kind === 'picture') return null
    const box = (fsId === item.id && whole) || r
    return tile.kind === 'text' ? lettersIn(tile, box.w, box.h) : { s: 1, col: Math.max(1, box.w - 34), cols: 1 }
  }

  const chips = ordered.filter(i => view.seats.has(i.id) && isSmall(seatOf(i.id)))
  const empty = ordered.length === 0
  const onlyChips = !empty && ordered.every(i => isSmall(seatOf(i.id)))
  const cls = ['stage', narrow && 'stage--list', empty && 'stage--empty',
    onlyChips && 'stage--chips', fullwinId && 'stage--fullwin'].filter(Boolean).join(' ')
  return (
    <div ref={rootRef} className={cls} aria-label="What Nandi is showing" aria-hidden={empty}
      onPointerDownCapture={() => setPressed(true)}>
      <div className="stage__inner">
        {ordered.map((item) => {
          const seat = seatOf(item.id)
          const small = isSmall(seat)
          const rank = view.order.indexOf(item.id)
          const r = narrow || small ? null : rectOf(item)
          const text = lettersOf(item, r)
          return (
            <StageWindow
              key={item.id}
              item={item}
              x={r ? Math.round(r.x) : 0}
              y={r ? Math.round(r.y) : 0}
              w={r ? Math.round(r.w) : 0}
              h={r ? Math.round(r.h) : 0}
              z={10 + Math.max(0, rank) + (maxId === item.id ? 100 : 0) + (fullwinId === item.id ? 200 : 0)}
              order={narrow ? -rank : 0}
              waiting={!r && !narrow && !small}
              s={text ? text.s : 0}
              col={text ? text.col : 0}
              cols={text ? text.cols : 0}
              n={view.numbered ? seat.n : 0}
              locked={seat.locked}
              isFront={view.front === item.id && view.open > 1}
              isMax={seat.state === 'max'}
              isMin={small}
              isFull={seat.state === 'full' || fsId === item.id}
              isFullwin={fullwinId === item.id}
              isManual={!!manual[item.id]}
              leaving={view.closing.has(item.id)}
              narrow={!!narrow}
              renderContent={renderContent}
              api={api}
            />
          )
        })}
      </div>
      {chips.length > 0 && (
        <div className="stage__tray" aria-label="Small cards">
          {chips.map(item => (
            <Chip key={item.id} item={item} n={view.numbered ? seatOf(item.id).n : 0} locked={seatOf(item.id).locked} api={api} />
          ))}
        </div>
      )}
    </div>
  )
})

/** A small card: its number and name; a click brings it back. */
function Chip({ item, n, locked, api }) {
  const name = item.name || item.title
  return (
    <span className={`stage__chip${waits(item) ? ' stage__chip--alert' : ''}`}>
      <button className="stage__chip-open" onClick={() => api.say('restore', item.id)}
        title={waits(item) ? `Needs your answer: ${name}` : `Bring back: ${name}`}>
        <Mark n={n} /><span>{name}</span>{locked && <Icon d={ICON.lock} />}
      </button>
      {!waits(item) && (
        <button className="stage__chip-x" onClick={() => api.say('close', item.id)} aria-label={`Close ${name}`} title="Close">
          <Icon d={ICON.close} />
        </button>
      )}
    </span>
  )
}

/** Its body is one text, which fills the card. A file does that itself (FileViewer.jsx), Dak and pictures do not. */
const isOneText = (item) => item.type !== 'dak' && (item.type !== 'vision' || item.kind === 'compact')

/**
 * One card on the stage. Re-renders only when its item, rect, letters, z or flags change; its body
 * (renderContent) only when its item changes. Dragging writes the DOM directly and commits to state on
 * release, so nothing re-renders per move.
 */
const StageWindow = memo(function StageWindow({
  item, x, y, w, h, z, order, waiting, s, col, cols, n, locked, isFront, isMax, isMin, isFull, isFullwin, isManual, leaving, narrow,
  renderContent, api,
}) {
  const elRef = useRef(null)
  const drag = useRef(null)
  const content = useMemo(() => renderContent(item), [renderContent, item])
  const fit = useMemo(() => (col ? { s, col, cols, w, measure: (...m) => api.measure(item.id, ...m) } : null),
    [s, col, cols, w, api, item.id])

  // Its first box is set at once: what it was before its text was measured is not worth gliding from.
  useLayoutEffect(() => {
    const el = elRef.current
    el.dataset.fresh = '1'
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { delete el.dataset.fresh }) })
    return () => cancelAnimationFrame(frame)
  }, [])

  // ── Small: what plays in it stops, and goes on when it is back ──
  const paused = useRef([])
  useEffect(() => {
    if (isMin) {
      paused.current = [...elRef.current.querySelectorAll('video, audio')].filter(m => !m.paused)
      for (const m of paused.current) m.pause()
    } else {
      for (const m of paused.current.splice(0)) if (m.isConnected) m.play?.()?.catch?.(() => {})
    }
  }, [isMin])

  // ── Move by the title bar ──
  const onHeadDown = (e) => {
    if (narrow || isMax || isFull || e.button !== 0 || e.target.closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { mode: 'move', sx: e.clientX, sy: e.clientY, x, y, w, h, nx: x, ny: y, moved: false }
  }
  // ── Resize by the corner ──
  const onGripDown = (e) => {
    if (narrow || e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { mode: 'size', sx: e.clientX, sy: e.clientY, x, y, w, h, nw: w, nh: h, moved: false,
                     aspect: Math.max(0.1, w / Math.max(1, h - HEAD)) }
  }
  const onMove = (e) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy
    if (!d.moved) {
      if (Math.hypot(dx, dy) < DRAG_PX) return
      d.moved = true
      elRef.current.dataset.moving = '1'      // no transition while dragging (not a React-managed attribute)
      api.place(item.id, { x: d.x, y: d.y, w: d.w, h: d.h })
    }
    const b = api.bounds()
    const el = elRef.current
    if (d.mode === 'move') {
      d.nx = clamp(d.x + dx, KEEP_VISIBLE - d.w, b.w - KEEP_VISIBLE)
      d.ny = clamp(d.y + dy, 0, Math.max(0, b.h - HEAD))
      el.style.transform = `translate3d(${Math.round(d.nx)}px, ${Math.round(d.ny)}px, 0)`
    } else {
      let nw = clamp(d.w + dx, MIN_W, Math.max(MIN_W, b.w - d.x))
      let nh
      if (item.kind === 'media' && !e.shiftKey) {
        // A picture keeps its shape unless Shift is held.
        nh = nw / d.aspect + HEAD
        const room = Math.max(MIN_H, b.h - d.y)
        if (nh > room) { nh = room; nw = (nh - HEAD) * d.aspect }
      } else {
        nh = clamp(d.h + dy, MIN_H, Math.max(MIN_H, b.h - d.y))
      }
      d.nw = nw; d.nh = nh
      el.style.width = `${Math.round(nw)}px`
      el.style.height = `${Math.round(nh)}px`
    }
  }
  const onUp = () => {
    const d = drag.current
    drag.current = null
    if (!d?.moved) return
    delete elRef.current.dataset.moving
    api.place(item.id, d.mode === 'move'
      ? { x: Math.round(d.nx), y: Math.round(d.ny), w: d.w, h: d.h }
      : { x: d.x, y: d.y, w: Math.round(d.nw), h: Math.round(d.nh) })
  }

  const style = narrow
    ? { order, '--aspect': item.kind === 'media' && item.aspect ? item.aspect : undefined }
    : { transform: `translate3d(${x}px, ${y}px, 0)`, width: `${w}px`, height: `${h}px`, zIndex: z, visibility: waiting ? 'hidden' : undefined }
  const cls = ['win', `win--${item.kind}`, item.alert && 'win--alert', isFront && 'win--front', isMax && 'win--max',
    isManual && 'win--manual', isMin && 'win--min', isFullwin && 'win--fullwin',
    !narrow && !isFull && w < SLIM_W && 'win--slim', leaving && 'win--leaving'].filter(Boolean).join(' ')

  // The buttons that mean something for this type of card.
  const rule = ruleOf(item.rule)
  const big = item.kind !== 'compact'                            // an audio clip or a key has nothing to enlarge
  const folds = rule.on_clear === 'fold'                         // Dak: small and closed are the same
  const button = (what, icon, title, onClick, on = false) => (
    <button key={what} className={`win__btn${on ? ' win__btn--on' : ''}`} onClick={onClick} title={title}
      aria-label={`${title}: ${item.title}`} aria-pressed={what === 'lock' ? on : undefined}>
      <Icon d={icon} />
    </button>
  )
  return (
    <section
      ref={elRef}
      data-win={item.id}
      className={cls}
      style={style}
      aria-label={item.title}
      aria-hidden={isMin || undefined}
      onPointerDownCapture={() => { api.touch(item.id); api.raise(item.id) }}
      onWheelCapture={() => api.touch(item.id)}
      onKeyDownCapture={() => api.touch(item.id)}
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') api.hover(item.id, true) }}
      onPointerLeave={() => api.hover(item.id, false)}
    >
      <header className="win__head"
        onPointerDown={onHeadDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onDoubleClick={(e) => { if (!narrow && big && !e.target.closest('button')) api.toggleMax(item.id) }}>
        <Mark n={n} />
        <h2 className="win__title" title={item.title}>{item.title}</h2>
        {item.source && <span className="win__source" title={item.source}>{item.source}</span>}
        {/* A click here does not take the focus: a card with the focus inside is held, and would not close by itself. */}
        <div className="win__btns" onMouseDown={(e) => e.preventDefault()}>
          {rule.lock !== 'none' && button('lock', locked ? ICON.lock : ICON.unlock,
            locked ? 'Unlock' : rule.lock === 'timed' ? 'Lock (5 minutes at most)' : 'Lock (it stays until you unlock it)',
            () => api.toggleLock(item.id), locked)}
          {!isFull && !folds && button('min', ICON.min, waits(item) ? 'Later (it waits below)' : 'Minimise', () => api.say('minimise', item.id))}
          {!narrow && !isFull && big && button('max', isMax ? ICON.unmax : ICON.max, isMax ? 'Restore size' : 'Maximise', () => api.toggleMax(item.id))}
          {big && button('full', isFull ? ICON.unfull : ICON.full, isFull ? 'Leave full screen (Esc)' : 'Full screen (Esc leaves)', () => api.toggleFull(item.id))}
          {!waits(item) && button('close', ICON.close, 'Close', () => api.say('close', item.id))}
        </div>
      </header>
      <div className="win__body">
        <FitContext.Provider value={fit}>{isOneText(item) ? <Fit>{content}</Fit> : content}</FitContext.Provider>
      </div>
      {!narrow && !isMax && !isFull && (
        <div className="win__grip" title="Drag to resize (Shift: free shape)" aria-hidden="true"
          onPointerDown={onGripDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
      )}
    </section>
  )
})

export default Stage
