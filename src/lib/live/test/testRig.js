// ═══════════════════════════════════════════════════════════
//  testRig.js  –  what the Live tests share (Node only, never bundled)
//
//    runTest / testScope   kotlinx-coroutines-test in small: virtual time in
//                          seconds, runCurrent, advanceTimeBy (timers due at
//                          exactly the target are not run), advanceUntilIdle,
//                          drive(promise) (runTest's auto-advance while the test
//                          body waits), a background signal, and a failure in
//                          any launched job fails the test
//    the fakes             Clock, FakeVoice, FakeJudge, FakeExec, MemoryStorage
//    makeConductor         Kotlin ConductorRig.kt: a conductor with fakes, its
//                          timers on a Clock and its replies in the test scope
//    brainMode, FakeLink   the conductor in brain mode: a task list and a reporter
//    doorMode, DoorLink    … with the brain's voice door: every frame is kept, the test answers it
//    onScreen              the door's answer to a line about the cards (link.canScreen = true: the brain can do them)
//    fr, num, Word         asleep: numbered 10 ms frames and a wake word that fires on cue
//    pack, cases           the conversation pack and rule-cases.json
// ═══════════════════════════════════════════════════════════

import fs from 'node:fs'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { LiveBus } from '../bus.js'
import { Conductor } from '../conductor.js'
import { LiveMeter } from '../meter.js'
import { parsePack } from '../pack.js'
import { Reporter } from '../reporter.js'
import { createScheduler, deferred, launch, throwIfCancelled } from '../scheduler.js'
import { LiveStore } from '../store.js'
import { TaskList } from '../tasks.js'
import { HeardLine, Verdict } from '../types.js'

const here = path.dirname(fileURLToPath(import.meta.url))

export const packText = fs.readFileSync(path.join(here, '..', 'pack', 'conversation-pack.json'), 'utf8')
export const sourceText = fs.readFileSync(path.join(here, '..', 'pack', 'SOURCE.md'), 'utf8')
export const pack = parsePack(packText)
export const cases = JSON.parse(fs.readFileSync(path.join(here, 'rule-cases.json'), 'utf8'))

// ── virtual time ────────────────────────────────────────────────────────

/** Lets every queued promise job run (all engine work here is promise jobs: no real I/O). */
export async function flush() {
  await nextTurn()
  await nextTurn()
}

export function testScope() {
  let vt = 0
  const errors = []
  const onError = (e) => { errors.push(e) }
  const sched = createScheduler({ now: () => vt, onError })
  const root = new AbortController()
  const background = new AbortController()

  async function runCurrent() {
    for (;;) {
      await flush()
      if (sched.pump(vt) === 0) return
    }
  }

  return {
    sched,
    errors,
    onError,
    /** The test's own scope (TestScope): jobs launched here are cancelled when the test ends. */
    signal: root.signal,
    /** backgroundScope. */
    backgroundSignal: background.signal,
    /** Virtual time in seconds (testScheduler.currentTime / 1000). */
    clock: () => vt,
    get now() { return vt },
    flush,
    runCurrent,
    async advanceTimeBy(sec) {
      const target = vt + sec
      await runCurrent()
      for (;;) {
        const due = sched.nextDue()
        if (due == null || !(due < target)) break
        vt = Math.max(vt, due)
        await runCurrent()
      }
      vt = target
    },
    async advanceUntilIdle() {
      for (let i = 0; i < 100000; i++) {
        await runCurrent()
        const due = sched.nextDue()
        if (due == null) return
        vt = Math.max(vt, due)
      }
      throw new Error('advanceUntilIdle: never idle')
    },
    /** Awaits `promise`, moving virtual time on whenever nothing else can run (runTest's auto-advance). */
    async drive(promise) {
      let settled = false
      const p = Promise.resolve(promise)
      p.then(() => { settled = true }, () => { settled = true })
      for (let i = 0; !settled; i++) {
        if (i > 100000) throw new Error('drive: never finished')
        await runCurrent()
        if (settled) break
        const due = sched.nextDue()
        if (due == null) {
          await flush()
          if (!settled) throw new Error('drive: waiting on something no timer will bring')
        } else {
          vt = Math.max(vt, due)
        }
      }
      return p
    },
    launch(block, { background: bg = false } = {}) {
      return launch(block, { signal: bg ? background.signal : root.signal, onError })
    },
    end() {
      background.abort()
      root.abort()
    },
  }
}

/** Kotlin's runTest: the body gets the scope; afterwards every job is cancelled and any job failure fails the test. */
export async function runTest(fn) {
  const s = testScope()
  try {
    await fn(s)
  } finally {
    s.end()
    await flush()
  }
  if (s.errors.length) throw s.errors[0]
}

// ── the fakes (the agent's tests/conftest.py) ───────────────────────────

export class Clock {
  constructor(t = 1000) {
    this.t = t
  }

  advance(s) {
    this.t += s
  }
}

export class MemoryStorage {
  constructor() {
    this.map = new Map()
  }

  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
}

