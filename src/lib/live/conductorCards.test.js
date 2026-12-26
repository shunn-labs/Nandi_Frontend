// Spec L-017, cards asked aloud: the brain (Munshi) picks the one device that asks about a card, and the words. The page
// tells Live each card by its id, and hands it the question; Live says it, hears his answer, and gives it to the
// brain's door with the card's name. Cards told without an id (an older brain) work as before: conductorDoor.test.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePack } from './pack.js'
import { HeardLine } from './types.js'
import { Clock, doorMode, gate, heard, lines, makeConductor, pack, packText, runTest, running, said, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const ASK = 'Shall I let Rahul know you are running late?'
const DONE = { status: 'answered', say: 'Okay, telling Rahul.', card: { id: 'p1', outcome: 'accept' } }

/** Brain mode with the door, his voice always known; the card p1 is open since the clock's start. */
function rig(s, answers = () => null, { verdicts = () => null, voices = {}, card = true } = {}) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdicts)
  const b = doorMode(s, m, clock, answers)
  m.c.voiceGate = gate(voices)
  const at = (text, ago = 0) => said(text, clock.t - ago)          // a one-second line that ended `ago` seconds ago
  const pass = async (sec) => {                                    // time goes by, a tick every 250 ms
    for (let t = 0; t < sec; t += 0.25) {
      clock.advance(0.25)
      m.c.tick()
      await s.runCurrent()
    }
  }
  if (card) m.c.needsYou('Send to Rahul on WhatsApp', true, { id: 'p1' })
  return { clock, m, b, at, pass, c: m.c }
}

/** Nandi asks about the card, and has finished saying it. */
async function asked(r, card = { id: 'p1', say: ASK, listen_s: 20 }) {
  r.c.needsYou('Send to Rahul on WhatsApp', true, card)
  await r.pass(0.5)
  r.c.onSaid(card.say, 'voice')
  assert.equal(last(r.m.voice.said), card.say)
  r.clock.advance(2)
}

// ── the question ────────────────────────────────────────────────────────

test('a_card_is_asked_in_the_brains_words_and_never_in_the_packs', () => runTest(async (s) => {
  const r = rig(s)
  await r.pass(6)
  assert.deepEqual(r.m.voice.said, [], 'a card without a question: nothing is said')
  assert.equal(r.b.rep.notes.length, 0, 'no "I need your OK on the screen"')
  r.c.needsYou('Send to Rahul on WhatsApp', true, { id: 'p1', say: ASK, listen_s: 20 })
  await r.pass(0.5)
  assert.deepEqual(r.m.voice.said, [ASK], 'also for a card of a typed command: Live itself has no task here')
  await r.pass(10)
  assert.equal(r.m.voice.said.length, 1, 'once')
  assert.equal(r.c.mode, 'talking', 'his answer needs no name')
}))

test('it_waits_until_nobody_talks_then_comes_before_the_results', () => runTest(async (s) => {
  const r = rig(s)
  const t = r.b.tl.add('Turn off the lights', 'lights off', 'en', { holdS: 0 })
  t.status = 'running'
  r.b.tl.running.add(t)
  r.b.tl.finish(t, 'done', { answer: 'The lights are off.' })
  r.c.onUserTalking(true)
  r.c.needsYou('Send to Rahul on WhatsApp', true, { id: 'p1', say: ASK, listen_s: 20 })
  await r.pass(4)
  assert.deepEqual(r.m.voice.said, [], 'he is talking')
  r.c.onUserTalking(false)
  await r.pass(0.25)
  assert.deepEqual(r.m.voice.said, [])
  await r.pass(0.5)
  assert.deepEqual(r.m.voice.said, [ASK], 'half a second of quiet is enough')
  await r.pass(15)
  assert.deepEqual(r.m.voice.said, [ASK], 'the result waits for his answer')
  await r.pass(8)
  assert.deepEqual(r.m.voice.said, [ASK, 'The lights are off.'], 'his time is over: now it is told')
}))

test('not_in_a_call_and_not_in_a_dictation_and_too_late_is_dropped', () => runTest(async (s) => {
  const r = rig(s)
  r.c.setBusy(true)
  r.c.needsYou('', true, { id: 'p1', say: ASK, listen_s: 20 })
  await r.pass(10)
  assert.deepEqual(r.m.voice.said, [])
  r.c.setBusy(false)
  await r.pass(0.5)
  assert.deepEqual(r.m.voice.said, [ASK], 'the call is over within its time')
  r.c.startDictation('Plan for tomorrow')
  r.c.needsYou('', true, { id: 'p1', n: 2, say: 'Still want Rahul to know?', listen_s: 20 })
  await r.pass(29)
  r.c.endDictation()
  await r.pass(1)
  assert.deepEqual(r.m.voice.said, [ASK], '28 s later the brain has given the turn away: not said any more')
}))

