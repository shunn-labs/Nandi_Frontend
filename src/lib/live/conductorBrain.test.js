// The agent's tests/test_conductor_brain.py, via Kotlin ConductorBrainTest.kt: the conductor in brain
// mode. Commands become tasks for Nandi's brain (up to four at once since spec L-021), results are told by
// the reporter, and the stop words follow the brain-mode rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode, PendingSave, dictationHandoff } from './conductor.js'
import { JudgeContext, Tidy, Verdict } from './types.js'
import { Clock, brainMode, heard, lines, makeConductor, pack, runTest, v, verdictMap } from './test/testRig.js'

const hold = pack.timing.holdS
const last = xs => xs[xs.length - 1]

const make = (s, clock = new Clock(), verdicts = () => null) => makeConductor(s, clock, verdicts)

function running(tl, text = 'send the budget PDF to Rahul on WhatsApp') {
  const t = tl.add(text, text, 'en', { holdS: 0 })
  t.status = 'running'
  tl.running.add(t)
  return t
}

test('a_command_becomes_a_task_for_the_brain', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi saari lights off kar do',
    v('nandi', 'quick_command', 0.95, 'Okay sir, lights off कर रहा हूँ।', 'Turn off all the lights', 'mixed')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi saari lights off kar do'))
  await s.advanceUntilIdle()
  assert.equal(m.ex.ran.length, 0)                                // the test build's pretend hands are not used
  assert.equal(b.tl.tasks.length, 1)
  const t = b.tl.tasks[0]
  assert.deepEqual([t.text, t.words, t.lang, t.status], ['Turn off all the lights', 'Nandi saari lights off kar do', 'mixed', 'waiting'])
  assert.deepEqual(m.voice.said, ['Okay sir, lights off कर रहा हूँ।'])
  assert.equal(t.readyAt, clock.t + hold)                         // the hold starts after the "Okay sir"
  assert.equal(last(lines(m.c)).command, 'Turn off all the lights')
  assert.equal(m.judge.calls[0].tasks, 'none')
  assert.ok(m.judge.calls[0].render().includes('brain: connected\ntasks: none\n'))
}))

test('no_okay_sir_while_you_are_still_talking', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi fan off karo', v('nandi', 'quick_command', 0.95, 'Okay sir.', 'Turn off the fan')]]))
  const b = brainMode(s, m, clock)
  m.c.onUserTalking(true)                                         // you went on to the next thing
  await m.c.handle(heard('Nandi fan off karo'))
  await s.advanceUntilIdle()
  assert.equal(m.voice.said.length, 0)
  assert.equal(b.tl.tasks[0].readyAt, clock.t + hold)
}))

test('a_second_command_runs_alongside_the_first', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi lights off karo', v('nandi', 'quick_command', 0.95, 'Okay sir.', 'Turn off the lights')],
    ['aur Rahul ko message karo ki main late hoon', v('nandi', 'quick_command', 0.9, 'Okay sir.', "Send Rahul a WhatsApp: I'm running late")],
  ]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi lights off karo'))
  await m.c.handle(heard('aur Rahul ko message karo ki main late hoon'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.tl.tasks.map(x => x.text), ['Turn off the lights', "Send Rahul a WhatsApp: I'm running late"])
  assert.ok(b.tl.tasks.every(x => x.status === 'waiting'), 'both wait for the brain (no worker runs in this rig); neither replaced the other')
  assert.equal(m.ex.cancelled, 0)
  assert.equal(b.link.cancelled.length, 0)
  assert.equal(b.tl.maxRunning, 4, 'spec L-021: the pack lets four run at once')
  for (const t of b.tl.tasks) { t.status = 'running'; b.tl.running.add(t) }    // as the worker would start them (none runs in this rig)
  assert.equal(b.tl.summary(), 'running: "Turn off the lights"; running: "Send Rahul a WhatsApp: I\'m running late"', 'the judge hears of both')
}))

