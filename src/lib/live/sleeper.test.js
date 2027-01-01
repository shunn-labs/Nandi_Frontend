// The agent's tests/test_asleep.py (the Sleeper half), via the phone's Kotlin SleeperTest.kt: the order
// of things at a wake and at a sleep.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsleepEars } from './asleepEars.js'
import { chime } from './chimes.js'
import { LiveMode } from './conductor.js'
import { LiveEars } from './ears.js'
import { LiveGate } from './gate.js'
import { localDay } from './meter.js'
import { Sleeper } from './sleeper.js'
import { LiveStore } from './store.js'
import { HeardLine, liveData } from './types.js'
import { Clock, MemoryStorage, Word, brainMode, fr, makeConductor, num, pack, runTest, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]

class Gate {
  constructor() { this.resets = [] }
  reset(noiseDb = null) { this.resets.push(noiseDb) }
}

class Ears {
  constructor() {
    this.started = 0
    this.stopped = 0
  }

  start() { this.started++ }
  async stop() { this.stopped++ }
}

function rig(s, { verdicts = () => null, made = true, word = [], outcomeS = 30 } = {}) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdicts)
  const c = m.c
  const b = brainMode(s, m, clock)                                // brain mode: the reporter's asleep flag is what the sleeper flips
  const gate = new Gate()
  const ears = new Ears()
  const asleep = new AsleepEars({ word: new Word(word), prerollMs: pack.timing.wakePrerollMs, clock: () => clock.t, wall: () => clock.t })
  const heard = []
  const first = []
  const sl = new Sleeper({
    conductor: c, gate, ears, asleepEars: asleep, voice: m.voice,
    clips: key => [pack.clips[key][0], made ? new Int16Array(100) : null],
    store: m.store, meter: c.meter, bus: c.bus, feedAwake: f => heard.push(num(f)), reporter: b.rep,
    scheduler: s.sched, signal: s.signal, onError: s.onError,
    onFirstWake: async () => { first.push(1) }, wakeOutcomeS: outcomeS, clock: () => clock.t,
  })
  const r = { s: sl, c, voice: m.voice, judge: m.judge, gate, ears, store: m.store, meter: c.meter, rep: b.rep, heard, first, clock,
    asleepEars: asleep }
  r.wakes = (type = null) => m.store.wakesOn().filter(x => type == null || x.type === type)
  r.allAsleep = () => sl.asleep && c.asleep && asleep.asleep && b.rep.asleep
  r.allAwake = () => !sl.asleep && !c.asleep && !asleep.asleep && !b.rep.asleep
  return r
}

async function asleepRig(s, opts) {
  const r = rig(s, opts)
  await r.s.startAsleep()
  return r
}

test('live_starts_asleep', () => runTest(async (s) => {
  const r = await asleepRig(s)
  assert.ok(r.allAsleep())
  const recs = r.wakes()
  assert.equal(recs.length, 1)
  assert.equal(recs[0].type, 'sleep')
  assert.equal(recs[0].reason, 'start')
  assert.ok(!('awake_s' in recs[0]))
  assert.ok('time' in recs[0])
  assert.equal(r.voice.played.length, 0)                          // no goodnight at start
  assert.equal(r.ears.stopped, 1)
  assert.deepEqual(r.gate.resets, [null])
}))

