// Spec L-015, quicker turns (pack v12, brain mode): the judge starts while the line's voice is still being
// checked; a command waits when he is already saying more, and his next line is judged together with it;
// the voice's connection is opened just before Nandi is likely to speak.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePack } from './pack.js'
import { deferred } from './scheduler.js'
import { HeardLine } from './types.js'
import { WARM_EVERY_S, ElevenTts } from './web/tts.js'
import { Clock, brainMode, heard, lines, makeConductor, pack, packText, runTest, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const FIRST = 'Nandi, put the lab camera on the screen'
const SECOND = 'and check it'
const JOINED = `${FIRST} ${SECOND}`
const showCam = v('nandi', 'quick_command', 0.95, 'Lab camera ला रहा हूँ।', 'Show the lab camera on my screen', 'mixed')
const showAndCheck = v('nandi', 'quick_command', 0.95, 'Camera ला के check करता हूँ।', 'Show the lab camera on my screen and check it', 'mixed')
showCam.risk = 'low'
showAndCheck.risk = 'low'

/** A line with a second of audio (voice ID keeps it), heard from `start` to `end` on the Live clock. */
function said(text, start, end) {
  return new HeardLine(text, 'en', start, end, 200, new Int16Array(16000))
}

function warmVoice(m) {
  m.voice.warms = 0
  m.voice.warm = () => { m.voice.warms++ }
}

/** Brain mode, with the joined line's verdict; the clock starts at 1000 (heard() lines end there). */
function rig(s, extra = []) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap([[FIRST, showCam], [JOINED, showAndCheck], ...extra]))
  const b = brainMode(s, m, clock)
  warmVoice(m)
  return { m, b, clock }
}

/** FIRST is judged while he has already started SECOND (0.8 s after FIRST ended). */
async function parkFirst(s, m, clock) {
  clock.advance(0.8)
  m.c.onUserTalking(true)
  await m.c.handle(heard(FIRST, 1000))
  await s.advanceUntilIdle()
}

// ── A1: the judge starts while the voice is checked ─────────────────────
test('the_judge_starts_while_the_voice_is_still_being_checked', () => runTest(async (s) => {
  const { m, b } = rig(s)
  const check = deferred()
  m.c.voiceGate = { check: () => check.promise }
  const handled = m.c.handle(said(FIRST, 999, 1000))
  await s.runCurrent()
  assert.equal(m.judge.calls.length, 1, 'Haiku already has the line')
  assert.equal(b.tl.tasks.length, 0, 'nothing acts before the voice is known')
  assert.ok(m.voice.warms >= 1, 'the voice connection is opened as the judge starts')
  check.complete({ verdict: 'owner', score: 0.7 })
  await handled
  await s.advanceUntilIdle()
  assert.equal(m.judge.calls.length, 1, 'its answer is used: no second call')
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(m.c.thinking, 0)
  const rec = last(lines(m.c))
  assert.equal(rec.to, 'nandi')
  assert.ok(typeof rec.vid_ms === 'number' && typeof rec.vid_wait_ms === 'number', 'the record says how long the check took')
}))

test('a_line_a_rule_settles_starts_no_early_call', () => runTest(async (s) => {
  const { m } = rig(s)
  m.c.voiceGate = { check: async () => ({ verdict: 'owner', score: 0.7 }) }
  for (const words of ['Nandi?', 'hmm', 'ok']) {
    await m.c.handle(said(words, 999, 1000))
    await s.advanceUntilIdle()
  }
  assert.equal(m.judge.calls.length, 0)
  assert.equal(m.c.thinking, 0)
}))

test('the_early_call_is_cancelled_when_the_words_judged_change', () => runTest(async (s) => {
  const { m, b } = rig(s)
  m.c.voiceGate = { check: async () => ({ verdict: 'owner', score: 0.7 }) }
  m.c.lastIgnored = { id: 'x', text: FIRST }                     // "that was for you" judges the earlier line instead
  m.c.rules.isWasForYou = () => true
  await m.c.handle(said('Nandi, wo tumhare liye tha', 999, 1000))
  await s.advanceUntilIdle()
  assert.equal(m.judge.calls.length, 1, 'no early call: a rule changes the words')
  assert.equal(b.tl.tasks.length, 1)
}))

