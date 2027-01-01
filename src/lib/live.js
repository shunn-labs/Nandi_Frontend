// ═══════════════════════════════════════════════════════════
//  live.js  –  Nandi Live: the always-listening conversation agent, in this page
//
//  Live runs inside the page (Chrome, or the Nandi desktop app): it listens
//  through this page's microphone, works out which lines were meant for
//  Nandi, sends those commands to Nandi's brain one at a time and tells the
//  results in one spoken report. It uses the owner's own ElevenLabs and
//  Anthropic keys (Settings › Live conversation). The engine is
//  lib/live/web/engine.js on the core in lib/live/ (see its README); it is
//  loaded only when Live is first pressed.
//
//  This file is the page's side: the Live button, and what the panel shows.
//  The engine sends the panel the same messages the PC service used to:
//  {type: hello_ok | control | error} and its events as
//  {kind: line | said | partial | state | task | link | listening | notice |
//  sleep | door}, each folded into the panel's state by liveReduce(); the mic level
//  ({kind: level}, while awake) goes only to onLevel() listeners, and what the
//  brain wrote to be shown ({kind: answer, id, text, asked}, once per task) only
//  to onAnswer() listeners: the page makes it an Answer card.
//
//  Live starts asleep, like the phone and the Pi: only the "hey Nandi" model
//  in this page listens, and nothing is sent anywhere until it wakes ("hey
//  Nandi", the panel's Wake, the desktop app's key). "Nandi, so jao" or
//  "bye bye" (or Sleep) puts it back to sleep.
//
//  One page drives Live (a Web Lock). Another page that presses Live follows
//  it over a BroadcastChannel: it shows what the driving page hears, and its
//  Stop all, Off, Wake, Sleep and Check echo reach the driving page.
//
//  Plain logic with no browser in it: the engine, the channel and the lock
//  are injectable; the tests are live.test.js (`npm test`).
// ═══════════════════════════════════════════════════════════

const KEEP_LINES = 8
const KEEP_TASKS = 12
/** The Web Lock and the BroadcastChannel that pages share for Live. */
const LIVE_NAME = 'nandi-live'
/** Live that was switched on only for an urgent message is off again this long after she falls asleep: her goodbye first. */
const LENT_MS = 6000

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))
/** Why Live woke or slept, as the wake log keeps it: a short word (tap by default). */
const reasonOf = (v) => asText(v).trim().slice(0, 40) || 'tap'
/**
 * A card as Live gets it (spec L-017): { id, say?, lang?, listen_s?, outcome? }, cut to size, plus requestId (spec L-021: the
 * task it waits on, as the brain's frame names it); null without an id or a request id.
 */
export function cardOf(v) {
  if (!v || typeof v !== 'object') return null
  const id = asText(v.id).slice(0, 80)
  const requestId = asText(v.requestId).slice(0, 80)               // spec L-021: the task the card waits on
  if (!id && !requestId) return null
  const c = {}
  if (id) c.id = id
  if (requestId) c.requestId = requestId
  const say = asText(v.say).trim().slice(0, 400)
  if (say) Object.assign(c, { say, lang: asText(v.lang).slice(0, 8), listen_s: Math.min(Number(v.listen_s) > 0 ? Number(v.listen_s) : 20, 120) })
  if (v.outcome) c.outcome = asText(v.outcome).slice(0, 40)
  return c
}
const errText = (e) => asText(e && typeof e === 'object' && 'message' in e ? e.message : e)

/** What the panel shows before anything is known. */
export function initialLive() {
  return {
    on: false,            // Live is pressed on this page (the page wants it running)
    conn: 'off',          // off | connecting (starting) | open (running here, or followed on another page)
    control: false,       // this page drives Live: its mic, its sign-in and its brain are the ones used
    listening: false,     // Live's microphone is on
    asleep: false,        // Live is on but asleep: only the wake word listens, nothing is sent
    call: '',             // he is on a call on this device: '' | ringing | on (Live is quiet, spec L-034)
    wakes: {},            // wakes since Live was switched on, by why: { word, tap, shortcut, … }
    lastWake: '',         // why it last woke
    speed: null,          // {start, brain, speak, n}: medians (ms) of the last commands' timing marks
    lastHeard: '',        // the last line meant for Nandi
    lastEcho: '',         // the id of the last line that was Nandi's own voice (its words were on the screen while heard)
    link: 'none',         // Live ↔ Nandi's brain: none | ok | down | refused
    linkWhy: '',
    pcMode: false,        // the PC agent mode: his sentences go to the brain's PC buttons (spec L-024)
    pcLine: null,         // {id, state, line}: his last sentence in that mode, and what it came to (spec L-027)
    door: false,          // he can answer cards by voice: the brain's voice door, with voice ID (spec L-013)
    mode: 'idle',         // Live's own mode: idle | talking | dictation | busy
    speaking: false,      // Nandi is talking through Live
    partial: '',          // what is being heard right now
    said: '',             // the last thing Nandi said
    lines: [],            // [{id, text, to, what}], oldest first
    tasks: [],            // [{id, text, words, status, step, answer, shown, error, screen, told}], newest first
    notice: '',
    error: '',
  }
}