test('questions_that_need_nandis_tools_go_to_the_brain', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi kal ka weather kaisa rahega', v('nandi', 'question', 0.95, 'Ek second sir, देखता हूँ।', 'What will the weather be like tomorrow?', 'mixed')],
    ["Nandi what's the capital of Japan", v('nandi', 'question', 0.9, 'Tokyo, sir.', '', 'en')],
  ]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi kal ka weather kaisa rahega'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.tl.tasks.map(x => x.text), ['What will the weather be like tomorrow?'])
  await m.c.handle(heard("Nandi what's the capital of Japan"))   // Haiku answers this one itself
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
  assert.deepEqual(m.voice.said, ['Ek second sir, देखता हूँ।', 'Tokyo, sir.'])
}))

test('status_is_told_from_the_task_list', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi kya hua ho gaya', v('nandi', 'status', 0.95, '', '', 'hi')]]))
  const b = brainMode(s, m, clock, 'Sir, WhatsApp वाला काम अभी चल रहा है।')
  running(b.tl)
  await m.c.handle(heard('Nandi kya hua ho gaya'))
  await s.advanceUntilIdle()
  assert.equal(m.judge.reports[0].asked_for_status, true)
  assert.deepEqual(m.judge.reports[0].running, ['send the budget PDF to Rahul on WhatsApp'])
  assert.deepEqual(m.voice.said, ['Sir, WhatsApp वाला काम अभी चल रहा है।'])
  assert.ok(m.judge.calls[0].tasks.includes('running: "send the budget PDF to Rahul on WhatsApp"'))
}))

test('ruko_while_nandi_speaks_stops_the_voice_but_not_the_work', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  const t = running(b.tl)
  for (const words of ['ruko', 'Nandi ruko']) {
    m.voice.speaking = true                                       // a report is playing
    await m.c.handle(heard(words))
    await s.advanceUntilIdle()
    assert.equal(t.status, 'running')
    assert.equal(b.link.cancelled.length, 0)
  }
  assert.equal(m.voice.stopped, 2)
  assert.ok(b.rep.hushed)
}))

test('ruko_right_after_a_command_drops_it_before_it_starts', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi lights off karo', v('nandi', 'quick_command', 0.95, 'Okay sir.', 'Turn off the lights')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi lights off karo'))
  await s.advanceUntilIdle()
  assert.ok(m.c.commandActive)                                    // still in its 2 s hold
  m.c.onPartial('ruko')                                           // misheard? stop it now
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks[0].status, 'cancelled')
  assert.equal(last(m.voice.clips), 'cancelled')
}))

test('a_bare_ruko_while_nandi_is_silent_keeps_the_work_going', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)                                        // the judge says: not for Nandi
  const b = brainMode(s, m, clock)
  const t = running(b.tl)
  await m.c.handle(heard('ruko'))                                 // maybe said to someone in the room
  await s.advanceUntilIdle()
  assert.equal(t.status, 'running')
  assert.equal(b.link.cancelled.length, 0)
  assert.equal(m.judge.calls.length, 1)                           // not skipped as one word: judged with the tasks in view
}))

test('nandi_ruko_while_silent_stops_all_the_work', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  const t = running(b.tl)
  const w = b.tl.add('turn off the fan', 'fan off', 'en', { holdS: 0 })
  await m.c.handle(heard('Nandi ruko'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.link.cancelled, [t.id])                      // the brain is asked to stop the running one
  assert.equal(w.status, 'cancelled')
  assert.equal(last(m.voice.clips), 'cancelled')
  assert.equal(m.judge.calls.length, 0)                           // a rule: no Haiku call needed
}))

test('cancel_by_voice_or_from_the_screen', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi rehne do cancel karo sab', v('nandi', 'cancel', 0.95, '', '', 'hi')]]))
  const b = brainMode(s, m, clock)
  const w = b.tl.add('turn off the fan', 'fan off', 'en', { holdS: 0 })
  await m.c.handle(heard('Nandi rehne do cancel karo sab'))
  await s.advanceUntilIdle()
  assert.equal(w.status, 'cancelled')
  assert.equal(last(m.voice.clips), 'cancelled')
  const t = running(b.tl, 'make a report on solar panels')
  await m.c.cancelCommand()                                       // "Stop all" on the screen
  await s.advanceUntilIdle()
  assert.deepEqual(b.link.cancelled, [t.id])
}))

