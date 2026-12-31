// Spec L-011, voice ID: with a voice gate (Live on the voice server), past the stop and sleep words
// only the owner's voice acts. Someone else who says the name hears one short line (at most once a
// minute); other talk is ignored silently; a short line counts as his when his voice was confirmed in
// the last 20 s; without a voiceprint (unknown) or when the check fails, Live behaves as before.
// (What a voice that is not surely his may do: conductorHearing.test.js, spec L-028.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { LiveEars } from './ears.js'
import { LiveGateOut } from './gate.js'
import { LiveMeter } from './meter.js'
import { HeardLine, liveData } from './types.js'
import { Clock, lines, makeConductor, pack, runTest, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]

/** A line with a second of audio, as the ears hand it over when they keep it. */
function said(text, at = 1000) {
  return new HeardLine(text, 'en', at - 1, at, 200, new Int16Array(16000))
}

/** The voice server's check, by hand: the verdict for each text (owner when not listed). */
function gate(verdicts = {}) {
  const g = {
    calls: [],
    fail: false,
    async check(line) {
      g.calls.push(line.text)
      if (g.fail) throw new Error('voice server unreachable')
      return verdicts[line.text] ?? { verdict: 'owner', score: 0.71 }
    },
  }
  return g
}

const LIGHTS = 'Nandi, turn off the lights'
const SHORT = 'turn off the lights'                               // said quickly: too little speech to tell
const command = v('nandi', 'quick_command', 0.95, 'Okay.', 'turn off the lights')

function make(s, verdicts, clock = new Clock()) {
  const m = makeConductor(s, clock, verdictMap([[LIGHTS, command], [SHORT, command]]))
  m.gate = gate(verdicts)
  m.c.voiceGate = m.gate
  m.clock = clock
  return m
}

test('the_owners_line_goes_on_as_before_and_the_verdict_is_on_the_line', () => runTest(async (s) => {
  const m = make(s, {})
  await m.c.handle(said(LIGHTS))
  await s.advanceUntilIdle()
  assert.deepEqual(m.gate.calls, [LIGHTS])
  assert.equal(m.judge.calls.length, 1)
  assert.equal(last(lines(m.c)).to, 'nandi')
  assert.equal(last(lines(m.c)).voice, 'owner 0.71')
}))

test('someone_else_saying_the_name_is_refused_at_most_once_a_minute', () => runTest(async (s) => {
  const m = make(s, { [LIGHTS]: { verdict: 'other', score: 0.12 } })
  await m.c.handle(said(LIGHTS))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['not_owner'])
  // spec L-015: the judge started while the voice was checked; not his voice, so that call was cancelled
  assert.equal(m.judge.calls.length, 1)
  assert.ok(m.judge.signals[0].aborted, 'the early call for someone else is cancelled, its answer never used')
  assert.equal(last(lines(m.c)).what, "refused: not the owner's voice")
  assert.equal(last(lines(m.c)).voice, 'other 0.12')
  m.clock.advance(30)
  await m.c.handle(said(LIGHTS, 1030))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['not_owner'], 'not again within a minute')
  assert.equal(last(lines(m.c)).what, "not the owner's voice (told lately)")
  m.clock.advance(31)
  await m.c.handle(said(LIGHTS, 1061))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['not_owner', 'not_owner'], 'a minute later, once more')
}))