test('a_wake_hands_live_the_audio_and_opens_a_conversation', () => runTest(async (s) => {
  const r = await asleepRig(s, { word: [240] })
  const ws = []
  for (let k = 0; k < 250; k++) {
    const [, w] = r.asleepEars.feed(fr(k, 300))
    if (w) ws.push(w)
  }
  assert.ok(await r.s.wake(ws[0]))
  await s.runCurrent()
  assert.deepEqual(r.heard, Array.from({ length: 250 - 41 }, (_, i) => 41 + i))
  assert.ok(Math.abs(last(r.gate.resets) - LiveGate.levelDb(fr(1, 300))) < 0.2)     // the room's level, measured asleep
  assert.equal(r.ears.started, 1)
  assert.ok(r.allAwake())
  assert.ok(r.c.talkUntil > 0)
  assert.equal(r.c.mode, LiveMode.TALKING)
  assert.deepEqual(r.voice.played, ['chime'])
  const rec = last(r.wakes('wake'))
  assert.equal(rec.reason, 'word')
  assert.equal(rec.score, 0.97)
  assert.ok(!('bug' in rec))
  assert.deepEqual(r.first, [1])
  assert.deepEqual(r.asleepEars.feed(fr(999)), [false, null])
  assert.equal(r.s.wakes.word, 1)
  assert.equal(r.s.lastWake.reason, 'word')
  assert.ok(r.c.bus.history.some(e => e.kind === 'sleep' && e.asleep === false))
}))

test('the_owners_words_put_it_to_sleep', () => runTest(async (s) => {
  const r = await asleepRig(s)
  assert.ok(await r.s.wake(r.s.wakeNow()))
  await s.runCurrent()
  await r.c.handle(new HeardLine('Nandi, ab tum so jao', 'hi', 999, 1000, 300))
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.equal(r.ears.stopped, 2)                                 // once at start, once now
  assert.deepEqual(r.voice.played.slice(-2), [pack.clips.sleep[0], 'chime'])
  const rec = last(r.wakes('sleep'))
  assert.equal(rec.reason, 'rule')
  assert.ok('awake_s' in rec)
  assert.equal(r.s.lastSleep, 'rule')
}))

test('no_saved_goodnight_is_said_live_then_the_chime', () => runTest(async (s) => {
  const r = await asleepRig(s, { made: false })
  await r.s.wake(r.s.wakeNow())
  await r.s.sleep('rule')
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.played, ['chime', 'chime'])
  assert.equal(r.voice.said.length, 1, 'a goodnight even before the saved lines are made (spec L-007)')
  assert.ok(pack.clips.sleep.includes(r.voice.said[0]))
}))

test('a_stale_wake_does_nothing', () => runTest(async (s) => {
  const r = await asleepRig(s, { word: [3] })
  let w = null
  for (let k = 0; k < 5; k++) {
    const [, x] = r.asleepEars.feed(fr(k))
    if (x && !w) w = x
  }
  r.asleepEars.sleep()                                            // put back to sleep before Live got to it
  assert.ok(!(await r.s.wake(w)))
  assert.ok(r.allAsleep())
  assert.equal(r.heard.length, 0)
  assert.equal(r.wakes('wake').length, 0)
}))

test('waking_twice_is_one_wake', () => runTest(async (s) => {
  const r = await asleepRig(s)
  const w = r.s.wakeNow()
  assert.ok(await r.s.wake(w))
  assert.ok(!(await r.s.wake(w)))
  assert.equal(r.s.wakeNow(), null)
  assert.equal(r.wakes('wake').length, 1)
}))

test('only_the_first_wake_makes_the_quick_lines', () => runTest(async (s) => {
  const r = await asleepRig(s)
  for (let i = 0; i < 3; i++) {
    assert.ok(await r.s.wake(r.s.wakeNow()))
    await r.s.sleep('rule')
  }
  await s.advanceUntilIdle()
  assert.deepEqual(r.first, [1])
  assert.equal(r.s.wakes.manual, 3)
  assert.equal(r.s.woken, 3)
}))

test('audio_sent_while_asleep_is_flagged', () => runTest(async (s) => {
  const r = await asleepRig(s)
  r.meter.sttSent(32000)
  await r.s.wake(r.s.wakeNow())
  const rec = last(r.wakes('wake'))
  assert.equal(rec.bug, 'sent while asleep')
  assert.equal(rec.while_asleep.stt_sent_s, 1.0)
  assert.ok(r.c.bus.history.some(e => e.kind === 'notice' && String(e.text).startsWith('BUG')))
}))

