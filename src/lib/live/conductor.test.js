// The agent's tests/test_modes.py, via Kotlin ConductorTest.kt: the conductor (same fakes, same steps).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { LiveMeter } from './meter.js'
import { LiveStore } from './store.js'
import { PretendExecutor } from './voice.js'
import { Clock, heard, lines, makeConductor, pack, runTest, v, verdictMap } from './test/testRig.js'

const t = pack.timing
const make = (s, clock = new Clock(), verdicts = () => null) => makeConductor(s, clock, verdicts)
const map = (...pairs) => verdictMap(pairs)
const l = (text, at = 1000) => heard(text, at)
const last = xs => xs[xs.length - 1]

test('presence_is_free_and_instant', () => runTest(async (s) => {
  const m = make(s)
  await m.c.handle(l('Nandi, are you there?'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['presence'])
  assert.equal(m.judge.calls.length, 0)
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.equal(last(lines(m.c)).to, 'nandi')
  assert.equal(last(lines(m.c)).source, 'rule')
}))

test('fillers_and_one_word_lines_cost_nothing', () => runTest(async (s) => {
  const m = make(s)
  for (const x of ['hmm', 'acha', 'haan theek hai', 'kal']) await m.c.handle(l(x))
  assert.equal(m.judge.calls.length, 0)
  assert.equal(m.c.meter.count('skipped_free'), 4)
  assert.ok(lines(m.c).every(e => e.to === 'skip'))
}))

test('echo_of_own_voice_is_dropped', () => runTest(async (s) => {
  const m = make(s)
  m.voice.overlap = true
  m.voice.echoTexts = ['Okay sir, PC बंद कर रहा हूँ।']
  await m.c.handle(l('PC बंद कर रहा हूँ'))
  assert.equal(m.judge.calls.length, 0)
  assert.equal(last(lines(m.c)).to, 'echo')
  assert.equal(m.c.meter.count('echo_dropped'), 1)
}))

test('talk_to_a_person_is_ignored', () => runTest(async (s) => {
  const m = make(s, undefined, map(['Rahul kal das baje aa jana', v('person', 'none', 0.9)]))
  await m.c.handle(l('Rahul kal das baje aa jana'))
  await s.advanceUntilIdle()
  assert.ok(m.voice.said.length === 0 && m.voice.clips.length === 0)
  assert.equal(last(lines(m.c)).to, 'person')
  assert.equal(m.c.mode, LiveMode.IDLE)
}))

test('unnamed_command_needs_high_confidence_when_idle', () => runTest(async (s) => {
  const m = make(s, undefined, map(['lights off kar do', v('nandi', 'quick_command', 0.6, 'Okay sir.', 'lights off')]))
  await m.c.handle(l('lights off kar do'))
  await s.advanceUntilIdle()
  assert.equal(m.ex.ran.length, 0)                               // 0.6 < 0.75 while idle
  m.c.mode = LiveMode.TALKING
  m.c.talkUntil = m.c.clock() + 10
  await m.c.handle(l('lights off kar do'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.ex.ran, ['lights off'])                     // inside a conversation 0.6 is enough
}))

test('named_command_runs_after_ack_and_hold', () => runTest(async (s) => {
  const verdict = v('nandi', 'quick_command', 0.95, 'Okay sir, PC बंद कर रहा हूँ।', 'shut down the PC; lights off', 'mixed')
  const m = make(s, undefined, map(['Nandi, PC band karo aur lights off', verdict]))
  await m.c.handle(l('Nandi, PC band karo aur lights off'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Okay sir, PC बंद कर रहा हूँ।'])
  assert.deepEqual(m.ex.ran, ['shut down the PC; lights off'])
  assert.equal(last(m.voice.clips), 'done')
  assert.ok(m.judge.calls[0].mode.includes('you said the name'))
  assert.equal(last(lines(m.c)).command, 'shut down the PC; lights off')
}))

test('a_command_with_no_say_plays_an_ok_clip_then_runs', () => runTest(async (s) => {
  // spec L-019: the judge may give no words at all ("" when the effect speaks for itself); a quick line of the pack
  // is played instead of an invented "Okay."
  const m = make(s, undefined, map(['Nandi lights off', v('nandi', 'quick_command', 0.95, '', 'lights off')]))
  await m.c.handle(l('Nandi lights off'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, [])
  assert.deepEqual(m.voice.clips, ['ok', 'done'])
  assert.deepEqual(m.ex.ran, ['lights off'])
}))

test('ruko_while_command_runs_cancels_it', () => runTest(async (s) => {
  const m = make(s, undefined, map(['Nandi lights off', v('nandi', 'quick_command', 0.95, 'Okay sir.', 'lights off')]))
  m.ex.slow = true
  await m.c.handle(l('Nandi lights off'))
  await s.runCurrent()
  assert.ok(m.c.commandActive)
  m.c.onPartial('ruko')                                           // heard while you are still speaking
  await s.advanceUntilIdle()
  assert.ok(!m.c.commandActive)
  assert.ok(m.voice.clips.includes('cancelled'))
  await m.c.handle(l('ruko'))                                     // the final text of the same word
  assert.equal(last(lines(m.c)).what, 'cancel')
  assert.equal(m.voice.clips.filter(x => x === 'cancelled').length, 1)   // not cancelled twice
}))

test('talking_over_nandi_stops_on_real_words_without_a_dip', () => runTest(async (s) => {
  const m = make(s)
  m.voice.speaking = true
  m.c.onUserTalking(true)                                         // the gate's signal alone changes nothing
  assert.equal(m.voice.stopped, 0)
  m.c.onPartial('hmm')                                            // a filler: keep going
  assert.equal(m.voice.stopped, 0)
  m.c.onPartial('wait no turn on the fan')                        // real words: wait for the next partial
  assert.equal(m.voice.stopped, 0)
  m.c.onPartial('wait no turn on the fan please')                 // it confirms them: stop
  assert.equal(m.voice.stopped, 1)
}))

test('real_words_stop_nandi_even_without_the_gate_signal', () => runTest(async (s) => {
  const m = make(s)
  m.voice.speaking = true
  m.c.onPartial('turn on the fan')                                // no onUserTalking first
  m.c.onPartial('turn on the fan now')
  assert.equal(m.voice.stopped, 1)
}))

test('one_misheard_echo_partial_never_stops_nandi', () => runTest(async (s) => {
  // the real Pi, 2026-12-09 (echo cancelling off): its echo came back as these partials, and the
  // middle one, misheard, stopped Nandi mid-sentence when one partial was enough
  const m = make(s)
  m.voice.speaking = true
  m.voice.echoTexts = ['ठीक है sir, मैं चुप रहूँगा।']
  for (const p of ['ठीक है, sir', 'ठीक है sir, thank you.', 'ठीक है, sir.', 'ठीक है sir, मैं कर']) m.c.onPartial(p)
  assert.equal(m.voice.stopped, 0)
}))

test('an_identical_repeat_is_no_confirmation', () => runTest(async (s) => {
  const m = make(s)                                               // partials often arrive twice, ms apart
  m.voice.speaking = true
  m.c.onPartial('turn on the fan')
  m.c.onPartial('turn on the fan')
  assert.equal(m.voice.stopped, 0)
  m.c.onPartial('turn on the fan now')
  assert.equal(m.voice.stopped, 1)
}))

test('a_new_line_of_nandi_starts_the_count_again', () => runTest(async (s) => {
  const m = make(s)
  m.voice.speaking = true
  m.c.onPartial('turn on the fan')
  m.c.onVoiceChange(false)                                        // that line ended; the next one starts
  m.voice.speaking = true
  m.c.onPartial('turn on the fan now')
  assert.equal(m.voice.stopped, 0)
}))

test('echo_tripping_the_gate_never_touches_the_voice', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  m.voice.speaking = true
  m.voice.echoTexts = ['Sir, aaj ka weather saaf hai aur temperature pachees degree hai.']
  for (let i = 0; i < 5; i++) {                                   // the echo trips the gate again and again
    m.c.onUserTalking(true)
    clock.advance(0.4)
    m.c.onPartial('aaj ka weather saaf hai')
    m.c.onUserTalking(false)
    clock.advance(1.5)
    m.c.tick()
  }
  assert.equal(m.voice.stopped, 0)
  assert.ok(m.voice.speaking)
}))

test('echo_partials_never_stop_nandi', () => runTest(async (s) => {
  const m = make(s)
  m.voice.speaking = true
  m.voice.echoTexts = ['Sir, aaj ka weather saaf hai aur temperature pachees degree hai.']
  m.c.onUserTalking(true)
  m.c.onPartial('aaj ka weather saaf hai aur temperature')
  assert.equal(m.voice.stopped, 0)
}))

test('talking_window_closes', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  await m.c.handle(l('Nandi?'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.TALKING)
  clock.advance(t.talkWindowS + 1)
  m.c.tick()
  assert.equal(m.c.mode, LiveMode.IDLE)
}))

test('busy_mode_needs_the_name', () => runTest(async (s) => {
  const m = make(s, undefined, map(['Nandi lights off', v('nandi', 'quick_command', 0.9, 'Okay sir.', 'lights off')]))
  await m.c.handle(l("Nandi, I'm on a call"))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.BUSY)
  assert.deepEqual(m.voice.clips, ['busy_on'])
  await m.c.handle(l('haan main ghar pe hoon tum kahan ho'))
  assert.equal(m.judge.calls.length, 0)                           // nothing paid for during the call
  await m.c.handle(l('Nandi lights off'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.ex.ran, ['lights off'])
  await m.c.handle(l("Nandi, I'm back"))
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.clips), 'busy_off')
  assert.equal(m.c.mode, LiveMode.TALKING)
}))

