// ═══════════════════════════════════════════════════════════
//  engine.js  –  Nandi Live inside the page (the app's LiveEngine.kt)
//
//    mic → speech gate (Silero, in the page) → ElevenLabs Scribe (only the speech) →
//    rules / Claude Haiku (who was it for? a command?) → ElevenLabs voice or a saved quick line → speaker
//                                                     ↘ task list → the brain (/ws/chat, one at a time)
//                                                                   → the reporter tells the results at your pause
//
//  The logic is the core's (../*.js, a port of the app's Kotlin and the
//  agent's Python); this file only wires it to the page, as LiveEngine.kt
//  wires it to the phone:
//
//  - One page drives Live: a Web Lock ("nandi-live", ifAvailable). Another
//    page that presses Live gets { busy: true } and follows (lib/live.js).
//  - Start: keys → speech detector → speaker and mic → the first Scribe
//    token (checks the key and the network) → the parts → brain mode. Any
//    failure undoes what was opened and says why.
//  - Time comes from the audio: each 10 ms frame pumps the scheduler. A slow
//    page timer pumps only while no audio flows (Live off with tasks still
//    open, a stalled mic), so brain tasks, holds and retries keep moving.
//  - Stop: the mic, the voice and Scribe stop at once; the task list, the
//    link and the reporter live on (they belong to the engine, not the
//    session): tasks already given still finish, and their results are told
//    at the next pause after Live is on again (Kotlin and the agent do the
//    same: the reporter speaks only while Live listens). The page timer runs
//    until no task is open.
//
//  Everything browser-specific comes in through `deps` (browserDeps.js in a
//  page, fakes in engine.test.js). What the panel reads goes to onMessage:
//  the core's bus events plus { type: hello_ok | control | error } and
//  { kind: listening } from here (README "Bus events").
// ═══════════════════════════════════════════════════════════

import { BrainLink } from '../brainLink.js'
import { LiveBus } from '../bus.js'
import { Conductor } from '../conductor.js'
import { IllegalStateError, LiveEchoCheck } from '../echoCheck.js'
import { LiveEars } from '../ears.js'
import { LiveGate } from '../gate.js'
import { LiveMeter } from '../meter.js'
import { Reporter } from '../reporter.js'
import { CancelledError, cancelReason, childController, createScheduler, errMessage, isCancel, launch, monotonicNow } from '../scheduler.js'
import { LiveStore } from '../store.js'
import { KEEP_TASKS, TaskList } from '../tasks.js'
import { LiveClips, LiveVoice, MemoryClipStore, PretendExecutor, chunksOf } from '../voice.js'
import { ClaudeJudge } from './judge.js'
import { LiveKeys, missingText } from './keys.js'
import { joinPcm } from './pcm.js'
import { TokenPool, fetchToken, scribeFactory } from './scribe.js'
import { SilentSpeaker } from './speaker.js'
import { ElevenTts } from './tts.js'
import { syncVad } from './vad.js'

export const LOCK_NAME = 'nandi-live'
/** Frames waiting for the speech detector (5 s): older ones are dropped (Kotlin: Channel(500, DROP_OLDEST)). */
export const MAX_BACKLOG = 500
/** The page timer's period, and how long without audio counts as "no audio flowing". */
export const IDLE_PUMP_MS = 1000
const NO_AUDIO_S = 0.5

/** No voice at all (the lab's pipeline mode): nothing is spent on speech. */
const SILENT_TTS = Object.freeze({ voiceId: 'silent', model: 'silent', async *stream() {} })

function micWhy(e) {
  const name = e && e.name
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'Nandi needs the microphone permission.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return "Live couldn't start: no microphone was found."
  if (name === 'NotReadableError' || name === 'TrackStartError') return "Live couldn't start: the microphone is in use by another app."
  return null
}

/** The Web Lock, if this page can have it now: { release() } or null (another page drives Live). */
export function acquireLock(locks, name = LOCK_NAME) {
  if (!locks || typeof locks.request !== 'function') return Promise.resolve({ release() {} })   // no Web Locks: no guard
  return new Promise((resolve, reject) => {
    let release = null
    locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(null)
        return undefined
      }
      return new Promise((done) => {
        release = done
        resolve({ release: () => done() })
      })
    }).catch((e) => {
      if (release == null) reject(e)
    })
  })
}

