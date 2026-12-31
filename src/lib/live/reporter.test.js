// The agent's tests/test_report.py, via Kotlin ReporterTest.kt: results are told in ONE report at your
// pause, never over you, never hidden.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveBus } from './bus.js'
import { Reporter } from './reporter.js'
import { deferred } from './scheduler.js'
import { LiveStore } from './store.js'
import { LiveTask, TaskList } from './tasks.js'
import { factsText, liveData } from './types.js'
import { Clock, MemoryStorage, pack, runTest } from './test/testRig.js'

const bt = pack.brain.timing

class Voice {
  constructor() {
    this.said = []
    this.speaking = false
    /** What say() returns, in turn (true = told to the end). */
    this.results = []
    /** Called while "speaking" (e.g. you say "ruko"). */
    this.during = null
    /** Set to make say() wait (speaking) until it completes. */
    this.slow = null
    /** How long he heard a line that was cut (spec L-023; null = not known). */
    this.heardS = null
  }

  overlaps() { return false }
  textsBetween() { return [] }
  lastText() { return this.said.length ? this.said[this.said.length - 1] : '' }
  stop() { this.speaking = false }

  async say(text, signal, { hold, onStart, info = {} } = {}) {
    if (hold && hold()) return null
    this.said.push(text)
    if (onStart) onStart()
    if (this.heardS != null) info.heardS = this.heardS
    if (this.during) this.during()
    const g = this.slow
    if (g) {
      this.speaking = true
      await g.promise
      this.speaking = false
    }
    return this.results.length ? this.results.shift() : true
  }

  async clip() { return true }
}

class Judge {
  constructor(line = 'Sir, two things are done.') {
    this.line = line
    this.facts = []
    this.lastError = ''
  }

  async judge() { return null }
  async long() { return null }

  async report(facts) {
    this.facts.push(facts)
    return this.line
  }
}

function r(s, line = 'Sir, two things are done.') {
  const clock = new Clock()
  const voice = new Voice()
  const judge = new Judge(line)
  const tl = new TaskList({ bus: new LiveBus(), store: new LiveStore({ storage: new MemoryStorage() }), timing: bt,
    defaultHoldS: pack.timing.holdS, clock: () => clock.t, scheduler: s.sched })
  const rep = new Reporter({ voice: () => voice, judge: () => judge, tasks: tl, timing: bt, needsYouText: pack.brain.needsYou,
    clock: () => clock.t, signal: s.signal, onError: s.onError, verbatimMaxWords: pack.brain.reportVerbatimMaxWords,
    plainMaxWords: pack.brain.reportPlainMaxWords, againMaxWords: pack.brain.reportAgainMaxWords, manyLines: pack.brain.reportMany,
    quietNow: () => R.quiet })
  rep.enabled = true
  const R = {
    /** What the conductor answers just before a report's first sound. */
    quiet: true,
    clock, voice, judge, tl, rep,
    /** You stopped talking now. */
    lastEnd: clock.t,
    task({ text = 'turn off the lights', status = 'done', answer = 'Lights are off, sir.', lang = 'en', error = '', kind = '' } = {}) {
      const t = tl.add(text, text, lang, { kind })
      t.status = status
      t.answer = answer
      t.error = error
      return t
    },
    due({ talking = false, hold = false } = {}) {
      return rep.due(clock.t, talking, R.lastEnd, hold)
    },
    async tick({ talking = false, hold = false } = {}) {
      rep.tick(talking, R.lastEnd, hold)
      await rep.join()
    },
  }
  return R
}

