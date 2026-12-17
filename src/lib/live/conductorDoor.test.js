// Spec L-013, the voice door: in brain mode, with a brain that has it, his words about the work in hand
// go to the brain at once and the brain acts on them (no model). A stop that names what stops only that;
// while a card waits, a short line answers it (only his voice approves, the brain checks); the judge's
// "cancel" tries the door first; "none" from the door, an older brain or an older pack: Live as before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePack } from './pack.js'
import { HeardLine } from './types.js'
import { Clock, FakeLink, brainMode, heard, lines, makeConductor, pack, packText, runTest, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const make = (s, clock = new Clock(), verdicts = () => null) => makeConductor(s, clock, verdicts)

const NONE = { status: 'none', sayKey: '', sayArgs: {}, lang: 'en', card: null, stopped: [], cancelLive: [], options: [] }

/** The brain's voice door, by hand: answers(frame) → what the brain did (null = "none"); every frame is kept. */
class DoorLink extends FakeLink {
  constructor(answers = () => null) {
    super()
    this.canControl = true
    this.answers = answers
    this.calls = []
  }

  async control(frame) {
    this.calls.push(frame)
    const a = this.answers(frame)
    return { type: 'control_result', requestId: `live-door-${this.calls.length}`, ...NONE, ...(a || {}) }
  }
}

/** Brain mode with the door; `answers` as in DoorLink. */
function doorMode(s, m, clock, answers) {
  const b = brainMode(s, m, clock)
  b.door = new DoorLink(answers)
  b.tl.setLink(b.door)
  b.link = b.door
  return b
}

function running(tl, text = 'Send Rahul a WhatsApp: running late') {
  const t = tl.add(text, text, 'en', { holdS: 0 })
  t.status = 'running'
  tl.current = t
  return t
}

/** A line with a second of audio (voice ID checks it), and the voice server's check by hand. */
const said = (text, at = 1000) => new HeardLine(text, 'en', at - 1, at, 200, new Int16Array(16000))
const gate = (verdicts = {}) => ({ async check(line) { return verdicts[line.text] ?? { verdict: 'owner', score: 0.71 } } })

const stoppedWhatsApp = id => ({ status: 'stopped', sayKey: 'stopped', sayArgs: { what: 'Send Rahul a WhatsApp: running late' },
  stopped: [{ requestId: id, stepId: '', title: 'Send Rahul a WhatsApp: running late' }] })

test('a_stop_that_names_one_task_stops_only_that_one', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  let t = null
  const b = doorMode(s, m, clock, f => (f.words === 'stop the WhatsApp one' ? stoppedWhatsApp(t.id) : null))
  t = running(b.tl)
  const w = b.tl.add('Turn off the lights', 'lights off', 'en', { holdS: 0 })
  await m.c.handle(heard('stop the WhatsApp one'))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
  const f = b.door.calls[0]
  assert.deepEqual([f.words, f.lang, f.speaker], ['stop the WhatsApp one', 'en', null], 'anyone may stop: no voice needed')
  assert.deepEqual(f.tasks.map(x => [x.id, x.status]), [[t.id, 'running'], [w.id, 'waiting']])
  assert.deepEqual(m.voice.said, ['Stopped: Send Rahul a WhatsApp: running late.'])
  assert.deepEqual(b.link.cancelled, [], 'the brain stopped it itself: no "stop everything"')
  assert.equal(w.status, 'waiting', 'the other task goes on')
  assert.ok(b.tl.stoppedByYou.has(t.id), 'its "cancelled" answer will not be reported')
  assert.equal(m.judge.calls.length, 0, 'no model call')
  const l = last(lines(m.c))
  assert.deepEqual([l.to, l.what, l.source, l.door], ['nandi', 'door: stopped', 'door', 'stopped'])
}))

test('a_bare_stop_never_goes_to_the_door', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = doorMode(s, m, clock)
  const t = running(b.tl)
  for (const words of ['ruko', 'stop it', 'Nandi, stop this']) {
    await m.c.handle(heard(words))
    await s.advanceUntilIdle()
  }
  assert.equal(b.door.calls.length, 0)
  assert.deepEqual(b.link.cancelled, [t.id], '"Nandi, stop this" still stops everything')
}))

test('when_the_door_says_none_live_stops_as_before', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = doorMode(s, m, clock)                                 // "stop the music": nothing of Nandi's plays music
  const t = running(b.tl)
  await m.c.handle(heard('Nandi stop the music'))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
  assert.deepEqual(b.link.cancelled, [t.id], '"Nandi, ruko …" while tasks run: everything, as before')
  assert.equal(last(m.voice.clips), 'cancelled')
}))