test('someone_elses_talk_without_the_name_is_ignored_silently', () => runTest(async (s) => {
  const m = make(s, { 'turn off the lights': { verdict: 'other', score: 0.2 } })
  await m.c.handle(said('turn off the lights'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, [])
  assert.equal(m.judge.calls.length, 1)                           // spec L-015: started early, then cancelled
  assert.ok(m.judge.signals[0].aborted)
  assert.equal(last(lines(m.c)).to, 'skip')
  assert.equal(last(lines(m.c)).what, "not the owner's voice")
}))

test('anyone_may_stop_nandi_or_send_him_to_sleep', () => runTest(async (s) => {
  const m = make(s, { ruko: { verdict: 'other', score: 0.1 }, 'Nandi, so jao': { verdict: 'other', score: 0.1 } })
  m.voice.speaking = true
  await m.c.handle(said('ruko'))
  await s.advanceUntilIdle()
  assert.ok(m.voice.stopped > 0, 'Nandi stopped talking')
  assert.equal(last(lines(m.c)).what, 'cancel')
  const slept = []
  m.c.sleeper = async (reason) => { slept.push(reason); await m.c.fallAsleep() }
  await m.c.handle(said('Nandi, so jao', 1001))
  await s.advanceUntilIdle()
  assert.deepEqual(slept, ['rule'])
}))

test('a_short_line_counts_as_his_within_20_s_of_his_voice', () => runTest(async (s) => {
  const m = make(s, { [SHORT]: { verdict: 'short', score: 0.3 } })
  await m.c.handle(said(LIGHTS))                                  // his voice, confirmed
  await s.advanceUntilIdle()
  m.clock.advance(10)
  await m.c.handle(said(SHORT, 1010))
  await s.advanceUntilIdle()
  assert.equal(last(lines(m.c)).to, 'nandi', 'within 20 s: his')
  assert.equal(last(lines(m.c)).voice, 'short 0.3')
  assert.equal(m.judge.calls.length, 2)
  m.clock.advance(25)                                             // 35 s after his voice was last confirmed
  await m.c.handle(said(SHORT, 1035))
  await s.advanceUntilIdle()
  assert.equal(last(lines(m.c)).what, 'not sure enough to act: asked to say it again', 'spec L-028: no longer dropped in silence')
  assert.equal(m.judge.calls.length, 3)
  assert.deepEqual(m.ex.ran, ['turn off the lights', 'turn off the lights'], 'only the two of his voice ran')
  assert.deepEqual(m.voice.clips.filter(k => k === 'not_owner'), [], 'never refused aloud: too short to tell')
  m.c.mode = LiveMode.IDLE                                         // nobody talks with Nandi, and no name: as before
  m.clock.advance(60)
  await m.c.handle(said(SHORT, 1095))
  await s.advanceUntilIdle()
  assert.equal(last(lines(m.c)).to, 'skip')
  assert.equal(last(lines(m.c)).what, 'too short to know the voice')
  assert.equal(m.judge.calls.length, 4, 'spec L-015: the early call for it…')
  assert.ok(m.judge.signals[3].aborted, '…is cancelled: no verdict for a line nobody can vouch for')
}))

test('without_a_voiceprint_or_when_the_check_fails_live_acts_as_before', () => runTest(async (s) => {
  const m = make(s, { [LIGHTS]: { verdict: 'unknown', score: null } })
  await m.c.handle(said(LIGHTS))
  await s.advanceUntilIdle()
  assert.equal(m.judge.calls.length, 1)
  assert.equal(last(lines(m.c)).voice, 'unknown')
  m.gate.fail = true
  await m.c.handle(said(LIGHTS, 1001))
  await s.advanceUntilIdle()
  assert.equal(m.judge.calls.length, 2, 'a failed check counts as unknown')
  assert.equal(m.c.meter.count('voice_check_failed'), 1)
}))

test('no_gate_or_no_audio_means_no_check', () => runTest(async (s) => {
  const m = make(s, {})
  await m.c.handle(new HeardLine(LIGHTS, 'en', 999, 1000, 200))  // the ears kept no audio
  await s.advanceUntilIdle()
  assert.deepEqual(m.gate.calls, [])
  assert.equal(m.judge.calls.length, 1)
  m.c.voiceGate = null
  await m.c.handle(said(LIGHTS, 1001))
  await s.advanceUntilIdle()
  assert.equal(m.judge.calls.length, 2)
  assert.equal(last(lines(m.c)).voice, undefined)
}))

// ── the ears keep each line's audio only when asked ─────────────────────
class FakeSession {
  constructor(onMessage) {
    this.onMessage = onMessage
    this.isClosed = false
    this.connectMs = 120
  }

  async open() {}
  async send() {}
  async commit() {}
  async close() { this.isClosed = true }
}

/** Gate output: a start, a stretch or an end, its frames numbered (frame k is filled with k). */
function out({ start = false, end = false, frames = [] } = {}) {
  const o = new LiveGateOut()
  o.start = start
  o.end = end
  for (const k of frames) o.frames.push(new Int16Array(160).fill(k))
  return o
}

for (const keepAudio of [true, false]) {
  test(`the_ears_keep_a_lines_audio_only_when_asked_${keepAudio}`, () => runTest(async (s) => {
    const sessions = []
    const got = []
    const ears = new LiveEars({
      meter: new LiveMeter({ prices: pack.prices }), timing: { ...pack.timing, lingerS: 0.05, finalWaitS: 0.2 },
      signal: s.backgroundSignal, onError: s.onError, scheduler: s.sched, clock: s.clock,
      onPartial() {}, onLine: (x) => { got.push(x) }, onNotice() {}, keepAudio,
      sessionFactory: (multilang, onMessage) => { const f = new FakeSession(onMessage); sessions.push(f); return f },
    })
    ears.start()
    ears.feed(out({ start: true, frames: [1, 2] }))               // the pre-roll
    ears.feed(out({ frames: [3] }))
    ears.feed(out({ end: true }))
    await s.runCurrent()
    sessions[0].onMessage(liveData({ message_type: 'committed_transcript_with_timestamps', text: 'hello there', language_code: 'en' }))
    await s.runCurrent()
    assert.equal(got.length, 1)
    if (keepAudio) {
      assert.equal(got[0].audio.length, 480, 'the pre-roll and the stretch, in order')
      assert.deepEqual([got[0].audio[0], got[0].audio[160], got[0].audio[320]], [1, 2, 3])
    } else {
      assert.equal(got[0].audio, null)
    }
    await ears.stop()
  }))
}

test('pack_v8_is_what_the_conductor_uses', () => runTest(async (s) => {
  const m = make(s, {})
  assert.deepEqual(m.c.vid, pack.voiceId)
}))

// ── the score of a line with too little speech (spec L-030, pack v25) ───
const { shortHis, shortNot } = pack.voiceId
const NEARLY = 'Nandi, are you there?'

test('a_short_line_that_sounds_like_him_is_his_but_the_brain_still_hears_short', () => runTest(async (s) => {
  assert.deepEqual([shortHis, shortNot], [0.5, 0.12])
  const m = make(s, { [SHORT]: { verdict: 'short', score: 0.58 }, [NEARLY]: { verdict: 'short', score: 0.5 } })
  await m.c.handle(said(NEARLY))
  await s.advanceUntilIdle()
  assert.deepEqual([last(lines(m.c)).what, m.voice.clips], ['presence', ['presence']])
  m.clock.advance(60)                                            // no conversation is open, and he was not confirmed lately
  m.c.tick()
  const idle = v('nandi', 'quick_command', 0.95, 'Okay.', 'turn off the lights')
  m.judge.verdicts = () => idle
  await m.c.handle(said(SHORT, m.clock.t))
  await s.advanceUntilIdle()
  assert.deepEqual([last(lines(m.c)).to, last(lines(m.c)).voice], ['nandi', 'short 0.58'])
  assert.deepEqual(m.c.heardVoice, { verdict: 'short', score: 0.58, via: 'voice' }, 'a card is not allowed by such a line')
  assert.equal(m.c.ownerHeardAt, -1e9, 'and the lines after it inherit nothing from it')
}))

test('a_short_line_nothing_like_him_is_somebody_elses_also_just_after_he_spoke', () => runTest(async (s) => {
  const m = make(s, { [SHORT]: { verdict: 'short', score: 0.1 }, 'Nandi, lights': { verdict: 'short', score: 0.05 } })
  await m.c.handle(said(LIGHTS))                                  // he is confirmed …
  await s.advanceUntilIdle()
  await m.c.handle(said(SHORT, 1003))                             // … and a TV says something short
  await s.advanceUntilIdle()
  assert.deepEqual([last(lines(m.c)).to, last(lines(m.c)).what], ['skip', "not the owner's voice"])
  await m.c.handle(said('Nandi, lights', 1006))
  await s.advanceUntilIdle()
  assert.equal(m.voice.clips.includes('not_owner'), false, 'a few words are too little to refuse somebody aloud')
}))

test('between_the_two_it_is_as_before', () => runTest(async (s) => {
  const m = make(s, { [SHORT]: { verdict: 'short', score: 0.3 } })
  await m.c.handle(said(SHORT))
  await s.advanceUntilIdle()
  assert.equal(last(lines(m.c)).what, 'too short to know the voice')
  await m.c.handle(said(LIGHTS, 1010))
  await m.c.handle(said(SHORT, 1013))
  await s.advanceUntilIdle()
  assert.equal(last(lines(m.c)).to, 'nandi', 'just after he was confirmed it counts as his')
}))

test('other_people_talk_haiku_waits_until_the_voice_is_known', () => runTest(async (s) => {
  const tv = ['and now the weather for tomorrow', 'it will be sunny in the morning', 'with some rain in the evening', 'back to the studio now']
  const m = make(s, Object.fromEntries(tv.map(x => [x, { verdict: 'other', score: 0.05 }])))
  for (const [i, x] of tv.entries()) {
    await m.c.handle(said(x, 1000 + 10 * i))
    await s.advanceUntilIdle()
  }
  assert.equal(m.judge.calls.length, 2, 'the first two were begun in case it was him, the others not')
  await m.c.handle(said('and one more thing', 1050))              // his voice again (not his turn to Nandi): judged after the check …
  await s.advanceUntilIdle()
  assert.equal(m.judge.calls.length, 3)
  m.gate.calls.length = 0
  await m.c.handle(said('so what else', 1060))                    // … and from then on as early as always
  await s.advanceUntilIdle()
  assert.equal(m.c.others, 0)
  assert.equal(m.judge.calls.length, 4)
}))