test('a_saved_plan_also_goes_to_nandis_notes', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  m.c.pendingSave = new PendingSave(new Tidy('Tomorrow', ['Gym at 6', 'Project review at 10'], 'Save कर दूँ?'),
    ['subah chhe baje gym', 'das baje project review'], clock.t + pack.timing.saveConfirmS)
  await m.c.handle(heard('haan'))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
  const t = b.tl.tasks[0]
  assert.equal(t.text, 'I dictated this to you, starting with: "subah chhe baje gym". Do what I asked in it; '
    + 'if I only asked you to note it, save it in my notes. Title: Tomorrow. Points: Gym at 6; Project review at 10')
  assert.equal(t.readyAt, clock.t)                                // no hold: you just said yes
  assert.equal(m.store.notes().filter(n => n.name.endsWith('.md')).length, 1)   // and the local note, as before
}))

test('a_dictated_command_reaches_the_brain_with_his_opening_words', () => runTest(async (s) => {
  // 14 Dec: "add RTK, GNSS … to my pending task sheet" was taken as dictation and handed over as
  // "Save this plan in my notes": the brain made a note. His first line now goes with it (spec L-010).
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  m.c.pendingSave = new PendingSave(new Tidy('RTK and GNSS study', ['RTK, GNSS', 'Orthomosaic'], 'Save कर दूँ?'),
    ['Nandi meri pending task sheet mein ek row add karo', 'RTK GNSS seekhna hai', 'orthomosaic bhi'],
    clock.t + pack.timing.saveConfirmS)
  await m.c.handle(heard('haan'))
  await s.advanceUntilIdle()
  const t = b.tl.tasks[0]
  assert.ok(t.text.startsWith('I dictated this to you, starting with: "Nandi meri pending task sheet mein ek row add karo".'))
  assert.ok(t.text.includes('Do what I asked in it'))
  assert.ok(!t.text.startsWith('Save this plan'))
  assert.equal(dictationHandoff([' ', 'note: milk'], '', ['milk']),
    'I dictated this to you, starting with: "note: milk". Do what I asked in it; if I only asked you to note it, save it in my notes. Points: milk')
  assert.ok(dictationHandoff(['x'.repeat(500)], 'T', ['p']).includes('"' + 'x'.repeat(300) + '"'))   // the opening line is capped
}))

test('no_report_starts_while_a_line_is_judged_or_in_dictation', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  const t = b.tl.add('turn off the lights', 'lights off', 'en', { holdS: 0 })
  t.status = 'done'
  t.answer = 'Sir, the lights are off.'
  b.rep.add(t)
  clock.advance(5.0)
  m.c.thinking = 1
  m.c.tick()
  m.c.mode = LiveMode.DICTATION
  m.c.thinking = 0
  m.c.finishing = true                                            // (no dictation timers in this test)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(m.voice.said.length, 0)
  m.c.mode = LiveMode.IDLE
  m.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Sir, the lights are off.'])
}))

test('an_allow_card_on_the_screen', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  const t = running(b.tl, 'open YouTube on the PC')
  m.c.needsYou('Allow Nandi to control the PC?')
  assert.equal(t.status, 'needs_you')
  assert.deepEqual(b.rep.notes, ['I need your OK on the screen: Allow Nandi to control the PC?'])
  m.c.needsYou('', false)                                         // answered on the screen
  assert.equal(t.status, 'running')
}))

test('the_test_build_is_unchanged', () => runTest(async (s) => {
  const m = make(s, undefined, verdictMap([['Nandi lights off', v('nandi', 'quick_command', 0.95, 'Okay sir.', 'lights off')]]))
  await m.c.handle(heard('Nandi lights off'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.ex.ran, ['lights off'])
  assert.equal(m.judge.calls[0].tasks, null)
  const ctx = new JudgeContext({ mode: 'idle', sinceNandiSpoke: null, nandiLastSaid: '', commandRunning: false, recent: [], line: 'hello' })
  assert.equal(ctx.render(), 'mode: idle\nnandi_last_spoke: never\ncommand_running: no\nrecent:\n(nothing)\nNEW LINE: "hello"')
  const reply = 'Reply with the JSON object only.\n'
  assert.ok(pack.judge.system.endsWith(reply))
  assert.ok(pack.brain.system.startsWith(pack.judge.system.slice(0, -reply.length)) && pack.brain.system.endsWith(reply))
  const kinds = schema => schema.properties.kind.enum
  assert.ok(!kinds(pack.judge.verdictSchema).includes('status'))
  assert.ok(kinds(pack.brain.verdictSchema).includes('status'))
}))

// ── spec L-003: hold by risk ────────────────────────────────────────────
const vr = (say, command, risk, kind = 'quick_command', lang = 'en') =>
  new Verdict('nandi', kind, 0.95, say, command, lang, 0, {}, false, risk)

test('a_low_risk_command_goes_at_once_while_its_ack_plays', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi fan on karo', vr('Fan on.', 'Turn on the fan', 'low')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi fan on karo'))
  const t = b.tl.tasks[0]
  assert.equal(t.readyAt, clock.t + pack.timing.holdLowS)        // no hold: ready at the verdict
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Fan on.'])
  assert.equal(t.readyAt, clock.t, 'the ack does not move it')
  assert.equal(last(lines(m.c)).risk, 'low')
}))

