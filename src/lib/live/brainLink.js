// ═══════════════════════════════════════════════════════════
//  brainLink.js  –  Nandi's brain over its chat socket (/ws/chat)
//
//  Port of the app's BrainLink.kt and core ChatProtocol.kt (agent: act/brain.py's
//  BrainLink), with one change (spec L-002): while Live is awake the link KEEPS
//  one signed-in connection and every task goes over it, so a command no
//  longer waits for a new connection and sign-in:
//
//    keep(true) at a wake → connect → {"type":"auth","token"} → {"status":"authenticated"}
//    each task: the query → progress lines → the final "response" frame (the socket stays)
//    every link_ping_s without traffic: {"type":"ping"} → {"type":"pong"}; no frame for
//      link_pong_s after a ping → the connection is given up and the next task opens a new one
//    before a task, if nothing came from the brain for link_fresh_s: a ping first, and no
//      answer within link_check_s → a new connection (nothing was sent: a task is never
//      trusted to a connection that may have died quietly, e.g. after a network change)
//    keep(false) at sleep / Live off → closed once no task runs on it
//
//  Not kept (the default, and a test build): one short connection per task, as before.
//
//  Several tasks at once (spec L-021): the task list hands the brain up to
//  brain.timing.max_running tasks at the same time, all over the one connection. The
//  brain runs up to four turns of one connection at once (api/chat.py,
//  NANDI_PARALLEL_TURNS; an older brain answers them one after another). Every frame
//  the brain sends carries the request_id of its turn, so the link sorts each frame to
//  the task waiting for it (`waits`, the same pattern as the voice door's
//  controlWaits); a frame for nobody (a note's receipt, a late answer) is dropped.
//  The connection counts as busy while any task is in flight on it.
//
//  The brain keeps one conversation per person, so a later task still knows
//  what an earlier one did; `stream` is off, so the whole answer comes in the
//  final frame (the spoken part is not taken early: a remark the brain makes
//  before a tool can't be told from its final line until that frame). A new
//  sign-in (the page's token changed) drops the kept connection: the next one
//  signs in with the new token. The token is never logged and never part of
//  toString(). What the task list is told:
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
import { deferred, errMessage, guard, isCancel, monotonicNow } from './scheduler.js'
import { BrainAnswer, LinkDown, LinkLost, LinkRefused } from './tasks.js'
import { arr, asText, bool, jsonObj, str } from './types.js'

