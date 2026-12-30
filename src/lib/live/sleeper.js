// ═══════════════════════════════════════════════════════════
//  sleeper.js  –  sleep and wake: the one place that knows the order of things
//
//  A port of the agent's mind/sleep.py (via Kotlin Sleeper.kt; sleeper.test.js
//  copies its tests). Live starts asleep, like the phone and the Pi.
//
//  Asleep, the mic feeds only AsleepEars (the wake word, in this page):
//  ElevenLabs hears nothing and Haiku is never asked. Results of tasks given
//  before are still told, in the brain's own words (the reporter's asleep rule).
//
//    wake   "hey Nandi" or a button →
//           1. the speech gate starts clean, with the room's level measured while asleep
//           2. the ears (ElevenLabs) get ready
//           3. the kept audio goes to Live: from 2 s before "hey Nandi" (one breath works)
//           4. a conversation opens (no name needed for a few seconds); the reporter may use Haiku
//           5. the wake chime, and a line in the wake log
//           the first wake only: the quick lines are made and the brain is checked (nothing
//           goes to the cloud before someone wakes Nandi)
//    sleep  the owner's own words, a button, or nothing said to Nandi for some minutes with no work open (the
//           conductor decides, spec L-029) →
//           1. queued lines are dropped, a dictated plan is kept as heard, tasks are NOT cancelled
//           2. the mic goes back to the detector; an open ElevenLabs stretch is cut, never sent
//           3. a short goodbye (a saved version, or said live if not saved yet) and the sleep chime;
//              by herself (reason "idle") she goes without a sound
//
//  A card the brain asks about on this device (spec L-017) wakes Live too: reason "card", without a chime,
//  and it goes back to sleep without a word (the conductor decides when). It is no false wake.
//
//  The wake log (LiveStore.wake) counts false wakes: 30 s after each wake it
//  notes whether anything was for Nandi ("suspect" if not), and at each wake it
//  notes what was used while asleep. Any audio sent while asleep is a bug and
//  is flagged.
//
//  Injected: gate { reset(noiseDb) }, ears { start(), stop() }, voice
//  { playPcm(text, pcm, signal), sound(pcm, signal) }, clips(key) → [text, pcm
//  or null], feedAwake(frame) (one frame into Live: gate → ears), and the
//  scheduler for the 30 s outcome check.
// ═══════════════════════════════════════════════════════════

import { chime as makeChime } from './chimes.js'
import { launch } from './scheduler.js'
import { liveData } from './types.js'

export const WATCHED = ['stt_sent_s', 'stt_sessions', 'llm_calls', 'tts_chars']

export class Sleeper {
  constructor({
    conductor, gate, ears, asleepEars, voice, clips, store, meter, bus, feedAwake, reporter = null,
    onReplay = null, scheduler, signal, onError = (e) => console.error('[live] sleeper job failed:', e),
    chime = kind => makeChime(kind), onFirstWake = null, wakeOutcomeS = 30.0,
    clock = () => Date.now() / 1000,
  }) {
    this.conductor = conductor
    this.gate = gate
    this.ears = ears
    this.asleepEars = asleepEars
    this.voice = voice
    this.clips = clips
    this.store = store
    this.meter = meter
    this.bus = bus
    this.feedAwake = feedAwake
    this.reporter = reporter
    /** The kept audio of a wake, all of it, just before it goes to Live frame by frame (spec L-028: the volume is set from it). */
    this.onReplay = onReplay
    this.scheduler = scheduler
    this.signal = signal
    this.onError = onError
    this.chime = chime
    this.onFirstWake = onFirstWake
    this.wakeOutcomeS = wakeOutcomeS
    this.clock = clock

    this.asleep = false
    this.since = clock()
    this.woken = 0
    /** Wakes since start, by reason. */
    this.wakes = {}
    this.suspect = 0
    this.lastWake = null
    this.lastSleep = ''
    this.atSleep = {}
    this.outcomes = new Set()

    conductor.sleeper = reason => this.sleep(reason)
  }

  launch(block) {
    return launch(block, { signal: this.signal, onError: this.onError })
  }

  // ── start ───────────────────────────────────────────────────────────
  /** Live switched on: it starts asleep, listening only for "hey Nandi". */
  async startAsleep() {
    await this.toSleep('start', false)
  }

