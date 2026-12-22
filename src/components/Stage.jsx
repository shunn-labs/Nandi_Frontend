import React, {
  forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
} from 'react'
import { HEAD, fitOf, fitRect, layoutTiles, tileSpec } from '../lib/tiling.js'

const GAP = 10
const LEAVE_MS = 180          // the fade-out before a closed window is removed
const DRAG_PX = 4             // a press that moves less than this is a click
const MIN_W = 200
const MIN_H = HEAD + 90
const KEEP_VISIBLE = 80       // px of a dragged window that must stay on the stage
const TICK_MS = 500           // how often windows that close by themselves are checked
const GRACE_MS = 10000        // a window you stop holding stays at least this long
const TRAY_H = 44             // the row of minimised windows at the bottom right

// Dev only: shorten every auto-close time (localStorage nandi_autoclose_scale,
// e.g. 0.05), so the behaviour can be tested without waiting minutes.
function closeScale() {
  if (!import.meta.env.DEV) return 1
  try { return Number(localStorage.getItem('nandi_autoclose_scale')) || 1 } catch { return 1 }
}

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
}

const winSelector = (id) => `[data-win="${CSS.escape(id)}"]`

/**
 * The stage: everything Nandi shows, as pop-up windows that share the space.
 *
 *   auto        windows tile themselves over the stage (lib/tiling.js): each gets a place, and
 *               takes what it needs of it: a picture or video its own shape (no black bars), a
 *               card its content's height (measured here), a document the whole place
 *   manual      drag a title bar to move a window, its corner to resize it; it then stays where
 *               you put it, floating, while the others keep tiling. Auto-arrange (O) puts every
 *               window back.
 *   minimise    the window waits as a chip at the bottom right; a click brings it back
 *   maximise    the button or a double-click on the title bar: the whole stage
 *   full screen the button: the browser's own full screen (the whole monitor; Esc leaves).
 *               By voice (windowDo): the whole Nandi window, nothing else of Nandi showing
 *               (a browser allows the monitor only after a click); Esc leaves.
 *   close       ✕ (Esc closes the front window; Esc Esc clears the stage)
 *
 * Narrow screens get a scrolling list instead (no dragging).
 *
 * Windows that close by themselves (item.closeMs; useStageItems sets it for
 * answers, notifications, snapshots, files, clips, answered prompts and
 * finished jobs — never live views) close through the same fade as ✕, once
 * their time is up. A window you are holding stays: hovered, with focus
 * inside, moved or resized by hand, maximised, minimised or full screen; when
 * you let go it gets at least GRACE_MS more. With item.closeAfterSpeech the
 * count starts only once Nandi has stopped speaking (`speaking`).
 *
 * Why it does not blink: windows are memoised on their item (useStageItems
 * keeps an unchanged item the same object), keyed by id and rendered in the
 * order they first appeared — never re-sorted, because moving a DOM node
 * reloads an iframe (a PDF) and restarts media. Front-to-back is z-index only.
 * The entrance is a CSS animation that runs once, when the node mounts.
 *
 * items           [{ id, kind, aspect, title, source, alert, ... }] (useStageItems)
 * renderContent   item → the window's body (memoised per item)
 * onClose(id), onClear()
 * onArrangedChange(bool)  true while a window is moved/resized by hand or
 *                         maximised (so Auto-arrange is worth offering)
 * speaking        Nandi is talking (answers wait for her to finish)
 * ref             closeTop() → bool, focus(id), autoArrange(),
 *                 close(ids) — fade out and close now,
 *                 expire(ids) — close as soon as they are not held,
 *                 touch(id) — restart a window's time, order() → ids back → front,
 *                 windowDo(ids, 'minimise' | 'maximise' | 'fullscreen' | 'restore') → how many changed,
 *                 leaveFull() → true when it left full screen (Esc)
 */
