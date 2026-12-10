// ═══════════════════════════════════════════════════════════
//  brainLink.js  –  Nandi's brain over its chat socket (/ws/chat)
//
//  Port of the app's BrainLink.kt and core ChatProtocol.kt (agent: act/brain.py's
//  BrainLink). One short connection per task:
//
//    connect → {"type":"auth","token"} → {"status":"authenticated"} → the query
//            → progress lines → the final "response" frame → close
//
//  The brain keeps one conversation per person, so a later task still knows
//  what an earlier one did; `stream` is off, so the whole answer comes in the
//  final frame. The address and the token are read when a task is sent
//  (getToken() each time), so a renewed sign-in is used at once; the token is
//  never logged and never part of toString(). What the task list is told:
//    LinkDown     the brain could not be reached, nothing was sent (safe to try again)
//    LinkRefused  the sign-in was refused (the page has to sign in again)
//    LinkLost     the connection broke after the task was sent (it may have run: never resent)
//
//  Injected: WebSocket, a browser-style constructor new WebSocket(url) with
//  onopen / onmessage({data}) / onerror / onclose({code, reason}), send(text),
//  close(code), readyState; the scheduler times the connect and sign-in waits.
// ═══════════════════════════════════════════════════════════

import { isBlank } from './pyfmt.js'
import { Queue } from './queue.js'
import { errMessage } from './scheduler.js'
import { BrainAnswer, LinkDown, LinkLost, LinkRefused } from './tasks.js'
import { arr, asText, bool, jsonObj, str } from './types.js'

// ── the protocol (Nandi_Brain_Server api/chat.py) ───────────────────────
//   → {"type":"auth","token"}                ← {"status":"authenticated","features":["speech"]}
//   → {"query", client_id, device_name, request_id, attachments, stream, speech, mode, lang}
//   ← progress / delta / speech_delta … then response
//   → {"type":"cancel","request_id"} · {"type":"ping"} ← {"type":"pong"}

const isObject = v => v != null && typeof v === 'object' && !Array.isArray(v)

function responseFrame(f) {
  return { type: 'response', ...f, duplicate: f.status === ChatProtocol.DUPLICATE }
}

export const ChatProtocol = {
  /** A turn two devices both answered and this one lost (the brain's wake referee): show and say nothing. */
  DUPLICATE: 'duplicate',

  auth(token) {
    return JSON.stringify({ type: 'auth', token })
  },

  /** stream false: the brain sends the whole answer in the final frame (Live's tasks). */
  query(text, clientId, deviceName, requestId, { attachments = [], voice = false, lang = '', stream = true } = {}) {
    return JSON.stringify({
      query: text, client_id: clientId, device_name: deviceName, request_id: requestId,
      attachments, stream, speech: true, mode: voice ? 'voice' : '', lang,
    })
  },

  cancel(requestId) {
    return JSON.stringify({ type: 'cancel', request_id: requestId })
  },

  PING: JSON.stringify({ type: 'ping' }),

  /**
   * One frame from the brain: { type: authenticated | auth_failed | progress | delta | response | pong | other, … }.
   * A response is { requestId, response, status, speech, streamed, speechStreamed, errors, duplicate }.
   */
  parse(text) {
    const o = jsonObj(text)
    if (!o) return { type: 'other', raw: {} }
    if (str(o, 'status') === 'authenticated') return { type: 'authenticated', features: arr(o, 'features').map(asText) }
    const err = str(o, 'error')
    if (err === 'Invalid or expired token' || err === 'Not authenticated') return { type: 'auth_failed', reason: err }
    switch (str(o, 'type')) {
      case 'progress':
        return { type: 'progress', requestId: str(o, 'request_id'), message: str(o, 'message') }
      case 'delta':
      case 'speech_delta':
        return { type: 'delta', requestId: str(o, 'request_id'), messageId: str(o, 'message_id'), text: str(o, 'text'),
          speech: str(o, 'type') === 'speech_delta' }
      case 'response':
        return responseFrame({
          requestId: str(o, 'request_id'),
          response: str(o, 'response') || str(o, 'conversation_output'),
          status: str(o, 'status', 'ok'),
          speech: str(o, 'speech'),
          streamed: bool(o, 'streamed'),
          speechStreamed: bool(o, 'speech_streamed'),
          errors: arr(o, 'errors').map(e => (isObject(e) ? (str(e, 'message') || str(e, 'hint')) : null))
            .filter(x => x != null && !isBlank(x)),
        })
      case 'pong':
        return { type: 'pong' }
      default:
        if (Object.prototype.hasOwnProperty.call(o, 'response')) {
          return responseFrame({ requestId: str(o, 'request_id'), response: str(o, 'response'), status: str(o, 'status', 'ok'),
            speech: str(o, 'speech'), streamed: false, speechStreamed: false, errors: [] })
        }
        return { type: 'other', raw: o }
    }
  },
}

// ── the link ────────────────────────────────────────────────────────────

export const REFUSED = 'the brain refused the sign-in (sign in again in the app)'
/** 1008 = the brain's "Invalid or expired token."; 4401 / 4403 = a proxy's refusal. */
export const REFUSED_CODES = new Set([1008, 4401, 4403])

const OPEN = 1

/** A socket and everything it delivered, in order: open | text | closed | failed. */
class Socket {
  constructor(ws, events, scheduler) {
    this.ws = ws
    this.events = events
    this.scheduler = scheduler
  }

  /** The next event; null when the socket is closed, or after timeoutS (null = no limit). */
  next(timeoutS, signal) {
    if (timeoutS == null) return this.events.receiveOrNull(signal)
    return this.scheduler.timeout(sig => this.events.receiveOrNull(sig), Math.trunc(timeoutS * 1000) / 1000, signal)
  }