test('on a call nothing is due, and what waited is told after it, except what simply worked (spec L-034)', () => runTest(async (s) => {
  const R = r(s)
  const fan = R.task({ answer: 'The fan is on.' })
  const flight = R.task({ answer: 'It leaves at six in the evening.', kind: 'question' })
  const failed = R.task({ status: 'failed', answer: 'The door did not answer.' })
  for (const t of [fan, flight, failed]) R.rep.add(t)
  R.rep.needsYou('Send to Rahul', 'en')
  R.voice.still = true
  R.clock.advance(60)
  assert.equal(R.due(), false)
  R.rep.setAside()                                               // he woke her in the call
  R.voice.still = false
  R.clock.advance(5)
  assert.equal(R.due(), false, 'nothing old')
  R.rep.afterCall()
  assert.deepEqual([fan.told, flight.told, failed.told], [true, false, false])
  R.clock.advance(5)
  await R.tick()
  assert.deepEqual([R.judge.facts.length, R.judge.facts[0].finished.length], [1, 2], 'one report about both')
  assert.deepEqual([flight.told, failed.told], [true, true])

  const late = R.task({ answer: 'It is ten past four now, sir.', kind: 'question' })
  R.rep.add(late)
  R.rep.setAside()
  R.rep.clear()                                                  // Live off in the call
  R.rep.afterCall()
  assert.deepEqual([late.told, R.rep.box.length], [true, 0])
}))

test('"status?" while his phone rings: not told now, and not lost', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task()
  R.rep.add(t)
  R.voice.say = async () => null                                  // LiveVoice in a call
  await R.rep.statusNow('en', s.signal)
  assert.deepEqual([t.told, R.rep.box.length], [false, 1])
}))

test('one_result_is_told_in_the_brains_own_words_at_your_pause', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task()
  R.rep.add(t)
  assert.equal(R.due({ talking: true }), false)                  // never while you talk
  R.clock.advance(0.5)
  assert.equal(R.due(), false)                                    // a 0.5 s breath is not a pause
  R.clock.advance(bt.reportQuietS)
  assert.equal(R.due(), true)
  await R.tick()
  assert.deepEqual(R.voice.said, ['Lights are off, sir.'])
  assert.equal(R.judge.facts.length, 0)                           // no Haiku call for one clean result
  assert.ok(t.told && R.rep.box.length === 0)
}))

test('results_that_finish_together_are_told_together', () => runTest(async (s) => {
  const R = r(s)
  const a = R.task({ text: 'turn off the lights' })
  const b = R.task({ text: 'turn off the fan', answer: 'Fan is off.', status: 'running' })
  R.clock.advance(5.0)
  R.rep.add(a)
  R.clock.advance(0.6)                                            // a is only 0.6 s old and the fan still runs
  assert.equal(R.due(), false)
  b.status = 'done'
  R.rep.add(b)                                                    // nothing else open: no other result can come
  assert.equal(R.due(), true)
  await R.tick()
  assert.deepEqual(R.voice.said, ['Lights are off, sir. Fan is off.'])   // one report, not two; spec L-023: no Haiku call
  assert.equal(R.judge.facts.length, 0)
  assert.ok(a.told && b.told)
}))

// ── spec L-019 (pack v16): the brain's own line is said as it is up to 12 words ──
test('a_brain_line_longer_than_12_words_goes_through_the_report_call', () => runTest(async (s) => {
  assert.equal(pack.brain.reportVerbatimMaxWords, 12)
  const twelve = 'The lights are off and the fan is on in the study.'
  const thirteen = `${twelve} Done.`
  const R = r(s)
  const a = R.task({ answer: thirteen })
  R.rep.add(a)
  R.clock.advance(5)
  await R.tick()
  assert.deepEqual(R.voice.said, ['Sir, two things are done.'], 'too long for its own words: the report call says it briefly')
  assert.equal(R.judge.facts.length, 1)
  assert.equal(R.judge.facts[0].finished[0].brain_said, thirteen)
  const b = R.task({ text: 'turn on the fan', answer: twelve })
  R.rep.add(b)
  R.clock.advance(5)
  await R.tick()
  assert.equal(R.voice.said[R.voice.said.length - 1], twelve, '12 words: said as the brain said it')
  assert.equal(R.judge.facts.length, 1, 'no second report call')
  assert.ok(a.told && b.told)
}))

// ── spec L-004: one result with nothing else open is told without the batch wait ──
test('one_result_with_nothing_else_open_needs_no_batch_wait', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task()
  R.clock.advance(5.0)                                            // you stopped talking long ago
  R.rep.add(t)
  assert.equal(R.due(), true)                                     // at once, not report_batch_s later
  const waiting = R.task({ text: 'turn on the fan', status: 'waiting' })
  const u = R.task({ text: 'turn off the TV' })
  R.rep.box.length = 0
  R.rep.add(u)
  assert.equal(R.due(), false, 'another task is still open: its result may come with this one')
  assert.equal(waiting.status, 'waiting')
}))