test('reports_while_asleep_are_not_a_bug', () => runTest(async (s) => {
  const r = await asleepRig(s)
  r.meter.ttsChars(120)
  await r.s.wake(r.s.wakeNow())
  const rec = last(r.wakes('wake'))
  assert.ok(!('bug' in rec))
  assert.equal(rec.while_asleep.tts_chars, 120)
}))

test('a_wake_with_nothing_for_nandi_is_suspect', () => runTest(async (s) => {
  const r = await asleepRig(s, { outcomeS: 0 })
  await r.s.wake(r.s.wakeNow())
  await s.advanceUntilIdle()
  const out = last(r.wakes('wake_outcome'))
  assert.equal(out.suspect, true)
  assert.equal(out.for_nandi, 0)
  assert.equal(r.s.suspect, 1)
}))

test('a_card_wakes_it_without_a_chime_and_it_goes_back_without_a_word', () => runTest(async (s) => {   // spec L-017
  const r = await asleepRig(s, { outcomeS: 0 })
  await r.s.wake(r.s.wakeNow('card'))
  await s.advanceUntilIdle()
  assert.ok(r.allAwake())
  assert.deepEqual(r.voice.played, [], 'the question comes at once')
  assert.deepEqual([r.s.wakes, r.wakes('wake').length, r.wakes('wake_outcome').length, r.s.suspect], [{ card: 1 }, 1, 0, 0], 'no false wake')
  await r.s.sleep('card')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.deepEqual(r.voice.played, [])
  assert.equal(last(r.wakes('sleep')).reason, 'card')
}))

test('something_urgent_wakes_it_with_a_chime_and_is_no_false_wake', () => runTest(async (s) => {   // spec L-044
  const r = await asleepRig(s, { outcomeS: 0 })
  await r.s.wake(r.s.wakeNow('urgent'))
  await s.advanceUntilIdle()
  assert.ok(r.allAwake())
  assert.equal(r.voice.played.length, 1, 'he hears that something comes')
  assert.deepEqual([r.s.wakes, r.wakes('wake_outcome').length, r.s.suspect, r.c.cardWake], [{ urgent: 1 }, 0, 0, null])
}))

test('by_itself_after_quiet_minutes_it_goes_without_a_goodbye_or_a_chime', () => runTest(async (s) => {   // spec L-029
  const r = await asleepRig(s, { outcomeS: 0 })
  await r.s.wake(r.s.wakeNow())
  await s.advanceUntilIdle()
  const played = r.voice.played.length
  await r.s.sleep('idle')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.equal(r.voice.played.length, played)
  assert.deepEqual(r.voice.said, [])
  assert.equal(last(r.wakes('sleep')).reason, 'idle')
}))

test('a_wake_used_for_nandi_is_not_suspect', () => runTest(async (s) => {
  const r = await asleepRig(s, { verdicts: verdictMap([['what time is it', v('nandi', 'question', 0.95, 'Sir, 10 baje hain.')]]), outcomeS: 0.05 })
  await r.s.wake(r.s.wakeNow())
  await r.c.handle(new HeardLine('what time is it', 'en', 999, 1000, 300))
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said, ['Sir, 10 baje hain.'])
  const out = last(r.wakes('wake_outcome'))
  assert.equal(out.suspect, false)
  assert.equal(out.for_nandi, 1)
  assert.equal(r.s.suspect, 0)
}))

test('command_then_sleep_lets_the_answer_finish', () => runTest(async (s) => {
  const r = await asleepRig(s)
  await r.s.wake(r.s.wakeNow())
  r.voice.speaking = true
  await r.s.sleep('then')
  assert.equal(r.voice.stopped, 0)
  assert.ok(r.s.asleep)
  r.voice.speaking = false
  await s.advanceUntilIdle()
}))