test('closing_one_card_leaves_the_others_and_a_closed_one_is_not_asked', () => runTest(async (s) => {
  const r = rig(s, () => ({ status: 'answered', say: 'Okay, that photo it is.', card: { id: 'p2', outcome: 'accept' } }))
  const t = running(r.b.tl)
  r.c.needsYou('Send the photo to Priya', true, { id: 'p2' })
  assert.equal(t.status, 'needs_you')
  r.c.needsYou('', false, { id: 'p1', outcome: 'accept' })
  assert.equal(t.status, 'needs_you', 'the other card still waits')
  r.c.needsYou('', true, { id: 'p1', say: ASK, listen_s: 20 })      // it crossed the closing on its way
  await r.pass(3)
  assert.deepEqual(r.m.voice.said, [], 'never asked about a closed card')
  await r.c.handle(r.at('yes send the photo'))
  await s.runCurrent()
  assert.equal(r.b.door.calls.length, 1, 'p2 can still be answered')
  assert.deepEqual(r.m.voice.said, ['Okay, that photo it is.'])
  assert.equal(t.status, 'running', 'no card left: the task runs on')
}))

test('a_tap_while_nandi_asks_ends_her_line', () => runTest(async (s) => {
  const r = rig(s)
  r.c.needsYou('', true, { id: 'p1', say: ASK, listen_s: 20 })
  await r.pass(0.5)
  r.m.voice.speaking = true
  r.c.needsYou('', false, { id: 'p1', outcome: 'accept' })
  assert.equal(r.m.voice.stopped, 1)
  assert.equal(r.c.asking, false)
}))

test('no_dak_offer_between_the_question_and_his_answer', () => runTest(async (s) => {
  const r = rig(s)
  await asked(r)
  assert.equal(r.c.offer({ offer_id: 'o1', text: 'I have something for you.', headlines: [], wait_s: 60 }), true)
  await r.pass(12)
  assert.deepEqual(r.m.voice.said, [ASK])
  await r.pass(12)
  assert.deepEqual(r.m.voice.said, [ASK, 'I have something for you.'])
}))

// ── his answer ──────────────────────────────────────────────────────────

test('a_whole_sentence_goes_to_the_door_with_the_card_and_her_words_come_from_the_brain', () => runTest(async (s) => {
  const words = 'oh yes of course you can go ahead and tell him that, I am still stuck in this traffic'
  const r = rig(s, f => (f.words === words ? DONE : null))
  await asked(r)
  await r.c.handle(r.at(words))
  await s.runCurrent()
  assert.equal(r.b.door.calls.length, 1, '18 words')
  assert.deepEqual([r.b.door.calls[0].card, r.b.door.calls[0].speaker.verdict], ['p1', 'owner'])
  assert.deepEqual(r.m.voice.said, [ASK, 'Okay, telling Rahul.'], "the brain's words, not the pack's")
  assert.equal(last(lines(r.c)).what, 'door: answered')
  assert.equal(r.c.cards.size, 0, 'closed here at once, before the screen says so')
  const long = Array.from({ length: 45 }, () => 'word').join(' ')
  r.c.needsYou('Call Priya', true, { id: 'p3' })
  r.clock.advance(5)
  await r.c.handle(r.at(long))
  assert.equal(r.b.door.calls.length, 1, 'over 40 words is no answer')
}))

test('haan_over_the_end_of_the_question_answers_it', () => runTest(async (s) => {
  const r = rig(s, f => (f.words === 'haan' ? DONE : null))
  await asked(r)
  r.m.voice.speaking = true                                         // still on her last word
  r.m.voice.echoTexts = [ASK]
  await r.c.handle(r.at('haan'))
  await s.runCurrent()
  assert.equal(r.b.door.calls.length, 1)
  assert.equal(r.m.voice.stopped, 1)
  assert.equal(last(r.m.voice.said), 'Okay, telling Rahul.')
}))

test('haan_to_something_else_nandi_said_does_not_answer_the_card', () => runTest(async (s) => {
  const r = rig(s, () => DONE)
  await asked(r)
  await r.pass(22)                                                  // his time is over; a result is told
  r.m.voice.echoTexts = [ASK, 'The lights are off.']
  await r.c.handle(r.at('haan'))
  r.m.voice.speaking = true
  await r.c.handle(r.at('theek hai'))
  assert.equal(r.b.door.calls.length, 0, 'a nod to the result')
  r.m.voice.speaking = false
  await r.c.handle(r.at('yes tell Rahul'))
  assert.equal(r.b.door.calls.length, 1, 'more than a nod: the brain decides')
}))