// ── the protocol (Nandi_Brain_Server api/chat.py) ───────────────────────
//   → {"type":"auth","token"}                ← {"status":"authenticated","features":["speech"]}
//   → {"query", client_id, device_name, request_id, attachments, stream, speech, mode, lang, source?, quick?, effort?, part_of?}
//   ← progress / delta / speech_delta … then response, each with the query's request_id
//     (quick, spec L-020: {tool, device, args, confidence}, Chetana's pick of one of the brain's listed quick
//     actions; the brain tries its quick road first and goes its normal way when a check fails; an older brain
//     ignores the key. effort, spec L-021: "quick" | "auto" | "deep", how hard the brain should work, from his
//     words; the brain's roads: quick = low effort and few steps, deep = the long road; absent = auto.
//     part_of, spec L-029: his whole line, when the query is only one of the things it asked for: the brain does
//     that one alone; the others come as queries of their own)
//   → {"type":"cancel","request_id"} · {"type":"ping"} ← {"type":"pong"}
//   → {"type":"note","request_id","source":"live",client_id,device_name,"lines":[{who,text,lang}]}
//                                             ← {"type":"noted"} | {"type":"note_error","error"}
//     (spec L-008: lines Live answered itself, saved in Nandi's conversation; only when the sign-in
//     answer's features list "notes"; at most 4 lines of 500 characters, no model turn runs)
//   → {"type":"control","request_id","words","lang","speaker"?,"live_tasks":[{id,text,status}],client_id,device_name}
//                                             ← {"type":"control_result","request_id","status","say_key","say_args",
//                                                "lang","card","stopped","cancel_live","options"}
//     (spec L-013, the voice door: his words about the work in hand ("stop the WhatsApp one", "yes,
//     allow"), answered at once, also while a task runs; only when the features list "control")
//   → a query with "pc": true                 ← {"type":"pc","request_id","status":"nandi"}  (sometimes), and
//                                                "pc": done | no | answer | ignored | nandi in the response
//   → {"type":"pc_prepare","words",client_id}  no answer
//     (spec L-024, the PC agent mode: his sentence as heard, for the brain's small AI with PC buttons; the
//     early frame says Nandi's normal road took it over; pc_prepare lets it start on half a sentence, and
//     with no words tells it the mode was just switched on; only when the features list "pc_mode". With
//     "pc_then": true in the query (spec L-029) the response may carry "pc_then": sleep | off: he also, or only,
//     told Nandi to sleep, or ended the mode)
//   → a control frame with "screen": true, and "only" | "judged" | "talk" | "pc": true
//                                             ← control_result with "status":"screen","sound","say"
//     (spec L-025, the cards on his screen: "close the second one", "clear the screen" are done at once on the
//     screen he speaks to. only: no card waits for an answer, so nothing else can take the line; judged: Live's
//     judge says the line was for Nandi, so a free sentence counts too; talk: he is speaking with Nandi, so "close
//     it" counts; pc: the PC agent mode is on. sound: "ok" | "no" | "" (another device did it); say: the one line he
//     must hear. Only when the features list "screen". A query about the cards is answered with "screen": ok | no)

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

  /**
   * stream false: the brain sends the whole answer in the final frame (Live's tasks). source 'live' (spec
   * L-015): the brain writes the spoken part as Live's short report (one sentence, at most 12 words); an
   * older brain ignores it. quick (spec L-020): { tool, device, args, confidence }, Chetana's pick of a listed
   * quick action; the brain tries its quick road first. Null = no key (an older brain never sees one either).
   * effort (spec L-021): "quick" | "auto" | "deep" from the judge's verdict; '' = no key (the brain takes auto).
   * pc (spec L-024): said in the PC agent mode; false = no key.
   * speaker (spec L-028): { verdict: "unsure", score, via } when it is not sure that he said it: the brain then lets
   * only harmless tools through. Null = no key. Only for a brain that knows the word (canUnsure): an older one would
   * read it as "not checked".
   * partOf (spec L-029): his whole line, when this is one of several things it asked for; '' = no key.
   * dictated (spec L-038): something long in his own words: the brain reads it like a typed command, to choose its normal or
   * its long way; false = no key (an older brain takes the normal one).
   */
  query(text, clientId, deviceName, requestId, { attachments = [], voice = false, lang = '', stream = true, source = '', quick = null,
    effort = '', pc = false, speaker = null, partOf = '', dictated = false } = {}) {
    return JSON.stringify({
      query: text, client_id: clientId, device_name: deviceName, request_id: requestId,
      attachments, stream, speech: true, mode: voice ? 'voice' : '', lang, ...(source ? { source } : {}), ...(quick ? { quick } : {}),
      ...(effort ? { effort } : {}), ...(pc ? { pc: true, pc_then: true } : {}), ...(speaker ? { speaker } : {}),
      ...(partOf ? { part_of: String(partOf).slice(0, 2000) } : {}), ...(dictated ? { dictated: true } : {}),
    })
  },

  /**
   * Half a sentence said in the PC agent mode (spec L-024); '' = the mode was just switched on. clientId: he
   * has two PCs, and the brain gets ready on the one he is speaking from.
   */
  pcPrepare(words, clientId = '') {
    return JSON.stringify({ type: 'pc_prepare', words: String(words ?? '').slice(0, 1000), ...(clientId ? { client_id: clientId } : {}) })
  },

  cancel(requestId) {
    return JSON.stringify({ type: 'cancel', request_id: requestId })
  },

  PING: JSON.stringify({ type: 'ping' }),

  /** Lines Live answered itself, to be saved in the conversation: [{ who: owner|nandi, text, lang }], cut to the brain's limits. */
  note(requestId, lines, clientId, deviceName) {
    const out = lines.slice(0, 4).map(l => ({ who: l.who, text: String(l.text).slice(0, 500), lang: l.lang || '' }))
    return JSON.stringify({ type: 'note', request_id: requestId, source: 'live', client_id: clientId, device_name: deviceName, lines: out })
  },

  /**
   * His words for the brain's voice door (spec L-013), cut to the brain's limits. speaker: the voice ID's
   * { verdict, score, via } for this line, or null where Live has no voice ID (the brain then refuses an
   * approval: only his voice approves). tasks: Live's own open tasks, [{ id, text, status }]. card: the card
   * he was just asked about here (spec L-017; '' = none). about (spec L-025): the line may be about the cards on his
   * screen, { only, judged, talk, pc }; null = no such keys.
   */
  control(requestId, words, lang, speaker, tasks, clientId, deviceName, card = '', about = null) {
    const o = {
      type: 'control', request_id: requestId, words: String(words ?? '').slice(0, 500), lang: lang || '',
      live_tasks: (tasks || []).slice(0, 20).map(t => ({ id: String(t.id), text: String(t.text ?? '').slice(0, 300),
        status: String(t.status ?? '') })),
      client_id: clientId, device_name: deviceName,
    }
    if (speaker) o.speaker = speaker
    if (card) o.card = String(card).slice(0, 80)
    if (about) {
      o.screen = true
      for (const k of ['only', 'judged', 'talk', 'pc']) if (about[k]) o[k] = true
    }
    return JSON.stringify(o)
  },

  /**
   * One frame from the brain: { type: authenticated | auth_failed | progress | pc | delta | response | pong | control_result | other, … }.
   * A response is { requestId, response, status, speech, streamed, speechStreamed, errors, pc, pcThen, screen, duplicate }.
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
      case 'pc':
        return { type: 'pc', requestId: str(o, 'request_id'), status: str(o, 'status'), line: str(o, 'line') }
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
          pc: str(o, 'pc'),
          pcThen: str(o, 'pc_then'),
          screen: str(o, 'screen'),
        })
      case 'pong':
        return { type: 'pong' }
      case 'control_result':
        return {
          type: 'control_result',
          requestId: str(o, 'request_id'),
          status: str(o, 'status', 'none') || 'none',
          sayKey: str(o, 'say_key'),
          sayArgs: isObject(o.say_args) ? o.say_args : {},
          lang: str(o, 'lang'),
          card: isObject(o.card) ? { id: str(o.card, 'id'), outcome: str(o.card, 'outcome') } : null,
          // spec L-017, a brain with Munshi: its line in words; the card it asked something back about, and for how long to listen
          say: str(o, 'say').slice(0, 400),
          about: str(o, 'about').slice(0, 80),
          listenS: Number(o.listen_s) > 0 ? Number(o.listen_s) : 0,
          sound: str(o, 'sound'),                                // spec L-025, status "screen": ok | no | ''
          stopped: arr(o, 'stopped').filter(isObject)
            .map(x => ({ requestId: str(x, 'request_id'), stepId: str(x, 'step_id'), title: str(x, 'title') })),
          cancelLive: arr(o, 'cancel_live').map(asText).filter(x => x !== ''),
          options: arr(o, 'options').map(asText).filter(x => x !== ''),
        }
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
/**
 * Frames for nobody kept on a socket's own queue (after the sign-in a task reads only its own frames, by
 * request id, so this queue has no reader any more): never more than this many, so it cannot grow without bound.
 */
