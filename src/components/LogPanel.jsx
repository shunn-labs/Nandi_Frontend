import React, { useEffect, useRef, useState } from 'react'
import { LOGS_WS } from '../lib/endpoints.js'
import { searchLogs } from '../lib/filesApi.js'
import { followsTop, logRows } from '../lib/logOrder.js'

// This panel used to carry its own hardcoded server list, headed by production,
// and pick between them with a health probe. That bypassed endpoints.js
// entirely, so a dev build streamed the LIVE server's logs — the same
// dev-reaches-production problem the chat socket had, and a leak of one
// environment's activity into another. The target now comes from the build mode
// like every other connection.

const RECONNECT_BASE_MS = 2000
const RECONNECT_MAX_MS = 30000

function backoffDelay(attempt) {
  const base = Math.min(RECONNECT_BASE_MS * 2 ** Math.max(0, attempt), RECONNECT_MAX_MS)
  return base * (0.75 + Math.random() * 0.5)   // jitter, so tabs don't sync up
}

function getToken() {
  return localStorage.getItem('user_token')
}

function classifyLog(msg) {
  if (!msg) return 'info'
  // The brain marks each tool call's outcome itself: ✗ failed, ✓ worked. Its verdict wins over
  // words in the result ("✓ … → no errors found" is not an error).
  if (msg.includes('✗')) return 'error'
  if (msg.includes('✓')) return 'ok'
  const lower = msg.toLowerCase()
  if (lower.includes('error') || lower.includes('failed') || lower.includes('❌')) return 'error'
  if (lower.includes('warn') || lower.includes('⚠️')) return 'warn'
  if (lower.includes('route') || lower.includes('→') || lower.includes('selected')) return 'step'
  return 'info'
}

const clockTime = (d) => d.toLocaleTimeString('en-GB', { hour12: false })

/** A line from the brain's log store as a row here; its time is the brain's, with the day when that is not today. */
function storedRow(line, id) {
  const d = new Date(line.ts)
  const known = !Number.isNaN(d.getTime())
  const today = known && d.toDateString() === new Date().toDateString()
  const day = known && !today ? `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ` : ''
  const type = line.level === 'error' ? 'error' : line.level === 'warn' ? 'warn' : classifyLog(line.msg)
  return { id, iso: line.ts, msg: line.msg, ts: known ? `${day}${clockTime(d)}` : '', type }
}

/**
 * The brain's live log, shown in the console's Logs tab, newest line on top
 * (lib/logOrder.js), so the tab opens on what just happened. The stream starts
 * when the page opens; "Earlier" (at the bottom) brings what was logged before
 * that from the brain's log store, 200 lines at a time, below the live lines.
 *
 * onLatest(msg)  called with each new line, for the folded console's status line
 * active         the tab is showing: the log store is asked once whether it exists
 */