const Stage = forwardRef(function Stage({ items, renderContent, onClose, onClear, narrow, onArrangedChange, speaking = false }, ref) {
  const rootRef = useRef(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [manual, setManual] = useState({})          // id → { x, y, w, h, W, H } (px at stage size W×H)
  const [maxId, setMaxId] = useState(null)
  const [fullId, setFullId] = useState(null)        // full window (voice): the whole Nandi window
  const [fsId, setFsId] = useState(null)            // the browser's own full screen (the button)
  const [minimised, setMinimised] = useState([])    // ids, in the order they were minimised
  const [sizes, setSizes] = useState({})            // id → the height its content needs (content-sized windows)
  const [zOrder, setZOrder] = useState([])          // back → front
  const [leaving, setLeaving] = useState(() => new Set())
  // Auto-close: id → when it closes (ms since epoch), and the windows hovered now.
  const deadlines = useRef(new Map())
  const hovered = useRef(new Set())
  // Asked to close (a new turn, a newer picture): goes as soon as it is not held.
  const expired = useRef(new Set())

  // ── The order windows first appeared in (render and tiling order) ──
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

  // ── The browser's own full screen (Esc there is the browser's) ──
  useEffect(() => {
    const onChange = () => {
      const el = document.fullscreenElement
      setFsId(el && rootRef.current?.contains(el) ? el.getAttribute('data-win') : null)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // ── Windows coming and going ──
  const prevIds = useRef([])
  useLayoutEffect(() => {
    const ids = ordered.map(i => i.id)
    const now = new Set(ids)
    const before = new Set(prevIds.current)
    const added = ids.filter(id => !before.has(id))
    prevIds.current = ids
    // New windows pop up in front; a maximised window makes way so they are seen. A full-screen one
    // stays (only an Allow card breaks in, below).
    setZOrder(z => {
      const kept = z.filter(id => now.has(id))
      return added.length || kept.length !== z.length ? [...kept, ...added] : z
    })
    if (added.length) setMaxId(null)
    else setMaxId(m => (m && !now.has(m) ? null : m))
    setFullId(f => (f && !now.has(f) ? null : f))
    setMinimised(m => (m.some(id => !now.has(id)) ? m.filter(id => now.has(id)) : m))
    setSizes(s => {
      const gone = Object.keys(s).filter(id => !now.has(id))
      if (!gone.length) return s
      const next = { ...s }
      for (const id of gone) delete next[id]
      return next
    })
    setManual(m => {
      const gone = Object.keys(m).filter(id => !now.has(id))
      if (!gone.length) return m
      const next = { ...m }
      for (const id of gone) delete next[id]
      return next
    })
    setLeaving(l => {
      const gone = [...l].filter(id => !now.has(id))
      if (!gone.length) return l
      const next = new Set(l)
      for (const id of gone) next.delete(id)
      return next
    })
  }, [idsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // An approval that opens comes to the front, un-maximising the stage (and leaving full screen).
  const alertKey = ordered.filter(i => i.alert).map(i => i.id).join('\n')
  const prevAlerts = useRef('')
  useLayoutEffect(() => {
    const before = new Set(prevAlerts.current.split('\n'))
    prevAlerts.current = alertKey
    const fresh = alertKey ? alertKey.split('\n').filter(id => !before.has(id)) : []
    if (!fresh.length) return
    setMaxId(null)
    setFullId(null)
    if (document.fullscreenElement && rootRef.current?.contains(document.fullscreenElement)) document.exitFullscreen?.().catch(() => {})
    setMinimised(m => (m.some(id => fresh.includes(id)) ? m.filter(id => !fresh.includes(id)) : m))
    setZOrder(z => [...z.filter(id => !fresh.includes(id)), ...fresh])
  }, [alertKey])

  // ── Auto layout (memoised on what changes it) ──
  // Minimised windows take no place; while there are any, their chips keep the bottom row.
  const minKey = minimised.join('\n')
  const specKey = ordered.map(i => `${i.id}|${i.kind}|${i.aspect ? i.aspect.toFixed(3) : ''}`).join('\n')
  const manualKey = Object.keys(manual).sort().join('\n')
  const layout = useMemo(() => {
    if (narrow) return null
    const min = new Set(minimised)
    const auto = ordered.filter(i => !manual[i.id] && !min.has(i.id)).map(tileSpec)
    const room = min.size ? { w: size.w, h: Math.max(0, size.h - TRAY_H) } : size
    return layoutTiles(auto, room, { gap: GAP })
  }, [narrow, size, specKey, manualKey, minKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const contentH = layout ? Math.max(size.h, layout.contentH) : size.h

  // ── What the windows (memoised) call: one stable object ──
  const live = useRef({})
  live.current = { size, contentH, zOrder, onClose, ordered, leaving, manual, maxId, fullId, fsId, minimised, speaking }
  const api = useMemo(() => {
    const front = (id) => setZOrder(z => (z[z.length - 1] === id ? z : [...z.filter(x => x !== id), id]))
    const el = (id) => rootRef.current?.querySelector(winSelector(id))
    const exitBrowserFull = (id) => {
      if (live.current.fsId === id && document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    }
    const a = {
      bounds: () => ({ w: live.current.size.w, h: live.current.contentH }),
      focus: front,
      toggleMax: (id) => {
        if (live.current.fullId === id) { setFullId(null); return }
        setMaxId(m => (m === id ? null : id))
        front(id)
        rootRef.current?.scrollTo?.({ top: 0 })
      },
      close: (id) => {
        deadlines.current.delete(id)
        expired.current.delete(id)
        exitBrowserFull(id)
        setLeaving(l => new Set(l).add(id))
        setTimeout(() => live.current.onClose(id), LEAVE_MS)
      },
      hover: (id, on) => { if (on) hovered.current.add(id); else hovered.current.delete(id) },
      // Called when a drag or resize starts: the window becomes manual at the
      // rect it has now, so a re-tile mid-drag cannot move it.
      beginManual: (id, r) => {
        const { w: W, h: H } = live.current.size
        setManual(m => ({ ...m, [id]: { ...r, W, H } }))
        setMaxId(m => (m === id ? null : m))
      },
      commitManual: (id, r) => {
        const { w: W, h: H } = live.current.size
        setManual(m => ({ ...m, [id]: { ...r, W, H } }))
      },
      // A content-sized window's whole height (title bar, padding and border included).
      measure: (id, need) => setSizes(s => (Math.abs((s[id] || 0) - need) < 1 ? s : { ...s, [id]: need })),
      // Minimised: a chip at the bottom right; its sound stops (a hidden video must not play on).
      minimise: (id) => {
        el(id)?.querySelectorAll('video, audio').forEach(m => { try { m.pause() } catch { /* not playing */ } })
        exitBrowserFull(id)
        setMaxId(m => (m === id ? null : m))
        setFullId(f => (f === id ? null : f))
        setMinimised(m => (m.includes(id) ? m : [...m, id]))
        setZOrder(z => (z[0] === id ? z : [id, ...z.filter(x => x !== id)]))   // "front" is now the next one
      },
      unminimise: (id) => {
        setMinimised(m => (m.includes(id) ? m.filter(x => x !== id) : m))
        front(id)
      },
      // The button: the browser's own full screen (allowed after a click); again leaves it.
      toggleFull: (id) => {
        const l = live.current
        if (l.fsId === id) { document.exitFullscreen?.().catch(() => {}); return }
        if (l.fullId === id) { setFullId(null); return }
        const node = el(id)
        front(id)
        if (node && typeof node.requestFullscreen === 'function') {
          node.requestFullscreen().catch(() => { setMaxId(null); setFullId(id) })
        } else {
          setMaxId(null)
          setFullId(id)
        }
      },
    }
    return a
  }, [])

  const autoArrange = useCallback(() => { setManual({}); setMaxId(null) }, [])

  // ── Windows that close by themselves ──
  const isHeld = useCallback((id) => {
    const l = live.current
    if (hovered.current.has(id) || l.manual[id] || l.maxId === id || l.fullId === id || l.fsId === id
        || l.minimised.includes(id)) return true
    const el = rootRef.current?.querySelector(winSelector(id))
    return !!(el && document.activeElement && el !== document.activeElement && el.contains(document.activeElement))
  }, [])
  const timed = ordered.some(i => i.closeMs)
  useEffect(() => {
    if (!timed) return undefined
    const tick = () => {
      const { ordered: list, leaving: l, speaking: talking } = live.current
      const now = Date.now()
      const scale = closeScale()
      const d = deadlines.current
      const present = new Set()
      for (const item of list) {
        present.add(item.id)
        if (!item.closeMs || l.has(item.id)) { if (!item.closeMs) d.delete(item.id); continue }
        const ms = item.closeMs * scale
        if (!d.has(item.id)) d.set(item.id, (item.closeFrom || now) + ms)
        if (item.closeAfterSpeech && talking && !expired.current.has(item.id)) {
          d.set(item.id, Math.max(d.get(item.id), now + ms))
          continue
        }
        if (isHeld(item.id)) { d.set(item.id, Math.max(d.get(item.id), now + GRACE_MS * scale)); continue }
        if (now >= d.get(item.id)) api.close(item.id)
      }
      for (const id of [...d.keys()]) if (!present.has(id)) d.delete(id)
      for (const id of [...expired.current]) if (!present.has(id)) expired.current.delete(id)
      for (const id of [...hovered.current]) if (!present.has(id)) hovered.current.delete(id)
    }
    const t = setInterval(tick, TICK_MS)
    return () => clearInterval(t)
  }, [timed, api, isHeld])

  useImperativeHandle(ref, () => ({
    closeTop: () => {
      const { zOrder: z, ordered: list, leaving: l, minimised: min } = live.current
      const open = new Set(list.map(i => i.id))
      const top = [...z].reverse().find(id => open.has(id) && !l.has(id) && !min.includes(id))
      if (!top) return false
      api.close(top)
      return true
    },
    focus: (id) => {
      if (live.current.minimised.includes(id)) api.unminimise(id)
      api.focus(id)
      const el = rootRef.current?.querySelector(winSelector(id))
      el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    },
    autoArrange,
    close: (ids) => {
      const open = new Set(live.current.ordered.map(i => i.id))
      for (const id of ids) if (open.has(id) && !live.current.leaving.has(id)) api.close(id)
    },
    expire: (ids) => {
      const now = Date.now()
      for (const id of ids) { deadlines.current.set(id, now); expired.current.add(id) }
    },
    touch: (id) => { deadlines.current.delete(id); expired.current.delete(id) },
    order: () => [...live.current.zOrder],
    // The brain's screen__control op=window ("make the video full screen", "minimise it",
    // "exit full screen"). Full screen by voice is the whole Nandi window: a browser lets a page
    // take the whole monitor only right after a click or a key.
    windowDo: (ids, act) => {
      const l = live.current
      const open = new Set(l.ordered.map(i => i.id))
      const list = (Array.isArray(ids) ? ids : []).filter(id => open.has(id) && !l.leaving.has(id))
      if (act === 'minimise') {
        for (const id of list) api.minimise(id)
        return list.length
      }
      if (act === 'maximise' || act === 'fullscreen') {
        const id = list[list.length - 1]          // of several (videos), the newest
        if (!id) return 0
        if (l.minimised.includes(id)) api.unminimise(id)
        if (l.fsId && l.fsId !== id) document.exitFullscreen?.().catch(() => {})
        if (act === 'maximise') { setFullId(null); setMaxId(id) } else { setMaxId(null); setFullId(id) }
        api.focus(id)
        rootRef.current?.scrollTo?.({ top: 0 })
        return 1
      }
      if (act === 'restore') {
        let n = 0
        for (const id of list) {
          if (l.minimised.includes(id)) { api.unminimise(id); n++ }
          if (l.maxId === id) { setMaxId(null); n++ }
          if (l.fullId === id) { setFullId(null); n++ }
          if (l.fsId === id) { document.exitFullscreen?.().catch(() => {}); n++ }
        }
        if (n) return n
        // Nothing of those was changed ("bring it back", "exit full screen" said of another window):
        // whatever is full screen leaves it, else the last one minimised comes back, else un-maximise.
        if (l.fullId) { setFullId(null); return 1 }
        if (l.fsId) { document.exitFullscreen?.().catch(() => {}); return 1 }
        if (l.minimised.length) { api.unminimise(l.minimised[l.minimised.length - 1]); return 1 }
        if (l.maxId) { setMaxId(null); return 1 }
        return 0
      }
      return 0
    },
    leaveFull: () => {
      if (!live.current.fullId) return false
      setFullId(null)
      return true
    },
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

  const empty = ordered.length === 0
  const minSet = new Set(minimised)
  return (
    <div ref={rootRef}
      className={`stage${narrow ? ' stage--list' : ''}${layout?.overflow ? ' stage--scroll' : ''}${empty ? ' stage--empty' : ''}${fullId ? ' stage--fullwin' : ''}`}
      aria-label="What Nandi is showing" aria-hidden={empty}>
      <div className="stage__inner" style={narrow ? undefined : { height: contentH }}>
        {ordered.map((item, i) => {
          const isMin = minSet.has(item.id)
          const r = narrow || isMin ? null : rectOf(item)
          const z = 10 + Math.max(0, zOrder.indexOf(item.id)) + (maxId === item.id ? 100 : 0) + (fullId === item.id ? 200 : 0)
          return (
            <StageWindow
              key={item.id}
              item={item}
              x={r ? Math.round(r.x) : 0}
              y={r ? Math.round(r.y) : 0}
              w={r ? Math.round(r.w) : 0}
              h={r ? Math.round(r.h) : 0}
              z={z}
              order={narrow ? -i : 0}
              fit={fitOf(item).mode}
              isMax={maxId === item.id}
              isMin={isMin}
              isFull={fullId === item.id || fsId === item.id}
              isFullwin={fullId === item.id}
              isManual={!!manual[item.id]}
              leaving={leaving.has(item.id)}
              narrow={!!narrow}
              renderContent={renderContent}
              api={api}
            />
          )
        })}
      </div>
      {minimised.length > 0 && (
        <div className="stage__tray" aria-label="Minimised windows">
          {minimised.map(id => byId.get(id)).filter(Boolean).map(item => (
            <span key={item.id} className={`stage__chip${item.alert ? ' stage__chip--alert' : ''}`}>
              <button className="stage__chip-open" onClick={() => api.unminimise(item.id)} title={`Bring back: ${item.title}`}>
                <i className="win__dot" aria-hidden="true" /><span>{item.title}</span>
              </button>
              <button className="stage__chip-x" onClick={() => api.close(item.id)} aria-label={`Close ${item.title}`} title="Close">
                <Icon d={ICON.close} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
})

/**
 * One window. Re-renders only when its item, rect, z or flags change; its
 * body (renderContent) only when its item changes. Dragging writes the DOM
 * directly and commits to state on release, so nothing re-renders per move.
 * A content-sized window (fit 'content') measures its content's own height
 * and reports it (api.measure), so the stage can make it just that tall.
 */
// Narrower than this, a window's title bar keeps only its dot and buttons (no room for a name).
const SLIM_W = 240

const StageWindow = memo(function StageWindow({
  item, x, y, w, h, z, order, fit, isMax, isMin, isFull, isFullwin, isManual, leaving, narrow, renderContent, api,
}) {
  const elRef = useRef(null)
  const fitRef = useRef(null)
  const drag = useRef(null)
  const content = useMemo(() => renderContent(item), [renderContent, item])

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
      api.beginManual(item.id, { x: d.x, y: d.y, w: d.w, h: d.h })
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
    const r = d.mode === 'move'
      ? { x: Math.round(d.nx), y: Math.round(d.ny), w: d.w, h: d.h }
      : { x: d.x, y: d.y, w: Math.round(d.nw), h: Math.round(d.nh) }
    api.commitManual(item.id, r)
  }

  const style = narrow
    ? { order, '--aspect': item.kind === 'media' && item.aspect ? item.aspect : undefined }
    : { transform: `translate3d(${x}px, ${y}px, 0)`, width: `${w}px`, height: `${h}px`, zIndex: z }

  return (
    <section
      ref={elRef}
      data-win={item.id}
      className={`win win--${item.kind}${item.alert ? ' win--alert' : ''}${isMax ? ' win--max' : ''}${isManual ? ' win--manual' : ''}${isMin ? ' win--min' : ''}${isFullwin ? ' win--fullwin' : ''}${!narrow && !isFull && w < SLIM_W ? ' win--slim' : ''}${leaving ? ' win--leaving' : ''}`}
      style={style}
      aria-label={item.title}
      aria-hidden={isMin || undefined}
      onPointerDownCapture={() => api.focus(item.id)}
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') api.hover(item.id, true) }}
      onPointerLeave={() => api.hover(item.id, false)}
    >
      <header className="win__head"
        onPointerDown={onHeadDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onDoubleClick={(e) => { if (!narrow && !e.target.closest('button')) api.toggleMax(item.id) }}>
        <i className="win__dot" />
        <h2 className="win__title" title={item.title}>{item.title}</h2>
        {item.source && <span className="win__source" title={item.source}>{item.source}</span>}
        <div className="win__btns">
          {!isFull && (
            <button className="win__btn" onClick={() => api.minimise(item.id)}
              title="Minimise" aria-label={`Minimise ${item.title}`}>
              <Icon d={ICON.min} />
            </button>
          )}
          {!narrow && !isFull && (
            <button className="win__btn" onClick={() => api.toggleMax(item.id)}
              title={isMax ? 'Restore size' : 'Maximise'} aria-label={isMax ? `Restore ${item.title}` : `Maximise ${item.title}`}>
              <Icon d={isMax ? ICON.unmax : ICON.max} />
            </button>
          )}
          <button className="win__btn" onClick={() => api.toggleFull(item.id)}
            title={isFull ? 'Leave full screen (Esc)' : 'Full screen (Esc leaves)'}
            aria-label={isFull ? `Leave full screen: ${item.title}` : `Full screen: ${item.title}`}>
            <Icon d={isFull ? ICON.unfull : ICON.full} />
          </button>
          <button className="win__btn" onClick={() => api.close(item.id)} title="Close (Esc)" aria-label={`Close ${item.title}`}>
            <Icon d={ICON.close} />
          </button>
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