/** screen (spec L-025): ok | no once the brain did it as a command about the cards on his screen; '' = an ordinary task. */
export const TASK_FIELDS = ['id', 'text', 'words', 'status', 'step', 'answer', 'shown', 'error', 'screen']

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
        ...s, conn: s.on && msg.listening ? 'open' : s.conn,
        control: !!msg.control, listening: !!msg.listening, asleep: !!msg.listening && !!msg.asleep, call: asText(msg.call),
        link: asText(msg.link) || 'none', door: !!msg.door, pcMode: !!msg.pc_mode, error: '',
        tasks: (Array.isArray(msg.tasks) ? msg.tasks : []).filter(t => t && t.id).map(taskOf).reverse().slice(0, KEEP_TASKS),
      }
    case 'control':
      return msg.listening ? { ...s, control: !!msg.control, listening: true }
        : { ...s, control: !!msg.control, listening: false, partial: '', asleep: false, pcMode: false }
    case 'error':
      return { ...s, error: asText(msg.error) }
    default:
  }
  switch (msg.kind) {
    case 'listening':
      return msg.on ? { ...s, listening: true } : { ...s, listening: false, partial: '', asleep: false, pcMode: false }
    case 'sleep': {
      const asleep = !!msg.asleep
      const wakes = msg.wakes && typeof msg.wakes === 'object' ? { ...msg.wakes } : s.wakes
      return { ...s, asleep, partial: '', wakes, lastWake: asleep ? s.lastWake : asText(msg.reason) }
    }
    case 'again':                                      // the voice server or the microphone went away: Live tries again by itself
      return { ...s, conn: 'connecting', listening: false, asleep: false, partial: '', speaking: false, pcMode: false, pcLine: null, call: '' }
    case 'call':
      return { ...s, call: asText(msg.state) }
    case 'link':
      return { ...s, link: asText(msg.state) || 'none', linkWhy: asText(msg.why) }
    case 'door':
      return { ...s, door: !!msg.on }
    case 'pc_mode':
      return { ...s, pcMode: !!msg.on, pcLine: null }
    case 'pc_line':
      return { ...s, pcLine: { id: asText(msg.id), state: asText(msg.state), line: asText(msg.line) } }
    case 'state':
      return { ...s, mode: asText(msg.mode) || s.mode, speaking: !!msg.speaking }
    case 'partial':
      return { ...s, partial: asText(msg.text) }
    case 'said':
      return msg.how === 'error' ? s : { ...s, said: asText(msg.text) }
    case 'line': {
      if (msg.to === 'echo') return s.partial ? { ...s, partial: '', lastEcho: asText(msg.id) } : s      // Nandi's own voice
      const line = { id: asText(msg.id), text: asText(msg.text), to: asText(msg.to), what: asText(msg.what) }
      return { ...s, partial: '', lines: [...s.lines.filter(l => l.id !== line.id), line].slice(-KEEP_LINES),
        lastHeard: line.to === 'nandi' ? line.text : s.lastHeard }
    }
    case 'task':
      return { ...s, tasks: upsertTask(s.tasks, msg) }
    case 'notice':
      return { ...s, notice: asText(msg.text) }
    case 'speed': {
      const ms = x => (typeof x === 'number' && Number.isFinite(x) ? x : null)
      return { ...s, speed: { start: ms(msg.start), brain: ms(msg.brain), speak: ms(msg.speak), n: Number(msg.n) || 0 } }
    }
    default:
      return s
  }
}

// ── the real engine, loaded on first use ────────────────────────────────
function siteStorage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null                                   // site data blocked: nothing is kept
  }
}