// ── B1: a sentence split by a pause is one command ──────────────────────
test('a_command_waits_while_he_is_already_saying_more_and_the_two_are_one_task', () => runTest(async (s) => {
  const { m, b, clock } = rig(s)
  await parkFirst(s, m, clock)
  assert.equal(b.tl.tasks.length, 0, 'it waits for his next line')
  assert.deepEqual(m.voice.said, [], 'no okay yet')
  assert.ok(m.c.commandActive)
  clock.advance(0.7)
  m.c.onUserTalking(false)
  await m.c.handle(heard(SECOND, 1001.5))                        // started 1000.5: half a second after FIRST ended
  await s.advanceUntilIdle()
  assert.deepEqual(m.judge.calls.map(c => c.line), [FIRST, JOINED], 'the second line is judged together with the first')
  assert.equal(b.tl.tasks.length, 1, 'one task')
  assert.equal(b.tl.tasks[0].text, 'Show the lab camera on my screen and check it')
  assert.equal(b.tl.tasks[0].words, JOINED)
  assert.deepEqual(m.voice.said, ['Camera ला के check करता हूँ।'], 'one okay')
  const [a, c] = lines(m.c).slice(-2)
  assert.deepEqual([a.text, a.to, a.what], [FIRST, 'merged', 'joined with the next line'])
  assert.deepEqual([c.text, c.to, c.merged], [JOINED, 'nandi', a.id])
  assert.equal(m.c.parked, null)
}))

test('a_next_line_already_queued_also_makes_it_wait', () => runTest(async (s) => {
  const { m, b } = rig(s)
  m.c.onLine(heard(SECOND, 1001.5))                              // heard while the first was being judged
  await m.c.handle(heard(FIRST, 1000))
  assert.equal(b.tl.tasks.length, 0)
  m.c.queue.clear()
  await m.c.handle(heard(SECOND, 1001.5))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(b.tl.tasks[0].words, JOINED)
}))

test('when_nothing_follows_it_goes_as_it_is_after_the_wait', () => runTest(async (s) => {
  const { m, b, clock } = rig(s)
  await parkFirst(s, m, clock)
  clock.advance(0.5)
  m.c.onUserTalking(false)                                       // it was a cough, or someone else
  clock.advance(1.0)
  m.c.tick()
  assert.equal(b.tl.tasks.length, 0, `still within merge_wait_s (${pack.timing.mergeWaitS} s)`)
  clock.advance(0.6)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(b.tl.tasks[0].words, FIRST)
  assert.deepEqual(m.voice.said, ['Lab camera ला रहा हूँ।'], 'its own okay, now that he is quiet')
  const rec = last(lines(m.c))
  assert.deepEqual([rec.text, rec.to], [FIRST, 'nandi'])
  assert.equal(rec.waited_ms, 2100)                              // parked at 1000.8, let go at 1002.9
}))

test('it_never_waits_longer_than_merge_plus_wait_even_with_noise', () => runTest(async (s) => {
  const { m, b, clock } = rig(s)
  await parkFirst(s, m, clock)                                   // the TV keeps the gate "talking"
  clock.advance(pack.timing.mergeS + pack.timing.mergeWaitS)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
}))

test('ruko_right_after_drops_the_waiting_command', () => runTest(async (s) => {
  const { m, b, clock } = rig(s)
  await parkFirst(s, m, clock)
  m.c.onUserTalking(false)
  await m.c.handle(heard('ruko', 1001.5))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 0, 'it never left')
  assert.equal(last(m.voice.clips), 'cancelled')
  const recs = lines(m.c).slice(-2)
  assert.deepEqual(recs.map(r => r.what), ['cancelled before it was sent', 'cancel'])
  assert.equal(m.c.parked, null)
}))