test('mat_karo_and_cancel_answer_the_question_and_are_no_stop', () => runTest(async (s) => {
  for (const words of ['mat karo', 'cancel', 'rehne do', 'nahi nahi']) {
    const r = rig(s, () => ({ status: 'answered', say: 'Okay, leaving it.', card: { id: 'p1', outcome: 'decline' } }))
    const t = running(r.b.tl)
    await asked(r)
    r.m.voice.speaking = true
    r.c.onPartial(words)                                            // her voice stops at once, as ever
    await s.runCurrent()
    assert.equal(r.m.voice.stopped, 1, words)
    r.clock.advance(0.5)
    await r.c.handle(r.at(words))
    await s.runCurrent()
    assert.deepEqual(r.b.door.calls.map(f => [f.words, f.card]), [[words, 'p1']])
    assert.equal(last(r.m.voice.said), 'Okay, leaving it.')
    assert.deepEqual(r.b.link.cancelled, [], 'no work is stopped')
    assert.equal(t.status, 'running')
  }
}))

test('a_stop_the_brain_has_no_use_for_still_stops_her_voice_or_the_work', () => runTest(async (s) => {
  const r = rig(s)
  const t = running(r.b.tl)
  await asked(r)
  await r.c.handle(r.at('Nandi, ruko'))
  await s.runCurrent()
  assert.equal(r.b.door.calls.length, 1, 'asked first')
  assert.deepEqual(r.b.link.cancelled, [t.id], 'then as before')
  assert.equal(last(lines(r.c)).what, 'cancel')
}))

test('another_voice_answers_nothing_but_may_still_stop_nandi', () => runTest(async (s) => {
  const other = { verdict: 'other', score: 0.1 }
  const r = rig(s, () => DONE, { voices: { 'haan bhej do': other, 'mat karo': other } })
  await asked(r)
  await r.c.handle(r.at('haan bhej do'))
  r.m.voice.speaking = true
  await r.c.handle(r.at('mat karo'))
  await s.runCurrent()
  assert.equal(r.b.door.calls.length, 0)
  assert.equal(r.m.voice.stopped, 1)
  assert.equal(r.c.cards.size, 1, 'the card still waits')
}))

test('a_sentence_that_began_before_the_card_is_a_command', () => runTest(async (s) => {
  const r = rig(s, () => DONE, { card: false, verdicts: verdictMap([['turn on the fan', v('nandi', 'quick_command', 0.95, 'Okay.', 'Turn on the fan')]]) })
  running(r.b.tl)
  r.clock.advance(5)
  const line = r.at('turn on the fan')                              // one second long
  r.clock.t -= 0.5
  r.c.needsYou('Send to Rahul on WhatsApp', true, { id: 'p1' })      // the card came up in the middle of it
  r.clock.t += 0.5
  await r.c.handle(line)
  assert.equal(r.b.door.calls.length, 0)
  assert.equal(r.m.judge.calls.length, 1)
}))

test('she_asked_something_back_and_his_next_line_is_for_that_card', () => runTest(async (s) => {
  const back = 'Which Rahul: Sharma or Verma?'
  const r = rig(s, f => (f.words === 'call him' ? { status: 'ask', say: back, about: 'p2', listenS: 20 } : { ...DONE, card: { id: 'p2', outcome: 'accept' } }))
  r.c.needsYou('Call which one?', true, { id: 'p2' })
  await asked(r)
  await r.c.handle(r.at('call him'))
  await s.runCurrent()
  assert.equal(last(r.m.voice.said), back)
  r.c.onSaid(back, 'voice')
  r.clock.advance(3)
  await r.c.handle(r.at('Sharma'))
  await s.runCurrent()
  assert.deepEqual(r.b.door.calls.map(f => f.card), ['p1', 'p2'])
  assert.equal(r.c.asking, false)
  assert.equal(r.c.cards.size, 1, 'the first card still waits')
}))

