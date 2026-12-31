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
//           1. queued lines are dropped, a long command half told is kept (spec L-038), tasks are NOT cancelled
//           2. the mic goes back to the detector; an open ElevenLabs stretch is cut, never sent
//           3. a short goodbye (a saved version, or said live if not saved yet) and the sleep chime;
//              by herself (reason "idle") she goes without a sound
//
//  A card the brain asks about on this device (spec L-017) wakes Live too: reason "card", without a chime,
//  and it goes back to sleep without a word (the conductor decides when). It is no false wake.
//
//  A call on this device (spec L-034, call()): while it rings she says nothing and stays awake. Picked up: she sleeps
//  without a word (reason "call"), the work goes on, and nothing is told, asked or offered. Hung up: awake again if
//  the call had put her to sleep, and what waited is told. In the middle of a call only a touch or his key wakes her,
//  never "hey Nandi" (spec L-036), for what he asks then: after half a quiet minute she sleeps again (the conductor decides).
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
    /** A call on this device (spec L-034): '' | 'ringing' | 'on'; and whether she is awake again when it is over. */
    this.inCall = ''
    this.back = false
    this.calls = Promise.resolve()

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
    if (w.reason === 'word' && this.inCall === 'on') {           // spec L-036: said in a call, by him or the other side
      this.asleepEars.sleep()                                    // the kept audio is dropped, and
      this.bus.emit('sleep', { asleep: true, reason: this.lastSleep })   // a device that streams after its wake word stops
      return false
    }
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
    if (this.inCall !== '') {                                    // he woke her in the middle of a call: she answers him,
      if (this.reporter) this.reporter.setAside()                // and what waited for the end of the call still waits
      this.voice.setStill(false)
    }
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
    if (w.reason !== 'card' && w.reason !== 'call') {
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

  /**
   * A wake from a button or a command; pass it to wake(). On a call (spec L-034) only he wakes her: a card's question
   * does not, and a device that was connected again meanwhile ("auto": she was awake there) gets her back after it.
   */
  wakeNow(reason = 'manual') {
    if (this.inCall !== '' && (reason === 'card' || reason === 'auto')) {
      if (reason === 'auto') this.back = true
      return null
    }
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

  // ── a call on this device (spec L-034) ──────────────────────────────
  /**
   * 'ringing' | 'on' | '' (over). One after the other: a call may be over while she still falls asleep for it.
   * → true when that is new.
   */
  call(state) {
    const done = this.calls.then(() => this.callNow(state))
    this.calls = done.catch(() => {})
    return done
  }

  async callNow(state) {
    if (state === this.inCall) return false
    this.inCall = state
    this.conductor.inCall = state === 'on'
    this.bus.emit('call', { state })
    if (state === '') {
      const back = this.back
      this.back = false
      this.voice.setStill(false)
      if (this.reporter) this.reporter.afterCall()
      const w = back && this.asleep ? this.wakeNow('call') : null
      if (w) await this.wake(w)
    } else if (this.asleep || state === 'ringing') this.voice.setStill(true)
    else {
      // not when she was awake only to ask about a card, or was to sleep after his last command anyway
      this.back = this.conductor.cardWake == null && this.conductor.sleepSoon == null
      await this.sleep('call')
    }
    return true
  }

  // ── sleep ───────────────────────────────────────────────────────────
  /**
   * The owner said so (the conductor calls this: "rule", "asked" or "then"), or a button: with a goodbye. By herself,
   * after quiet minutes ("idle"), when a "card" is over, or on a call ("call", or any other in the middle of one):
   * without a sound.
   */
  async sleep(reason) {
    if (this.asleep) return
    const inCall = this.inCall !== ''
    if (inCall) {
      this.voice.setStill(true)
      if (reason !== 'call') this.back = false                   // he sent her to sleep: she stays asleep after the call
    }
    await this.toSleep(reason, !inCall && reason !== 'card' && reason !== 'idle')
  }

  async toSleep(reason, speak) {
    this.asleep = true
    const awakeS = this.clock() - this.since
    this.since = this.clock()
    this.lastSleep = reason
    // "lights off and sleep": let it answer; cut off by a call, it is told after it
    await this.conductor.fallAsleep({ stopVoice: reason !== 'then', told: reason !== 'call', forCall: reason === 'call' })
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