test('a_sleep_while_asleep_does_nothing', () => runTest(async (s) => {
  const r = await asleepRig(s)
  await r.s.sleep('rule')
  await s.advanceUntilIdle()
  assert.equal(r.wakes('sleep').length, 1)
  assert.equal(r.voice.played.length, 0)
}))

test('close_takes_nothing_more', () => runTest(async (s) => {
  const r = await asleepRig(s)
  r.s.close()
  assert.equal(r.s.wakeNow(), null)
  assert.deepEqual(r.asleepEars.feed(fr(1)), [false, null])
}))

// ── a call on this device (spec L-034) ──────────────────────────────────
/** Awake by a tap, with its chime played. */
async function awakeRig(s, opts) {
  const r = await asleepRig(s, opts)
  await r.s.wake(r.s.wakeNow('tap'))
  await s.advanceUntilIdle()
  r.voice.played.length = 0
  return r
}

/** What a finished task was, for the reporter: an answer he asked for, or a command that simply worked. */
function result(r, answer, kind = 'question', status = 'done') {
  const t = r.c.tasks.add(answer, answer, 'en', { kind })
  t.status = status
  t.answer = answer
  r.rep.add(t)
  return t
}

const ANSWER = 'Your flight to Delhi leaves at six in the evening.'

test('a call: she sleeps without a word, and is back when he hangs up (spec L-034)', () => runTest(async (s) => {
  const r = await awakeRig(s, { outcomeS: 0 })
  const work = r.c.tasks.add('find the flight', 'find the flight', 'en')
  assert.equal(await r.s.call('on'), true)
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.deepEqual([r.voice.played, r.voice.said, r.voice.clips], [[], [], []], 'no goodbye, no chime')
  assert.equal(last(r.wakes('sleep')).reason, 'call')
  assert.equal(work.finished, false, 'the work goes on')
  assert.equal(await r.s.call('on'), false, 'told twice: nothing new')

  assert.equal(await r.s.call(''), true)
  await s.advanceUntilIdle()
  assert.ok(r.allAwake())
  assert.deepEqual(r.voice.played, ['chime'])
  assert.equal(last(r.wakes('wake')).reason, 'call')
  assert.equal(r.wakes('wake_outcome').length, 1, 'only the tap counts as a wake that may have been a false one')
}))

test('cut off by a call in the middle of an answer: not taken as told; "go to sleep" is', () => runTest(async (s) => {
  for (const [end, told] of [[r => r.s.call('on'), false], [r => r.s.sleep('rule'), true]]) {
    const r = await awakeRig(s)
    r.rep.hushed = false
    r.voice.speaking = true
    r.voice.stop = () => { r.voice.stopped++ }                    // the speaker needs a moment to be quiet
    await end(r)
    assert.equal(r.rep.hushed, told)
    r.voice.speaking = false
    await s.advanceUntilIdle()
  }
}))

test('asleep before the call: asleep after it, and silent in between', () => runTest(async (s) => {
  const r = await asleepRig(s)
  await r.s.call('ringing')
  await r.s.call('on')
  result(r, ANSWER)
  r.clock.advance(60)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said, [])
  await r.s.call('')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.deepEqual(r.voice.played, [])
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said, [ANSWER], 'the answer comes after the call, as always while she sleeps')
}))

test('ringing: quiet but awake; not picked up, she goes on', () => runTest(async (s) => {
  const r = await awakeRig(s)
  r.voice.speaking = true
  await r.s.call('ringing')
  assert.equal(r.voice.speaking, false, 'he hears who it is')
  assert.ok(r.allAwake())
  result(r, ANSWER)
  r.clock.advance(30)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said, [])
  await r.s.call('')
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual([r.voice.said, r.voice.played], [[ANSWER], []], 'no chime: she never slept')
}))