test('haiku_starts_beside_the_door_so_a_command_loses_no_time', () => runTest(async (s) => {
  const words = 'turn off the lights in the hall'
  const r = rig(s, () => null, { verdicts: verdictMap([[words, v('nandi', 'quick_command', 0.95, 'Okay.', 'Turn off the hall lights')]]) })
  await asked(r)
  let judged = -1
  r.b.door.answers = () => { judged = r.m.judge.calls.length; return null }
  await r.c.handle(r.at(words))
  await s.runCurrent()
  assert.equal(judged, 1, 'already asked when the door is')
  assert.equal(r.m.judge.calls.length, 1, 'and only once')
  assert.equal(r.b.tl.tasks.length, 1)
  assert.equal(r.c.cards.size, 1, 'the card waits on')
  await r.c.handle(r.at('yes send it'))
  assert.equal(r.m.judge.calls.length, 2, 'a short line: the door alone, then (it said none) Haiku')
}))

test('new_words_that_replaced_the_card_run_as_the_command', () => runTest(async (s) => {
  const words = 'no wait, tell Priya that I am late instead'
  const changed = { status: 'none', card: { id: 'p1', outcome: 'changed' } }
  const good = v('nandi', 'quick_command', 0.4, 'Okay, Priya.', 'Tell Priya on WhatsApp that he is late')
  for (const [verdict, want] of [[good, 'Tell Priya on WhatsApp that he is late'], [v('person', 'none', 0.9), words], [null, words]]) {
    const r = rig(s, () => changed, { verdicts: () => verdict })
    r.m.judge.fail = verdict == null
    await asked(r)
    await r.c.handle(r.at(words))
    await s.runCurrent()
    assert.deepEqual(r.b.tl.tasks.map(t => t.text), [want], 'the card is gone for these words: they do run')
    assert.equal(r.c.cards.size, 0)
  }
}))

/** He says yes to p1 (the page closes the card too), and goes on `gap` seconds later. */
async function goesOn(r, words, gap = 1.5) {
  await asked(r)
  await r.c.handle(r.at('yes I allow it'))
  await r.pass(0.25)
  r.c.needsYou('', false, { id: 'p1', outcome: 'accept' })
  r.clock.advance(gap)
  await r.c.handle(r.at(words))
}

test('the_rest_of_his_sentence_is_for_the_card_he_has_just_answered', () => runTest(async (s) => {
  const again = v('nandi', 'quick_command', 0.95, '', 'Send Rahul a WhatsApp saying you are running late (confirmed)')
  const r = rig(s, f => (f.words === 'yes I allow it' ? DONE : { status: 'answered', say: '' }), { verdicts: () => again })
  await goesOn(r, 'you can proceed')
  await s.runCurrent()
  assert.deepEqual(r.b.door.calls.map(f => [f.words, f.card]), [['yes I allow it', 'p1'], ['you can proceed', 'p1']])
  assert.deepEqual(r.m.voice.said, [ASK, DONE.say], 'nothing more is said')
  assert.equal(r.b.tl.tasks.length, 0, 'and it is no second command')
  assert.equal(last(lines(r.c)).what, 'door: answered')
}))

test('a_new_command_just_after_his_answer_runs', () => runTest(async (s) => {
  const words = 'turn off the lights in the hall'
  const r = rig(s, f => (f.words === 'yes I allow it' ? DONE : null), { verdicts: verdictMap([[words, v('nandi', 'quick_command', 0.95, 'Okay.', 'Turn off the hall lights')]]) })
  await goesOn(r, words)
  await s.runCurrent()
  assert.equal(r.b.door.calls.length, 2, 'the brain had no use for it')
  assert.deepEqual(r.b.tl.tasks.map(t => t.text), ['Turn off the hall lights'])
  assert.equal(r.m.judge.calls.filter(c => c.line === words).length, 1, 'Haiku started beside the door, once')
  r.clock.advance(20)
  await r.c.handle(r.at(words))
  assert.equal(r.b.door.calls.length, 2, 'later the door is not asked any more')
}))

test('after_words_that_replaced_a_card_nothing_is_for_that_card', () => runTest(async (s) => {
  const r = rig(s, () => ({ status: 'none', card: { id: 'p1', outcome: 'changed' } }),
    { verdicts: () => v('nandi', 'quick_command', 0.95, 'Okay.', 'Tell Priya instead') })
  await asked(r)
  await r.c.handle(r.at('no, tell Priya instead'))
  await s.runCurrent()
  r.clock.advance(1.5)
  await r.c.handle(r.at('that I am late'))
  assert.equal(r.b.door.calls.length, 1)
}))

test('with_another_card_open_the_brain_decides_which_one_he_means', () => runTest(async (s) => {
  const r = rig(s, f => (f.words === 'yes I allow it' ? DONE : { status: 'answered', say: '' }))
  r.c.needsYou('Send the photo to Priya', true, { id: 'p2' })
  await goesOn(r, 'you can proceed')
  assert.deepEqual(r.b.door.calls.map(f => f.card), ['p1', ''])
  assert.equal(r.c.cards.size, 1)
}))