// ── spec L-001: Live off drops what was not told, and a report cut off by Off is not told again ──
test('live_off_clears_what_was_not_told', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task()
  R.rep.add(t)
  R.rep.needsYou('Send the file?', 'en')
  R.rep.clear()
  assert.deepEqual([R.rep.box.length, R.rep.notes.length], [0, 0])
  assert.equal(t.told, true, 'counts as told: it stays on the screen and in the records')
  R.clock.advance(5.0)
  assert.equal(R.due(), false, 'nothing left to tell')
}))

test('a_report_cut_off_by_live_off_is_not_told_again', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task()
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.during = () => { R.rep.enabled = false }               // Off while it speaks: the speaker stops
  R.voice.results.push(false)
  await R.tick()
  assert.equal(t.told, true)
  assert.deepEqual(R.rep.box, [], 'not put back to be told after Live is on again')
}))

test('after_a_long_wait_a_short_gap_is_enough', () => runTest(async (s) => {
  const R = r(s)
  R.rep.add(R.task())
  R.clock.advance(5.0)
  R.lastEnd = R.clock.t - (bt.reportShortGapS + 0.1)              // a TV keeps talking: only short gaps
  assert.equal(R.due(), false)
  R.clock.advance(bt.reportPatienceS)
  R.lastEnd = R.clock.t - (bt.reportShortGapS + 0.1)
  assert.equal(R.due(), true)
}))

test('nothing_starts_while_nandi_speaks_judges_or_is_off', () => runTest(async (s) => {
  const R = r(s)
  R.rep.add(R.task())
  R.clock.advance(5.0)
  assert.equal(R.due(), true)
  R.voice.speaking = true
  assert.equal(R.due(), false)
  R.voice.speaking = false
  assert.equal(R.due({ hold: true }), false)                      // judging a line, dictation, busy mode
  R.rep.enabled = false                                           // Live is off: waits for the next pause
  assert.equal(R.due(), false)
}))

test('a_failure_is_never_hidden', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task({ text: 'take a photo with the kitchen camera', status: 'error', answer: '', error: 'Camera offline' })
  R.judge.line = 'Sir, the kitchen camera is offline, so I could not take the photo.'
  R.rep.add(t)
  R.clock.advance(5.0)
  await R.tick()
  assert.deepEqual(R.judge.facts[0].finished, [liveData({ asked: 'take a photo with the kitchen camera', result: 'error',
    brain_said: '', error: 'Camera offline' })])
  assert.deepEqual(R.voice.said, ['Sir, the kitchen camera is offline, so I could not take the photo.'])
  // what the report call sends is the agent's json.dumps(facts, ensure_ascii=False, indent=1), to the byte
  // (this text was printed by python3 for the same facts)
  assert.equal(factsText(R.judge.facts[0]),
    '{\n "lang": "en",\n "asked_for_status": false,\n "finished": [\n  {\n   "asked": "take a photo with the kitchen camera",\n' +
    '   "result": "error",\n   "brain_said": "",\n   "error": "Camera offline"\n  }\n ],\n "running": [],\n "waiting": []\n}')
}))

test('without_haiku_a_plain_line_still_tells_the_failure', () => runTest(async (s) => {
  const R = r(s, null)
  R.rep.add(R.task({ text: 'lights off' }))
  R.rep.add(R.task({ text: 'camera photo', status: 'error', answer: '', error: 'Camera offline' }))
  R.clock.advance(5.0)
  await R.tick()
  assert.deepEqual(R.voice.said, ['1 done, 1 did not work, see the screen.'])
}))

test('fallback_in_hindi_and_when_asked', () => {
  const done = new LiveTask('1', 'a', 'a', 'hi')
  done.status = 'done'
  const bad = new LiveTask('2', 'b', 'b', 'hi')
  bad.status = 'error'
  assert.equal(Reporter.fallback([done, bad], 'hi', false, 1), '1 काम हो गए, 1 में problem आया, screen देखो, 1 अभी बाकी हैं।')
  assert.equal(Reporter.fallback([], 'hi', true, 0), 'अभी कोई काम नहीं चल रहा।')
  assert.equal(Reporter.fallback([], 'en', true, 0), 'Nothing is running.')
})