test('ringing, then picked up, then a second call waits: one sleep, one wake', () => runTest(async (s) => {
  const r = await awakeRig(s)
  for (const state of ['ringing', 'on', 'ringing', 'on', '']) await r.s.call(state)
  await s.advanceUntilIdle()
  assert.ok(r.allAwake())
  assert.deepEqual([r.wakes('sleep').map(w => w.reason), r.wakes('wake').map(w => w.reason)], [['start', 'call'], ['tap', 'call']])
}))

test('a call that is over before she fell asleep for it does not leave her asleep', () => runTest(async (s) => {
  const r = await awakeRig(s)
  const both = [r.s.call('on'), r.s.call('')]
  await Promise.all(both)
  await s.advanceUntilIdle()
  assert.ok(r.allAwake())
}))

test('on a call a card does not wake her; a device that was cut off gets her back after it', () => runTest(async (s) => {
  const r = await asleepRig(s)
  await r.s.call('on')
  assert.equal(r.s.wakeNow('card'), null)
  assert.equal(r.s.wakeNow('urgent'), null, 'spec L-044: she waits for the end of the call, too')
  assert.equal(r.s.wakeNow('auto'), null)
  assert.ok(r.allAsleep())
  await r.s.call('')
  await s.advanceUntilIdle()
  assert.ok(r.allAwake(), 'she was awake there before the connection dropped')
}))

test('awake only to ask about a card, or about to sleep anyway: not awake after the call', () => runTest(async (s) => {
  const r = await asleepRig(s)
  await r.s.wake(r.s.wakeNow('card'))
  await r.s.call('on')
  await r.s.call('')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())

  const q = await awakeRig(s)
  q.c.sleepAfter([q.c.tasks.add('lights off', 'lights off and then sleep', 'en')], {})
  await q.s.call('on')
  await q.s.call('')
  await s.advanceUntilIdle()
  assert.ok(q.allAsleep())
}))

test('"hey Nandi" on a call does not wake her (spec L-036); a tap does, and the word works again after the call', () => runTest(async (s) => {
  const r = await asleepRig(s)
  const hey = async () => {
    r.asleepEars.word = new Word([3])
    let w = null
    for (let k = 0; k < 5; k++) w = r.asleepEars.feed(fr(k, 300))[1] ?? w
    const woke = await r.s.wake(w)
    await s.advanceUntilIdle()
    return woke
  }
  await r.s.call('ringing')
  assert.ok(await hey(), 'it only rings: he may still say something')
  await r.s.call('on')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  const heard = r.heard.length
  const told = r.c.bus.history.length
  for (let i = 0; i < 2; i++) assert.equal(await hey(), false)
  assert.ok(r.allAsleep())
  assert.equal(r.ears.started, 1)
  assert.equal(r.heard.length, heard, 'nothing of it reaches Live')
  assert.deepEqual(r.c.bus.history.slice(told).map(e => [e.kind, e.asleep, e.reason]),
    [['sleep', true, 'call'], ['sleep', true, 'call']], 'a device that streams after its wake word is told to stop')
  assert.ok(await r.s.wake(r.s.wakeNow('tap')))
  await r.s.sleep('rule')
  await r.s.call('')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.ok(await hey(), 'after the call')
}))

test('a tap in the middle of a call: she answers that, older results wait, and she sleeps again after half a minute', () => runTest(async (s) => {
  const r = await awakeRig(s)
  await r.s.call('on')
  result(r, ANSWER)
  assert.ok(await r.s.wake(r.s.wakeNow('tap')))
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.played, ['chime'])
  r.clock.advance(5)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said, [], 'nothing old is read into his call')
  result(r, 'It is ten past four.')
  r.clock.advance(5)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said, ['It is ten past four.'], 'what he asked now')
  assert.equal(r.c.offer({ offer_id: 'd1', text: 'A letter came. Shall I read it?', headlines: [] }), false, 'no Dak in a call')

  r.clock.advance(25)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.ok(r.allAwake())
  r.clock.advance(6)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.equal(last(r.wakes('sleep')).reason, 'call')
  await r.s.call('')
  await s.advanceUntilIdle()
  assert.ok(r.allAwake(), 'and back after the call')
  r.clock.advance(5)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said.slice(1), [ANSWER])
}))