test('while_nandi_speaks_her_voice_stops_at_once_then_the_door_decides', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  let t = null
  const b = doorMode(s, m, clock, () => stoppedWhatsApp(t.id))
  t = running(b.tl)
  m.voice.speaking = true                                         // a report is playing
  m.c.onPartial('stop the')                                       // his first words: her voice stops now
  await s.advanceUntilIdle()
  assert.equal(m.voice.stopped, 1)
  await m.c.handle(heard('stop the WhatsApp one'))                // the whole line: the door
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
  assert.deepEqual(m.voice.said, ['Stopped: Send Rahul a WhatsApp: running late.'])
  assert.deepEqual(b.link.cancelled, [])
}))

test('nandi_stop_heard_while_she_is_silent_waits_for_the_whole_line', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  let t = null
  const b = doorMode(s, m, clock, f => (f.words.includes('WhatsApp') ? stoppedWhatsApp(t.id) : null))
  t = running(b.tl)
  const held = b.tl.add('Call Mummy', 'call Mummy', 'en', { holdS: 3 })   // a risky one, still in its hold
  m.c.onPartial('Nandi stop')
  await s.advanceUntilIdle()
  assert.equal(held.status, 'cancelled', 'a command still in its hold is dropped at once, as before')
  assert.deepEqual(b.link.cancelled, [], 'but no running work is stopped on the first words')
  clock.advance(1)
  await m.c.handle(heard('Nandi stop the WhatsApp one'))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
  assert.deepEqual(b.link.cancelled, [])
  assert.deepEqual(m.voice.said, ['Stopped: Send Rahul a WhatsApp: running late.'])

  const t2 = running(b.tl, 'Turn off the lights')                 // "Nandi, ruko": the whole line names nothing
  b.tl.add('Turn on the fan', 'fan on', 'en', { holdS: 3 })
  clock.advance(10)
  m.c.onPartial('Nandi ruko')
  await s.advanceUntilIdle()
  assert.deepEqual(b.link.cancelled, [])
  clock.advance(1)
  await m.c.handle(heard('Nandi ruko'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.link.cancelled, [t2.id], 'then everything stops, as "Nandi, ruko" always did')
  assert.equal(b.door.calls.length, 1)
}))

test('without_the_door_the_partial_stops_everything_as_before', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)                                // an older brain: no "control"
  const t = running(b.tl)
  b.tl.add('Call Mummy', 'call Mummy', 'en', { holdS: 3 })
  m.c.onPartial('Nandi stop')
  await s.advanceUntilIdle()
  assert.deepEqual(b.link.cancelled, [t.id])
}))

// ── answering a card ────────────────────────────────────────────────────
const allowed = { status: 'answered', sayKey: 'allowed', sayArgs: { what: 'Call Mummy?' }, card: { id: 'p1', outcome: 'accept' } }

function cardRig(s, answers, verdicts = {}) {
  const clock = new Clock()
  const m = make(s, clock)
  const b = doorMode(s, m, clock, answers)
  m.c.voiceGate = gate(verdicts)
  const t = running(b.tl, 'Call Mummy')
  m.c.needsYou('Call Mummy?')                                    // the screen shows the Allow card
  return { clock, m, b, t }
}

test('a_bare_haan_answers_the_card_by_his_voice', () => runTest(async (s) => {
  const { m, b, t } = cardRig(s, f => (f.words === 'haan' ? allowed : null))
  assert.equal(t.status, 'needs_you')
  assert.equal(b.rep.notes.length, 1, '"I need your OK on the screen" is waiting to be said')
  await m.c.handle(said('haan'))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
  assert.deepEqual(b.door.calls[0].speaker, { verdict: 'owner', score: 0.71, via: 'voice' })
  assert.deepEqual(m.voice.said, ['Okay, going ahead: Call Mummy.'])
  assert.equal(b.rep.notes.length, 0, 'answered: not asked for again')
  assert.equal(m.judge.calls.length, 0)
  assert.equal(last(lines(m.c)).what, 'door: answered')
}))

test('a_line_too_short_to_know_his_voice_is_sent_as_short_and_told_to_tap', () => runTest(async (s) => {
  const tap = { status: 'refused', sayKey: 'tap_voice', sayArgs: { what: 'Call Mummy?' } }
  const { m, b } = cardRig(s, f => (f.speaker && f.speaker.verdict === 'short' ? tap : null), { haan: { verdict: 'short', score: 0.2 } })
  await m.c.handle(said('haan'))                                  // his voice not confirmed in the last 20 s
  await s.advanceUntilIdle()
  assert.deepEqual(b.door.calls[0].speaker, { verdict: 'short', score: 0.2, via: 'voice' })
  assert.deepEqual(m.voice.said, ["I couldn't be sure it was your voice, so please tap it on the screen."])
}))