test('a_risky_command_is_held_after_its_ack', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi Papa ko call karo', vr('Papa ko call karta hoon.', 'Call Papa', 'high', 'quick_command', 'hi')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi Papa ko call karo'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Papa ko call karta hoon.'])
  assert.equal(b.tl.tasks[0].readyAt, clock.t + hold)
  assert.equal(last(lines(m.c)).risk, 'high')
}))

test('the_pack_word_list_holds_a_command_the_judge_called_low', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi Rahul ko bol do main late hoon',
    vr('', "Send Rahul a WhatsApp: I'm running late", 'low', 'quick_command', 'hi')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi Rahul ko bol do main late hoon'))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks[0].readyAt, clock.t + hold)
  assert.equal(last(lines(m.c)).risk, 'high')
}))

test('a_verdict_without_risk_is_held_to_be_safe', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi lights off', v('nandi', 'quick_command', 0.95, '', 'Turn off the lights')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi lights off'))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks[0].readyAt, clock.t + hold)
}))

test('a_task_remembers_when_its_line_ended', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi fan on karo', vr('', 'Turn on the fan', 'low')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi fan on karo', 1234))
  assert.equal(b.tl.tasks[0].heardAt, 1234)
}))

// ── spec L-006: fewer acks ──────────────────────────────────────────────
test('only_the_first_low_risk_command_of_a_burst_gets_an_ack', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi lights off karo', vr('Okay.', 'Turn off the lights', 'low', 'quick_command', 'hi')],
    ['aur fan bhi', vr('Fan bhi.', 'Turn off the fan', 'low', 'quick_command', 'hi')],
    ['aur music chala do', vr('Music on.', 'Play some music', 'low', 'quick_command', 'hi')],
  ]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi lights off karo'))
  clock.advance(4)
  await m.c.handle(heard('aur fan bhi'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Okay.'], 'the second of the burst is silent')
  assert.equal(last(lines(m.c)).ack, 'skipped: burst')
  assert.equal(b.tl.tasks.length, 2, 'both still go to the brain')
  clock.advance(pack.timing.ackBurstS + 0.1)
  await m.c.handle(heard('aur music chala do'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Okay.', 'Music on.'], 'a new burst gets its ack')
}))

test('a_risky_command_is_always_named_even_in_a_burst', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi lights off karo', vr('Okay.', 'Turn off the lights', 'low', 'quick_command', 'hi')],
    ['aur Papa ko call karo', vr('Papa को call कर रहा हूँ।', 'Call Papa', 'high', 'quick_command', 'hi')],
  ]))
  brainMode(s, m, clock)
  await m.c.handle(heard('Nandi lights off karo'))
  clock.advance(3)
  await m.c.handle(heard('aur Papa ko call karo'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['Okay.', 'Papa को call कर रहा हूँ।'])
}))

test('an_ack_that_repeats_a_line_just_said_is_dropped', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi fan on karo', vr('Okay.', 'Turn on the fan', 'low', 'quick_command', 'hi')]]))
  brainMode(s, m, clock)
  m.voice.said.push('okay')                                       // Nandi just said it (any case or stop)
  await m.c.handle(heard('Nandi fan on karo'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['okay'])
  assert.equal(last(lines(m.c)).ack, 'skipped: repeat')
}))