export default function LogPanel({ onLatest, active }) {
  const [logs, setLogs] = useState([])
  // Lines loaded with "Earlier", oldest first. Kept apart from the live lines,
  // which are cut to the last 200 as new ones arrive.
  const [earlier, setEarlier] = useState([])
  const earlierSeq = useRef(0)
  // The brain's log store: null = not asked yet, false = this brain has none
  // (or it is not open to this login), so "Earlier" is not offered.
  const [store, setStore] = useState(null)
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const [connected, setConnected] = useState(false)
  const bodyRef = useRef(null)
  const followRef = useRef(true)
  // Read through a ref: the socket handler below is set up once.
  const onLatestRef = useRef(onLatest)
  useEffect(() => { onLatestRef.current = onLatest }, [onLatest])
  const wsRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    let attempt = 0
    let retryTimer = null

    function connect() {
      if (cancelled) return

      // Checked BEFORE opening the socket, not in onopen. Closing from inside
      // onopen produces a close event with code 1005, which is not the 1008
      // the reconnect guard below looks for — so every signed-out tab opened a
      // socket, closed it, and scheduled another, forever. Now there is simply
      // no socket until there is a token.
      if (!getToken()) {
        console.warn('[logs] no token — not connecting')
        setConnected(false)
        return
      }

      if (wsRef.current) {
        // Detach handlers before closing. Otherwise the outgoing socket's
        // onclose fires and schedules a reconnect that races the one we are
        // opening right now — the same storm the chat socket suffered.
        const old = wsRef.current
        old.onopen = old.onmessage = old.onerror = old.onclose = null
        try { old.close() } catch {}
      }

      const ws = new WebSocket(LOGS_WS)
      wsRef.current = ws

      const isStale = () => cancelled || wsRef.current !== ws

      ws.onopen = () => {
        if (isStale()) return
        const token = getToken()
        if (!token) {
          // Signed out between connect() and onopen.
          try { ws.close() } catch {}
          return
        }
        ws.send(JSON.stringify({ type: 'auth', token }))
      }

      ws.onmessage = (event) => {
        if (isStale()) return
        let data
        try { data = JSON.parse(event.data) } catch { return }

        if (data.status === 'authenticated') {
          attempt = 0            // reset backoff only on a confirmed success
          setConnected(true)
          return
        }

        if (data.error) return

        const msg = data.log || data.message || JSON.stringify(data)
        const now = new Date()
        onLatestRef.current?.(msg)

        setLogs(prev => [...prev.slice(-200), {   // keep last 200
          id: Date.now() + Math.random(),
          msg,
          ts: clockTime(now),
          at: now.getTime(),                      // "Earlier" asks for what came before the oldest line shown
          type: classifyLog(msg),
        }])
      }

      ws.onerror = () => {
        if (isStale()) return
        setConnected(false)
      }

      ws.onclose = (event) => {
        if (isStale()) return
        setConnected(false)

        // 1008 is the server rejecting our auth frame. Reconnecting with the
        // same token just repeats the rejection forever; the chat socket's
        // auth-failure path is what sends the user back to login.
        if (event && event.code === 1008) return

        if (retryTimer) return
        retryTimer = setTimeout(() => {
          retryTimer = null
          connect()
        }, backoffDelay(attempt++))
      }
    }

    connect()
    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
      const sock = wsRef.current
      if (sock) {
        sock.onopen = sock.onmessage = sock.onerror = sock.onclose = null
        try { sock.close() } catch {}
      }
      wsRef.current = null
    }
  }, [])

  // New lines arrive on top: stay on them unless the user has scrolled down to read. The tab is
  // hidden while another one shows (its scroll cannot follow then), so it goes back to the newest
  // line each time it is opened.
  useEffect(() => {
    const el = bodyRef.current
    if (el && followRef.current) el.scrollTop = 0
  }, [logs])
  useEffect(() => {
    const el = bodyRef.current
    if (!active || !el) return
    followRef.current = true
    el.scrollTop = 0
  }, [active])

  const onScroll = () => {
    const el = bodyRef.current
    followRef.current = followsTop(el.scrollTop)
  }

  // Is there a log store to ask? One line is asked for the first time the tab
  // shows; an older brain answers 404 and "Earlier" never appears.
  useEffect(() => {
    if (!active || store !== null) return undefined
    let live = true
    searchLogs({ limit: 1 })
      .then((lines) => { if (live) setStore(lines !== null) })
      .catch(() => { /* not reachable now: asked again when the tab is shown the next time */ })
    return () => { live = false }
  }, [active, store])

  const loadEarlier = async () => {
    setLoading(true)
    setNote('')
    try {
      // Before the oldest line on screen: a stored line carries the brain's own
      // time, a live one only the moment it arrived here.
      const until = earlier[0]?.iso || (logs[0]?.at ? new Date(logs[0].at).toISOString() : '')
      const lines = await searchLogs({ until })
      if (lines === null) { setStore(false); return }
      // The line asked from may come back again: skip what is already shown.
      const shown = new Set(earlier.map(e => `${e.iso}\n${e.msg}`))
      const rows = lines.filter(l => !shown.has(`${l.ts}\n${l.msg}`)).reverse()
        .map(l => storedRow(l, `earlier-${earlierSeq.current++}`))
      if (!rows.length) { setNote('Nothing earlier in the log store.'); return }
      // Older than everything shown: they go at the bottom, under the button he pressed.
      setEarlier(prev => [...rows, ...prev])
    } catch (err) {
      setNote(`Could not load earlier logs (${err.message}).`)
    } finally {
      setLoading(false)
    }
  }

  const clear = () => {
    setLogs([])
    setEarlier([])
    setNote('')
  }

  const rows = logRows(logs, earlier)

  return (
    <div className="console__pane" ref={bodyRef} onScroll={onScroll}>
      <div className="logs__head">
        <span className={`logs__dot${connected ? '' : ' logs__dot--off'}`} />
        {connected ? 'Streaming brain logs · newest first' : 'Log stream not connected'}
        <button className="logs__clear" onClick={clear}>Clear</button>
      </div>
      {rows.length === 0 ? (
        <div className="console__empty">Waiting for activity…</div>
      ) : (
        rows.map(log => (
          <div key={log.id} className={`log-entry log-entry--${log.type}`}>
            <span className="log-entry__ts">{log.ts}</span>
            <span className="log-entry__msg">{log.msg}</span>
          </div>
        ))
      )}
      {note && <div className="console__empty">{note}</div>}
      {store && (
        <div className="logs__foot">
          <button className="logs__clear" onClick={loadEarlier} disabled={loading}
            title="Load what the brain logged before the oldest line here">
            {loading ? 'Loading…' : 'Earlier'}
          </button>
        </div>
      )}
    </div>
  )
}