export const UNREAD_FRAMES = 64

/** A socket and everything it delivered, in order: open | text | closed | failed. */
class Socket {
  constructor(ws, events, scheduler) {
    this.ws = ws
    this.events = events
    this.scheduler = scheduler
    /** Clock times: the last frame from the brain, the last frame sent, the unanswered ping (0 = none). */
    this.lastRecv = 0
    this.lastSent = 0
    this.pingAt = 0
    this.dead = false
    /** Completed by the next frame from the brain, or when the socket closes (see heard()). */
    this.recvWait = null
  }

  /** Resolves when the next frame arrives or the socket closes. */
  heard() {
    if (!this.recvWait) this.recvWait = deferred()
    return this.recvWait.promise
  }

  /** A frame came, or the socket closed: wakes whoever waits in heard(). */
  wakeHeard() {
    const w = this.recvWait
    this.recvWait = null
    if (w) w.complete()
  }

  /** Open, signed in (once returned by open()), and not given up. */
  get alive() {
    return !this.dead && this.ws.readyState === OPEN
  }

  /** The next event; null when the socket is closed, or after timeoutS (null = no limit). */
  next(timeoutS, signal) {
    if (timeoutS == null) return this.events.receiveOrNull(signal)
    return this.scheduler.timeout(sig => this.events.receiveOrNull(sig), Math.trunc(timeoutS * 1000) / 1000, signal)
  }