test('a_short_line_right_after_his_confirmed_voice_counts_as_his', () => runTest(async (s) => {
  const { clock, m, b } = cardRig(s, f => (f.words === 'yes allow' ? allowed : null),
    { 'yes allow': { verdict: 'short', score: 0.3 } })
  await m.c.handle(said('Nandi call Mummy'))                     // his voice, confirmed (the judge: not a door line)
  await s.advanceUntilIdle()
  clock.advance(5)
  await m.c.handle(said('yes allow', 1005))
  await s.advanceUntilIdle()
  assert.deepEqual(last(b.door.calls).speaker, { verdict: 'owner', score: 0.3, via: 'follow' })
  assert.deepEqual(m.voice.said, ['Okay, going ahead: Call Mummy.'])
}))

test('another_voice_never_reaches_the_card', () => runTest(async (s) => {
  const { m, b } = cardRig(s, () => allowed, { 'yes allow': { verdict: 'other', score: 0.1 } })
  await m.c.handle(said('yes allow'))                             // the TV, or a guest
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 0)
  assert.deepEqual(m.voice.said, [])
}))

test('without_voice_id_the_door_gets_no_speaker_and_the_brain_approves_nothing', () => runTest(async (s) => {
  const { m, b } = cardRig(s, f => (f.speaker == null ? { status: 'refused', sayKey: 'tap_voice', sayArgs: {} } : allowed))
  m.c.voiceGate = null                                            // Live in the page: no voice ID
  await m.c.handle(heard('yes allow'))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls[0].speaker, null)
  assert.deepEqual(m.voice.said, ["I couldn't be sure it was your voice, so please tap it on the screen."])
}))

test('with_no_card_open_a_bare_haan_is_skipped_as_before', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = doorMode(s, m, clock, () => allowed)
  m.c.voiceGate = gate()
  running(b.tl)
  await m.c.handle(said('haan'))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 0)
  assert.equal(last(lines(m.c)).what, 'filler / one word')
  m.c.needsYou('Remember this?')                                  // a card for another of his chats: the screen says so
  await m.c.handle(said('haan', 1001))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
  m.c.needsYou('', false)                                         // answered on the screen
  await m.c.handle(said('haan', 1002))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
}))

test('a_long_line_while_a_card_waits_is_a_new_command_not_an_answer', () => runTest(async (s) => {
  const words = 'and then turn off all the lights in the bedroom please'
  const clock = new Clock()
  const m = make(s, clock, verdictMap([[words, v('nandi', 'quick_command', 0.95, 'Okay.', 'Turn off the bedroom lights')]]))
  const b = doorMode(s, m, clock, () => allowed)
  m.c.voiceGate = gate()
  running(b.tl, 'Call Mummy')
  m.c.needsYou('Call Mummy?')
  await m.c.handle(said(words))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 0)
  assert.equal(m.judge.calls.length, 1)
}))

test('which_one_then_his_next_line_may_just_name_it', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  let t = null
  const ask = { status: 'ask', sayKey: 'which', sayArgs: { options: ['Send Rahul a WhatsApp', 'Message Priya on WhatsApp?', 'Call Mummy'] },
    options: ['Send Rahul a WhatsApp', 'Message Priya on WhatsApp?', 'Call Mummy'] }
  const b = doorMode(s, m, clock, f => (f.words === 'stop the message' ? ask : f.words === 'the Rahul one' ? stoppedWhatsApp(t.id) : null))
  t = running(b.tl)
  await m.c.handle(heard('stop the message'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Which one: Send Rahul a WhatsApp, Message Priya on WhatsApp or Call Mummy?'])
  clock.advance(5)
  await m.c.handle(heard('the Rahul one', 1005))                  // no stop word: still for the door, within 20 s
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 2)
  assert.equal(last(m.voice.said), 'Stopped: Send Rahul a WhatsApp: running late.')
  clock.advance(25)
  await m.c.handle(heard('the Rahul one', 1030))                  // the question is long gone
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 2)
}))