export class LiveEngine {
  /**
   * pack        the parsed conversation pack
   * deps        the page: { locks, openMic, loadVad, createSpeaker, clips, WebSocket, fetch, loadSdk?,
   *             judgeClient?, setTimer, clearTimer, setRepeat, clearRepeat, online }
   * storage     localStorage (keys, meter, day logs, task records), or a fake
   * brain       { getToken, url, clientId, deviceName } – commands go to Nandi's brain; null = the
   *             test build's pretend commands (the lab)
   * voice       false = Live never speaks (the lab's pipeline mode: no voice credits)
   * onMessage   (msg) for liveReduce: every bus event and the adapter's own messages
   */
  constructor({ pack, deps, storage = null, brain = null, voice = true, onMessage = () => {}, clock = monotonicNow,
    wallMs = () => Date.now(), onError = (e) => console.error('[live]', e) }) {
    this.pack = pack
    this.deps = deps
    this.storage = storage
    this.brainOpts = brain
    this.speaks = voice
    this.onMessage = onMessage
    this.clock = clock
    this.wallMs = wallMs
    this.onError = onError
    this.keys = new LiveKeys({ storage, defaultVoice: pack.models.defaultVoice })
    this.bus = new LiveBus({ wallMs, onError })
    this.meter = new LiveMeter({ storage, prices: pack.prices, micRate: pack.micRate, frameMs: pack.frameMs })
    this.store = new LiveStore({ storage })
    this.sched = createScheduler({ now: clock, onError })
    this.root = new AbortController()
    this.clipStore = deps.clips || new MemoryClipStore()
    this.clipsLoaded = false
    this.session = null
    this.starting = null              // the session being started
    this.restored = false
    this.lastAudio = -1e9
    this.idleTimer = null
    this.lastToken = undefined
    this.offBus = this.bus.subscribe(ev => this.send(ev))

    // Brain mode: the list, the link and the reporter outlive a session (Kotlin: fields of the engine).
    this.taskList = new TaskList({
      bus: this.bus, store: this.store, timing: pack.brain.timing, defaultHoldS: pack.timing.holdS,
      onFinished: t => this.reporter.add(t), onNotice: t => this.notice(t), clock, scheduler: this.sched, wallMs,
    })
    this.reporter = new Reporter({
      voice: () => (this.session ? this.session.voice : null), judge: () => (this.session ? this.session.judge : null),
      tasks: this.taskList, timing: pack.brain.timing, needsYouText: pack.brain.needsYou, clock,
      signal: this.root.signal, onError,
    })
    this.link = null
    if (brain) {
      this.link = new BrainLink({
        url: brain.url, getToken: brain.getToken, clientId: brain.clientId, deviceName: brain.deviceName,
        connectS: pack.brain.timing.brainConnectS, WebSocket: deps.WebSocket, scheduler: this.sched,
      })
      launch(sig => this.taskList.run(sig), { signal: this.root.signal, onError })   // the one worker
    }
  }

  get on() {
    return this.session != null
  }

  send(msg) {
    try {
      this.onMessage(msg)
    } catch (e) {
      this.onError(e)
    }
  }

  notice(text) {
    this.bus.emit('notice', { text })
  }

  // ── start / stop ────────────────────────────────────────────────────
  /** Live on: { ok } | { busy } (another page drives it) | { error, needKeys? } | { stopped } (Off meanwhile). */
  async start() {
    if (this.session || this.starting) return { ok: true }
    const s = { ctl: childController(this.root.signal), lock: null, n: 0, frames: [], draining: false, ready: false, ran: false }
    this.starting = s
    const check = () => {
      if (s.ctl.signal.aborted) throw cancelReason(s.ctl.signal)
    }
    try {
      s.lock = await acquireLock(this.deps.locks)
      if (!s.lock) {
        s.ctl.dispose()
        return { busy: true }
      }
      check()
      s.keys = this.keys.value
      if (s.keys.missing.length) {
        this.teardown(s)
        return { error: missingText(s.keys.missing), needKeys: true }
      }
      if (this.deps.online && !this.deps.online()) {
        this.teardown(s)
        return { error: 'No internet connection.' }
      }
      this.restore()
      s.vad = await this.deps.loadVad()
      check()
      s.speaker = this.speaks ? this.deps.createSpeaker({ rate: this.pack.voiceRate }) : new SilentSpeaker()
      await s.speaker.ready()
      check()
      s.mic = await this.deps.openMic({ onFrames: f => this.onFrames(s, f), onEnded: () => this.micEnded(s) })
      check()
      s.tokens = new TokenPool({ mint: sig => fetchToken(s.keys.elevenLabs, { fetch: this.deps.fetch, signal: sig }), now: this.clock })
      await s.tokens.prime(s.ctl.signal)
      if (this.speaks && !this.clipsLoaded) {
        if (typeof this.clipStore.load === 'function') await this.clipStore.load()
        this.clipsLoaded = true
      }
      check()
      this.build(s)
      this.run(s)
      return { ok: true }
    } catch (e) {
      this.teardown(s)
      if (isCancel(e) && s.ctl.signal.aborted) return { stopped: true }
      return { error: micWhy(e) || `Live couldn't start: ${errMessage(e)}` }
    } finally {
      if (this.starting === s) this.starting = null
    }
  }