  /** OkHttp's send(): false when the socket is not open. */
  send(text, now = 0) {
    if (this.dead || this.ws.readyState !== OPEN) return false
    try {
      this.ws.send(text)
      this.lastSent = now
      return true
    } catch {
      return false
    }
  }

  close() {
    this.dead = true
    this.wakeHeard()
    try {
      this.ws.close(1000)
    } catch { /* already closed */ }
  }

  /** Gives the socket up at once (OkHttp's cancel()): nothing more is read from it. */
  cancel() {
    this.dead = true
    this.wakeHeard()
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
  /**
   * controlS   the pack's door_s: how long a voice-door frame may take, connection included (spec L-013)
   * onFeatures (features) after each sign-in: what the brain said it can do
   */
  constructor({ url, getToken, clientId, deviceName, connectS, WebSocket = globalThis.WebSocket, scheduler,
    clock = monotonicNow, pingS = 20, pongS = 10, freshS = 5, checkS = 1.5, controlS = 3, onFeatures = () => {} }) {
    this.url = url
    this.getToken = getToken
    this.clientId = clientId
    this.deviceName = deviceName
    this.connectS = connectS
    this.WebSocket = WebSocket
    this.scheduler = scheduler
    this.clock = clock
    this.pingS = pingS
    this.pongS = pongS
    this.freshS = freshS
    this.checkS = checkS
    /**
     * The tasks in flight (spec L-021): request id → { queue, sock }. Each task reads its own frames from its
     * queue; a socket with an entry here is busy (inFlight), and a cancel goes to the socket the task was sent on.
     */
    this.waits = new Map()
    /** Keep the connection between tasks (Live awake). */
    this.keeping = false
    /** The kept, signed-in connection, and the sign-in under way (shared by whoever needs it). */
    this.sock = null
    this.opening = null
    /** Tasks or checks using the connection now. */
    this.users = 0
    /** What the brain said it can do at the last sign-in (e.g. "speech", "notes"). */
    this.features = []
    /** Bumped by reset(): a connection opened with the old token is not kept. */
    this.gen = 0
    this.controlS = controlS
    this.onFeatures = onFeatures
    /** Voice-door frames sent and not answered yet: request id → deferred answer (spec L-013). */
    this.controlWaits = new Map()
    this.controls = 0
  }

  /** The brain answers voice-door frames (spec L-013): it said "control" at the last sign-in. */
  get canControl() {
    return this.features.includes('control')
  }

  /** The brain has the PC agent mode (spec L-024). */
  get canPc() {
    return this.features.includes('pc_mode')
  }

  /** The brain can do his words about the cards on a control frame (spec L-025). */
  get canScreen() {
    return this.features.includes('screen')
  }

  /** The brain knows a voice that is not surely his, and lets only harmless things run for it (spec L-028). */
  get canUnsure() {
    return this.features.includes('unsure_voice')
  }

  address() {
    return typeof this.url === 'function' ? this.url() : this.url
  }

  connect() {
    const events = new Queue()
    const ws = new this.WebSocket(this.address())
    const sock = new Socket(ws, events, this.scheduler)
    ws.onopen = () => {
      events.send({ type: 'open' })
    }
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return                        // the brain sends text frames only
      sock.lastRecv = this.clock()
      sock.pingAt = 0                                                // any frame answers a ping
      sock.wakeHeard()
      if (ev.data.length < 40 && ChatProtocol.parse(ev.data).type === 'pong') return
      if (ev.data.includes('"control_result"')) {                    // a voice-door answer: to its waiter, never
        const f = ChatProtocol.parse(ev.data)                        // into the running task's frames
        if (f.type === 'control_result') {
          this.controlAnswered(f)
          return
        }
      }
      const w = this.waitFor(ev.data)                                // a task's frame: to that task alone (spec L-021)
      if (w) {
        w.queue.send({ type: 'text', text: ev.data })
        return
      }
      if (events.size >= UNREAD_FRAMES) events.clear()               // for nobody (a note's receipt, a late answer): kept
      events.send({ type: 'text', text: ev.data })                   // a little for a reader, never without bound
    }
    ws.onclose = (ev) => {
      sock.wakeHeard()
      const closed = { type: 'closed', code: ev && ev.code, reason: (ev && ev.reason) || '' }   // the brain's code says why
      events.send(closed)
      events.close()
      this.lostAll(sock, closed)
    }
    ws.onerror = (ev) => {
      const why = (ev && (ev.message || (ev.error && ev.error.message))) || 'connection failed'
      const failed = { type: 'failed', why }
      events.send(failed)
      events.close()
      this.lostAll(sock, failed)
    }
    return sock
  }