test('"go to sleep" said in the middle of a call: no goodbye, and asleep after it too', () => runTest(async (s) => {
  const r = await awakeRig(s)
  await r.s.call('on')
  await r.s.wake(r.s.wakeNow('tap'))
  await s.advanceUntilIdle()
  r.voice.played.length = 0
  await r.s.sleep('rule')
  await r.s.call('')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.deepEqual([r.voice.played, r.voice.said], [[], []])
}))

test('after a call: answers and failures are told, a light that went off is not', () => runTest(async (s) => {
  const r = await awakeRig(s)
  await r.s.call('on')
  const light = result(r, 'Lights are off.', 'quick_command')
  await r.s.call('')
  r.clock.advance(5)
  r.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(r.voice.said, [])
  assert.equal(light.told, true, 'the screen shows it')
}))

// ── the store, the ears, the chimes ─────────────────────────────────────
// ── one device answers (spec L-040) ─────────────────────────────────────
/** Asleep, with "hey Nandi" weighed against his other devices: answers = what the voice server says, in turn (a promise may be one). */
async function weighed(s, answers, opts = {}) {
  const r = await asleepRig(s, { word: [240, 500, 900], ...opts })
  r.asked = []
  r.said = []
  r.s.mayWake = (w) => { r.asked.push(w.reason); return answers.shift() }
  r.c.bus.subscribe((ev) => { if (ev.kind === 'sleep') r.said.push([ev.asleep, ev.reason]) })
  /** Frames from..to; the wake it brings, if any. */
  r.hear = (from, to) => {
    let w = null
    for (let i = from; i <= to; i++) w = r.asleepEars.feed(fr(i))[1] ?? w
    return w
  }
  return r
}

test('another device of his answers: she stays asleep without a sound, and the word works again', () => runTest(async (s) => {
  const r = await weighed(s, [false, true])
  assert.equal(await r.s.wake(r.hear(0, 240)), false)
  assert.ok(r.allAsleep())
  assert.deepEqual(r.said, [[true, 'start']], 'a device that streams after its wake word is told to stop')
  assert.deepEqual([r.voice.played.length, r.ears.started, r.heard.length, r.s.woken], [0, 0, 0, 0])
  assert.equal(r.wakes('wake').length, 0, 'no wake in the records')
  assert.equal(r.asleepEars.ring.length, 0, 'what was kept for her is dropped')
  assert.equal(await r.s.wake(r.hear(241, 500)), true, 'the next time it is this one')
  await s.advanceUntilIdle()
  assert.ok(r.allAwake())
  assert.deepEqual(r.asked, ['word', 'word'])
  assert.deepEqual(r.said.at(-1), [false, 'word'])
}))

test('what he says while it is weighed is not lost', () => runTest(async (s) => {
  let yes
  const r = await weighed(s, [new Promise((ok) => { yes = ok })])
  const waking = r.s.wake(r.hear(0, 240))
  await s.runCurrent()
  assert.ok(r.s.asleep && r.s.deciding != null)
  assert.equal(r.hear(241, 300), null, 'one question is enough')
  yes(true)
  assert.equal(await waking, true)
  assert.deepEqual([r.heard[0], r.heard.at(-1), r.heard.length], [41, 300, 260], 'from 2 s before the word to the last frame')
  assert.equal(r.s.deciding, null)
}))

test('a question that fails wakes her: two answers are better than none', () => runTest(async (s) => {
  const r = await weighed(s, [Promise.reject(new Error('no answer'))])
  const errors = []
  r.s.onError = e => errors.push(e.message)
  assert.equal(await r.s.wake(r.hear(0, 240)), true)
  assert.deepEqual(errors, ['no answer'])
}))