  /** The parts of one session (Kotlin: the Session class). */
  build(s) {
    const { pack, clock, sched, deps } = this
    const sig = s.ctl.signal
    s.facade = syncVad(s.vad)
    s.gate = new LiveGate({ vad: s.facade, prerollMs: pack.timing.prerollMs, hangMs: pack.timing.hangMs,
      echoTailS: pack.timing.echoTailS, clock, frameMs: pack.frameMs })
    s.tts = this.speaks
      ? new ElevenTts({ key: s.keys.elevenLabs, voiceId: s.keys.voiceId, pack, meter: this.meter, onNotice: t => this.notice(t),
        fetch: deps.fetch, now: clock, setTimer: deps.setTimer, clearTimer: deps.clearTimer })
      : SILENT_TTS
    s.clips = new LiveClips({ tts: s.tts, texts: pack.clips, store: this.clipStore })
    s.voice = new LiveVoice({ speaker: s.speaker, tts: s.tts, clips: s.clips, meter: this.meter, echoTailS: pack.timing.echoTailS, clock })
    s.judge = new ClaudeJudge({ apiKey: s.keys.anthropic, pack, meter: this.meter,
      client: deps.judgeClient ? deps.judgeClient(s.keys.anthropic) : null, loadSdk: deps.loadSdk, now: clock })
    s.executor = new PretendExecutor(pack.timing.pretendWorkS, (st, cmd) => this.bus.emit('command', { state: st, command: cmd }),
      { scheduler: sched })
    s.conductor = new Conductor({ voice: s.voice, judge: s.judge, executor: s.executor, store: this.store, bus: this.bus,
      meter: this.meter, pack, scheduler: sched, setHang: ms => s.gate.setHang(ms), clock, signal: sig, onError: this.onError,
      wallMs: this.wallMs })
    s.ears = new LiveEars({ meter: this.meter, timing: pack.timing, scheduler: sched, clock, signal: sig, onError: this.onError,
      sessionFactory: scribeFactory({ pack, tokens: s.tokens, WebSocket: deps.WebSocket, setTimer: deps.setTimer,
        clearTimer: deps.clearTimer, now: clock }),
      onPartial: t => s.conductor.onPartial(t), onLine: l => s.conductor.onLine(l), onNotice: t => this.notice(t) })
    s.echo = new LiveEchoCheck({ voice: s.voice, room: () => s.gate.noiseDb, meter: this.meter, lines: n => s.clips.longest(n),
      storage: this.storage, sleep: (sec, g) => sched.sleep(sec, g), wallMs: this.wallMs })
    s.echoRunning = false
    s.voice.onChange = (speaking) => {
      s.gate.setBotActive(speaking)
      s.conductor.onVoiceChange(speaking)
    }
    s.voice.onSaid = (text, how) => s.conductor.onSaid(text, how)
    if (this.link) {
      s.conductor.tasks = this.taskList                           // brain mode: commands go to Nandi's brain
      s.conductor.reporter = this.reporter
    }
  }