// ── spec L-019: an ack without words ────────────────────────────────────
test('an_empty_say_is_acked_with_an_ok_clip_never_the_same_one_twice', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi fan on karo', vr('', 'Turn on the fan', 'low', 'quick_command', 'hi')],
    ['aur lights bhi', vr('', 'Turn on the lights', 'low', 'quick_command', 'hi')],
    ['aur music chala do', vr('', 'Play some music', 'low', 'quick_command', 'hi')],
  ]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi fan on karo'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['ok'], 'no words from the judge: one of the pack\'s quick lines')
  assert.deepEqual(m.voice.said, [], 'nothing invented')
  assert.equal(last(lines(m.c)).ack, 'clip')
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(b.tl.tasks[0].readyAt, clock.t + pack.timing.holdLowS, 'low risk: it goes at once, the clip plays meanwhile')
  clock.advance(4)
  await m.c.handle(heard('aur lights bhi'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['ok'], 'the second of a burst is silent, as with words (spec L-006)')
  assert.equal(last(lines(m.c)).ack, 'skipped: burst')
  assert.equal(b.tl.tasks.length, 2, 'it still goes to the brain')
  clock.advance(pack.timing.ackBurstS + 0.1)
  await m.c.handle(heard('aur music chala do'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['ok', 'ok'], 'a new burst: a clip again (LiveClips never picks one of the last two versions)')
  assert.equal(b.tl.tasks.length, 3)
}))

test('a_risky_command_with_an_empty_say_is_held_without_an_ack', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi Papa ko call karo', vr('', 'Call Papa', 'high', 'quick_command', 'hi')]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi Papa ko call karo'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, [])
  assert.deepEqual(m.voice.clips, [], 'nothing names what will happen: no clip either')
  const t = b.tl.tasks[0]
  assert.equal(t.readyAt, clock.t + hold, 'the hold from the start, so "ruko" can still stop it')
  assert.equal(last(lines(m.c)).ack, undefined)
  assert.equal(last(lines(m.c)).risk, 'high')
}))

test('the_judge_knows_his_name_and_the_chat_just_before', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi kaisa hai', v('nandi', 'chat', 0.95, 'बढ़िया! तुम बताओ?', '', 'hi')]]))
  brainMode(s, m, clock)
  m.c.ownerName = () => 'Ravi'
  m.c.earlier = ['owner: remind me to call the bank', 'nandi: Done, reminder at 5.']
  await m.c.handle(heard('Nandi kaisa hai'))
  const text = m.judge.calls[0].render()
  assert.ok(text.includes('\nhis_name: Ravi\n'), text)
  assert.ok(text.includes('earlier_in_chat (before this conversation, oldest first):\nowner: remind me to call the bank\nnandi: Done, reminder at 5.\nrecent:'), text)
}))

// ── spec L-008: what Haiku answered itself is passed on for Nandi's memory ──
test('small_talk_haiku_answered_is_passed_on_commands_are_not', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi kaisa hai', v('nandi', 'chat', 0.95, 'बढ़िया! तुम बताओ?', '', 'hi')],
    ["Nandi what's the capital of Japan", v('nandi', 'question', 0.9, 'Tokyo.', '', 'en')],
    ['Nandi lights off', vr('', 'Turn off the lights', 'low')],
    ['Nandi hmm', v('nandi', 'chat', 0.9, '', '', 'en')],
  ]))
  brainMode(s, m, clock)
  const got = []
  m.c.onExchange = (heardText, said, lang) => got.push([heardText, said, lang])
  for (const l of ['Nandi kaisa hai', "Nandi what's the capital of Japan", 'Nandi lights off', 'Nandi hmm']) {
    await m.c.handle(heard(l))
    clock.advance(3)
  }
  await s.advanceUntilIdle()
  assert.deepEqual(got, [['Nandi kaisa hai', 'बढ़िया! तुम बताओ?', 'hi'], ["Nandi what's the capital of Japan", 'Tokyo.', 'en']])
}))

// ── spec L-020: the judge's pick of a quick action rides to the brain ───
const va = (command, action, { risk = 'low', kind = 'quick_command', conf = 0.95, say = '' } = {}) =>
  new Verdict('nandi', kind, conf, say, command, 'en', 0, {}, false, risk, action)