  /** OkHttp's send(): false when the socket is not open. */
  send(text) {
    if (this.ws.readyState !== OPEN) return false
    try {
      this.ws.send(text)
      return true
    } catch {
      return false
    }
  }

  close() {
    try {
      this.ws.close(1000)
    } catch { /* already closed */ }
  }

  /** Gives the socket up at once (OkHttp's cancel()): nothing more is read from it. */
  cancel() {
    this.events.close()
    try {
      this.ws.close()
    } catch { /* already closed */ }
  }
}

export class BrainLink {
  static REFUSED = REFUSED
  static REFUSED_CODES = REFUSED_CODES

  /**
   * url        the chat socket's address (text, or a function read per task), e.g. wss://brain.shunnlabs.in/ws/chat
   * getToken   () → the brain's JWT, or null / "" when signed out (read for every task, never stored)
   * connectS   the pack's brain_connect_s: for the connection and for the sign-in answer
   */
  constructor({ url, getToken, clientId, deviceName, connectS, WebSocket = globalThis.WebSocket, scheduler }) {
    this.url = url
    this.getToken = getToken
    this.clientId = clientId
    this.deviceName = deviceName
    this.connectS = connectS
    this.WebSocket = WebSocket
    this.scheduler = scheduler
    /** The socket of the task running now (for cancel). */
    this.current = null
  }

  address() {
    return typeof this.url === 'function' ? this.url() : this.url
  }

  connect() {
    const events = new Queue()
    const ws = new this.WebSocket(this.address())
    ws.onopen = () => {
      events.send({ type: 'open' })
    }
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') events.send({ type: 'text', text: ev.data })   // the brain sends text frames only
    }
    ws.onclose = (ev) => {
      events.send({ type: 'closed', code: ev && ev.code, reason: (ev && ev.reason) || '' })   // the brain's code says why
      events.close()
    }
    ws.onerror = (ev) => {
      const why = (ev && (ev.message || (ev.error && ev.error.message))) || 'connection failed'
      events.send({ type: 'failed', why })
      events.close()
    }
    return new Socket(ws, events, this.scheduler)
  }

  /** Connects and signs in. Rejects with LinkDown / LinkRefused; nothing has been asked yet. */
  async open(signal) {
    const t = this.getToken()
    if (t == null || t === '') throw new LinkRefused(REFUSED)
    let s
    try {
      s = this.connect()
    } catch (e) {
      throw new LinkDown(`brain unreachable (${errMessage(e)})`)
    }
    try {
      const ev = await s.next(this.connectS, signal)
      if (ev == null) throw new LinkDown(`brain unreachable (no connection in ${Math.trunc(this.connectS)} s)`)
      if (ev.type === 'failed') throw new LinkDown(`brain unreachable (${ev.why})`)
      if (ev.type === 'closed') throw new LinkDown(`brain closed the link at once (${ev.code})`)
      if (ev.type === 'text') throw new LinkDown('a frame before the connection opened')
      if (!s.send(ChatProtocol.auth(t))) throw new LinkDown('brain closed the link while signing in')
      const ans = await s.next(this.connectS, signal)
      if (ans == null || ans.type === 'open') throw new LinkDown('no sign-in answer from the brain')
      if (ans.type === 'text') {
        if (ChatProtocol.parse(ans.text).type !== 'authenticated') throw new LinkRefused(REFUSED)
      } else if (ans.type === 'closed') {
        throw REFUSED_CODES.has(ans.code) ? new LinkRefused(REFUSED)
          : new LinkDown(`brain closed the link while signing in (${ans.code} ${ans.reason})`)
      } else {
        throw new LinkDown(`brain closed the link while signing in (${ans.why})`)
      }
      return s
    } catch (e) {
      s.cancel()
      throw e
    }
  }

  /** One task: resolves with its BrainAnswer; onProgress(message) for the brain's progress lines. */
  async run(task, onProgress, signal) {
    const s = await this.open(signal)                            // LinkDown / LinkRefused: nothing was sent
    this.current = s
    try {
      const query = ChatProtocol.query(task.query(), this.clientId, this.deviceName, task.id,
        { voice: true, lang: task.lang === 'en' ? 'en' : 'hi', stream: false })
      if (!s.send(query)) throw new LinkLost('the link closed while sending')
      for (;;) {
        const ev = await s.next(null, signal)
        if (ev == null) throw new LinkLost('the link closed while the brain worked')
        if (ev.type === 'closed') throw new LinkLost(`the link closed while the brain worked (${ev.code} ${ev.reason})`)
        if (ev.type === 'failed') throw new LinkLost(`the link broke while the brain worked (${ev.why})`)
        if (ev.type !== 'text') continue
        const f = ChatProtocol.parse(ev.text)
        if (f.type === 'progress') {
          if (!f.requestId || f.requestId === task.id) onProgress(f.message)
        } else if (f.type === 'response') {
          if (!f.requestId || f.requestId === task.id) return new BrainAnswer(f.status, f.speech, f.response, f.errors)
        }                                                        // pongs, another request's frames
      }
    } finally {
      this.current = null
      s.close()
    }
  }

  /** Asks the brain to stop the running task (it answers that task with status "cancelled"). */
  async cancel(task) {
    if (this.current) this.current.send(ChatProtocol.cancel(task.id))
  }

  /** Signs in and hangs up: [true, "ok"], or [false, why]. */
  async check(signal) {
    let s
    try {
      s = await this.open(signal)
    } catch (e) {
      if (e instanceof LinkDown) return [false, e.message || 'down']
      throw e
    }
    s.close()
    return [true, 'ok']
  }

  toString() {
    return `BrainLink(${this.address()}, client=${this.clientId})`      // never the token
  }
}