  run(s) {
    const { pack, sched } = this
    const sig = s.ctl.signal
    this.store.cleanup(pack.timing.keepDays)
    launch(g => s.conductor.run(g), { signal: sig, onError: this.onError })
    s.ticker = sched.every(0.25, () => this.tick(s))
    if (this.speaks) launch(g => this.makeClips(s, g), { signal: sig, onError: this.onError })
    s.ears.start()
    this.session = s
    s.ran = true
    s.ready = true
    this.send(this.hello(true))                      // the panel's opening message first, then what changes
    this.bus.emit('listening', { on: true })
    if (this.link) {
      this.reporter.enabled = true
      this.refreshLink()
    }
    const where = this.link ? "commands go to Nandi's brain" : 'commands are pretend (no brain)'
    this.notice(`Live is on (${pack.models.stt} · ${s.tts.model} · ${pack.models.judge}). Say “Nandi …”; ${where}.`)
    if (this.link) {
      launch(async () => {
        if (!(await this.taskList.checkLink())) this.notice(this.linkProblem())
      }, { signal: sig, onError: this.onError })
    }
    this.lastAudio = this.clock()
    this.startIdlePump()
  }

  /** Live off: everything that hears, speaks or costs stops; tasks already given still finish. */
  stop() {
    const pending = this.starting
    if (pending) {
      pending.ctl.controller.abort(new CancelledError('Live was turned off'))
      return
    }
    const s = this.session
    if (!s) return
    this.reporter.enabled = false                    // results wait for the next pause after Live is on again
    this.teardown(s)
    this.send({ type: 'control', control: false, listening: false })
    this.bus.emit('listening', { on: false })
    this.notice('Live is off')
    this.startIdlePump()                             // tasks still open: their time keeps moving
  }

  teardown(s) {
    if (this.session === s) this.session = null
    s.ready = false
    s.frames.length = 0
    if (s.ticker) s.ticker.cancel()
    try { if (s.mic) s.mic.stop() } catch (e) { this.onError(e) }
    try { if (s.voice) s.voice.stop() } catch (e) { this.onError(e) }
    try { if (s.executor) s.executor.cancel() } catch (e) { this.onError(e) }
    if (s.ears) s.ears.stop().catch(() => {})
    if (!s.ctl.signal.aborted) s.ctl.controller.abort(new CancelledError('Live is off'))
    s.ctl.dispose()
    if (s.tokens) s.tokens.close()
    if (s.ran) this.meter.save()                     // only a session that ran has counted anything
    try { if (s.vad) s.vad.close() } catch (e) { this.onError(e) }
    try { if (s.speaker) s.speaker.close() } catch (e) { this.onError(e) }
    if (s.lock) s.lock.release()
    s.lock = null
  }

  /** The mic went away by itself (unplugged, permission taken back): Live stops and says why. */
  micEnded(s) {
    if (this.session !== s) return
    this.stop()
    this.send({ type: 'error', error: 'The microphone stopped (unplugged or taken away), so Live is off.' })
  }

  /** The page goes away: Live stops, the task worker too. */
  dispose() {
    this.stop()
    const pending = this.starting
    if (pending) pending.ctl.controller.abort(new CancelledError('disposed'))
    this.root.abort(new CancelledError('disposed'))
    this.stopIdlePump()
    this.offBus()
  }

  // ── per frame ───────────────────────────────────────────────────────
  onFrames(s, frames) {
    if (!s.ready || this.session !== s) return
    this.lastAudio = this.clock()
    for (const f of frames) s.frames.push(f)
    if (s.frames.length > MAX_BACKLOG) s.frames.splice(0, s.frames.length - MAX_BACKLOG)
    if (!s.draining) this.drain(s)
  }

  /** The frames in order, each through the (async) speech detector and then the core. */
  async drain(s) {
    s.draining = true
    try {
      while (s.frames.length && this.session === s) {
        const f = s.frames.shift()
        let probs
        try {
          probs = await s.vad.process(f)
        } catch (e) {
          probs = []
          if (!s.vadFailed) {
            s.vadFailed = true
            this.notice(`Speech detector problem: ${errMessage(e)}`)
          }
        }
        if (this.session !== s) break
        s.facade.set(probs)
        try {
          this.onFrame(s, f)
        } catch (e) {
          this.onError(e)
        }
      }
    } finally {
      s.draining = false
    }
  }

  /** Kotlin onFrame. */
  onFrame(s, f) {
    this.meter.micFrame()
    const out = s.gate.feed(f)
    if (s.gate.isOpen || out.end) this.meter.speechFrame()
    if (out.talking != null) s.conductor.onUserTalking(out.talking)
    s.echo.onFrame(out.levelDb, out.talking)
    s.ears.feed(out)
    this.sched.pump()
  }

  tick(s) {
    s.n++
    s.conductor.tick()
    if (s.n % 120 === 0) this.meter.save()
    if (s.n % (4 * 3600) === 0) this.store.cleanup(this.pack.timing.keepDays)
  }