test('a_talked_over_report_is_told_once_more_then_left_on_the_screen', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task({ text: 'are the lights off', kind: 'question' })
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.results.push(false)                                     // you talked over it
  await R.tick()
  assert.deepEqual(R.rep.box, [t])
  assert.ok(t.retold && !t.told)
  R.clock.advance(5.0)
  R.voice.results.push(false)                                     // and again
  await R.tick()
  assert.ok(R.rep.box.length === 0 && t.told)                     // twice is enough: on the screen
  assert.deepEqual(R.voice.said, ['Lights are off, sir.', 'Lights are off, sir.'])
}))

test('ruko_drops_the_report', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task()
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.results.push(false)
  R.voice.during = () => R.rep.hush()                             // "ruko" while it speaks
  await R.tick()
  assert.ok(R.rep.box.length === 0 && t.told)
}))

test('status_is_told_at_once_with_what_runs_and_waits', () => runTest(async (s) => {
  const R = r(s)
  const done = R.task({ text: 'turn off the lights' })
  R.rep.add(done)
  const running = R.tl.add('make a report on solar panels', 'solar report', 'en')
  running.status = 'running'
  R.tl.add('what time is it', 'time?', 'en')
  R.judge.line = 'Sir, the lights are off; the solar report is still running and one more is waiting.'
  await R.rep.statusNow('en')                                     // right away, no pause needed
  const f = R.judge.facts[0]
  assert.equal(f.asked_for_status, true)
  assert.deepEqual(f.running, ['make a report on solar panels'])
  assert.deepEqual(f.waiting, ['what time is it'])
  assert.deepEqual(R.voice.said, [R.judge.line])
  assert.ok(done.told && R.rep.box.length === 0)
}))

test('an_allow_card_is_said_once', () => runTest(async (s) => {
  const R = r(s)
  R.rep.needsYou('Allow Nandi to control the PC?', 'en')
  R.clock.advance(bt.reportQuietS + 0.1)
  assert.equal(R.due(), true)                                     // no batching wait for a card
  await R.tick()
  assert.deepEqual(R.voice.said, ['I need your OK on the screen: Allow Nandi to control the PC?'])
  assert.equal(R.due(), false)
}))

test('reports_never_overlap', () => runTest(async (s) => {
  const R = r(s)
  const gate = deferred()
  R.voice.slow = gate
  R.rep.add(R.task())
  R.clock.advance(5.0)
  R.rep.tick(false, R.lastEnd, false)
  await s.runCurrent()
  R.rep.add(R.task({ text: 'turn off the fan', answer: 'Fan is off.' }))
  R.clock.advance(5.0)
  R.rep.tick(false, R.lastEnd, false)                             // still speaking: waits
  await s.runCurrent()
  assert.deepEqual(R.voice.said, ['Lights are off, sir.'])
  gate.complete()
  await R.rep.join()
  R.voice.slow = null
  await R.tick()
  assert.deepEqual(R.voice.said, ['Lights are off, sir.', 'Fan is off.'])
}))

// ── beyond the Kotlin tests ─────────────────────────────────────────────
test('facts_text_matches_python_for_hindi_too', () => {
  // python3: json.dumps({"lang": "hi", "asked_for_status": True, "finished": [], "running": ["सोलर रिपोर्ट बनाओ"],
  //                      "waiting": ["what time is it"]}, ensure_ascii=False, indent=1)
  const facts = liveData({ lang: 'hi', asked_for_status: true, finished: [], running: ['सोलर रिपोर्ट बनाओ'], waiting: ['what time is it'] })
  assert.equal(factsText(facts),
    '{\n "lang": "hi",\n "asked_for_status": true,\n "finished": [],\n "running": [\n  "सोलर रिपोर्ट बनाओ"\n ],\n' +
    ' "waiting": [\n  "what time is it"\n ]\n}')
})

