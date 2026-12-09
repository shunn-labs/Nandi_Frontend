// ═══════════════════════════════════════════════════════════
//  live.js  –  Nandi Live: the always-listening conversation agent on this PC
//
//  Live is its own service on the owner's PC (repo Nandi_Conversation_Agent,
//  `bin/live serve`, ws://127.0.0.1:8790/ws/live). It listens through the PC's
//  microphone, works out which lines were meant for Nandi, sends those commands
//  to Nandi's brain one at a time and tells the results in one spoken report.
//  This page is only its button and its window:
//
//    hello {token, chat_ws, client_id, device_name}  this page's sign-in and brain (Live keeps
//                                                    them in memory only): commands run as the
//                                                    owner, and what they show lands on this screen
//    start / stop                                    the Live button
//    cancel_all                                      Stop all
//    needs_you {title, open}                         an Allow card for Live's task is on this screen
//
//  Live answers with {type: hello_ok | control | error | pong} and streams its
//  own events as {kind: line | said | partial | state | task | link | listening | notice}.
//
//  A page connects only after Live is pressed on it (or right after a reload
//  while it was on), so a page that never uses Live never touches the PC
//  service. Plain logic with no browser in it: ChatView gives it the socket
//  class; the tests are live.test.js (`npm test`).
// ═══════════════════════════════════════════════════════════

export const DEFAULT_LIVE_URL = 'ws://127.0.0.1:8790/ws/live'
const KEEP_LINES = 8
const KEEP_TASKS = 12
const RETRY_MS = [1000, 2000, 5000, 10000]
const PING_MS = 20000

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))

/** What the panel shows before anything is known. */
export function initialLive() {
  return {
    on: false,            // Live is pressed on this page (the page wants it running)
    conn: 'off',          // off | connecting | open | down (the service can't be reached)
    control: false,       // this page drives Live: its sign-in and brain are the ones used
    listening: false,     // Live's microphone is on
    link: 'none',         // Live ↔ Nandi's brain: none | ok | down | refused
    linkWhy: '',
    mode: 'idle',         // Live's own mode: idle | talking | dictation | busy
    speaking: false,      // Nandi is talking through Live
    partial: '',          // what is being heard right now
    said: '',             // the last thing Nandi said
    lines: [],            // [{id, text, to, what}], oldest first
    tasks: [],            // [{id, text, words, status, step, answer, shown, error, told}], newest first
    notice: '',
    error: '',
  }
}

const TASK_FIELDS = ['id', 'text', 'words', 'status', 'step', 'answer', 'shown', 'error']

function taskOf(t) {
  const out = {}
  for (const k of TASK_FIELDS) out[k] = asText(t[k])
  out.told = !!t.told
  return out
}

function upsertTask(tasks, msg) {
  const t = taskOf(msg)
  if (!t.id) return tasks
  const i = tasks.findIndex(x => x.id === t.id)
  if (i < 0) return [t, ...tasks].slice(0, KEEP_TASKS)
  const next = [...tasks]
  next[i] = t
  return next
}

/** One message from Live → the new state (the same object when nothing changed). */
export function liveReduce(s, msg) {
  if (!msg || typeof msg !== 'object') return s
  switch (msg.type) {
    case 'hello_ok':
      return {
        ...s, control: !!msg.control, listening: !!msg.listening, link: asText(msg.link) || 'none', error: '',
        tasks: (Array.isArray(msg.tasks) ? msg.tasks : []).filter(t => t && t.id).map(taskOf).reverse().slice(0, KEEP_TASKS),
      }
    case 'control':
      return { ...s, control: !!msg.control, listening: !!msg.listening, partial: msg.listening ? s.partial : '' }
    case 'error':
      return { ...s, error: asText(msg.error) }
    default:
  }
  switch (msg.kind) {
    case 'listening':
      return { ...s, listening: !!msg.on, partial: msg.on ? s.partial : '' }
    case 'link':
      return { ...s, link: asText(msg.state) || 'none', linkWhy: asText(msg.why) }
    case 'state':
      return { ...s, mode: asText(msg.mode) || s.mode, speaking: !!msg.speaking }
    case 'partial':
      return { ...s, partial: asText(msg.text) }
    case 'said':
      return msg.how === 'error' ? s : { ...s, said: asText(msg.text) }
    case 'line': {
      if (msg.to === 'echo') return s.partial ? { ...s, partial: '' } : s      // Nandi's own voice
      const line = { id: asText(msg.id), text: asText(msg.text), to: asText(msg.to), what: asText(msg.what) }
      return { ...s, partial: '', lines: [...s.lines.filter(l => l.id !== line.id), line].slice(-KEEP_LINES) }
    }
    case 'task':
      return { ...s, tasks: upsertTask(s.tasks, msg) }
    case 'notice':
      return { ...s, notice: asText(msg.text) }
    default:
      return s
  }
}