  // ── the page timer ──────────────────────────────────────────────────
  startIdlePump() {
    if (this.idleTimer != null || this.root.signal.aborted) return
    this.idleTimer = this.deps.setRepeat(() => this.idle(), IDLE_PUMP_MS)
  }

  stopIdlePump() {
    if (this.idleTimer == null) return
    this.deps.clearRepeat(this.idleTimer)
    this.idleTimer = null
  }

  idle() {
    if (this.link) this.refreshLink()
    if (!this.session || this.clock() - this.lastAudio > NO_AUDIO_S) this.sched.pump()
    const busy = this.link != null && (this.taskList.hasOpen() || this.reporter.busy)
    if (!this.session && !this.starting && !busy) this.stopIdlePump()
  }

  // ── brain mode ──────────────────────────────────────────────────────
  /** Signed in: the link is there (a new sign-in after a refusal wakes the list); signed out: tasks wait. */
  refreshLink() {
    let token = ''
    try {
      token = this.brainOpts.getToken() || ''
    } catch { /* storage blocked: signed out */ }
    if (token === this.lastToken) return
    this.lastToken = token
    this.taskList.setLink(token ? this.link : null)
  }

  linkProblem() {
    switch (this.taskList.linkState) {
      case 'refused': return 'The brain refused the sign-in: sign in again. Commands wait until then.'
      case 'none': return 'Not signed in: commands wait until you sign in.'
      default: return "Can't reach Nandi's brain right now; commands will wait and be tried again."
    }
  }

  /** "Stop all": the task the brain is running and every waiting one (Live on or off). */
  cancelAll() {
    const c = this.session && this.session.conductor
    const p = c ? c.cancelCommand() : this.taskList.cancelAll()
    Promise.resolve(p).catch(e => this.onError(e))
  }

  /** An Allow/Ask card opened on this screen (the running task waits for you), or was answered (it runs on). */
  needsYou(title, open = true) {
    const c = this.session && this.session.conductor
    if (c) c.needsYou(title, open)
    else if (open) this.taskList.needsYou(title)
    else this.taskList.answered()
  }

  // ── the echo check (Settings › Check echo) ──────────────────────────
  /**
   * Kotlin echoCheck(): Nandi says its 3 longest saved quick lines while everything listens as usual,
   * then reports how much of its own voice the mic still heard (to compare the desktop app, Chrome
   * and speakers). The result is a notice (the panel shows it), an `echo_check` event and a record
   * under nandi.live.echo-checks. → { text, data } | { error }
   */
  async echoCheck() {
    const s = this.session
    if (!s) return { error: 'Live is off: turn Live on first.' }
    // set before the first await, so a second press is refused before the first check starts
    const why = LiveEchoCheck.blocked({ running: s.echo.running || s.echoRunning, muted: s.gate.muted, conductor: s.conductor })
    if (why) {
      this.notice(`Echo check: ${why}`)
      return { error: why }
    }
    s.echoRunning = true
    this.notice(`Echo check: Nandi says ${LiveEchoCheck.LINES} of its saved lines and listens to its own voice…`)
    try {
      const r = await s.echo.run(s.ctl.signal)
      s.conductor.closeTalk()
      this.notice(r.text())
      this.bus.emit('echo_check', r.data())
      return { text: r.text(), data: r.data() }
    } catch (e) {
      if (isCancel(e)) return { error: 'Live was turned off during the check.' }
      const msg = e instanceof IllegalStateError ? e.message : errMessage(e)
      if (!(e instanceof IllegalStateError)) this.onError(e)
      this.notice(`Echo check: ${msg}`)
      return { error: msg }
    } finally {
      s.echoRunning = false
    }
  }

  // ── what a page that opens the panel gets ───────────────────────────
  /** Today's tasks: the records, with this page's live ones at their current state. */
  tasks() {
    const live = new Map(this.taskList.tasks.map(t => [t.id, t.public()]))
    const out = this.store.restoredTasks(KEEP_TASKS).map(t => live.get(t.id) || t)
    for (const [id, t] of live) if (!out.some(x => x.id === id)) out.push(t)
    return out.slice(-KEEP_TASKS)
  }

  /** The panel's opening message (control = this page drives Live). */
  hello(control) {
    return { type: 'hello_ok', control, listening: this.session != null, link: this.link ? this.taskList.linkState : 'none',
      tasks: this.tasks() }
  }