test('the_report_knows_his_name_when_it_is_set', () => runTest(async (s) => {
  const R = r(s)
  R.rep.ownerName = () => 'Ravi'
  R.rep.add(R.task({ text: 'lights off' }))
  R.rep.add(R.task({ text: 'camera photo', status: 'error', answer: '', error: 'Camera offline' }))
  R.clock.advance(5.0)
  await R.tick()
  assert.equal(R.judge.facts[0].his_name, 'Ravi')
  const R2 = r(s)
  R2.rep.add(R2.task({ text: 'lights off' }))
  R2.rep.add(R2.task({ text: 'camera photo', status: 'error', answer: '', error: 'Camera offline' }))
  R2.clock.advance(5.0)
  await R2.tick()
  assert.ok(!('his_name' in R2.judge.facts[0]), 'not set: not sent')
}))

// ── pack v9 (2026-12-17): short reports, told together, nothing about what is still open ──
test('a_long_brain_answer_is_said_briefly_through_the_report_call', () => runTest(async (s) => {
  const R = r(s, 'Done, the lights are off.')
  const long = 'I have turned off all three lights in the bedroom, including the lamp near the window, ' +
    'and the room should be completely dark now.'
  const t = R.task({ answer: long })
  R.rep.add(t)
  R.clock.advance(5.0)
  await R.tick()
  assert.deepEqual(R.voice.said, ['Done, the lights are off.'])
  assert.equal(R.judge.facts.length, 1, 'one Haiku call shortens it')
  assert.equal(R.judge.facts[0].finished[0].brain_said, long, 'with the full answer, so a real value is kept')
  assert.ok(t.told)
}))

test('a_short_brain_answer_is_still_said_as_it_is', () => runTest(async (s) => {
  const R = r(s)
  R.rep.add(R.task({ answer: 'It is 4:30 in the afternoon.' }))
  R.clock.advance(5.0)
  await R.tick()
  assert.deepEqual(R.voice.said, ['It is 4:30 in the afternoon.'])
  assert.equal(R.judge.facts.length, 0, 'no Haiku call')
}))

test('a_result_waits_while_his_next_task_runs_then_both_are_told_together', () => runTest(async (s) => {
  const R = r(s)
  const a = R.task({ text: 'turn off the lights' })
  const b = R.task({ text: 'play some music', answer: 'Music is playing.', status: 'running' })
  R.clock.advance(5.0)                                            // he stopped talking long ago
  R.rep.add(a)
  R.clock.advance(bt.reportBatchS + 0.1)
  assert.equal(R.due(), false, 'the music task is still running: hold the lights result')
  R.clock.advance(5.0)
  assert.equal(R.due(), false, 'still within report_hold_open_s')
  b.status = 'done'
  R.rep.add(b)
  assert.equal(R.due(), true, 'nothing open any more: tell both')
  await R.tick()
  assert.deepEqual(R.voice.said, ['Lights are off, sir. Music is playing.'])
}))

test('the_hold_ends_after_report_hold_open_s', () => runTest(async (s) => {
  const R = r(s)
  R.task({ text: 'write a long report on solar panels', status: 'running' })
  R.clock.advance(5.0)
  R.rep.add(R.task())
  R.clock.advance(bt.reportHoldOpenS - 0.5)
  assert.equal(R.due(), false)
  R.clock.advance(1.0)
  assert.equal(R.due(), true, 'he never waits more than report_hold_open_s for a result')
  await R.tick()
  assert.deepEqual(R.voice.said, ['Lights are off, sir.'])
}))

test('a_failure_does_not_wait_for_other_tasks', () => runTest(async (s) => {
  const R = r(s)
  R.task({ text: 'write a long report on solar panels', status: 'running' })
  R.clock.advance(5.0)
  R.rep.add(R.task({ text: 'camera photo', status: 'error', answer: '', error: 'Camera offline' }))
  R.clock.advance(bt.reportBatchS + 0.1)
  assert.equal(R.due(), true)
}))

test('after_he_talks_the_report_waits_report_quiet_s', () => runTest(async (s) => {
  const R = r(s)
  R.rep.add(R.task())
  R.clock.advance(bt.reportQuietS - 0.2)
  assert.equal(R.due(), false, 'he may be about to say more')
  R.clock.advance(0.3)
  assert.equal(R.due(), true)
}))