  // ── wake ────────────────────────────────────────────────────────────
  /** Hands the mic to Live. False if Live is awake already or the wake came too late. */
  async wake(w) {
    if (!this.asleep) return false
    this.gate.reset(this.asleepEars.floorHint())
    this.ears.start()
    this.asleep = false                                          // frames handed over from here are Live's
    if (!this.asleepEars.handOver(w, frames => this.replay(frames))) {
      this.asleep = true
      return false
    }
    const asleepS = this.clock() - this.since
    this.since = this.clock()
    this.conductor.wake(w.reason)
    if (this.reporter) this.reporter.asleep = false
    if (w.reason !== 'card') this.launch(sig => this.voice.sound(this.chime('wake'), sig))   // (a card's question comes at once)
    const used = this.usedSinceSleep()
    const rec = { type: 'wake', reason: w.reason, score: w.score, asleep_s: Math.round(asleepS), while_asleep: used }
    // one Haiku answer asked for just before sleep may land after it; more, or any audio, is a bug
    if (used.stt_sent_s > 0 || used.stt_sessions > 0 || used.llm_calls > 1) {
      rec.bug = 'sent while asleep'
      this.bus.emit('notice', { text: `BUG: something was sent while asleep (${JSON.stringify(used)}); see the wake log` })
    }
    this.store.wake(liveData(rec))
    this.wakes[w.reason] = (this.wakes[w.reason] ?? 0) + 1
    this.lastWake = w
    this.bus.emit('sleep', { asleep: false, reason: w.reason, score: w.score, wakes: { ...this.wakes } })
    if (w.reason !== 'card') {
      const before = { ...this.conductor.counts }
      const j = this.launch(sig => this.outcome(w, before, sig))
      this.outcomes.add(j)
      j.join().then(() => { this.outcomes.delete(j) })
    }
    if (this.woken === 0 && this.onFirstWake != null) {
      const first = this.onFirstWake
      this.launch(sig => first(sig))
    }
    this.woken++
    return true
  }

  /** A wake from a button or a command; pass it to wake(). */
  wakeNow(reason = 'manual') {
    return this.asleepEars.wakeNow(reason)
  }

  replay(frames) {
    if (this.onReplay != null && frames.length) this.onReplay(frames)
    for (const f of frames) this.feedAwake(f)
  }

  async outcome(w, before, signal) {
    await this.scheduler.sleep(Math.trunc(this.wakeOutcomeS * 1000) / 1000, signal)
    const now = this.conductor.counts
    const sum = o => Object.values(o).reduce((a, b) => a + b, 0)
    const heard = sum(now) - sum(before)
    const forNandi = (now.nandi ?? 0) - (before.nandi ?? 0)
    const sus = forNandi === 0
    if (sus) this.suspect++
    this.store.wake(liveData({ type: 'wake_outcome', reason: w.reason, score: w.score, heard, for_nandi: forNandi, suspect: sus }))
  }

  // ── sleep ───────────────────────────────────────────────────────────
  /**
   * The owner said so (the conductor calls this: "rule", "asked" or "then"), or a button: with a goodbye. By herself,
   * after quiet minutes ("idle") or when a "card" is over: without a sound.
   */
  async sleep(reason) {
    if (this.asleep) return
    await this.toSleep(reason, reason !== 'card' && reason !== 'idle')
  }

  async toSleep(reason, speak) {
    this.asleep = true
    const awakeS = this.clock() - this.since
    this.since = this.clock()
    this.lastSleep = reason
    await this.conductor.fallAsleep({ stopVoice: reason !== 'then' })      // "lights off and sleep": let it answer
    this.asleepEars.sleep()
    await this.ears.stop()
    this.gate.reset()
    if (this.reporter) this.reporter.asleep = true
    this.atSleep = this.meterNow()
    const rec = { type: 'sleep', reason }
    if (reason !== 'start') rec.awake_s = Math.round(awakeS)
    this.store.wake(liveData(rec))
    this.bus.emit('sleep', { asleep: true, reason })
    if (speak) this.launch(sig => this.goodnight(sig))
  }

  async goodnight(signal) {
    const [text, pcm] = this.clips('sleep')
    if (pcm != null) await this.voice.playPcm(text, pcm, signal)            // a saved line: going to sleep costs nothing
    else if (typeof this.voice.say === 'function') await this.voice.say(text, signal)   // not saved yet: said live (spec L-007)
    await this.voice.sound(this.chime('sleep'), signal)
  }

  // ── for status ──────────────────────────────────────────────────────
  meterNow() {
    const out = {}
    for (const k of WATCHED) out[k] = this.meter.count(k)
    return out
  }

  usedSinceSleep() {
    const now = this.meterNow()
    const out = {}
    for (const k of WATCHED) out[k] = Math.round(Math.max(0, now[k] - (this.atSleep[k] ?? now[k])) * 100) / 100
    return out
  }

  close() {
    this.asleepEars.close()
    for (const j of [...this.outcomes]) j.cancel()
  }
}