/**
 * Live on Nandi's voice server where it offers it (no keys in this browser), else Live in this page with
 * the owner's keys. Asked again at each first start of a page's Live; no answer at all (the network is not
 * there yet) counts as what it said the last time.
 */
async function loadBrowserEngine({ brain, onMessage }) {
  const { serverLiveInfo, serverLiveKnown, serverLiveUrl } = await import('./live/web/serverLive.js')
  if (await serverLiveInfo({ fresh: true }) || serverLiveKnown()) {
    const [{ RemoteEngine }, b] = await Promise.all([import('./live/web/remoteEngine.js'), import('./live/web/browserDeps.js')])
    return new RemoteEngine({ deps: b.browserDeps(), url: serverLiveUrl(), brain, storage: siteStorage(), onMessage })
  }
  const [{ LiveEngine }, b] = await Promise.all([import('./live/web/engine.js'), import('./live/web/browserDeps.js')])
  return new LiveEngine({ pack: b.livePack(), deps: b.browserDeps(), storage: siteStorage(), brain, onMessage })
}

async function browserAudioAllowed() {
  const b = await import('./live/web/browserDeps.js')
  return b.audioAllowed()
}

async function browserMayStart() {
  const b = await import('./live/web/browserDeps.js')
  return await b.micAllowed() && await b.audioAllowed()
}

function browserChannel() {
  return typeof globalThis.BroadcastChannel === 'function' ? new globalThis.BroadcastChannel(LIVE_NAME) : null
}

/**
 * Settings › Live conversation › Test keys: a tiny real call to each service with the saved keys.
 * Resolves with [[ok, text], …].
 */
export async function testLiveKeys() {
  const [{ testKeys }, b] = await Promise.all([import('./live/web/engine.js'), import('./live/web/browserDeps.js')])
  return testKeys({ pack: b.livePack(), deps: b.browserDeps(), storage: siteStorage() })
}

/**
 * Live for this page.
 *
 *   brain          { getToken, url, httpUrl?, clientId, deviceName, recentChat? }: Live's commands go to Nandi's brain
 *                  as this page (the token is read for every task); recentChat(n) → [{ who, text }], the
 *                  last lines of the chat, read at each wake for the judge; httpUrl, the brain's http(s) base,
 *                  lets the engine fetch the brain's quick actions for the judge (spec L-020)
 *   createEngine   ({ brain, onMessage }) → engine (default: the in-page engine, loaded on first use)
 *   audioAllowed   () → may the page start sound without a tap (after a reload)
 *   mayStart       () → may it also open the microphone without asking him (spec L-044: Live off, something urgent)
 *   channel        () → a BroadcastChannel-like { postMessage, onmessage, close }, or null
 *   locks          navigator.locks (a page that follows waits on the lock to see the driver go)
 *
 * Returns { getState, subscribe, onLevel, onAnswer, onDak, start, stop, resume, wake, sleep, cancelAll, pcModeOff, needsYou, offer,
 * callState, echoCheck, dispose }.
 */