// ── spec L-023 (pack v20): one command after another ────────────────────
test('the_pause_is_checked_again_just_before_the_first_sound', () => runTest(async (s) => {
  const R = r(s, 'It is 26 degrees, with rain later in the evening.')
  const t = R.task({ text: 'how is the weather', kind: 'question', answer: 'It is 26 degrees now and there will be some rain later in the evening today.' })
  R.rep.add(t)
  R.clock.advance(5.0)
  R.quiet = false                                                 // he began to talk while the line was written
  await R.tick()
  assert.deepEqual([R.voice.said, R.rep.box, t.told, t.retold], [[], [t], false, false], 'not said, not lost, not a cut')
  assert.equal(R.judge.facts.length, 1)
  R.quiet = true
  R.clock.advance(5.0)
  await R.tick()
  assert.deepEqual(R.voice.said, ['It is 26 degrees, with rain later in the evening.'])
  assert.equal(R.judge.facts.length, 1, 'the same words, not written twice')
  assert.ok(t.told)
}))

test('a_new_result_after_a_held_report_is_told_with_it', () => runTest(async (s) => {
  const R = r(s)
  R.rep.add(R.task({ answer: 'Done.' }))
  R.clock.advance(5.0)
  R.quiet = false
  await R.tick()
  R.rep.add(R.task({ text: 'fan off', answer: 'हो गया।' }))
  R.quiet = true
  R.clock.advance(5.0)
  await R.tick()
  assert.deepEqual(R.voice.said, ['Both done.'])
}))

test('a_room_that_never_goes_quiet_still_gets_its_report', () => runTest(async (s) => {
  const R = r(s)
  R.rep.add(R.task())
  R.quiet = false
  R.clock.advance(bt.reportPatienceS)
  for (let i = 0; i < 3; i++) await R.tick()
  assert.deepEqual(R.voice.said, [], 'three times it looks for a better moment')
  await R.tick()
  assert.deepEqual(R.voice.said, ['Lights are off, sir.'])
}))

test('a_plain_result_he_talked_over_is_not_told_again', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task({ answer: 'Lights are off.' })
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.results.push(false)
  R.voice.heardS = 0.3
  await R.tick()
  assert.ok(t.told && R.rep.box.length === 0, 'the screen shows it')
}))

test('an_answer_or_a_failure_he_talked_over_is_told_once_more_shorter_and_later', () => runTest(async (s) => {
  const R = r(s, 'The camera is offline.')
  const t = R.task({ text: 'photo with the lab camera', status: 'error', answer: '', error: 'Camera offline' })
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.results.push(false)
  R.voice.heardS = 0.3
  await R.tick()
  assert.deepEqual(R.rep.box, [t])
  R.clock.advance(bt.reportAgainS - 0.5)
  assert.equal(R.due(), false, 'not at the next short pause')
  R.clock.advance(1.0)
  assert.equal(R.due(), true)
  await R.tick()
  assert.equal(R.judge.facts.length, 2)
  assert.ok(!('told_again' in R.judge.facts[0].finished[0]) && R.judge.facts[1].finished[0].told_again === true)
  assert.ok(t.told)
}))

test('what_he_heard_nearly_all_of_is_not_told_again', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task({ text: 'what time is it', kind: 'question', answer: 'It is 4:30 in the afternoon.' })
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.results.push(false)
  R.voice.heardS = 2.0                                            // six words take about 2.3 s
  await R.tick()
  assert.ok(t.told && R.rep.box.length === 0)
}))

test('a_stop_before_its_first_sound_is_not_a_cut', () => runTest(async (s) => {
  const R = r(s)
  const t = R.task({ answer: 'Lights are off.' })
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.results.push(false)
  R.voice.heardS = 0
  await R.tick()
  assert.deepEqual([R.rep.box, t.retold], [[t], false], 'he has heard nothing: it waits for the next pause')
}))