  /** For a page that follows: the opening message and the last lines, said and notices. */
  snapshot() {
    const recent = this.bus.history.filter(e => e.kind === 'line' || e.kind === 'said' || e.kind === 'notice').slice(-20)
    return [this.hello(false), ...recent]
  }

  /**
   * Today's earlier lines and marks (Kotlin restore()), read again at every start: another page of
   * this site may have driven Live since (one at a time: the lock), and the store and the meter
   * write whole days, so this page must not write from an old copy. The lines go into the bus
   * history (for pages that follow) once.
   */
  restore() {
    this.store = new LiveStore({ storage: this.storage })
    this.taskList.store = this.store
    this.meter.load()
    try {
      if (!this.restored) for (const rec of this.store.recent(100)) this.bus.restore('line', rec)
      const [decided, marked] = this.store.todayMarks()
      this.meter.restoreMarks(decided, marked)
    } catch (e) {
      this.onError(e)
    }
    this.restored = true
  }

  async makeClips(s, signal) {
    const missing = s.clips.missing().length
    if (missing === 0) return
    const made = await s.clips.ensure({ onError: t => this.notice(t), signal })
    this.notice(`Made ${made} of ${missing} saved quick lines with the voice (one-time cost)` +
      (made < missing ? ' — the rest will be spoken live' : ''))
  }
}

// ── keys check (Settings) ───────────────────────────────────────────────
/**
 * A tiny real call to each service, as the app's testKeys(): a transcriber connection with a
 * fresh token (no audio, so nothing billed), the word "OK" in the chosen voice (2 characters,
 * played here when it can be) and an 8-token Claude reply. → [[ok, text], …]
 */
export async function testKeys({ pack, deps, storage, clock = monotonicNow, play = true }) {
  const k = new LiveKeys({ storage, defaultVoice: pack.models.defaultVoice }).value
  const out = []
  if (!k.elevenLabs.trim()) {
    out.push([false, 'ElevenLabs key: not set'])
  } else {
    try {
      const tokens = new TokenPool({ mint: sig => fetchToken(k.elevenLabs, { fetch: deps.fetch, signal: sig }), keepSpare: false, now: clock })
      const s = scribeFactory({ pack, tokens, WebSocket: deps.WebSocket, setTimer: deps.setTimer, clearTimer: deps.clearTimer, now: clock })(true, () => {})
      await s.open()
      await s.close()
      out.push([true, `ElevenLabs transcriber: OK (connected in ${Math.trunc(s.connectMs)} ms)`])
    } catch (e) {
      out.push([false, `ElevenLabs transcriber: ${errMessage(e)}`])
    }
    try {
      const tts = new ElevenTts({ key: k.elevenLabs, voiceId: k.voiceId, pack, meter: null, fetch: deps.fetch, now: clock,
        setTimer: deps.setTimer, clearTimer: deps.clearTimer })
      const t0 = clock()
      const parts = []
      for await (const p of tts.stream('OK')) parts.push(p)
      const pcm = joinPcm(parts)
      let text = `ElevenLabs voice: OK (${tts.model}, ${(pcm.length / pack.voiceRate).toFixed(1)} s of audio in ` +
        `${Math.trunc((clock() - t0) * 1000)} ms)`
      if (play && pcm.length && deps.createSpeaker) {
        const sp = deps.createSpeaker({ rate: pack.voiceRate })
        try {
          await sp.ready()
          await sp.play(chunksOf(pcm))
        } catch (e) {
          text += `; it could not be played here: ${errMessage(e)}`
        } finally {
          sp.close()
        }
      }
      out.push([true, text])
    } catch (e) {
      const m = errMessage(e)
      out.push([false, /^ElevenLabs voice\b/.test(m) ? m : `ElevenLabs voice: ${m}`])   // the voice's own errors already say so
    }
  }
  if (!k.anthropic.trim()) {
    out.push([false, 'Anthropic key: not set'])
  } else {
    const j = new ClaudeJudge({ apiKey: k.anthropic, pack, meter: new LiveMeter({ prices: pack.prices }),
      client: deps.judgeClient ? deps.judgeClient(k.anthropic) : null, loadSdk: deps.loadSdk, now: clock })
    const [ok, msg] = await j.ping()
    out.push([ok, ok ? `Claude (${pack.models.judge}): OK` : `Claude: ${msg}`])
  }
  return out
}
