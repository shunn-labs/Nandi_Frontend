import { useCallback, useEffect, useRef, useState } from 'react'
import { LOGS_WS } from '../lib/endpoints.js'

// The target comes from the build mode like every other connection (endpoints.js): a dev build must never
// stream the live server's logs.

const RECONNECT_BASE_MS = 2000
const RECONNECT_MAX_MS = 30000

function backoffDelay(attempt) {
  const base = Math.min(RECONNECT_BASE_MS * 2 ** Math.max(0, attempt), RECONNECT_MAX_MS)
  return base * (0.75 + Math.random() * 0.5)   // jitter, so tabs don't sync up
}

const getToken = () => localStorage.getItem('user_token')

/**
 * The brain's log socket (/ws/logs), open while the page is: it comes back by itself after a break.
 *
 * raw          the brain's printed lines are wanted too
 * onEntry(e)   a new or changed entry of the journal (lib/journal.js)
 * onLine(msg)  a printed line (always, from a brain without a journal)
 * onOpen()     connected, also after a break: what came meanwhile has to be read again
 * → { connected, refused }   refused: this login may not read the logs
 */
export default function useLogStream({ raw = false, onEntry, onLine, onOpen }) {
  const [connected, setConnected] = useState(false)
  const [refused, setRefused] = useState('')
  const wsRef = useRef(null)
  const rawRef = useRef(raw)
  // Read through a ref: the socket's handlers are set up once.
  const on = useRef({})
  useEffect(() => { on.current = { onEntry, onLine, onOpen } })

  const send = useCallback((frame) => {
    const ws = wsRef.current
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame))
  }, [])
  useEffect(() => {
    if (rawRef.current === raw) return
    rawRef.current = raw
    send({ type: 'raw', on: raw })
  }, [raw, send])

  useEffect(() => {
    let cancelled = false
    let attempt = 0
    let retryTimer = null

    function connect() {
      // Checked before opening the socket, not in onopen: closing from inside onopen gives code 1005, not the
      // 1008 the guard below looks for, and a signed-out tab would open and close sockets forever.
      if (cancelled || !getToken()) return
      const ws = new WebSocket(LOGS_WS)
      wsRef.current = ws
      const isStale = () => cancelled || wsRef.current !== ws

      ws.onopen = () => {
        if (isStale()) return
        const token = getToken()
        if (!token) { ws.close(); return }             // signed out between connect() and onopen
        ws.send(JSON.stringify({ type: 'auth', token, journal: true, raw: rawRef.current }))
      }
      ws.onmessage = (event) => {
        if (isStale()) return
        let data
        try { data = JSON.parse(event.data) } catch { return }
        if (data.status === 'authenticated') {
          attempt = 0                                   // backoff starts again only on a confirmed success
          setConnected(true)
          on.current.onOpen?.()
        } else if (data.entry) on.current.onEntry?.(data.entry)
        else if (data.log) on.current.onLine?.(String(data.log))
        else if (data.error) setRefused(String(data.error))
      }
      ws.onerror = () => { if (!isStale()) setConnected(false) }
      ws.onclose = (event) => {
        if (isStale()) return
        setConnected(false)
        // 1008 is the server refusing this login: the same token would only be refused again.
        if (event?.code === 1008 || retryTimer) return
        retryTimer = setTimeout(() => { retryTimer = null; connect() }, backoffDelay(attempt++))
      }
    }

    connect()
    return () => {
      cancelled = true
      clearTimeout(retryTimer)
      const ws = wsRef.current
      wsRef.current = null
      if (ws) {
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null
        try { ws.close() } catch { /* not open yet */ }
      }
    }
  }, [])

  return { connected, refused }
}