export class FakeVoice {
  constructor() {
    this.said = []
    this.clips = []
    this.speaking = false
    this.stopped = 0
    this.echoTexts = []
    this.overlap = false
    /** The sleeper's audio (Kotlin SleeperTest.SleepVoice): a goodnight text, or "chime". */
    this.played = []
    /** He is on a call (spec L-034): nothing is said and no sound is made. */
    this.still = false
  }

  overlaps() { return this.overlap }
  textsBetween() { return [...this.echoTexts] }
  lastText() { return this.said.length ? this.said[this.said.length - 1] : '' }
  recentTexts(n) { return this.said.slice(-n) }
  stop() { this.stopped++; this.speaking = false }
  setStill(on) {
    if (on && !this.still) this.stop()
    this.still = on
  }
  /** opts as LiveVoice.say (spec L-023): hold() true = null, nothing said. */
  async say(text, signal, { hold, onStart } = {}) {
    if (this.still || (hold && hold())) return null
    this.said.push(text)
    if (onStart) onStart()
    return true
  }
  async clip(key, signal, { hold } = {}) {
    if (this.still || (hold && hold())) return null
    this.clips.push(key)
    return true
  }
  async playPcm(text) { if (this.still) return null; this.played.push(text); return true }
  async sound() { if (this.still) return false; this.played.push('chime'); return true }   // (which one: the conductor's own `sound`, see pcMode())
}

export class FakeJudge {
  constructor(verdicts) {
    this.verdicts = verdicts
    this.calls = []
    /** The signal of each judge call (spec L-015: an early call nobody used is cancelled). */
    this.signals = []
    /** spec L-038: the pieces of something long that got a look, and what the small AI made of each (null: nothing). */
    this.longs = []
    this.read = () => null
    this.finds = []
    this.found = () => []
    /** Brain mode: the facts each report call got, and the line it answers with. */
    this.reports = []
    this.reportLine = 'Sir, the lights are off.'
    this.lastError = ''
    this.fail = false
    /** spec L-043: the failed call got no answer at all. */
    this.down = false
  }

  async judge(ctx, signal = null) {
    this.calls.push(ctx)
    this.signals.push(signal)
    if (this.fail) return null
    return this.verdicts(ctx.line) ?? new Verdict('unclear', 'none', 0.2, '', '', 'en')
  }

  /** spec L-037: which left-out lines he means: `finds(lines, words)` → their places, [] or null (it fails); none by default. */
  async find(lines, words) {
    this.finds.push({ lines, words })
    return this.found(lines, words)
  }

  async long(ask) {
    this.longs.push(ask)
    return this.read(ask)
  }

  async report(facts) {
    this.reports.push(facts)
    return this.reportLine
  }
}

export class FakeExec {
  constructor(sched) {
    this.sched = sched
    this.ran = []
    this.cancelled = 0
    this.slow = false
    this.sig = null
  }

  async run(command, signal) {
    this.ran.push(command)
    if (this.slow) {
      await this.sched.sleep(10, signal)
      return true
    }
    const s = deferred()
    this.sig = s
    return (await this.sched.timeout(s.promise.then(() => false), 0.05, signal)) ?? true
  }

  cancel() {
    this.cancelled++
    if (this.sig) this.sig.complete()
    return true
  }
}

/** A conductor with fakes, its timers driven by `clock` and its replies running in the test scope `s`. */
export function makeConductor(s, clock = new Clock(), verdicts = () => null) {
  const voice = new FakeVoice()
  const judge = new FakeJudge(verdicts)
  const ex = new FakeExec(s.sched)
  const hangs = []
  const storage = new MemoryStorage()
  const store = new LiveStore({ storage })
  const c = new Conductor({
    voice, judge, executor: ex, store, bus: new LiveBus(), meter: new LiveMeter({ prices: pack.prices }), pack,
    scheduler: s.sched, setHang: (ms) => { hangs.push(ms) }, clock: () => clock.t,
    sleep: async (sec, sig) => { await Promise.resolve(); throwIfCancelled(sig) },   // Kotlin's yield()
    signal: s.signal, onError: s.onError,
  })
  return { c, voice, judge, ex, hangs, storage, store }
}

/** Only the cancel matters here: the worker that sends tasks is not running in these tests (Kotlin ConductorBrainTest.FakeLink). */
export class FakeLink {
  constructor() {
    this.cancelled = []
    this.canUnsure = true                                        // spec L-028: a brain that knows an unsure voice
  }

  async run() { throw new Error('not used') }
  async cancel(task) { this.cancelled.push(task.id) }
  async check() { return [true, 'ok'] }
}