test('call_like_line_makes_the_name_necessary', () => runTest(async (s) => {
  const m = make(s, undefined, map(['Hello haan bolo', v('phone', 'none', 0.9)],
    ['lights off kar do', v('nandi', 'quick_command', 0.9, 'Okay.', 'lights off')]))
  await m.c.handle(l('Hello haan bolo'))
  await m.c.handle(l('lights off kar do'))
  await s.advanceUntilIdle()
  assert.equal(m.ex.ran.length, 0)
}))

test('dictation_collects_without_paying_and_saves', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, map(['Nandi mujhe kal ka plan likhwana hai', v('nandi', 'long_plan', 0.95, 'हाँ sir')]))
  await m.c.handle(l('Nandi mujhe kal ka plan likhwana hai'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.DICTATION)
  assert.equal(last(m.hangs), t.hangDictationMs)
  assert.deepEqual(m.voice.clips, ['dictation_start'])
  for (const x of ['subah chhe baje gym', 'phir das baje project review', 'shaam ko Rahul ko call']) await m.c.handle(l(x))
  assert.equal(m.judge.calls.length, 1)                           // only the opening line was judged
  clock.advance(t.dictationPauseS + 0.1)
  m.c.lastBackchannel = -1e9
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.clips), 'go_on')
  await m.c.handle(l('last wala hata do'))
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.clips), 'removed')
  await m.c.handle(l('bas'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.equal(last(m.hangs), t.hangMs)
  assert.equal(last(m.judge.tidyCalls[0]), 'phir das baje project review')
  assert.ok(last(m.voice.said).endsWith('Save कर दूँ?'))
  await m.c.handle(l('haan'))
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.clips), 'saved')
  const notes = m.store.notes().filter(n => n.name.endsWith('.md'))
  assert.equal(notes.length, 1)
  assert.ok(notes[0].text.includes('project review'))
}))