export function createLiveClient({
  brain = null, createEngine = loadBrowserEngine, audioAllowed = browserAudioAllowed, mayStart = browserMayStart, channel = browserChannel,
  locks = globalThis.navigator ? globalThis.navigator.locks : undefined,
} = {}) {
  let state = initialLive()
  let engine = null
  let enginePromise = null
  let role = null               // null | 'driver' | 'follower'
  let wakeOnDrive = ''          // a wake asked for while this page was still starting Live (the talk key): given once it drives
  let chan = null
  let watch = null              // a follower's wait for the lock (the driver gone)
  let starting = false
  let inCall = ''               // a call on this device (spec L-034): '' | ringing | on; kept for a Live started in the middle of it
  let lent = false              // Live was off here and is on only for an urgent message (spec L-044)
  let lentTimer = null
  let gen = 0                   // dispose() makes earlier starts moot
  const subs = new Set()
  const levelSubs = new Set()
  const answerSubs = new Set()
  const dakSubs = new Set()
  /** What the brain wrote for a task, to the page's Answer card: once per task id. */
  const answered = new Set()
  function toAnswerSubs(msg) {
    const id = asText(msg.id)
    const text = asText(msg.text)
    if (!id || !text.trim() || answered.has(id)) return
    answered.add(id)
    if (answered.size > 50) answered.delete(answered.values().next().value)
    for (const fn of [...answerSubs]) {
      try { fn({ id, text, asked: asText(msg.asked) }) } catch (err) { console.error('[live] answer listener failed:', err) }
    }
  }

  /** An offer's outcome (spec L-016, L-041): { offer_id, outcome: shown | later | no_answer | action_yes | action_no, item_id? }. */
  function toDakSubs(msg) {
    const ev = { offer_id: asText(msg.offer_id), outcome: asText(msg.outcome) }
    if (!ev.offer_id || !ev.outcome) return
    if (msg.item_id != null) ev.item_id = asText(msg.item_id)
    for (const fn of [...dakSubs]) {
      try { fn(ev) } catch (err) { console.error('[live] dak listener failed:', err) }
    }
  }

  const set = (next) => {
    if (next === state) return
    state = next
    for (const fn of [...subs]) {
      try { fn(state) } catch (err) { console.error('[live] listener failed:', err) }
    }
  }
  const off = (extra = {}) => ({ ...state, on: false, conn: 'off', control: false, listening: false, partial: '', tap: false, pcMode: false, ...extra })

  // ── the channel between pages ─────────────────────────────────────────
  const post = (m) => {
    if (!chan) return
    try { chan.postMessage(m) } catch { /* closed */ }
  }
  function openChannel() {
    if (chan) return
    try { chan = channel() } catch { chan = null }
    if (chan) chan.onmessage = (ev) => fromPage(ev && ev.data)
  }
  function closeChannel() {
    const c = chan
    chan = null
    if (c) {
      try { c.close() } catch { /* already closed */ }
    }
  }
  function tellCard(title, open, card) {
    Promise.resolve(engine.needsYou(title, open, card)).catch(() => {})
  }
  function endPcMode() {
    if (engine && typeof engine.pcModeOff === 'function') engine.pcModeOff()
  }
  function tellCall() {
    if (engine && typeof engine.callState === 'function') Promise.resolve(engine.callState(inCall)).catch(() => {})
  }
  function fromPage(m) {
    if (!m || typeof m !== 'object') return
    if (role === 'driver' && engine) {
      if (m.t === 'hello') {
        for (const msg of engine.snapshot()) post({ t: 'msg', msg })
      } else if (m.t === 'stop') {
        client.stop()
      } else if (m.t === 'cancel_all') {
        engine.cancelAll()
      } else if (m.t === 'pc_mode_off') {
        endPcMode()
      } else if (m.t === 'needs_you') {
        tellCard(asText(m.title).slice(0, 200), !!m.open, cardOf(m.card))
      } else if (m.t === 'echo_check') {
        engine.echoCheck().catch(() => {})
      } else if (m.t === 'wake') {
        engine.wake(reasonOf(m.reason)).catch(() => {})
      } else if (m.t === 'sleep') {
        engine.sleep(reasonOf(m.reason)).catch(() => {})
      }
    } else if (role === 'follower' && m.t === 'msg' && m.msg && typeof m.msg === 'object') {
      let msg = m.msg
      if (msg.kind === 'answer') { toAnswerSubs(msg); return }
      if (msg.type === 'hello_ok' || msg.type === 'control') msg = { ...msg, control: false }   // another page drives
      const next = liveReduce(state, msg)
      set(next)
      const stopped = (msg.type === 'hello_ok' || msg.type === 'control' || msg.kind === 'listening') && !next.listening
      if (stopped) letGo()
    }
  }

  // Another page drives Live: show what it hears; Stop all and Off reach it.
  function follow() {
    role = 'follower'
    set({ ...state, on: true, conn: 'open', control: false, listening: false })
    openChannel()
    post({ t: 'hello' })
    if (locks && typeof locks.request === 'function' && typeof AbortController === 'function') {
      const w = new AbortController()
      watch = w
      // granted only once the driving page lets go (Live off there, or the page closed)
      Promise.resolve()
        .then(() => locks.request(LIVE_NAME, { signal: w.signal }, () => {
          if (watch === w && role === 'follower') letGo()
        }))
        .catch(() => {})
    }
  }
  function letGo() {
    role = null
    if (watch) {
      try { watch.abort() } catch { /* done */ }
      watch = null
    }
    closeChannel()
    set(off())
  }

  // ── the engine ────────────────────────────────────────────────────────
  function fromEngine(msg, g) {
    if (g !== gen) return
    if (msg.kind === 'level') {                       // ~8 a second while awake: not the panel's state, not for other pages
      for (const fn of [...levelSubs]) {
        try { fn({ db: msg.db, open: !!msg.open }) } catch (err) { console.error('[live] level listener failed:', err) }
      }
      return
    }
    if (msg.kind === 'answer') {                      // a card for this page (and the pages that follow), not state
      toAnswerSubs(msg)
      if (role === 'driver') post({ t: 'msg', msg })
      return
    }
    if (msg.kind === 'dak') {                         // an offer's outcome: for this page only (it took the offer)
      toDakSubs(msg)
      return
    }
    let next = liveReduce(state, msg)
    if (msg.type === 'hello_ok' && next.on) next = { ...next, conn: 'open' }
    set(next)
    if (role === 'driver') post({ t: 'msg', msg })
    if (lent && msg.kind === 'sleep' && msg.asleep && msg.reason !== 'start') {
      clearTimeout(lentTimer)
      lentTimer = setTimeout(() => { if (lent && state.asleep) client.stop() }, LENT_MS)
    }
    // Live stopped by itself (the mic went away): this page lets go too
    if (msg.type === 'control' && !msg.listening && !starting && state.on && role !== 'follower') {
      role = null
      closeChannel()
      set(off())
    }
  }
  function getEngine() {
    if (!enginePromise) {
      const g = gen
      enginePromise = Promise.resolve()
        .then(() => createEngine({ brain, onMessage: msg => fromEngine(msg, g) }))
        .then((e) => {
          if (g === gen) engine = e
          else e.dispose()
          return e
        })
      enginePromise.catch(() => { enginePromise = null })
    }
    return enginePromise
  }

  /** keep: Live was on here before: a voice server that cannot be reached yet is waited for. */
  async function begin(keep = false) {
    const g = gen
    starting = true
    wakeOnDrive = ''
    set({ ...initialLive(), on: true, conn: 'connecting' })
    let r
    try {
      const e = await getEngine()
      if (g !== gen || !state.on) {
        if (g === gen) starting = false
        return
      }
      r = await e.start({ keep })
    } catch (e) {
      r = { error: `Live couldn't start: ${errText(e)}` }
    }
    if (g !== gen) return
    starting = false
    if (r.ok) {
      if (!state.on) {                                  // Off pressed while it started
        if (engine) engine.stop()
        return
      }
      role = 'driver'
      openChannel()
      if (state.conn !== 'open' && !r.waiting) set({ ...state, conn: 'open' })
      if (inCall) tellCall()
      if (wakeOnDrive) {
        const reason = wakeOnDrive
        wakeOnDrive = ''
        engine.wake(reason).catch(() => {})
      }
    } else if (r.busy) {
      if (state.on) follow()
    } else if (!r.stopped) {
      set(off({ error: asText(r.error), needKeys: !!r.needKeys }))
    }
  }

  /**
   * spec L-044: Live is off here and something urgent came. It is switched on for that, where this page may open its
   * microphone and play sound without asking him; once she sleeps again it is off, as he had left it. → is it on?
   */
  async function lend() {
    let ok = false
    try { ok = !!(await mayStart()) } catch { ok = false }
    if (!ok || state.on || starting) return false
    await begin()
    lent = role === 'driver'
    return lent
  }
  const keepLent = () => { lent = false; clearTimeout(lentTimer) }

  const client = {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn)
      return () => { subs.delete(fn) }
    },
    /** The mic level while Live is awake on this page, ~8 times a second: fn({ db, open }). Kept out of the state. */
    onLevel(fn) {
      levelSubs.add(fn)
      return () => { levelSubs.delete(fn) }
    },
    /** What the brain wrote to be shown for a finished task (more than its spoken line): fn({ id, text, asked }), once per task. */
    onAnswer(fn) {
      answerSubs.add(fn)
      return () => { answerSubs.delete(fn) }
    },
    /** How the brain's Dak offers ended (spec L-016): fn({ offer_id, outcome, item_id? }). */
    onDak(fn) {
      dakSubs.add(fn)
      return () => { dakSubs.delete(fn) }
    },
    /**
     * The brain's Dak offer (a dak_offer frame, spec L-016), to Live on this page → true when Live took it
     * (its outcome comes through onDak). False: not this page's Live (off, starting, another page drives it,
     * asleep, an older pack or voice server): the page answers "no_answer". With `wake` it is taken asleep too, and an
     * urgent one switches Live on here (spec L-044).
     */
    async offer(o) {
      const now = o != null && o.wake === 'urgent' && !state.on && !starting ? await lend() : false
      if (role !== 'driver' || !engine || typeof engine.offer !== 'function') return false
      let took = false
      try {
        took = !!(await engine.offer(o))
      } catch { /* not taken */ }
      if (now && !took) client.stop()
      return took
    },
    /** The Live button, on (or the tap after a reload): the mic, the speech detector, the keys, then listening. */
    start() {
      if (state.on && !state.tap) return
      begin()
    },
    /** The Live button, off: Live stops listening here, or on the page that drives it (tasks already given still finish). */
    stop() {
      if (role === 'follower') {
        post({ t: 'stop' })
        letGo()
        return
      }
      starting = false
      wakeOnDrive = ''
      keepLent()
      if (engine) engine.stop()
      role = null
      closeChannel()
      if (state.on) set(off())
    },
    /** After a reload while Live was on: start again, or wait for one tap if the page may not play sound yet. */
    async resume() {
      if (state.on) return
      const g = gen
      set({ ...initialLive(), on: true, conn: 'connecting' })
      let ok = false
      try { ok = !!(await audioAllowed()) } catch { ok = false }
      if (g !== gen || !state.on || state.conn !== 'connecting' || starting) return
      if (ok) begin(true)
      else set({ ...state, tap: true })
    },
    /**
     * Wakes Live without the wake word (the panel's Wake, the desktop app's key: reason 'shortcut'), on the
     * page that drives it. Awake already, nothing changes.
     */
    wake(reason = 'tap') {
      if (role === 'follower') post({ t: 'wake', reason: reasonOf(reason) })
      else if (role === 'driver' && engine) engine.wake(reasonOf(reason)).catch(() => {})
      else if (starting) wakeOnDrive = reasonOf(reason)            // still starting: Live already listens, but this page drives it a moment later
    },
    /** Puts Live to sleep without the words (the panel's Sleep), on the page that drives it. */
    sleep(reason = 'tap') {
      if (role === 'follower') post({ t: 'sleep', reason: reasonOf(reason) })
      else if (role === 'driver' && engine) engine.sleep(reasonOf(reason)).catch(() => {})
    },
    /** The PC agent badge's button: the mode ends, on the page that drives Live. */
    pcModeOff() {
      if (role === 'follower') post({ t: 'pc_mode_off' })
      else endPcMode()
    },
    cancelAll() {
      if (role === 'follower') post({ t: 'cancel_all' })
      else if (engine) engine.cancelAll()
    },
    /**
     * A card that waits for him came up on this screen (isOpen), or closed. card (spec L-017, a brain with Munshi):
     * { id }, with the brain's question for this device { id, say, lang, listen_s }, or { id, outcome } when it closed.
     */
    needsYou(title, isOpen = true, card = null) {
      const t = asText(title).slice(0, 200)
      const c = cardOf(card)
      if (role === 'follower') post({ t: 'needs_you', title: t, open: !!isOpen, ...(c ? { card: c } : {}) })
      else if (engine) tellCard(t, !!isOpen, c)
    },
    /**
     * A call on this device (spec L-034): 'ringing' | 'on' | '' (over). The page that drives Live here is told by the
     * brain itself, as every page is, so nothing goes over the channel.
     */
    callState(next) {
      const c = next === 'ringing' || next === 'on' ? next : ''
      if (c === inCall) return
      inCall = c
      if (role === 'driver') tellCall()
    },
    /**
     * Settings › Check echo, on the page that drives Live (a page that follows asks it; the result
     * then shows as the Live panel's notice). → { text } | { error }
     */
    async echoCheck() {
      if (role === 'follower') {
        post({ t: 'echo_check' })
        return { text: 'Asked the page that drives Live: its result shows on that page.' }
      }
      if (role !== 'driver' || !engine) return { error: 'Turn Live on first.' }
      try {
        return await engine.echoCheck()
      } catch (e) {
        return { error: errText(e) }
      }
    },
    /** The page goes away: Live stops here (a page that followed just lets go). Usable again afterwards. */
    dispose() {
      gen++
      starting = false
      keepLent()
      if (watch) {
        try { watch.abort() } catch { /* done */ }
        watch = null
      }
      const e = engine
      engine = null
      enginePromise = null
      role = null
      closeChannel()
      if (e) e.dispose()
      state = initialLive()
    },
  }
  return client
}