test('switched off while it is weighed: nothing starts', () => runTest(async (s) => {
  for (const may of [true, false]) {
    let answer
    const r = await weighed(s, [new Promise((ok) => { answer = ok })])
    const waking = r.s.wake(r.hear(0, 240))
    await s.runCurrent()
    r.s.close()
    answer(may)
    assert.equal(await waking, false)
    assert.deepEqual([r.ears.started, r.said, r.asleepEars.asleep], [0, [], false])
  }
}))

test('a call that is picked up while it is weighed: she stays asleep', () => runTest(async (s) => {
  let yes
  const r = await weighed(s, [new Promise((ok) => { yes = ok })])
  const waking = r.s.wake(r.hear(0, 240))
  await r.s.call('on')
  yes(true)
  assert.equal(await waking, false)
  assert.ok(r.allAsleep())
}))

test('he called her at another device: asleep without a word, and what she was saying is still to be told', () => runTest(async (s) => {
  const r = await awakeRig(s, { outcomeS: 0 })
  const flight = result(r, ANSWER)
  r.rep.box.length = 0                                            // being told just now
  r.voice.speaking = true
  await r.s.sleep('moved')
  await s.advanceUntilIdle()
  assert.ok(r.allAsleep())
  assert.equal(r.voice.speaking, false)
  assert.equal(r.voice.played.length, 0, 'no goodbye, no chime')
  assert.equal(r.rep.hushed, false, 'cut off by the move, not by "ruko"')
  assert.equal(flight.told, false)
  assert.equal(r.s.lastSleep, 'moved')
}))

test('old_wake_logs_are_cleaned_up', () => {
  const storage = new MemoryStorage()
  storage.setItem('nandi.live.index', JSON.stringify({ wakes: ['2020-01-01'] }))
  storage.setItem('nandi.live.wakes.2020-01-01', '{}')
  const store = new LiveStore({ storage })
  store.wake(liveData({ type: 'sleep', reason: 'start' }))
  assert.equal(store.cleanup(pack.timing.keepDays), 1)
  assert.equal(storage.getItem('nandi.live.wakes.2020-01-01'), null)
  assert.deepEqual(JSON.parse(storage.getItem('nandi.live.index')).wakes, [localDay(new Date())])
  assert.equal(store.wakesOn().length, 1)
})

test('ears_start_twice_is_one_listener', () => runTest(async (s) => {
  const sessions = []
  const e = new LiveEars({
    meter: { sttConnected() {}, sttSent() {}, sttFinal() {} }, timing: pack.timing,
    onPartial: () => {}, onLine: () => {}, onNotice: () => {}, clock: () => 0,
    sessionFactory: () => {
      sessions.push(1)
      return { isClosed: false, connectMs: 1, async open() {}, async send() {}, async commit() {}, async close() { this.isClosed = true } }
    },
    scheduler: s.sched, signal: s.backgroundSignal, onError: s.onError,
  })
  assert.ok(!e.listening)
  e.start()
  e.start()
  await s.runCurrent()
  assert.ok(e.listening)
  await e.stop()
  assert.ok(!e.listening)
  assert.equal(sessions.length, 0)                                // no speech, no connection
}))

test('the_chimes', () => {
  for (const kind of ['wake', 'sleep']) {
    const pcm = chime(kind)
    const sec = pcm.length / 24000
    assert.ok(sec > 0.25 && sec < 0.4, `${kind}: ${sec} s`)
    let peak = 0
    for (const x of pcm) peak = Math.max(peak, Math.abs(x))
    assert.ok(Math.abs(peak - 5193) <= 3, `${kind}: peak ${peak}`)    // -16 dBFS
  }
  const a = chime('wake')
  const b = chime('sleep')
  assert.ok(a.length !== b.length || a.some((x, i) => x !== b[i]))
})