test('dictation_times_out_and_still_saves', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, map(['Nandi note this', v('nandi', 'long_plan', 0.95)]))
  await m.c.handle(l('Nandi note this'))
  await m.c.handle(l('buy milk and eggs'))
  clock.advance(t.dictationTimeoutS + 1)
  m.c.tick()
  const runner = s.launch(sig => m.c.run(sig), { background: true })
  await s.runCurrent()                                            // (advanceUntilIdle skips background work)
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.notEqual(m.c.pendingSave, null)
  clock.advance(t.saveConfirmS + 1)
  m.c.tick()
  await s.runCurrent()
  runner.cancel()
  assert.equal(m.store.notes().filter(n => n.name.endsWith('.md')).length, 1)
}))

test('not_for_you_labels_the_last_action', () => runTest(async (s) => {
  const m = make(s, undefined, map(["what's the time", v('nandi', 'question', 0.8, "It's 10 PM, sir.")]))
  m.c.mode = LiveMode.TALKING
  m.c.talkUntil = m.c.clock() + 10
  await m.c.handle(l("what's the time"))
  await s.advanceUntilIdle()
  await m.c.handle(l("Nandi, that wasn't for you"))
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.clips), 'my_mistake')
  const labels = m.c.bus.history.filter(e => e.kind === 'label')
  assert.ok(labels.length > 0)
  assert.equal(last(labels).label, 'not_nandi')
  assert.equal(m.c.meter.accuracy().marked, 1)
  assert.equal(m.c.meter.accuracy().right, 0)                     // it was acted on, and you said it wasn't for it
}))