const PICK = { tool: 'ubuntu_control.set_volume', device: 'pc', args: { percent: '30' } }

test('a_low_risk_quick_command_carries_the_judges_pick_to_the_brain', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi PC ka volume 30 kar do', va('Set the PC volume to 30', PICK)]]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi PC ka volume 30 kar do'))
  await s.advanceUntilIdle()
  const t = b.tl.tasks[0]
  assert.deepEqual(t.quick, { tool: 'ubuntu_control.set_volume', device: 'pc', args: { percent: '30' }, confidence: 0.95 })
  assert.equal(t.text, 'Set the PC volume to 30', 'the command goes too: the brain takes its normal road when a check fails')
  assert.equal(t.readyAt, clock.t + pack.timing.holdLowS, 'low risk: it goes at once')
  assert.equal(last(lines(m.c)).quick, 'ubuntu_control.set_volume', 'the line record names the pick')
  assert.equal(last(lines(m.c)).risk, 'low')
}))

test('a_risky_verdict_or_a_pack_risky_word_never_carries_a_pick', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi PC band kar do', va('Shut down the PC', { tool: 'ubuntu_control.power', device: 'pc', args: { action: 'shutdown' } }, { risk: 'high', say: 'PC बंद कर रहा हूँ।' })],
    // the judge said low, but "send" is a pack risky word (rules.isRisky): held, and the pick dropped
    ['Nandi Rahul ko link bhejo', va('Send Rahul the link', { tool: 'android.open_url', device: 'phone', args: { url: 'https://example.invalid' } })],
    ['Nandi fan on karo', va('Turn on the fan', { tool: 'home.intent__HassTurnOn', device: 'home', args: { name: 'fan' } }, { risk: '' })],   // no risk said
  ]))
  const b = brainMode(s, m, clock)
  for (const l of ['Nandi PC band kar do', 'Nandi Rahul ko link bhejo', 'Nandi fan on karo']) {
    await m.c.handle(heard(l))
    clock.advance(5)
  }
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 3)
  assert.deepEqual(b.tl.tasks.map(t => t.quick), [null, null, null])
  assert.deepEqual(b.tl.tasks.map(t => t.readyAt - t.created), [hold, hold, hold], 'all held (the first after its spoken ack)')
  assert.deepEqual(lines(m.c).map(l => [l.risk, l.quick]), [['high', ''], ['high', ''], ['high', '']])
}))

test('only_a_quick_command_carries_a_pick_a_question_or_a_correction_does_not', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi PC pe kya chal raha hai', va("What's playing on the PC?", { tool: 'ubuntu_control.now_playing', device: 'pc', args: {} }, { kind: 'question' })],
    ['nahi PC ka volume 30', va('Set the PC volume to 30', PICK, { kind: 'correction' })],
    ['Nandi PC ka volume 30 kar do', va('Set the PC volume to 30', PICK)],
  ]))
  const b = brainMode(s, m, clock)
  for (const l of ['Nandi PC pe kya chal raha hai', 'nahi PC ka volume 30']) {
    await m.c.handle(heard(l))
    clock.advance(pack.brain.timing.duplicateS + 1)
  }
  await s.advanceUntilIdle()
  assert.deepEqual(b.tl.tasks.map(t => [t.text, t.quick]), [["What's playing on the PC?", null], ['Set the PC volume to 30', null]], 'both become tasks, neither a quick one')
  await m.c.handle(heard('Nandi PC ka volume 30 kar do'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.tl.tasks[2].quick, { ...PICK, confidence: 0.95 })
}))

test('a_pick_rides_only_when_the_judge_says_it_does_his_whole_line', () => runTest(async (s) => {
  // spec L-022: "PC pe YouTube kholo aur koi bhajan chala do" is more than "open YouTube": the full brain does it
  const clock = new Clock()
  const judged = (covers) => Verdict.parse(JSON.stringify({ to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: `Volume ${covers}`,
    lang: 'en', risk: 'low', action: { tool: PICK.tool, device: 'pc', args: [{ name: 'percent', value: '30' }] }, ...(covers === 'absent' ? {} : { covers }), effort: 'auto' }))
  const said = ['all', 'part', 'none', 'absent', ' ALL ', 'most', 7]
  const m = make(s, clock, verdictMap(said.map((c, i) => [`Nandi line ${i}`, judged(c)])))
  const b = brainMode(s, m, clock)
  for (const i of said.keys()) { await m.c.handle(heard(`Nandi line ${i}`)); clock.advance(5) }
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, said.length, 'every command still goes to the brain')
  assert.deepEqual(b.tl.tasks.map(t => t.quick != null), [true, false, false, true, true, false, false])
  assert.deepEqual(lines(m.c).map(l => l.quick !== ''), [true, false, false, true, true, false, false], 'the line record names only a pick that rode')
}))