test('what_he_talked_over_waits_for_what_he_asked_since', () => runTest(async (s) => {
  const R = r(s, 'The camera is offline; it is 26 degrees.')
  const t = R.task({ text: 'photo with the lab camera', status: 'error', answer: '', error: 'Camera offline' })
  R.rep.add(t)
  R.clock.advance(5.0)
  R.voice.results.push(false)
  await R.tick()
  const next = R.task({ text: 'how is the weather', status: 'running', kind: 'question', answer: '26 degrees.' })
  R.clock.advance(bt.reportAgainS + 3)
  assert.equal(R.due(), false, 'his next question is being answered: both at once')
  next.status = 'done'
  R.rep.add(next)
  assert.equal(R.due(), true)
  await R.tick()
  assert.equal(R.voice.said.length, 2)
  assert.ok(t.told && next.told)
}))

test('a_burst_waits_for_a_longer_pause', () => runTest(async (s) => {
  const R = r(s)
  const a = R.task({ answer: 'Done.' })
  R.clock.advance(5.0)                                            // his second command 5 s after the first
  const b = R.task({ text: 'fan off', answer: 'Done.' })
  R.rep.add(a)
  R.rep.add(b)
  R.lastEnd = R.clock.t
  R.clock.advance(bt.reportQuietS + 0.1)
  assert.equal(R.due(), false, 'he may well go on')
  R.clock.advance(bt.reportBurstQuietS - bt.reportQuietS)
  assert.equal(R.due(), true)
  await R.tick()
  assert.deepEqual([R.voice.said, R.judge.facts.length], [['Both done.'], 0])
}))

test('several_plain_results_are_one_line_without_a_report_call', () => runTest(async (s) => {
  const R = r(s)
  const many = (answers, lang = 'en', more = {}) => R.rep.many(answers.map((answer, i) => R.task({ text: `t${i} ${answer}`, answer, lang, ...more })), lang)
  assert.equal(many(['Done.', 'Done.', 'Lights are off.'], 'en'), 'All 3 done.')
  assert.equal(many(['हो गया।', 'Done.', 'Fan बंद है।', 'Done.'], 'hi'), '4 काम हो गए।')
  assert.equal(many(['Volume is 40', 'YouTube is open.']), 'Volume is 40. YouTube is open.')
  assert.equal(many(['Lights are off.', 'lights are off']), 'lights are off', 'the same command twice: said once')
  assert.equal(many(['Done.', 'Done.'], 'hi'), 'दोनों काम हो गए।')
  assert.equal(many(['Done.', 'Done.'], 'en', { kind: 'question' }), '', 'an answer he asked for is never only counted')
  assert.equal(many(['Done.', 'It is 26 degrees now, with some rain later on.']), '')
  assert.equal(many(['Done.']), '')
}))

test('what waits is told at the device he went to, once (spec L-040)', () => runTest(async (s) => {
  const pc = r(s)
  const phone = r(s)
  const weather = pc.task({ text: 'how is the weather', kind: 'question', answer: 'It is 26 degrees.' })
  pc.rep.add(weather)
  pc.clock.advance(5.0)
  pc.quiet = false
  await pc.tick()                                                 // written, and held back before its first sound
  assert.ok(pc.rep.kept != null)
  for (const t of pc.rep.take()) phone.rep.add(t)
  assert.deepEqual([pc.rep.box.length, pc.rep.kept, pc.rep.held], [0, null, 0])
  pc.quiet = true
  pc.clock.advance(60)
  await pc.tick()
  assert.deepEqual(pc.voice.said, [], 'not told where he is not')
  phone.clock.advance(5.0)
  await phone.tick()
  assert.deepEqual(phone.voice.said, ['It is 26 degrees.'])
  assert.equal(weather.told, true)
  assert.equal(pc.tl.summary(), 'none', 'and the list it was given in knows it was told')
}))

test('the_records_can_be_counted', () => runTest(async (s) => {
  const R = r(s)
  const how = []
  R.tl.store = { task: (x) => { if (x.type === 'report') how.push([x.how, x.again]) } }
  R.rep.add(R.task({ text: 'how is the weather', kind: 'question', answer: 'It is 26 degrees.' }))
  R.clock.advance(5.0)
  R.quiet = false
  await R.tick()
  await R.tick()                                                  // held twice: one record
  R.quiet = true
  R.voice.results.push(false)
  await R.tick()
  R.clock.advance(9.0)
  await R.tick()
  assert.deepEqual(how, [['held', undefined], ['cut', 1], ['told', true]])
}))
