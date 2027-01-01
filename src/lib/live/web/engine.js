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
//  - Start: keys → speech detector and wake word → speaker and mic → the
//    first Scribe token (checks the key and the network) → the parts →
//    brain mode. Any failure undoes what was opened and says why.
//  - Live starts ASLEEP, like the phone and the Pi (../sleeper.js): the mic
//    feeds only the "hey Nandi" model in this page (wake.js), and nothing is
//    sent anywhere. "hey Nandi" (or Wake) hands the last 2 s and the mic to
//    the pipeline above: the kept frames go through the speech detector
//    before the mic's, and the wake chime waits for them. "Nandi, so jao" /
//    "bye bye" (or Sleep) hands it back. The quick lines are made and the
//    brain is checked at the first wake, not at start.
//  - Time comes from the audio: each 10 ms frame pumps the scheduler. A slow
//    page timer pumps only while no audio flows (Live off with tasks still
//    open, a stalled mic), so brain tasks, holds and retries keep moving.
//  - Stop (Live off, spec L-001): the mic, the voice and Scribe stop at once;
//    tasks not sent yet are dropped, the one the brain runs finishes quietly
//    (its result goes to the screen, never spoken), and nothing waiting to be
//    told is told, now or after Live is on again. The task list, the link and
//    the reporter belong to the engine, not the session; the page timer runs
//    until no task is open.
//  - The brain link keeps one signed-in connection while Live is awake
//    (spec L-002): opened at each wake, pinged while quiet, let go at sleep
//    and Off once no task runs on it.
//  - Speed marks per command (spec L-004): your last word → sent to the
//    brain, sent → its result, result → spoken; the medians of the last 20
//    go to the panel as { kind: speed }.
//  - The brain's quick actions (spec L-020): with brain.httpUrl the engine
//    fetches the brain's list of one-step commands it runs by rule (at each
//    Live start, every 5 min, and at a new sign-in) and hands it to the judge;
//    a low-risk command the judge matched to one carries the pick to the brain.
//  - His word list (spec L-031), fetched the same way: the names and hard words
//    he uses go to the transcriber; the judge reads a line with those words put
//    right that are known to be mishearings.
//
//  Everything browser-specific comes in through `deps` (browserDeps.js in a
//  page, fakes in engine.test.js). What the panel reads goes to onMessage:
//  the core's bus events plus { type: hello_ok | control | error },
//  { kind: listening } and, ~8 times a second while awake, { kind: level }
//  from here (README "Bus events").
// ═══════════════════════════════════════════════════════════