test('a_line_too_short_to_know_his_voice_goes_to_the_door_as_that', () => runTest(async (s) => {
  const ask = { status: 'refused', say: 'Say it in one full sentence, please.', about: 'p1', listenS: 20 }
  const r = rig(s, () => ask, { voices: { haan: { verdict: 'short', score: 0.2 } } })
  await asked(r)
  await r.c.handle(r.at('haan'))
  await s.runCurrent()
  assert.equal(r.b.door.calls[0].speaker.verdict, 'short')
  assert.equal(last(r.m.voice.said), ask.say)
  assert.equal(r.c.asking, true, 'and it listens again')
}))

test('without_voice_id_everything_works_the_same', () => runTest(async (s) => {
  const r = rig(s, () => DONE)
  r.c.voiceGate = null
  await asked(r)
  await r.c.handle(heard('haan bhej do', r.clock.t))
  await s.runCurrent()
  assert.deepEqual([r.b.door.calls[0].speaker, r.b.door.calls[0].card], [null, 'p1'])
  assert.equal(last(r.m.voice.said), 'Okay, telling Rahul.')
}))

// ── asleep ──────────────────────────────────────────────────────────────

/** Woken for the card; `slept` gets the reasons it was put to sleep with. */
function woken(s, answers) {
  const r = rig(s, answers)
  r.slept = []
  r.c.sleeper = async (reason) => { r.slept.push(reason); await r.c.fallAsleep() }
  r.c.asleep = true
  r.c.wake('card')
  return r
}

test('woken_for_a_card_it_sleeps_again_when_that_is_over', () => runTest(async (s) => {
  const r = woken(s, () => DONE)
  await asked(r)
  await r.c.handle(r.at('haan bhej do'))
  await s.runCurrent()
  r.c.needsYou('', false, { id: 'p1', outcome: 'accept' })
  await r.pass(7)
  assert.deepEqual(r.slept, [])
  await r.pass(2)
  assert.deepEqual(r.slept, ['card'])
}))

test('woken_for_a_card_nobody_answers_and_a_tv_does_not_keep_it_awake', () => runTest(async (s) => {
  const r = woken(s)
  await asked(r)
  r.c.onUserTalking(true)                                           // a TV that never stops
  await r.pass(20)
  await r.c.handle(r.at('and now the weather for the weekend'))
  await r.pass(30)
  assert.deepEqual(r.slept, ['card'])
}))

test('woken_for_a_card_and_he_goes_on_talking_it_stays_awake', () => runTest(async (s) => {
  const r = woken(s, f => (f.words === 'haan' ? DONE : null))
  r.m.judge.verdicts = verdictMap([['and what is the time', v('nandi', 'chat', 0.9, 'Ten past six.')]])
  await asked(r)
  await r.c.handle(r.at('haan'))
  await r.pass(3)
  await r.c.handle(r.at('and what is the time'))
  await r.pass(60)
  assert.deepEqual(r.slept, [])
}))

test('awake_only_for_a_card_it_takes_no_dak_offer', () => runTest(async (s) => {
  const offer = { offer_id: 'o1', text: 'I have something for you.', headlines: [], wait_s: 60 }
  const r = woken(s, () => DONE)
  await asked(r)
  assert.equal(r.c.offer(offer), false, 'he did not wake it')
  r.c.wake('word')
  assert.equal(r.c.offer(offer), true, 'now he did')
}))

test('an_ordinary_wake_never_sleeps_by_itself', () => runTest(async (s) => {
  const r = woken(s)
  r.c.wake('word')
  await asked(r)
  await r.pass(120)
  assert.deepEqual(r.slept, [])
}))

test('an_older_pack_gets_the_same_numbers', () => {
  const old = JSON.parse(packText)
  delete old.brain.voice_door.card_max_words
  delete old.brain.timing.card_quiet_s
  delete old.brain.timing.card_sleep_s
  const p = parsePack(old).brain
  assert.deepEqual([p.voiceDoor.cardMaxWords, p.timing.cardQuietS, p.timing.cardSleepS], [40, 0.5, 8])
  assert.deepEqual([pack.brain.voiceDoor.cardMaxWords, pack.brain.timing.cardQuietS, pack.brain.timing.cardSleepS, pack.brain.timing.doorS], [40, 0.5, 8, 4])
  assert.ok(new HeardLine('x', 'en', 0, 1, 0))
})