/**
 * The connection to Live for this page.
 *
 *   url          ws://127.0.0.1:8790/ws/live (Live listens on this PC only)
 *   hello()      → { token, chat_ws, client_id, device_name }, read when the socket opens
 *   WebSocketImpl, timers: injectable for the tests
 *
 * Returns { getState, subscribe, start, stop, resume, cancelAll, needsYou, dispose }.
 */
export function createLiveClient({
  url = DEFAULT_LIVE_URL, hello, WebSocketImpl = globalThis.WebSocket,
  setTimer = setTimeout, clearTimer = clearTimeout, setRepeat = setInterval, clearRepeat = clearInterval,
} = {}) {
  let state = initialLive()
  let ws = null
  let tries = 0
  let retry = null
  let ping = null
  let starting = false          // a start was asked for and Live has not confirmed it yet
  const subs = new Set()

  const set = (next) => {
    if (next === state) return
    state = next
    for (const fn of [...subs]) {
      try { fn(state) } catch (err) { console.error('[live] listener failed:', err) }
    }
  }
  const send = (msg) => {
    if (!ws || ws.readyState !== 1) return false
    try { ws.send(JSON.stringify(msg)) } catch { return false }
    return true
  }
  const sendHello = () => {
    const h = (hello && hello()) || {}
    if (!h.token) {
      set({ ...state, error: 'Sign in to Nandi first.' })
      return false
    }
    return send({ type: 'hello', ...h })
  }

  // Nothing left to follow (Live stopped, by this page or any other): let go of the socket.
  function letGo() {
    starting = false
    clearTimer(retry)
    retry = null
    clearRepeat(ping)
    ping = null
    const sock = ws
    ws = null
    if (sock) {
      try { sock.close() } catch { /* already closed */ }
    }
    set({ ...state, on: false, conn: 'off', control: false, listening: false, partial: '' })
  }

  function open() {
    if (ws || !state.on) return
    set({ ...state, conn: 'connecting' })
    let sock
    try {
      sock = new WebSocketImpl(url)
    } catch {
      dropped()
      return
    }
    ws = sock
    sock.onopen = () => {
      if (ws !== sock) return
      tries = 0
      set({ ...state, conn: 'open', error: '' })
      if (sendHello() && starting) send({ type: 'start' })
      clearRepeat(ping)
      ping = setRepeat(() => send({ type: 'ping' }), PING_MS)
    }
    sock.onmessage = (e) => {
      if (ws !== sock) return
      let msg
      try { msg = JSON.parse(e.data) } catch { return }
      const next = liveReduce(state, msg)
      if (msg.type === 'control') starting = false
      set(next)
      // Live is not listening and this page is not starting it: nothing to follow.
      const stoppedNow = (msg.type === 'hello_ok' || msg.type === 'control' || msg.kind === 'listening') && !next.listening
      if (stoppedNow && !starting) letGo()
    }
    sock.onclose = () => {
      if (ws !== sock) return
      ws = null
      clearRepeat(ping)
      ping = null
      dropped()
    }
    sock.onerror = () => {}          // onclose follows
  }

  function dropped() {
    set({ ...state, conn: state.on ? 'down' : 'off', control: false, listening: false, partial: '' })
    if (!state.on) return
    clearTimer(retry)
    retry = setTimer(() => { retry = null; open() }, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)])
  }

  return {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn)
      return () => { subs.delete(fn) }
    },
    /** The Live button, on: connect, hand over this page's sign-in, start listening. */
    start() {
      starting = true
      if (!state.on) set({ ...initialLive(), on: true })      // a fresh panel: Live sends what it has
      if (ws && ws.readyState === 1) {
        if (sendHello()) send({ type: 'start' })
      } else if (!ws) {
        clearTimer(retry)
        retry = null
        tries = 0
        open()
      }
    },
    /** The Live button, off: Live stops listening (tasks already given still finish). */
    stop() {
      send({ type: 'stop' })
      letGo()
    },
    /** After a reload while Live was on: follow it again (Live hands control back, if it still listens). */
    resume() {
      if (state.on) return
      set({ ...initialLive(), on: true })
      open()
    },
    cancelAll: () => send({ type: 'cancel_all' }),
    needsYou: (title, isOpen = true) => send({ type: 'needs_you', title: asText(title).slice(0, 200), open: !!isOpen }),
    /** The page goes away: drop the socket. Live stops by itself 10 s later unless a page picks it up. */
    dispose() {
      const sock = ws
      ws = null
      clearTimer(retry)
      clearRepeat(ping)
      retry = ping = null
      starting = false
      if (sock) {
        try { sock.close() } catch { /* already closed */ }
      }
      state = initialLive()
    },
  }
}
