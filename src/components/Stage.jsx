import React, {
  forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
} from 'react'
import { isSmall, ruleOf } from '../lib/stage/rules.ts'
import { HEAD, fitOf, fitRect, layoutTiles, tileSpec } from '../lib/tiling.js'

const GAP = 10
const DRAG_PX = 4             // a press that moves less than this is a click
const MIN_W = 200
const MIN_H = HEAD + 90
const KEEP_VISIBLE = 80       // px of a dragged window that must stay on the stage
const TRAY_H = 44             // the row of small cards at the bottom right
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
 *   auto        cards tile themselves over the stage (lib/tiling.js): each gets a place, and takes what
 *               it needs of it: a picture or video its own shape (no black bars), a card its content's
 *               height (measured here), a document the whole place
 *   by hand     drag a title bar to move a card, its corner to resize it; it then stays where you put
 *               it, floating, while the others keep tiling. Auto-arrange (O) puts every card back.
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
 * onArrangedChange(bool)  true while a card is moved/resized by hand or maximised (so Auto-arrange is
 *                         worth offering)
 * ref             held(id) → he has his hand on it: hovered, moved by hand, focus inside, a clip playing
 *                 autoArrange(), reveal(id): scroll to it (the narrow list)
 */
const Stage = forwardRef(function Stage({ items, view, renderContent, act, onRaise, narrow, onArrangedChange }, ref) {
  const rootRef = useRef(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [manual, setManual] = useState({})          // id → { x, y, w, h, W, H } (px at stage size W×H)
  const [fsId, setFsId] = useState(null)            // the browser's own full screen (the button)
  const [sizes, setSizes] = useState({})            // id → the height its content needs (content-sized windows)
  const hovered = useRef(new Set())

  const seatOf = (id) => view.seats.get(id) || view.closing.get(id) || FRESH

  // ── The order cards first appeared in (render and tiling order) ──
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

  // ── Stage size ──
  useLayoutEffect(() => {
    const el = rootRef.current
    const ro = new ResizeObserver(([entry]) => {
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
    setSizes(keep)
    setManual(keep)
    for (const id of [...hovered.current]) if (!here.has(id)) hovered.current.delete(id)
  }, [idsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Auto layout (memoised on what changes it) ──
  // Small cards take no place; while there are any, their row at the bottom is kept free.
  const smallKey = ordered.filter(i => isSmall(seatOf(i.id))).map(i => i.id).join('\n')
  const specKey = ordered.map(i => `${i.id}|${i.kind}|${i.aspect ? i.aspect.toFixed(3) : ''}`).join('\n')
  const manualKey = Object.keys(manual).sort().join('\n')
  const layout = useMemo(() => {
    if (narrow) return null
    const small = new Set(smallKey ? smallKey.split('\n') : [])
    const auto = ordered.filter(i => !manual[i.id] && !small.has(i.id)).map(tileSpec)
    const room = small.size ? { w: size.w, h: Math.max(0, size.h - TRAY_H) } : size
    return layoutTiles(auto, room, { gap: GAP })
  }, [narrow, size, specKey, manualKey, smallKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const contentH = layout ? Math.max(size.h, layout.contentH) : size.h
  const inState = (state) => ordered.find(i => seatOf(i.id).state === state)?.id || null
  const maxId = inState('max')
  const fullId = inState('full')
  const fullwinId = fullId !== fsId ? fullId : null       // full by voice: the whole Nandi window

  // ── What the windows (memoised) call: one stable object ──
  const live = useRef({})
  live.current = { size, contentH, view, manual, fsId, narrow, act, onRaise }
  const api = useMemo(() => {
    const el = (id) => rootRef.current?.querySelector(winSelector(id))
    const seat = (id) => live.current.view.seats.get(id) || FRESH
    const say = (what, id) => live.current.act([{ do: what, ids: [id] }])
    return {
      el, seat, say,
      bounds: () => ({ w: live.current.size.w, h: live.current.contentH }),
      raise: (id) => { if (!live.current.narrow) live.current.onRaise(id) },   // in the list it would jump away from the finger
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
        const { w: W, h: H } = live.current.size
        setManual(m => ({ ...m, [id]: { ...r, W, H } }))
      },
      // A content-sized window's whole height (title bar, padding and border included).
      measure: (id, need) => setSizes(s => (Math.abs((s[id] || 0) - need) < 1 ? s : { ...s, [id]: need })),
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
  const fsIsFull = !!fsId && seatOf(fsId).state === 'full'
  const fsWasFull = useRef(false)
  useEffect(() => {
    if (fsId && fsWasFull.current && !fsIsFull && document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    fsWasFull.current = fsIsFull
  }, [fsId, fsIsFull])

  const autoArrange = useCallback(() => {
    setManual({})
    const big = [...live.current.view.seats].find(([, s]) => s.state === 'max')
    if (big) api.say('restore', big[0])
  }, [api])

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

  const arranged = !!maxId || manualKey !== ''
  useEffect(() => { onArrangedChange?.(arranged) }, [arranged, onArrangedChange])

  // A window's rect: full window or maximised, manual (scaled to the stage's current size), or tiled
  // and fitted to what it shows.
  const rectOf = (item) => {
    const id = item.id
    if (fullId === id || maxId === id) return { x: 0, y: rootRef.current?.scrollTop || 0, w: size.w, h: size.h }
    const m = manual[id]
    if (m) {
      const sx = m.W ? size.w / m.W : 1, sy = m.H ? size.h / m.H : 1
      const w = clamp(m.w * sx, MIN_W, Math.max(MIN_W, size.w))
      const h = clamp(m.h * sy, MIN_H, Math.max(MIN_H, contentH))
      return { x: clamp(m.x * sx, KEEP_VISIBLE - w, size.w - KEEP_VISIBLE), y: clamp(m.y * sy, 0, Math.max(0, contentH - HEAD)), w, h }
    }
    const slot = layout?.rects.get(id)
    if (!slot) return { x: 0, y: 0, w: Math.min(size.w, 480), h: Math.min(size.h, 320) }
    return fitRect(slot, fitOf(item), { aspect: item.aspect, need: sizes[id] })
  }

  const chips = ordered.filter(i => view.seats.has(i.id) && isSmall(seatOf(i.id)))
  const empty = ordered.length === 0
  const onlyChips = !empty && ordered.every(i => isSmall(seatOf(i.id)))
  const cls = ['stage', narrow && 'stage--list', layout?.overflow && 'stage--scroll', empty && 'stage--empty',
    onlyChips && 'stage--chips', fullwinId && 'stage--fullwin'].filter(Boolean).join(' ')
  return (
    <div ref={rootRef} className={cls} aria-label="What Nandi is showing" aria-hidden={empty}>
      <div className="stage__inner" style={narrow ? undefined : { height: contentH }}>
        {ordered.map((item) => {
          const seat = seatOf(item.id)
          const small = isSmall(seat)
          const rank = view.order.indexOf(item.id)
          const r = narrow || small ? null : rectOf(item)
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
              fit={fitOf(item).mode}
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

/**
 * One card on the stage. Re-renders only when its item, rect, z or flags change; its body
 * (renderContent) only when its item changes. Dragging writes the DOM directly and commits to state on
 * release, so nothing re-renders per move. A content-sized window (fit 'content') measures its
 * content's own height and reports it (api.measure), so the stage can make it just that tall.
 */
const StageWindow = memo(function StageWindow({
  item, x, y, w, h, z, order, fit, n, locked, isFront, isMax, isMin, isFull, isFullwin, isManual, leaving, narrow, renderContent, api,
}) {
  const elRef = useRef(null)
  const fitRef = useRef(null)
  const drag = useRef(null)
  const content = useMemo(() => renderContent(item), [renderContent, item])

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

  // ── Its content's own height (content-sized windows) ──
  const measuring = fit === 'content' && !narrow
  useLayoutEffect(() => {
    if (!measuring) return undefined
    const inner = fitRef.current
    const body = inner?.parentElement
    const win = elRef.current
    if (!inner || !body || !win) return undefined
    let first = true
    const report = () => {
      if (!win.offsetParent && !inner.offsetHeight) return          // small: nothing to measure
      const cs = getComputedStyle(body)
      const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
      const border = win.offsetHeight - win.clientHeight
      // Layout sizes (offsetHeight), not what is on screen: the window pops in scaled down, and a
      // size read from the screen during that would come out short. +1 for the rounding.
      const need = inner.offsetHeight + Math.ceil(pad) + HEAD + border + 1
      if (first) {
        // Its first size is set at once, not animated from the place's height.
        first = false
        win.dataset.fitting = '1'
        requestAnimationFrame(() => { delete win.dataset.fitting })
      }
      api.measure(item.id, need)
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [measuring, api, item.id])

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
    : { transform: `translate3d(${x}px, ${y}px, 0)`, width: `${w}px`, height: `${h}px`, zIndex: z }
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
      onPointerDownCapture={() => api.raise(item.id)}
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
        {measuring ? <div className="win__fit" ref={fitRef}>{content}</div> : content}
      </div>
      {!narrow && !isMax && !isFull && (
        <div className="win__grip" title="Drag to resize (Shift: free shape)" aria-hidden="true"
          onPointerDown={onGripDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
      )}
    </section>
  )
})

export default Stage