import { AsleepEars } from '../asleepEars.js'
import { BrainLink } from '../brainLink.js'
import { LiveBus } from '../bus.js'
import { chime } from '../chimes.js'
import { Conductor } from '../conductor.js'
import { IllegalStateError, LiveEchoCheck } from '../echoCheck.js'
import { LiveEars } from '../ears.js'
import { LiveGate } from '../gate.js'
import { LiveLevel } from '../level.js'
import { LiveMeter } from '../meter.js'
import { QuickActionsFeed } from '../quickActions.js'
import { WordsFeed } from '../words.js'
import { Learned } from '../learned.js'
import { Reporter } from '../reporter.js'
import { CancelledError, cancelReason, childController, createScheduler, errMessage, isCancel, launch, monotonicNow } from '../scheduler.js'
import { Sleeper } from '../sleeper.js'
import { LiveStore } from '../store.js'
import { KEEP_TASKS, TaskList } from '../tasks.js'
import { LiveClips, LiveVoice, MemoryClipStore, PretendExecutor, chunksOf, stripTags } from '../voice.js'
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
/** The mic level for the panel, at most this often (Kotlin: 120 ms), and only while awake. */
export const LEVEL_EVERY_S = 0.12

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
   * deps        the page: { locks, openMic, loadVad, loadWake?, createSpeaker, clips, WebSocket, fetch, loadSdk?,
   *             judgeClient?, setTimer, clearTimer, setRepeat, clearRepeat, online, voiceGate? }
   *             voiceGate: { check(line, signal) → { verdict, score } } checks each line's voice (spec L-011;
   *             only where a voiceprint exists: Live on the voice server)
   *             warmTts: true = open the voice's connection ahead of speech (spec L-015; the voice server)
   *             spec L-028: level: false = no automatic volume; keepClip(id, line) keeps the recording of a line that is
   *             surely his voice (line.raw, 16 kHz as the mic gave it); load() → how busy the machine is, for slow lines
   *             spec L-029: idleSleepMin: the quiet minutes after which Nandi sleeps by herself, instead of the pack's; 0 = never
   *             spec L-037: skipped: false = of the lines she left out only the last one counts, for a minute
   *             spec L-031: words: false = without his word list (the pack's own key words, nothing put right)
   *             spec L-040, where one server runs all his devices: mayWake(wake) → may she wake here; others() → the
   *             engines of his other devices; elsewhere() → the one he is talking with now, or null. A page has none of them
   * storage     localStorage (keys, meter, day logs, task records), or a fake
   * brain       { getToken, url, httpUrl?, clientId, deviceName, recentChat? } – commands go to Nandi's brain; null =
   *             the test build's pretend commands (the lab). recentChat(n) → [{ who: owner|nandi, text }]:
   *             the chat's last lines, read at each wake for the judge. httpUrl: the brain's http(s) base for
   *             GET /api/live/quick-actions (spec L-020) and /api/live/words (L-031); without it the judge knows no quick
   *             actions, and the transcriber only the pack's key words
   *             (deps.random: the quick lines' chooser, Math.random by default)
   * voice       false = Live never speaks (the lab's pipeline mode: no voice credits)
   * sleeps      true (default) = Live starts asleep and wakes on "hey Nandi" (deps.loadWake) or wake();
   *             false = always awake, as before (the lab's pipeline mode)
   * onMessage   (msg) for liveReduce: every bus event and the adapter's own messages
   */
  constructor({ pack, deps, storage = null, brain = null, voice = true, sleeps = true, onMessage = () => {}, clock = monotonicNow,
    wallMs = () => Date.now(), onError = (e) => console.error('[live]', e) }) {
    this.pack = pack
    this.deps = deps
    this.storage = storage
    this.brainOpts = brain
    this.speaks = voice
    this.sleeps = sleeps
    this.onMessage = onMessage
    this.clock = clock
    this.wallMs = wallMs
    this.onError = onError
    this.keys = new LiveKeys({ storage, defaultVoice: pack.models.defaultVoice })
    this.bus = new LiveBus({ wallMs, onError })
    this.meter = new LiveMeter({ storage, prices: pack.prices, micRate: pack.micRate, frameMs: pack.frameMs })
    this.store = new LiveStore({ storage })
    /** What he corrected (spec L-035). The voice server gives one storage for all devices of an owner. */
    this.learned = new Learned({ storage: deps.learned ?? storage, wallMs, onError })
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
    this.doorWas = false              // the voice door, as the screen was last told (spec L-013)
    this.offBus = this.bus.subscribe((ev) => {
      if (ev.kind === 'answer') this.elsewhere()?.send(ev)          // spec L-040: on the screen he is at, too
      if (ev.kind === 'sleep' && this.link) {                     // the kept brain connection: awake only
        if (ev.asleep) this.link.keep(false)
        else {
          this.link.warm()
          this.loadEarlier()                                      // the chat just before this conversation (L-005)
          this.warmJudge()
        }
      }
      this.send(ev)
    })

    // Brain mode: the list, the link and the reporter outlive a session (Kotlin: fields of the engine).
    this.taskList = new TaskList({
      bus: this.bus, store: this.store, timing: pack.brain.timing, defaultHoldS: pack.timing.holdS,
      onFinished: t => this.reporter.add(t), onNotice: t => this.notice(t), clock, scheduler: this.sched, wallMs,
      onEnded: t => this.timed(t), onError,
      onPc: (t, outcome, line) => { if (this.session && this.session.conductor) this.session.conductor.pcOutcome(t, outcome, line) },
      onScreen: (t) => { if (this.session && this.session.conductor) this.session.conductor.screenDone(t.answer, t.screen) },
      others: () => (deps.others ? deps.others().map(e => e.taskList) : []),
    })
    this.reporter = new Reporter({
      voice: () => (this.session ? this.session.voice : null), judge: () => (this.session ? this.session.judge : null),
      tasks: this.taskList, timing: pack.brain.timing, needsYouText: pack.brain.needsYou, clock,
      signal: this.root.signal, onError, onTold: batch => this.spoken(batch), ownerName: () => this.keys.value.name,
      verbatimMaxWords: pack.brain.reportVerbatimMaxWords, plainMaxWords: pack.brain.reportPlainMaxWords,
      againMaxWords: pack.brain.reportAgainMaxWords, manyLines: pack.brain.reportMany,
      quietNow: () => (this.session && this.session.conductor ? this.session.conductor.quietForReport() : true),
    })
    this.link = null
    if (brain) {
      this.link = new BrainLink({
        url: brain.url, getToken: brain.getToken, clientId: brain.clientId, deviceName: brain.deviceName,
        connectS: pack.brain.timing.brainConnectS, WebSocket: deps.WebSocket, scheduler: this.sched, clock,
        pingS: pack.brain.timing.linkPingS, pongS: pack.brain.timing.linkPongS,
        freshS: pack.brain.timing.linkFreshS, checkS: pack.brain.timing.linkCheckS,
        controlS: pack.brain.timing.doorS, onFeatures: () => this.doorChanged(),
      })
      launch(sig => this.taskList.run(sig), { signal: this.root.signal, onError })   // the worker: up to max_running tasks at once
    }
    const feed = brain && brain.httpUrl ? { fetch: deps.fetch, httpUrl: brain.httpUrl, getToken: brain.getToken,
      setRepeat: deps.setRepeat, clearRepeat: deps.clearRepeat, onError } : null
    /** The brain's quick actions for the judge (spec L-020); null without brain.httpUrl. */
    this.quickFeed = feed && new QuickActionsFeed(feed)
    /** His word list for the transcriber and the judge (spec L-031); null without brain.httpUrl, or switched off. */
    this.wordsFeed = feed && deps.words !== false ? new WordsFeed(feed) : null
    this.feeds = [this.quickFeed, this.wordsFeed].filter(Boolean)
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
    const s = { ctl: childController(this.root.signal), lock: null, n: 0, frames: [], replay: [], replayLeft: 0, replayWaits: [],
      draining: false, ready: false, ran: false, levelAt: -1e9 }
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
      const wake = this.sleeps ? this.loadWake(s) : Promise.resolve(null)      // with the speech detector; null = Wake button only
      try {
        s.vad = await this.deps.loadVad()
      } finally {
        s.wake = await wake
      }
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
      if (s.sleeper) await s.sleeper.startAsleep()                 // asleep before the first frame is taken
      check()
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
    /** The automatic volume (spec L-028): every awake frame goes through it before the speech detector. */
    s.level = pack.level && deps.level !== false ? new LiveLevel({ rate: pack.micRate, ...pack.level }) : null
    s.gate = new LiveGate({ vad: s.facade, prerollMs: pack.timing.prerollMs, hangMs: pack.timing.hangMs,
      echoTailS: pack.timing.echoTailS, clock, frameMs: pack.frameMs })
    s.tts = this.speaks
      ? new ElevenTts({ key: s.keys.elevenLabs, voiceId: s.keys.voiceId, pack, meter: this.meter, onNotice: t => this.notice(t),
        fetch: deps.fetch, now: clock, setTimer: deps.setTimer, clearTimer: deps.clearTimer, warm: deps.warmTts === true })
      : SILENT_TTS
    s.clips = new LiveClips({ tts: s.tts, texts: pack.clips, store: this.clipStore, random: deps.random || Math.random,
      recent: clipMemory(this.storage) })
    s.voice = new LiveVoice({ speaker: s.speaker, tts: s.tts, clips: s.clips, meter: this.meter, echoTailS: pack.timing.echoTailS, clock,
      tags: pack.persona.voiceTags })
    s.judge = new ClaudeJudge({ apiKey: s.keys.anthropic, pack, meter: this.meter,
      client: deps.judgeClient ? deps.judgeClient(s.keys.anthropic) : null, loadSdk: deps.loadSdk, now: clock })
    s.executor = new PretendExecutor(pack.timing.pretendWorkS, (st, cmd) => this.bus.emit('command', { state: st, command: cmd }),
      { scheduler: sched })
    s.conductor = new Conductor({ voice: s.voice, judge: s.judge, executor: s.executor, store: this.store, bus: this.bus,
      meter: this.meter, pack, scheduler: sched, setHang: ms => s.gate.setHang(ms), clock, signal: sig, onError: this.onError,
      wallMs: this.wallMs, quickActions: () => (this.quickFeed ? this.quickFeed.text : ''),
      correct: t => (this.wordsFeed ? this.wordsFeed.correct(t) : t), learned: this.learned })
    s.ears = new LiveEars({ meter: this.meter, timing: pack.timing, scheduler: sched, clock, signal: sig, onError: this.onError,
      keepAudio: deps.voiceGate != null, micRate: pack.micRate,                     // voice ID keeps each line's audio (L-011)
      keepRaw: deps.keepClip != null,                                              // … and a recording as the mic gave it (L-028)
      sessionFactory: scribeFactory({ pack, tokens: s.tokens, words: this.wordsFeed, WebSocket: deps.WebSocket,
        setTimer: deps.setTimer, clearTimer: deps.clearTimer, now: clock }),
      onPartial: t => s.conductor.onPartial(t), onLine: l => s.conductor.onLine(l), onNotice: t => this.notice(t) })
    s.echo = new LiveEchoCheck({ voice: s.voice, room: () => s.gate.noiseDb, meter: this.meter, lines: n => s.clips.longest(n),
      storage: this.storage, sleep: (sec, g) => sched.sleep(sec, g), wallMs: this.wallMs })
    s.echoRunning = false
    s.voice.onChange = (speaking) => {
      s.gate.setBotActive(speaking)
      s.conductor.onVoiceChange(speaking)
    }
    s.voice.onSaid = (text, how) => s.conductor.onSaid(text, how)
    s.conductor.ownerName = () => this.keys.value.name           // what Nandi calls the owner (Live settings)
    s.conductor.voiceGate = deps.voiceGate || null               // voice ID (spec L-011): the voice server's Live only
    s.conductor.keepClip = deps.keepClip || null                 // spec L-028: likewise
    s.conductor.load = deps.load || null
    if (deps.idleSleepMin != null) s.conductor.idleSleepS = 60 * deps.idleSleepMin   // spec L-029: instead of the pack's
    if (deps.skipped === false) s.conductor.findsSkipped = false  // spec L-037
    if (deps.longListening === false) s.conductor.canLong = false // spec L-038
    if (this.link) {
      // small talk Haiku answered itself goes into Nandi's conversation too (spec L-008), in the background
      s.conductor.onExchange = (heard, said, lang) => {
        const plain = stripTags(said)
        if (!plain) return
        launch(g => this.link.note([{ who: 'owner', text: heard, lang }, { who: 'nandi', text: plain, lang }], g),
          { signal: sig, onError: this.onError })
      }
    }
    if (this.link) {
      s.conductor.tasks = this.taskList                           // brain mode: commands go to Nandi's brain
      s.conductor.reporter = this.reporter
    }
    s.conductor.sound = (kind, g) => s.voice.sound(chime(kind, pack.voiceRate), g)   // the PC agent's sounds (spec L-024)
    if (this.sleeps) {
      s.chimes = { wake: chime('wake', pack.voiceRate), sleep: chime('sleep', pack.voiceRate) }
      /** Asleep: the mic goes here (the wake word), not to the gate. */
      s.asleepEars = new AsleepEars({ word: s.wake, prerollMs: pack.timing.wakePrerollMs, ownVoiceTailS: pack.timing.ownVoiceTailS,
        clock, wall: () => this.wallMs() / 1000, frameMs: pack.frameMs })
      // with the automatic volume the room level measured asleep (as the mic gives it) means nothing to the gate: it
      // finds the room again in the kept 2 s; and "hey Nandi" in them sets the volume before the first sentence (L-028)
      const gate = s.level ? { reset: () => s.gate.reset() } : s.gate
      s.sleeper = new Sleeper({ conductor: s.conductor, gate, ears: s.ears, asleepEars: s.asleepEars,
        onReplay: s.level ? frames => s.level.prime(frames) : null, mayWake: deps.mayWake ?? null,
        voice: this.sleeperVoice(s), clips: key => s.clips.pick(key), store: this.store, meter: this.meter, bus: this.bus,
        feedAwake: f => this.feedAwake(s, f), reporter: this.reporter, scheduler: sched, signal: sig, onError: this.onError,
        chime: kind => s.chimes[kind], onFirstWake: g => this.firstWake(s, g), wakeOutcomeS: pack.timing.wakeOutcomeS, clock })
    }
  }

  /**
   * The voice as the sleeper uses it. The phone hands the kept 2 s to the gate before the wake chime starts;
   * here they first go through the (async) speech detector, so the wake chime waits for them, and is left
   * out if Live went back to sleep meanwhile.
   */
  sleeperVoice(s) {
    return {
      setStill: on => s.voice.setStill(on),
      playPcm: (text, pcm, signal) => s.voice.playPcm(text, pcm, signal),
      say: (text, signal) => s.voice.say(text, signal),
      sound: async (pcm, signal) => {
        if (pcm === s.chimes.wake) {
          await this.replayed(s, signal)
          if (s.sleeper.asleep) return false
        }
        return s.voice.sound(pcm, signal)
      },
    }
  }

  /** The wake word for this session, or null (it could not load: Live wakes by the Wake button only). */
  async loadWake(s) {
    if (typeof this.deps.loadWake !== 'function') {
      s.wakeWhy = 'none in this build'
      return null
    }
    try {
      return await this.deps.loadWake({
        onError: (e) => {
          if (s.wakeFailed) return
          s.wakeFailed = true
          this.notice(`Wake word problem: ${errMessage(e)}`)
        },
      })
    } catch (e) {
      s.wakeWhy = errMessage(e)
      return null
    }
  }

  run(s) {
    const { pack, sched } = this
    const sig = s.ctl.signal
    this.store.cleanup(pack.timing.keepDays)
    launch(g => s.conductor.run(g), { signal: sig, onError: this.onError })
    s.ticker = sched.every(0.25, () => this.tick(s))
    if (!s.sleeper) {                                // always awake (the lab): the ears, the quick lines and the brain check now
      if (this.speaks) launch(g => this.makeClips(s, g), { signal: sig, onError: this.onError })
      s.ears.start()
    }
    this.session = s
    s.ran = true
    s.ready = true
    this.send(this.hello(true))                      // the panel's opening message first, then what changes
    this.bus.emit('listening', { on: true })
    if (this.link) {
      this.reporter.enabled = true
      for (const f of this.feeds) f.start()          // the brain's quick actions and his word list: now, then every 5 min
      this.refreshLink()
      if (!s.sleeper) {                              // always awake (the lab): kept from now on
        this.link.warm()
        this.loadEarlier()
      }
    }
    const where = this.link ? "commands go to Nandi's brain" : 'commands are pretend (no brain)'
    if (s.sleeper) {
      if (!s.wake) this.notice(`The wake word model couldn't load (${s.wakeWhy || 'unknown'}): tap the globe to wake Nandi.`)
      const how = s.wake ? 'say “hey Nandi” to wake it' : 'the wake word model is missing, so press Wake'
      this.notice(`Live is on, asleep: ${how}; nothing is sent until then. Awake: ${pack.models.stt} · ${s.tts.model} · ` +
        `${pack.models.judge}; ${where}.`)
    } else {
      this.notice(`Live is on (${pack.models.stt} · ${s.tts.model} · ${pack.models.judge}). Say “Nandi …”; ${where}.`)
      if (this.link) launch(() => this.checkLink(), { signal: sig, onError: this.onError })
    }
    this.lastAudio = this.clock()
    this.startIdlePump()
  }

  /** The brain answers the sign-in check, or Live says why commands will wait. */
  async checkLink() {
    if (!(await this.taskList.checkLink())) this.notice(this.linkProblem())
  }

  /**
   * Spec L-031: the judge's long instructions are loaded again at a wake, so that his first command after a quiet
   * while does not wait for them (ClaudeJudge.warm says when it is worth a call).
   */
  warmJudge() {
    const s = this.session
    if (!s) return
    launch(g => s.judge.warm(s.conductor.judgeContext('', false, this.clock()), g), { signal: s.ctl.signal, onError: this.onError })
  }

  /** Kotlin firstWake(): the first wake of a session makes the quick lines and checks the brain (nothing goes out before). */
  async firstWake(s) {
    if (this.speaks) launch(g => this.makeClips(s, g), { signal: s.ctl.signal, onError: this.onError })
    if (this.link) await this.checkLink()
  }

  // ── asleep / awake ──────────────────────────────────────────────────
  /** Wakes Live without the wake word (the Wake button, the desktop app's key). → true if it woke now. */
  async wake(reason = 'tap') {
    const s = this.session
    if (!s || !s.sleeper) return false
    if (s.sleeper.deciding) await s.sleeper.deciding             // spec L-040: his "hey Nandi" is being weighed
    const w = s.sleeper.wakeNow(reason)
    if (!w) return false
    return s.sleeper.wake(w)
  }

  /** Puts Live to sleep without the words (the Sleep button). → true if it went to sleep now. */
  async sleep(reason = 'tap') {
    const s = this.session
    if (!s || !s.sleeper || s.sleeper.asleep) return false
    await s.sleeper.sleep(reason)
    return true
  }

  /**
   * A phone or app call on this device (spec L-034): 'ringing' | 'on' | '' (over). Live sleeps through it (sleeper.js
   * call()). → true when that is new to a Live that is on; one started in the middle of a call is told then.
   */
  async callState(state) {
    const s = this.session
    return s && s.sleeper ? s.sleeper.call(state === 'ringing' || state === 'on' ? state : '') : false
  }

  get inCall() {
    const s = this.session
    return s && s.sleeper ? s.sleeper.inCall : ''
  }

  get asleep() {
    const s = this.session
    return !!(s && s.sleeper && s.sleeper.asleep)
  }

  /** The engine he is talking with now, when she sleeps here (spec L-040); null: no other, or a call goes on here. */
  elsewhere() {
    return this.deps.elsewhere && this.asleep && this.inCall === '' ? this.deps.elsewhere() : null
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
    try {
      if (s.conductor) {
        s.conductor.closeOffer()                     // spec L-016: back to the brain
        s.conductor.endPc('off', true)               // spec L-024: its badge goes with Live
      }
    } catch (e) { this.onError(e) }
    const dropped = this.taskList.dropUnsent()       // not sent: dropped; the running one finishes quietly
    this.reporter.enabled = false
    this.reporter.clear()                            // nothing from before is told after Live is on again
    if (this.link) this.link.keep(false)             // let go once the running task (if any) is done
    for (const f of this.feeds) f.stop()             // not needed while off: fetched again at the next start
    if (dropped) this.notice(`Dropped ${dropped} command${dropped > 1 ? 's' : ''} not sent yet`)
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
    s.replay.length = 0
    try { if (s.sleeper) s.sleeper.close() } catch (e) { this.onError(e) }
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
    try { if (s.wake) s.wake.close() } catch (e) { this.onError(e) }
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
    for (const f of this.feeds) f.stop()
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

  /** The kept audio handed over at a wake (the sleeper's feedAwake): into Live ahead of the mic's frames. */
  feedAwake(s, f) {
    s.replay.push(f)
    s.replayLeft++
    if (!s.draining && this.session === s) this.drain(s)
  }

  /** Resolves once the kept audio handed over so far has gone through (at once if there is none). */
  replayed(s, signal) {
    if (s.replayLeft === 0) return Promise.resolve()
    return new Promise((resolve, reject) => {
      s.replayWaits.push(resolve)
      if (signal) {
        if (signal.aborted) reject(cancelReason(signal))
        else signal.addEventListener('abort', () => reject(cancelReason(signal)), { once: true })
      }
    })
  }

  replayStep(s) {
    if (--s.replayLeft > 0) return
    s.replayLeft = 0
    for (const done of s.replayWaits.splice(0)) done()
  }

  /**
   * The frames in order (the kept ones from a wake first). Asleep, a frame goes to the wake word only (Kotlin
   * onFrame): no speech detector, nothing sent. Awake, each goes through the (async) speech detector, then
   * the core.
   */
  async drain(s) {
    s.draining = true
    try {
      while ((s.replay.length || s.frames.length) && this.session === s) {
        const replayed = s.replay.length > 0
        const f = replayed ? s.replay.shift() : s.frames.shift()
        if (!replayed) {
          this.meter.micFrame()
          if (s.asleepEars && s.asleepEars.asleep) {
            const [taken, w] = s.asleepEars.feed(f, s.voice.speaking)
            if (taken) {
              if (w) launch(() => s.sleeper.wake(w), { signal: s.ctl.signal, onError: this.onError })
              this.sched.pump()
              continue
            }
          }
        } else if (s.sleeper.asleep) {             // back to sleep before the kept audio went through: dropped
          this.replayStep(s)
          continue
        }
        const x = s.level ? s.level.apply(f) : f
        let probs
        try {
          probs = await s.vad.process(x)
        } catch (e) {
          probs = []
          if (!s.vadFailed) {
            s.vadFailed = true
            this.notice(`Speech detector problem: ${errMessage(e)}`)
          }
        }
        if (this.session !== s) break
        if (!(s.sleeper && s.sleeper.asleep)) {    // put to sleep meanwhile: the frame is never gated or sent
          if (s.level) {
            s.level.learn(probs, s.gate.guarding())  // never from Nandi's own voice
            s.gate.gainDb = s.level.gainDb
          }
          s.facade.set(probs)
          try {
            this.awakeFrame(s, x)
          } catch (e) {
            this.onError(e)
          }
        }
        if (replayed) this.replayStep(s)
        else this.sched.pump()
      }
    } finally {
      s.draining = false
    }
  }

  /** Kotlin awakeFrame: one frame into Live (the speech gate, then the ears); also the kept 2 s replayed at a wake. */
  awakeFrame(s, f) {
    const out = s.gate.feed(f)
    if (s.gate.isOpen || out.end) this.meter.speechFrame()
    if (out.talking != null) s.conductor.onUserTalking(out.talking)
    s.echo.onFrame(out.levelDb, out.talking)
    s.ears.feed(out)
    const now = this.clock()
    if (now - s.levelAt >= LEVEL_EVERY_S) {        // the panel's level bar (not kept in the bus history)
      s.levelAt = now
      this.send({ kind: 'level', db: Math.round(out.levelDb * 10) / 10, open: s.gate.isOpen })
    }
  }

  tick(s) {
    s.n++
    if (this.link) this.link.tick()
    const there = this.elsewhere()                   // spec L-040: what is ready here is told where he is
    if (there) for (const t of this.reporter.take()) there.reporter.add(t)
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
    if (this.link) {
      this.refreshLink()
      if (!this.session) this.link.tick()
    }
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
    if (this.lastToken !== undefined) this.link.reset()   // a new sign-in: the kept connection used the old one
    this.lastToken = token
    this.taskList.setLink(token ? this.link : null)
    for (const f of this.feeds) f.refresh()               // a new sign-in gets the lists at once; signed out empties them
  }

  /**
   * Spec L-013: whether he can answer cards by voice here — the brain has the voice door, the pack has
   * its lines, and this Live knows his voice (voice ID: only his voice approves). The screen shows its
   * voice hints on cards by this ("door" on the bus, and in the opening message).
   */
  doorOn() {
    return !!(this.link && this.link.canControl && this.pack.brain.voiceDoor && this.deps.voiceGate)
  }

  doorChanged() {
    const on = this.doorOn()
    if (on === this.doorWas) return
    this.doorWas = on
    this.bus.emit('door', { on })
  }

  linkProblem() {
    switch (this.taskList.linkState) {
      case 'refused': return 'The brain refused the sign-in: sign in again. Commands wait until then.'
      case 'none': return 'Not signed in: commands wait until you sign in.'
      default: return "Can't reach Nandi's brain right now; commands will wait and be tried again."
    }
  }

  // ── the chat before this conversation (spec L-005) ───────────────────
  /**
   * The last persona.recent_chat_lines lines of the conversation with the brain (the chat page's too), for
   * the judge: at each wake, so Nandi knows what was just talked about. Nothing when the brain can't say.
   */
  loadEarlier() {
    const n = this.pack.persona.recentChatLines
    const get = this.brainOpts && this.brainOpts.recentChat
    if (!n || typeof get !== 'function') return
    Promise.resolve()
      .then(() => get(n))
      .then((lines) => {
        const s = this.session
        if (!s || !Array.isArray(lines)) return
        s.conductor.earlier = lines
          .filter(l => l && (l.who === 'owner' || l.who === 'nandi') && String(l.text || '').trim())
          .slice(-n)
          .map(l => `${l.who}: ${String(l.text).trim()}`)
      })
      .catch(() => {})                               // the judge simply goes without
  }

  // ── speed marks ─────────────────────────────────────────────────────
  /** A task ended: how long from your last word to the brain, and the brain's own time. */
  timed(t) {
    if (!t.sentAt) return                            // never sent: nothing to time
    const hangS = (t.pc && this.pack.brain.pcMode ? this.pack.brain.pcMode.hangMs : this.pack.timing.hangMs) / 1000   // the line ends a pause after your last word
    const startMs = t.heardAt ? (t.sentAt - t.heardAt + hangS) * 1000 : null
    const brainMs = (t.ended - t.sentAt) * 1000
    this.meter.taskTimed({ startMs, brainMs })
    // `last`: this task's own marks (L-018). Its id is the brain's request id, so the voice server's log line
    // joins the brain's turn row; readers that only know the medians ignore it.
    this.bus.emit('speed', { ...this.meter.speed(),
      last: { id: t.id, start_ms: startMs == null ? null : Math.round(startMs), brain_ms: Math.round(brainMs), status: t.status } })
  }

  /** A report about these tasks starts: how long after their results came. */
  spoken(batch) {
    const now = this.clock()
    for (const t of batch) if (t.ended) this.meter.taskTimed({ speakMs: (now - t.ended) * 1000 })
    if (batch.length) this.bus.emit('speed', this.meter.speed())
  }

  /** The PC agent mode is on (spec L-024). */
  pcMode() {
    const c = this.session && this.session.conductor
    return !!(c && c.pcOn)
  }

  /** The badge's button: the PC agent mode ends. → true if it was on. */
  pcModeOff() {
    const c = this.session && this.session.conductor
    return !!(c && c.endPc('button'))
  }

  /** "Stop all": the task the brain is running and every waiting one (Live on or off). */
  cancelAll() {
    const c = this.session && this.session.conductor
    const p = c ? c.cancelCommand() : this.taskList.cancelAll()
    Promise.resolve(p).catch(e => this.onError(e))
  }

  /**
   * The brain's Dak offer (spec L-016, a dak_offer frame) → true when Live takes it (on, awake, a pack with Dak):
   * it is said at his next quiet moment and its outcome comes back as a `dak` event. False: the page answers
   * "no_answer" at once. With `wake` (spec L-044: 'middle' | 'urgent') a sleeping Live wakes for it.
   */
  async offer(o) {
    const s = this.session
    if (!(s && s.ready && s.conductor)) return false
    const wake = o != null && typeof o === 'object' ? o.wake : ''
    if (this.asleep && s.conductor.dakPack != null && (wake === 'middle' || wake === 'urgent')) await this.wake(wake === 'urgent' ? 'urgent' : 'card')
    return s.conductor.offer(o)
  }

  /**
   * A card that waits for you came up on this screen, or closed. card (spec L-017, a brain with Munshi): { id }, and
   * with the brain's question for this device { id, say, listen_s }: Live asks it, and wakes for that if it is asleep.
   * card.requestId (spec L-021): the task it waits on, so the right one of several running tasks is marked.
   */
  async needsYou(title, open = true, card = null) {
    if (open && card && card.say && this.asleep) await this.wake('card')
    const c = this.session && this.session.conductor
    const taskId = card && card.requestId ? String(card.requestId).slice(0, 80) : ''
    if (c) c.needsYou(title, open, card)
    else if (open) this.taskList.needsYou(title, taskId)
    else this.taskList.answered(taskId)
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
    const why = this.asleep ? 'Live is asleep: wake it first (say “hey Nandi” or press Wake)'
      : LiveEchoCheck.blocked({ running: s.echo.running || s.echoRunning, muted: s.gate.muted, conductor: s.conductor })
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
    return { type: 'hello_ok', control, listening: this.session != null, asleep: this.asleep, call: this.inCall,
      link: this.link ? this.taskList.linkState : 'none', door: this.doorOn(), pc_mode: this.pcMode(), tasks: this.tasks() }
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

/**
 * The quick-line versions used last (spec L-007), kept in this browser so a reload doesn't repeat them:
 * nandi.live.clip_recent = {"<kind>": [n, …]}. Null (in memory) when the browser keeps no site data.
 */
export function clipMemory(storage) {
  if (!storage) return null
  const KEY = 'nandi.live.clip_recent'
  const all = () => {
    try {
      const o = JSON.parse(storage.getItem(KEY) || '{}')
      return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
    } catch {
      return {}
    }
  }
  return {
    get: k => (Array.isArray(all()[k]) ? all()[k] : []),
    set: (k, v) => {
      const o = all()
      o[k] = v
      try { storage.setItem(KEY, JSON.stringify(o)) } catch { /* full or blocked: not kept */ }
    },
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