test('a_pick_without_a_device_or_args_still_rides_and_a_verdict_without_action_sends_none', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi kya baj raha hai PC pe', va("What's playing on the PC?", { tool: 'ubuntu_control.now_playing' })],
    ['Nandi lights off', vr('', 'Turn off the lights', 'low')],
  ]))
  const b = brainMode(s, m, clock)
  await m.c.handle(heard('Nandi kya baj raha hai PC pe'))
  clock.advance(5)
  await m.c.handle(heard('Nandi lights off'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.tl.tasks.map(t => t.quick), [{ tool: 'ubuntu_control.now_playing', device: '', args: {}, confidence: 0.95 }, null])
  assert.deepEqual(lines(m.c).map(l => l.quick), ['ubuntu_control.now_playing', ''])
}))

test('the_judge_sees_the_brains_quick_actions_in_its_context', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, () => vr('', 'Turn on the fan', 'low'))
  brainMode(s, m, clock)
  let text = ''
  m.c.quickActions = () => text
  await m.c.handle(heard('Nandi fan on karo'))
  assert.ok(!m.judge.calls[0].render().includes('quick_actions'), 'none known: the context is as before')
  text = 'QUICK ACTIONS (one per line: domain.tool on devices — label; args):\n- home.intent__HassTurnOn on home — turn something on; args: name text (required)'
  clock.advance(5)
  await m.c.handle(heard('Nandi pankha chala do'))
  const r = m.judge.calls[1].render()
  assert.ok(r.includes(`\nquick_actions:\n${text}\nrecent:\n`), r)
  assert.ok(r.indexOf('brain: connected\ntasks: ') < r.indexOf('quick_actions:'), 'after the brain line, before recent')
  m.c.quickActions = () => { throw new Error('storage gone') }
  clock.advance(5)
  await m.c.handle(heard('Nandi fan chalao'))
  assert.ok(!m.judge.calls[2].render().includes('quick_actions'), 'a failing getter never loses the line')
  assert.equal(m.judge.calls.length, 3)
}))

test('the_judge_reads_the_right_words_and_the_brain_gets_his_as_heard', () => runTest(async (s) => {        // spec L-031
  const clock = new Clock()
  const m = make(s, clock, () => vr('', 'Open Bhringi', 'low'))
  const b = brainMode(s, m, clock)
  m.c.correct = text => text.replace('Brinki', 'Bhringi')
  await m.c.handle(heard('Nandi open Brinki'))
  clock.advance(5)
  await m.c.handle(heard('Nandi show me the fan'))
  m.c.correct = () => { throw new Error('no list') }
  clock.advance(5)
  await m.c.handle(heard('Nandi open Brinki again'))
  assert.deepEqual(m.judge.calls.map(c => /NEW LINE: "(.*)"$/.exec(c.render())[1]),
    ['Nandi open Bhringi', 'Nandi show me the fan', 'Nandi open Brinki again'], 'a failing list never loses the line')
  assert.deepEqual(m.judge.calls.map(c => c.line), ['Nandi open Brinki', 'Nandi show me the fan', 'Nandi open Brinki again'])
  assert.deepEqual(lines(m.c).map(r => [r.text, r.read]),
    [['Nandi open Brinki', 'Nandi open Bhringi'], ['Nandi show me the fan', undefined], ['Nandi open Brinki again', undefined]], 'the record has both')
  assert.equal(b.tl.tasks[0].words, 'Nandi open Brinki')
}))

// ── spec L-021: the judge's effort level, several tasks at once ─────────
const ve = (command, effort, { risk = 'low', say = '' } = {}) => new Verdict('nandi', 'quick_command', 0.95, say, command, 'en', 0, {}, false, risk, null, effort)