  /** The task waiting for this frame (by its request_id), or null: no id, or nobody waits for it. */
  waitFor(text) {
    if (!this.waits.size || !text.includes('"request_id"')) return null
    const o = jsonObj(text)
    const id = o ? str(o, 'request_id') : ''
    return (id && this.waits.get(id)) || null
  }

  /** The socket is gone: every task in flight on it hears so (and ends LinkLost, as it did when it read the socket itself). */
  lostAll(sock, ev) {
    for (const w of this.waits.values()) if (w.sock === sock) w.queue.send(ev)
  }

  /** How many tasks are in flight on this socket (spec L-021); 0 = idle, free to close or give up. */
  inFlight(sock) {
    let n = 0
    for (const w of this.waits.values()) if (w.sock === sock) n++
    return n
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
      if (!s.send(ChatProtocol.auth(t), this.clock())) throw new LinkDown('brain closed the link while signing in')
      const ans = await s.next(this.connectS, signal)
      if (ans == null || ans.type === 'open') throw new LinkDown('no sign-in answer from the brain')
      if (ans.type === 'text') {
        const f = ChatProtocol.parse(ans.text)
        if (f.type !== 'authenticated') throw new LinkRefused(REFUSED)
        this.features = f.features
        try {
          this.onFeatures(this.features)
        } catch { /* the screen's business */ }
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

  // ── the kept connection ─────────────────────────────────────────────
  /** Keep the connection between tasks (Live awake), or let it go once nothing uses it (asleep, off). */
  keep(on) {
    this.keeping = !!on
    if (!this.keeping) this.release()
  }

  /** Opens (and signs in) the kept connection ahead of the first task; problems are left for that task. */
  warm() {
    this.keep(true)
    this.acquire(null).then(() => this.done(), () => {})
  }

  /** A new sign-in: the kept connection was signed in with the old token, so it goes. */
  reset() {
    this.gen++
    const s = this.sock
    this.sock = null
    if (s && this.inFlight(s) === 0) s.close()
    else if (s) s.dead = true                                      // closed when its last task ends
  }

  /** The connection to use now: the kept one, or a new one. Rejects with LinkDown / LinkRefused. */
  async acquire(signal) {
    this.users++
    try {
      for (let opened = 0; ; opened++) {
        const s = this.sock
        if (s && s.alive && await this.fresh(s, signal)) return s
        if (s && this.sock === s) this.forget(s)
        if (opened >= 2) throw new LinkDown('the brain keeps closing the link')
        if (!this.opening) {
          const gen = this.gen
          // shared: one caller giving up stops nobody else; the connect and sign-in have their own limits
          this.opening = this.open(null).finally(() => { this.opening = null })
          this.opening.then((x) => {
            if (gen !== this.gen) {
              x.close()                                          // signed in with the old token
              return
            }
            this.sock = x
            this.release()                                       // everyone gave up meanwhile, not kept: closed
          }, () => {})
        }
        await guard(this.opening, signal)
      }
    } catch (e) {
      this.users--
      throw e
    }
  }

  /**
   * True when the connection can be trusted with a task: something came from the brain in the last
   * link_fresh_s, or it answers a ping within link_check_s.
   */
  async fresh(s, signal) {
    const now = this.clock()
    if (now - s.lastRecv < this.freshS) return true
    const heard = s.heard()
    if (!s.send(ChatProtocol.PING, now)) return false
    s.pingAt = now
    const ok = await this.scheduler.timeout(heard.then(() => true), this.checkS, signal)
    return ok === true && s.alive
  }

  /** A user of the connection is finished with it. */
  done() {
    this.users = Math.max(0, this.users - 1)
    this.release()
  }

  /** Not kept and nobody uses it: closed. */
  release() {
    if (this.keeping || this.users > 0) return
    const s = this.sock
    this.sock = null
    if (s) s.close()
  }

  forget(s) {
    if (this.sock === s) this.sock = null
    s.cancel()
    this.lostAll(s, { type: 'closed', code: 0, reason: 'the link was given up' })   // a task on it ends "unknown"
  }

  /**
   * About every 0.25 s (the engine's tick and page timer): a ping when the connection has been
   * quiet link_ping_s, and the connection given up when a ping went unanswered link_pong_s.
   */
  tick() {
    const s = this.sock
    if (!s) return
    if (!s.alive) {
      if (this.inFlight(s) === 0) this.forget(s)
      return
    }
    const now = this.clock()
    if (s.pingAt > 0) {
      if (now - s.pingAt >= this.pongS) this.forget(s)             // no answer: gone (a task on it ends "unknown")
      return
    }
    if (now - Math.max(s.lastRecv, s.lastSent) >= this.pingS && s.send(ChatProtocol.PING, now)) s.pingAt = now
  }

  /**
   * One task: resolves with its BrainAnswer; onProgress(message) for the brain's progress lines, onProgress('', status)
   * for its early word on a PC agent sentence (spec L-024: "nandi" = the normal road took it over). Several tasks may
   * run at once on the one connection (spec L-021): each reads only the frames of its own request id, from its
   * own queue, registered before the query goes out so no frame can slip past.
   */
  async run(task, onProgress, signal) {
    const query = ChatProtocol.query(task.query(), this.clientId, this.deviceName, task.id,
      { voice: true, lang: task.lang === 'en' ? 'en' : 'hi', stream: false, source: 'live', quick: task.quick, effort: task.effort || '',
        pc: !!task.pc, speaker: task.speaker || null, partOf: task.partOf || '', dictated: !!task.dictated })
    let s = null
    let w = null
    for (let attempt = 0; ; attempt++) {
      s = await this.acquire(signal)                             // LinkDown / LinkRefused: nothing was sent
      w = { queue: new Queue(), sock: s }
      this.waits.set(task.id, w)
      if (s.send(query, this.clock())) break
      this.waits.delete(task.id)
      this.forget(s)                                             // closed meanwhile: nothing was sent
      this.done()
      if (attempt >= 1) throw new LinkDown('the brain closed the link before the task was sent')
    }
    task.sentAt = this.clock()
    try {
      for (;;) {
        const ev = await w.queue.receive(signal)
        if (ev.type === 'closed') throw new LinkLost(`the link closed while the brain worked (${ev.code} ${ev.reason})`)
        if (ev.type === 'failed') throw new LinkLost(`the link broke while the brain worked (${ev.why})`)
        const f = ChatProtocol.parse(ev.text)                    // its own request's frames only (connect() sorts them)
        if (f.type === 'progress') onProgress(f.message)
        else if (f.type === 'pc') onProgress('', f.status, f.line)
        else if (f.type === 'response') return new BrainAnswer(f.status, f.speech, f.response, f.errors, f.pc || '', f.screen || '', f.pcThen || '')
      }
    } catch (e) {
      if (e instanceof LinkLost) this.forget(s)
      // given up here (the task list's time limit, or its worker stopped): the brain is told to stop it
      // too, as closing a per-task connection used to tell it
      else if (isCancel(e) && s.alive) s.send(ChatProtocol.cancel(task.id), this.clock())
      throw e
    } finally {
      this.waits.delete(task.id)
      if (s.dead && this.sock !== s && this.inFlight(s) === 0) s.close()   // let go (reset / not kept): closed after its last task
      this.done()
    }
  }

  /**
   * Saves lines Live answered itself into Nandi's conversation (spec L-008), over the connection Live
   * keeps; nothing waits for the answer. False when the brain can't take notes (an older brain) or can't
   * be reached: the lines are then simply not saved.
   */
  async note(lines, signal) {
    if (!this.features.includes('notes') || !lines.length) return false
    let s
    try {
      s = await this.acquire(signal)
    } catch (e) {
      if (isCancel(e)) throw e
      return false
    }
    try {
      this.notes = (this.notes || 0) + 1
      return s.send(ChatProtocol.note(`live-note-${Math.round(this.clock() * 1000)}-${this.notes}`, lines, this.clientId,
        this.deviceName), this.clock())
    } finally {
      this.done()
    }
  }

  /**
   * The voice door (spec L-013): his words about the work in hand go to the brain at once, on the
   * connection Live keeps (also while a task runs on it), and the brain says what it did with them:
   * the parsed control_result. Null when the brain has no door (an older brain), can't be reached, or
   * gives no answer within door_s (connection included): Live then goes on as before. Nothing is resent. about: the
   * line may be about the cards on his screen (spec L-025, ChatProtocol.control).
   */
  async control({ words, lang = '', speaker = null, tasks = [], card = '', about = null }, signal) {
    if (!this.canControl) return null
    const id = `live-door-${Math.round(this.clock() * 1000)}-${++this.controls}`
    const answer = deferred()
    this.controlWaits.set(id, answer)
    try {
      return await this.scheduler.timeout(async (sig) => {
        let s
        try {
          s = await this.acquire(sig)
        } catch (e) {
          if (isCancel(e)) throw e
          return null                                            // LinkDown / LinkRefused: nothing was sent
        }
        try {
          if (!s.send(ChatProtocol.control(id, words, lang, speaker, tasks, this.clientId, this.deviceName, card,
            this.canScreen ? about : null), this.clock())) return null
          return await guard(answer.promise, sig)
        } finally {
          this.done()
        }
      }, this.controlS, signal)
    } finally {
      this.controlWaits.delete(id)
    }
  }

  /** A control_result came: to the voice-door frame waiting for it (a late one finds nobody). */
  controlAnswered(f) {
    const w = this.controlWaits.get(f.requestId)
    if (w) w.complete(f)
  }

  /**
   * The PC agent mode (spec L-024): the brain may start on these words; nothing runs and nothing is answered.
   * '' = the mode was just switched on. A problem is left for the sentence itself.
   */
  async prepare(words) {
    if (!this.canPc) return false
    let s
    try {
      s = await this.acquire(null)
    } catch {
      return false
    }
    try {
      return s.send(ChatProtocol.pcPrepare(words, this.clientId), this.clock())
    } finally {
      this.done()
    }
  }

  /** Asks the brain to stop a running task (it answers that task with status "cancelled"), on the connection it went out on. */
  async cancel(task) {
    const w = this.waits.get(task.id)
    const s = (w && w.sock) || this.sock
    if (s) s.send(ChatProtocol.cancel(task.id), this.clock())
  }

  /** Signs in (or finds the kept connection signed in): [true, "ok"], or [false, why]. Not kept: hangs up. */
  async check(signal) {
    try {
      await this.acquire(signal)
    } catch (e) {
      if (e instanceof LinkDown) return [false, e.message || 'down']
      throw e
    }
    this.done()
    return [true, 'ok']
  }

  toString() {
    return `BrainLink(${this.address()}, client=${this.clientId})`      // never the token
  }
}