/** Brain mode for a makeConductor() rig: a task list (its link a FakeLink) and a reporter, enabled. */
export function brainMode(s, m, clock, report = 'Sir, the lights are off.') {
  m.judge.reportLine = report
  let rep = null
  const tl = new TaskList({
    bus: m.c.bus, store: new LiveStore({ storage: m.storage }), timing: pack.brain.timing, defaultHoldS: pack.timing.holdS,
    onFinished: (t) => rep.add(t), clock: () => clock.t, scheduler: s.sched,
  })
  rep = new Reporter({ voice: () => m.voice, judge: () => m.judge, tasks: tl, timing: pack.brain.timing,
    needsYouText: pack.brain.needsYou, clock: () => clock.t, signal: s.signal, onError: s.onError,
    verbatimMaxWords: pack.brain.reportVerbatimMaxWords, plainMaxWords: pack.brain.reportPlainMaxWords,
    againMaxWords: pack.brain.reportAgainMaxWords, manyLines: pack.brain.reportMany, quietNow: () => m.c.quietForReport() })
  rep.enabled = true
  const link = new FakeLink()
  tl.setLink(link)
  m.c.tasks = tl
  m.c.reporter = rep
  return { tl, rep, link }
}

// ── brain mode with the voice door (spec L-013) ─────────────────────────

const DOOR_NONE = { status: 'none', sayKey: '', sayArgs: {}, lang: 'en', card: null, stopped: [], cancelLive: [], options: [] }

/** The brain's voice door, by hand: answers(frame) → what the brain did (null = "none"); every frame is kept. */
export class DoorLink extends FakeLink {
  constructor(answers = () => null) {
    super()
    this.canControl = true
    this.answers = answers
    this.calls = []
  }

  async control(frame) {
    this.calls.push(frame)
    const a = this.answers(frame)
    return { type: 'control_result', requestId: `live-door-${this.calls.length}`, ...DOOR_NONE, ...(a || {}) }
  }
}

/** The door's answer to a line about the cards on his screen (spec L-025). */
export const onScreen = (sound = 'ok', say = '') => ({ status: 'screen', sound, say })

/** Brain mode with the door; `answers` as in DoorLink. */
export function doorMode(s, m, clock, answers) {
  const b = brainMode(s, m, clock)
  b.door = new DoorLink(answers)
  b.tl.setLink(b.door)
  b.link = b.door
  return b
}

// ── the PC agent mode (spec L-024) ──────────────────────────────────────

/**
 * Brain mode with a brain that has the PC agent mode: `link.prepared` has the half sentences it got, `sounds` the
 * short sounds played. The worker does not run: end(task, outcome, speech) is the brain's answer to a sentence.
 */
export function pcMode(s, m, clock, { canPc = true, answers } = {}) {
  const b = brainMode(s, m, clock)
  b.link = new DoorLink(answers)
  b.link.canControl = answers != null
  b.link.canPc = canPc
  b.link.prepared = []
  b.link.prepare = async (words) => { b.link.prepared.push(words); return true }
  b.tl.setLink(b.link)
  b.tl.onPc = (t, outcome, line) => m.c.pcOutcome(t, outcome, line)
  b.sounds = []
  m.c.sound = async (kind) => { b.sounds.push(kind) }
  b.modes = () => m.c.bus.history.filter(e => e.kind === 'pc_mode').map(e => [e.on, e.why])
  b.end = (task, outcome, speech = '') => {
    task.outcome = outcome
    if (outcome === 'ignored') b.tl.forget(task)
    else b.tl.finish(task, 'done', { answer: speech, shown: speech, notify: outcome === 'nandi' })
  }
  return b
}

export function running(tl, text = 'Send Rahul a WhatsApp: running late') {
  const t = tl.add(text, text, 'en', { holdS: 0 })
  t.status = 'running'
  tl.running.add(t)
  return t
}

/** A line with a second of audio (voice ID checks it), and the voice server's check by hand. */
export const said = (text, at = 1000) => new HeardLine(text, 'en', at - 1, at, 200, new Int16Array(16000))
export const gate = (verdicts = {}) => ({ async check(line) { return verdicts[line.text] ?? { verdict: 'owner', score: 0.71 } } })

// ── asleep (Kotlin AsleepEarsTest's helpers) ────────────────────────────

/** Frame number k (its first two samples), otherwise quiet (or a steady level). */
export function fr(k, level = 0) {
  const f = new Int16Array(160).fill(level)
  f[0] = k & 0xffff
  f[1] = k >>> 16
  return f
}

export function num(f) {
  return (f[0] & 0xffff) | ((f[1] & 0xffff) << 16)
}

/** A wake word that fires on the frames it is told to. */
export class Word {
  constructor(fireOn = []) {
    this.fireOn = new Set(fireOn)
    this.seen = 0
    this.resets = 0
  }

  feed(frame) {
    this.seen++
    return this.fireOn.has(num(frame)) ? 0.97 : null
  }

  reset() { this.resets++ }
}

export function v(to, kind = 'none', conf = 0.9, say = '', command = '', lang = 'en') {
  return new Verdict(to, kind, conf, say, command, lang)
}

export function verdictMap(pairs) {
  const m = new Map(pairs)
  return line => m.get(line) ?? null
}

export function heard(text, at = 1000) {
  return new HeardLine(text, 'en', at - 1, at, 200)
}

/** She is listening to something long (spec L-038). */
export const listening = (m, first = '', at = 1000) => m.c.handle(heard(`Nandi, activate long listening mode. ${first}`.trim(), at))

export function lines(c) {
  return c.bus.history.filter(e => e.kind === 'line')
}