test('a_line_long_after_does_not_join_and_the_command_goes_first', () => runTest(async (s) => {
  const { m, b, clock } = rig(s, [['Nandi, what time is it', v('nandi', 'question', 0.95, 'साढ़े चार।', '', 'mixed')]])
  await parkFirst(s, m, clock)
  clock.advance(3)
  await m.c.handle(heard('Nandi, what time is it', 1004))      // started 1003: 3 s after FIRST ended
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(b.tl.tasks[0].words, FIRST)
  assert.deepEqual(m.judge.calls.map(c => c.line), [FIRST, 'Nandi, what time is it'])
}))

test('a_joined_line_that_is_no_command_lets_the_first_go_as_it_is', () => runTest(async (s) => {
  const { m, b, clock } = rig(s, [[`${FIRST} Riya, chai lao`, v('person', 'none', 0.8)]])
  await parkFirst(s, m, clock)
  m.c.onUserTalking(false)
  await m.c.handle(heard('Riya, chai lao', 1001.5))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1, 'his command still goes')
  assert.equal(b.tl.tasks[0].words, FIRST)
  const rec = last(lines(m.c))
  assert.deepEqual([rec.text, rec.to], ['Riya, chai lao', 'person'])
}))

test('going_to_sleep_lets_it_go_without_an_okay', () => runTest(async (s) => {
  const { m, b, clock } = rig(s)
  m.c.sleeper = async () => {}
  await parkFirst(s, m, clock)
  await m.c.fallAsleep()
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1, 'sleep is not "ruko": the command he gave still goes')
  assert.deepEqual(m.voice.said, [])
  assert.equal(last(lines(m.c)).ack, 'skipped: asleep')
}))

test('an_older_pack_never_waits', () => runTest(async (s) => {
  const older = parsePack(packText.replace('"merge_s": 2.0,', '"merge_s": 0.0,'))
  const { m, b, clock } = rig(s)
  m.c.t = older.timing
  await parkFirst(s, m, clock)
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(m.c.parked, null)
}))

// ── A3: the voice's connection is opened ahead ──────────────────────────
test('a_report_opens_the_voice_connection_before_it_is_written', () => runTest(async (s) => {
  const { m, b } = rig(s)
  const t = b.tl.add('Turn off the lights', 'lights off', 'en', { holdS: 0 })
  t.status = 'done'
  t.answer = 'Done.'
  b.rep.add(t)
  b.rep.tick(false, -1e9, false)
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Done.'], 'a short brain line is said as it is')
  assert.ok(m.voice.warms >= 1)
}))

test('warm_sends_one_small_request_at_most_every_few_seconds_and_only_when_asked', async () => {
  const sent = []
  let now = 100
  const fetch = async (url, init) => { sent.push([url, init.method, init.headers]); return { arrayBuffer: async () => new ArrayBuffer(0) } }
  const t = new ElevenTts({ key: 'xi-key', voiceId: 'V', pack, fetch, now: () => now, warm: true })
  t.warm()
  t.warm()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0], ['https://api.elevenlabs.io/v1/models', 'GET', undefined], 'no key goes with it')
  now += WARM_EVERY_S
  t.warm()
  assert.equal(sent.length, 2)
  const off = new ElevenTts({ key: 'xi-key', voiceId: 'V', pack, fetch, now: () => now })
  off.warm()
  assert.equal(sent.length, 2, 'off unless the build asks (a browser would log the refused request)')
  const broken = new ElevenTts({ key: 'k', voiceId: 'V', pack, now: () => now, warm: true,
    fetch: () => { throw new Error('offline') } })
  broken.warm()
  const rejecting = new ElevenTts({ key: 'k', voiceId: 'V', pack, now: () => now, warm: true,
    fetch: async () => { throw new Error('offline') } })
  rejecting.warm()
  await new Promise(r => setImmediate(r))
})