test('was_for_you_rejudges_the_ignored_line', () => runTest(async (s) => {
  const m = make(s, undefined, x => (x === 'lights off kar do' ? v('person', 'none', 0.7) : null))
  await m.c.handle(l('lights off kar do'))
  assert.equal(m.ex.ran.length, 0)
  m.judge.verdicts = () => v('nandi', 'quick_command', 0.9, 'Okay sir.', 'lights off')
  await m.c.handle(l('Nandi, I was talking to you'))
  await s.advanceUntilIdle()
  assert.equal(last(m.judge.calls).line, 'lights off kar do')
  assert.deepEqual(m.ex.ran, ['lights off'])
}))

test('name_but_clearly_about_someone_else', () => runTest(async (s) => {
  const m = make(s, undefined, map(['Maine Nandi ko bola tha', v('person', 'none', 0.85)]))
  await m.c.handle(l('Maine Nandi ko bola tha'))
  await s.advanceUntilIdle()
  assert.ok(m.voice.said.length === 0 && m.voice.clips.length === 0)
}))

test('judge_failure_with_name_says_sorry', () => runTest(async (s) => {
  const m = make(s)
  m.judge.fail = true
  m.judge.lastError = 'APIConnectionError'
  await m.c.handle(l('Nandi, weather kaisa hai'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['sorry'])
  assert.equal(last(lines(m.c)).to, 'error')
}))

// ── beyond the Python tests ─────────────────────────────────────────────
test('pretend_command_can_be_cancelled', () => runTest(async (s) => {
  const events = []
  const ex = new PretendExecutor(4.0, (st) => { events.push(st) }, { scheduler: s.sched })
  const job = s.launch(async (sig) => { assert.equal(await ex.run('lights off', sig), false) })
  await s.runCurrent()
  assert.ok(ex.running)
  assert.ok(ex.cancel())
  await s.advanceUntilIdle()
  await job.join()
  assert.deepEqual(events, ['started', 'cancelled'])
  events.length = 0
  const done = s.launch(async (sig) => { assert.equal(await ex.run('fan on', sig), true) })
  await s.advanceUntilIdle()
  await done.join()
  assert.deepEqual(events, ['started', 'done'])
  assert.equal(ex.running, false)
}))

test('lines_are_logged_and_marks_restore_accuracy', () => runTest(async (s) => {
  const m = make(s, undefined, map(['Rahul kal das baje aa jana', v('person', 'none', 0.9)]))
  await m.c.handle(l('Rahul kal das baje aa jana'))
  const id = last(lines(m.c)).id
  m.c.label(id, 'not_nandi')
  const [decided, marked] = new LiveStore({ storage: m.storage }).todayMarks()   // a new store over the same storage
  assert.equal(decided.get(id), 'person')
  assert.equal(marked.get(id), 'not_nandi')
  const fresh = new LiveMeter({ prices: pack.prices })
  fresh.restoreMarks(decided, marked)
  assert.equal(fresh.accuracy().pct, 100.0)
}))