test('the_judges_cancel_tries_the_door_first', () => runTest(async (s) => {
  const words = 'please cancel the message to Rahul now'
  const clock = new Clock()
  const m = make(s, clock, verdictMap([[words, v('nandi', 'cancel', 0.95, '', '', 'en')], ['cancel everything you are doing',
    v('nandi', 'cancel', 0.95, '', '', 'en')]]))
  let t = null
  const b = doorMode(s, m, clock, f => (f.words === words ? stoppedWhatsApp(t.id) : null))
  t = running(b.tl)
  await m.c.handle(heard(words))                                  // too long for a stop rule: the judge says cancel
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 1)
  assert.deepEqual(b.link.cancelled, [])
  assert.deepEqual(m.voice.said, ['Stopped: Send Rahul a WhatsApp: running late.'])
  assert.equal(last(lines(m.c)).door, 'stopped')
  await m.c.handle(heard('cancel everything you are doing'))     // the door: none → everything, as before
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 2)
  assert.deepEqual(b.link.cancelled, [t.id])
}))

test('lives_own_waiting_tasks_are_dropped_and_a_stopped_task_is_never_reported', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = doorMode(s, m, clock)
  const w = b.tl.add('Send Priya a WhatsApp', 'message Priya', 'en', { holdS: 0 })
  b.door.answers = () => ({ status: 'stopped', sayKey: 'stopped', sayArgs: { what: 'Send Priya a WhatsApp' }, cancelLive: [w.id] })
  await m.c.handle(heard('stop the Priya one'))
  await s.advanceUntilIdle()
  assert.equal(w.status, 'cancelled')
  assert.ok(w.told, 'nothing to tell: he stopped it')
  assert.equal(b.rep.box.length, 0)

  const t = running(b.tl, 'Turn off the lights')                  // the brain's "cancelled" came before the door's answer
  b.door.answers = () => {
    b.tl.finish(t, 'cancelled', { error: 'cancelled' })
    return { status: 'stopped', sayKey: 'stopped', sayArgs: { what: 'Turn off the lights' },
      stopped: [{ requestId: t.id, stepId: '', title: 'Turn off the lights' }] }
  }
  await m.c.handle(heard('stop the lights one', 1001))
  await s.advanceUntilIdle()
  assert.equal(b.rep.box.length, 0, 'dropped from the report')
  assert.ok(t.told)
  assert.deepEqual(m.voice.said, ['Stopped: Send Priya a WhatsApp.', 'Stopped: Turn off the lights.'])
}))

test('a_step_stopped_alone_leaves_its_task_running', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  let t = null
  const b = doorMode(s, m, clock, () => ({ status: 'stopped', sayKey: 'stopped', sayArgs: { what: 'Phone task' },
    stopped: [{ requestId: t.id, stepId: 's2', title: 'Phone task' }] }))
  t = running(b.tl, 'Book a cab and tell Rahul')
  await m.c.handle(heard('stop the phone one'))
  await s.advanceUntilIdle()
  assert.equal(b.tl.stoppedByYou.has(t.id), false, 'the task goes on: its answer is reported')
}))

test('in_hindi_the_hindi_lines', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = doorMode(s, m, clock, () => ({ status: 'ask', lang: 'hi', sayKey: 'which', sayArgs: { options: ['WhatsApp', 'Call'] } }))
  running(b.tl)
  await m.c.handle(new HeardLine('WhatsApp wala ruko', 'hi', 999, 1000, 200))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls[0].lang, 'hi')
  assert.deepEqual(m.voice.said, ['कौन सा: WhatsApp या Call?'])
}))

test('an_older_brain_or_an_older_pack_has_no_door', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = doorMode(s, m, clock, () => allowed)
  b.door.canControl = false                                       // signed in to a brain without "control"
  running(b.tl)
  await m.c.handle(heard('stop the WhatsApp one'))
  await s.advanceUntilIdle()
  assert.equal(b.door.calls.length, 0)

  const old = JSON.parse(packText)
  delete old.brain.voice_door
  delete old.brain.timing.door_s
  delete old.brain.timing.door_follow_s
  const p = parsePack(old)
  assert.equal(p.brain.voiceDoor, null)
  assert.deepEqual([p.brain.timing.doorS, p.brain.timing.doorFollowS], [3, 20])
  assert.equal(pack.brain.voiceDoor.answerMaxWords, 8)
  assert.ok(pack.brain.voiceDoor.noTargetWords.has('it') && pack.brain.voiceDoor.noTargetWords.has('ये'))
  for (const k of ['stopped', 'allowed', 'denied', 'chose', 'which', 'tap_voice', 'tap_card']) {
    assert.ok(pack.brain.voiceDoor.lines[k].en && pack.brain.voiceDoor.lines[k].hi, k)
  }
  old.brain.voice_door = { answer_max_words: 8, no_target_words: [], lines: { stopped: { en: 'Stopped.' } } }
  assert.throws(() => parsePack(old), /brain\.voice_door\.lines\.allowed/)
}))