test('the_judges_effort_rides_on_the_task_and_in_the_line_record', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([
    ['Nandi jaldi se fan off karo', ve('Turn off the fan', 'quick')],
    ['Nandi achhe se socho aur solar panels pe report banao', ve('Make a report on solar panels', 'deep', { say: 'ठीक है।' })],
    ['Nandi lights off', vr('', 'Turn off the lights', 'low')],                 // no effort said (an older pack)
  ]))
  const b = brainMode(s, m, clock)
  for (const l of ['Nandi jaldi se fan off karo', 'Nandi achhe se socho aur solar panels pe report banao', 'Nandi lights off']) {
    await m.c.handle(heard(l))
    clock.advance(5)
  }
  await s.advanceUntilIdle()
  assert.deepEqual(b.tl.tasks.map(t => t.effort), ['quick', 'deep', ''], 'the task carries the level; none said = nothing (the brain takes auto)')
  assert.deepEqual(lines(m.c).map(l => l.effort), ['quick', 'deep', 'auto'], 'the Live log shows the level, auto when none was said')
  assert.deepEqual(b.tl.tasks.map(t => t.readyAt - t.created), [0, 0, 0], 'effort changes no hold: that is risk\'s business')
}))

test('a_bare_cancel_stops_every_running_task', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi rehne do cancel karo sab', v('nandi', 'cancel', 0.95, '', '', 'hi')]]))
  const b = brainMode(s, m, clock)
  const ran = [running(b.tl, 'turn off the lights'), running(b.tl, 'make a report on solar panels'), running(b.tl, 'find the bills')]
  const w = b.tl.add('turn off the fan', 'fan off', 'en', { holdS: 0 })
  await m.c.handle(heard('Nandi rehne do cancel karo sab'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.link.cancelled, ran.map(t => t.id), 'the brain is asked to stop each running one')
  assert.equal(w.status, 'cancelled')
  assert.equal(last(m.voice.clips), 'cancelled')
  // "Nandi ruko" while silent: the same, by rule
  b.link.cancelled.length = 0
  for (const t of ran) t.status = 'running'
  await m.c.handle(heard('Nandi ruko'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.link.cancelled, ran.map(t => t.id))
}))

test('a_card_naming_its_task_marks_that_one_of_several', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  const a = running(b.tl, 'open YouTube on the PC')
  const c = running(b.tl, 'send Rahul the bill')
  // a card frame from the brain carries the request id of its turn, which is the Live task's id (spec L-021)
  m.c.needsYou('Allow Nandi to control the PC?', true, { id: 'p1', requestId: a.id })
  assert.deepEqual([a.status, c.status], ['needs_you', 'running'])
  m.c.needsYou('', false, { id: 'p1', outcome: 'accept' })
  assert.deepEqual([a.status, c.status], ['running', 'running'])
  // a card of another turn (typed on the screen) marks no Live task
  m.c.needsYou('Allow?', true, { id: 'p2', requestId: 'typed-turn-7' })
  assert.deepEqual([a.status, c.status], ['running', 'running'])
  m.c.needsYou('', false, { id: 'p2', outcome: 'decline' })
  // an older brain's card without an id, but with the request id the page knows: the same
  m.c.needsYou('Send to Rahul on WhatsApp?', true, { requestId: c.id })
  assert.deepEqual([a.status, c.status], ['running', 'needs_you'])
  assert.deepEqual(b.rep.notes, ['I need your OK on the screen: Send to Rahul on WhatsApp?'])
  m.c.needsYou('', false, { requestId: c.id })
  assert.deepEqual([a.status, c.status], ['running', 'running'])
  // two cards of one task: it runs on only when the last of them closes
  m.c.needsYou('Allow the PC?', true, { id: 'p3', requestId: a.id })
  m.c.needsYou('Allow the files?', true, { id: 'p4', requestId: a.id })
  assert.equal(a.status, 'needs_you')
  m.c.needsYou('', false, { id: 'p3', outcome: 'accept' })
  assert.equal(a.status, 'needs_you', 'p4 is still open for it')
  m.c.needsYou('', false, { id: 'p4', outcome: 'accept' })
  assert.equal(a.status, 'running')
}))
