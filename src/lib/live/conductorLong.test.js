// conductorLong.test.js — long listening (spec L-038): he tells something long with pauses to think; she is quiet until his ending
// words, asks once "Shall I start?", and at his yes the whole text goes to the brain as one command, like a typed one.
//
//     node --test src/lib/live/conductorLong.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { parsePack } from './pack.js'
import { HeardLine, Verdict } from './types.js'
import { Clock, brainMode, gate, heard, lines, makeConductor, pack, packText, pcMode, runTest, said, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const ON = 'Nandi, activate long listening mode'
const BIG = 'Nandi, I want to tell you a big task, listen carefully.'

/** Brain mode; m.hear(text, after): one line that ends `after` s from now; m.quiet(s): nobody speaks; read: what the small AI makes of a piece. */
function make(s, { pairs = [], read = () => ({ is: 'task', ending: '' }), sleeps = false, mode = brainMode } = {}) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap(pairs))
  Object.assign(m, mode(s, m, clock), { clock, slept: [] })
  m.judge.read = read
  if (sleeps) m.c.sleeper = async (why) => { m.slept.push(why); await m.c.fallAsleep({ stopVoice: why !== 'then' }) }
  m.hear = async (text, after = 3, line = heard) => {
    clock.advance(after)
    await m.c.handle(line(text, clock.t))
    await s.advanceUntilIdle()
    return last(lines(m.c))
  }
  m.quiet = async (secs) => { for (let i = 0; i < secs * 2; i++) { clock.advance(0.5); m.c.tick(); await s.advanceUntilIdle() } }
  m.did = () => m.tl.tasks.map(t => t.text)
  m.asked = () => m.voice.clips.filter(k => k === 'end_ask').length
  m.c.bus.subscribe((e) => { if (e.kind === 'partial') m.screen = e.text })
  m.shown = () => m.screen
  m.notices = () => m.c.bus.history.filter(e => e.kind === 'notice').map(e => e.text)
  return m
}

test('a command with three ten-second pauses arrives whole, after exactly one question', () => runTest(async (s) => {
  const m = make(s)
  const rec = await m.hear(ON)
  assert.deepEqual([rec.to, rec.what], ['nandi', 'long listening on'])
  assert.equal(m.c.mode, LiveMode.LONG)
  assert.equal(last(m.hangs), pack.timing.hangDictationMs)
  assert.deepEqual(m.voice.clips, ['dictation_start'])
  const parts = ['Open the sheet with my parts.', 'Add the new camera, two pieces.', 'Then write to Rahul that they come on Friday.', 'And put it in my calendar.']
  for (const x of parts) {
    await m.hear(x)
    await m.quiet(10)
  }
  assert.equal(m.asked(), 0, 'a pause ends nothing')
  assert.equal(m.judge.calls.length, 0, 'the judge is not asked about any of it')
  assert.equal(m.shown(), parts.join(' '), 'his screen shows all of it')
  await m.hear("That's it, now you can proceed.")
  await m.quiet(1.5)
  assert.equal(m.asked(), 0)
  await m.quiet(20)
  assert.equal(m.asked(), 1)
  assert.deepEqual(m.did(), [])
  const yes = await m.hear('Yes, you can start.')
  assert.deepEqual(m.did(), [parts.join(' ')])
  const [t] = m.tl.tasks
  assert.deepEqual([t.dictated, t.quick, t.pc, t.readyAt, t.words, t.speaker], [true, null, false, m.clock.t, parts.join(' '), null])
  assert.deepEqual([yes.what, yes.pieces, yes.command], ['long listening: started', 4, parts.join(' ')])
  assert.equal(last(m.voice.clips), 'ok')
  assert.equal(m.asked(), 1)
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.equal(last(m.hangs), pack.timing.hangMs)
  assert.equal(m.shown(), '')
}))

test('by his intention, with the first of it in the same line', () => runTest(async (s) => {
  const m = make(s)
  await m.hear(`${BIG} First open the browser.`)
  assert.equal(m.c.mode, LiveMode.LONG)
  assert.equal(m.c.long.text, 'First open the browser.')
  await m.hear('Then look for a 6S battery.')
  await m.hear("That's all.")
  await m.quiet(3)
  await m.hear('go ahead')
  assert.deepEqual(m.did(), ['First open the browser. Then look for a 6S battery.'])
}))

test('the wish needs her name or an open conversation; its name alone does not; "not for you" is respected', () => runTest(async (s) => {
  const m = make(s)
  await m.hear('I want to tell you a big task, listen carefully.')
  assert.equal(m.c.mode, LiveMode.IDLE, 'said to somebody in the room')
  await m.hear('long listening mode on')
  assert.equal(m.c.mode, LiveMode.LONG)
  m.c.endLong()
  await m.hear('I want to tell you a big task, listen carefully.')
  assert.equal(m.c.mode, LiveMode.LONG, 'they are talking')
}))

test('he goes on within two seconds: "that\'s it" belonged to what he tells', () => runTest(async (s) => {
  const m = make(s)
  await m.hear(ON)
  await m.hear("Check the motor and that's it.")
  await m.quiet(1)
  await m.hear('About the battery: order two.', 0.5)
  await m.quiet(10)
  assert.equal(m.asked(), 0)
  assert.equal(m.c.long.text, "Check the motor and that's it. About the battery: order two.")
}))

test('"no, wait" goes on; anything else is added; she asks again only after the next ending words', () => runTest(async (s) => {
  const m = make(s)
  await m.hear(ON)
  await m.hear('Open the sheet.')
  await m.hear("That's it.")
  await m.quiet(3)
  assert.equal(m.asked(), 1)
  await m.hear('No, wait.')
  assert.equal(last(m.voice.clips), 'go_on')
  await m.quiet(25)
  await m.hear('Add a row for the camera.')
  await m.quiet(60)
  assert.equal(m.asked(), 2, 'half a minute without a word: once')
  await m.hear('The Logitech one, black.')                          // no answer: more of it
  await m.quiet(100)
  assert.equal(m.asked(), 2)
  await m.hear('No, also two cables.')
  await m.hear('bas itna hi')
  await m.quiet(3)
  assert.equal(m.asked(), 3)
  await m.hear('Yes, and also tell Rahul about it')
  assert.deepEqual(m.did(), ['Open the sheet. Add a row for the camera. The Logitech one, black. No, also two cables. and also tell Rahul about it'])
}))

test('no answer for five minutes: nothing is started and nothing is lost', () => runTest(async (s) => {
  const m = make(s)
  await m.hear(ON)
  await m.hear('Open the sheet.')
  await m.hear('Add the camera.')
  await m.quiet(290)
  assert.equal(m.asked(), 1)
  assert.equal(m.c.mode, LiveMode.LONG)
  await m.quiet(15)
  assert.notEqual(m.c.mode, LiveMode.LONG)
  assert.deepEqual(m.did(), [])
  assert.equal(m.notices().length, 1)
  const rec = await m.hear('Nandi, do that long command')
  assert.deepEqual(m.did(), ['Open the sheet. Add the camera.'])
  assert.equal(m.tl.tasks[0].dictated, true)
  assert.equal(rec.back.length, 1)
  assert.equal(m.c.skipped.list().length, 0)
}))

test('nothing told: his ending words just end it', () => runTest(async (s) => {
  const m = make(s)
  await m.hear(ON)
  await m.hear("That's it.")
  await m.quiet(3)
  assert.equal(m.asked(), 0)
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.deepEqual([last(m.voice.clips), m.did(), m.notices()], ['ok', [], []])
}))

test('"cancel this" while he tells it: dropped at once when the small AI too takes it for all of it, a part of the command when not', () => runTest(async (s) => {
  let is = 'drop'
  const m = make(s, { read: x => ({ is: /cancel/i.test(x.piece ?? x) ? is : 'task', ending: '' }) })
  await m.hear(ON)
  await m.hear('Write a letter to the bank about the wrong charge.')
  await m.hear('Cancel this.')
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.deepEqual([last(m.voice.clips), m.asked(), m.did()], ['discarded', 0, []], 'no "Shall I start?" after a cancel')
  await m.hear('Nandi, do that long command.')
  assert.deepEqual(m.did(), ['Write a letter to the bank about the wrong charge.'], 'a slip can be mended, without the cancel in it')

  is = 'task'
  await m.hear(ON)
  await m.hear('Look in my calendar for the meeting at five, and')
  await m.hear('cancel it.')
  await m.hear("That's it.")
  await m.quiet(3)
  await m.hear('Yes')
  assert.equal(last(m.did()), 'Look in my calendar for the meeting at five, and cancel it.')
}))

test('cancel drops it, but a slip can be mended; "remove the last one" takes a piece back; "one minute" is not kept', () => runTest(async (s) => {
  const m = make(s)
  await m.hear(ON)
  await m.hear('Open the sheet.')
  await m.hear('Delete all rows.')
  await m.hear('remove the last one')
  await m.hear('one minute')
  assert.equal(m.c.long.text, 'Open the sheet.')
  assert.equal(last(m.voice.clips), 'removed')
  await m.hear('Cancel the old order.')
  assert.equal(m.c.mode, LiveMode.LONG, 'that is a part of what he tells')
  await m.hear('Nandi, cancel this command.')
  assert.equal(last(m.voice.clips), 'discarded')
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.deepEqual(m.did(), [])
  await m.hear('Nandi, do that long command')
  assert.deepEqual(m.did(), ['Open the sheet. Cancel the old order.'])
}))

test('"that\'s it, start, and then you can sleep": asked, started, asleep', () => runTest(async (s) => {
  const m = make(s, { sleeps: true })
  await m.hear(ON)
  await m.hear('Open the sheet.')
  await m.hear("That's it, start, and then you can sleep.")
  assert.deepEqual(m.slept, [], 'not before he said yes')
  await m.quiet(3)
  assert.equal(m.asked(), 1)
  await m.hear('yes')
  assert.deepEqual(m.did(), ['Open the sheet.'])
  await m.quiet(12)
  assert.deepEqual(m.slept, ['then'])
}))

test('"that\'s it" … "Nandi, you can sleep now": the sleep comes after the command, and still only after his yes', () => runTest(async (s) => {
  const m = make(s, { sleeps: true })
  await m.hear(ON)
  await m.hear('Open the sheet.')
  await m.hear("That's it.")
  await m.hear('Nandi, you can sleep now.', 1.5)
  assert.deepEqual([m.slept, m.c.mode], [[], LiveMode.LONG])
  await m.quiet(3)
  assert.equal(m.asked(), 1)
  await m.hear('yes')
  assert.deepEqual(m.did(), ['Open the sheet.'])
  await m.quiet(12)
  assert.deepEqual(m.slept, ['then'])
}))

test('"Nandi, you can sleep now" in the middle: asleep at once, his words are kept', () => runTest(async (s) => {
  const m = make(s, { sleeps: true })
  await m.hear(ON)
  await m.hear('Open the sheet.')
  await m.hear('Nandi, you can sleep now.')
  assert.deepEqual(m.slept, ['rule'])
  assert.deepEqual(m.c.skipped.list().map(x => x.rec.text), ['Open the sheet.'])
  assert.equal(m.c.long, null)
}))

test('a call in the middle: quiet, and after it he goes on where he was', () => runTest(async (s) => {
  const m = make(s)
  await m.hear(ON)
  await m.hear('Open the sheet.')
  await m.c.fallAsleep({ forCall: true })
  m.clock.advance(900)
  assert.deepEqual([m.c.mode, m.notices()], [LiveMode.IDLE, []])
  m.c.wake('call')
  assert.equal(m.c.mode, LiveMode.LONG)
  assert.equal(m.shown(), 'Open the sheet.')
  await m.quiet(10)
  await m.hear('Add the camera.')
  await m.hear("That's it.")
  await m.quiet(3)
  await m.c.fallAsleep({ forCall: true })                          // the call came with the question open
  m.c.wake('call')
  await m.quiet(3)
  assert.equal(m.asked(), 2, 'asked once more')
  await m.hear('yes')
  assert.deepEqual(m.did(), ['Open the sheet. Add the camera.'])

  await m.hear(ON)
  await m.hear('Something else.')
  await m.c.fallAsleep({ forCall: true })
  m.c.wake('button')                                              // he needs her during the call
  assert.notEqual(m.c.mode, LiveMode.LONG)
  assert.deepEqual(m.c.skipped.list().map(x => x.rec.text), ['Something else.'])
}))

test('another voice is left out; one too short to know is kept, and its yes counts', () => runTest(async (s) => {
  const m = make(s)
  const voice = (text, at) => new HeardLine(text, 'en', at - 1, at, 200, new Int16Array(16000).fill(1))
  const is = {}
  m.c.voiceGate = gate(is)
  await m.hear(ON, 3, voice)
  is['And the news at nine.'] = { verdict: 'other', score: 0.05 }
  is['two pieces'] = { verdict: 'short', score: 0.2 }
  is.yes = { verdict: 'short', score: 0.01 }                         // one word: its voice says nothing
  await m.hear('Add the new camera,', 3, voice)
  const tv = await m.hear('And the news at nine.', 3, voice)
  assert.deepEqual([tv.to, tv.what], ['skip', "not the owner's voice"])
  await m.hear('two pieces', 3, voice)
  assert.equal(m.shown(), 'Add the new camera, two pieces')
  await m.hear("That's it.", 3, voice)
  await m.quiet(3)
  await m.hear('And the news at nine.', 3, voice)
  assert.deepEqual(m.did(), [], 'the TV starts nothing')
  await m.hear('yes', 3, voice)
  assert.deepEqual(m.did(), ['Add the new camera, two pieces'])
  assert.equal(m.tl.tasks[0].speaker, null, 'one piece was surely his')
}))

test('never surely his voice: the brain is told, and lets only harmless things through', () => runTest(async (s) => {
  const m = make(s)
  const voice = (text, at) => new HeardLine(text, 'en', at - 1, at, 200, new Int16Array(16000).fill(1))
  m.c.voiceGate = { async check() { return { verdict: 'short', score: 0.25 } } }
  m.c.openTalk()
  for (const x of [ON, 'Open the sheet.', "That's it."]) await m.hear(x, 3, voice)
  assert.equal(m.c.mode, LiveMode.LONG)
  await m.quiet(3)
  await m.hear('yes', 3, voice)
  assert.deepEqual(m.did(), ['Open the sheet.'])
  assert.deepEqual(m.tl.tasks[0].speaker, { verdict: 'unsure', score: 0.25, via: 'voice' })
}))

test('ending words no list knows: a small AI reads the piece; a wrong guess can cost a question, never his words', () => runTest(async (s) => {
  const reads = { 'Mail it to Rahul, that wraps it up': { is: 'done', ending: 'that wraps it up' }, 'forget the whole idea then': { is: 'drop', ending: '' },
    'go for it champ': { is: 'done', ending: '' }, 'I was not through': { is: 'more', ending: '' } }
  const m = make(s, { read: ask => reads[ask.piece] ?? { is: 'task', ending: '' } })
  await m.hear(ON)
  await m.hear('Write the report.')
  await m.hear('Mail it to Rahul, that wraps it up')
  assert.deepEqual(last(m.judge.longs), { now: 'telling', before: 'Write the report.', piece: 'Mail it to Rahul, that wraps it up' })
  await m.quiet(3)
  assert.equal(m.asked(), 1)
  await m.hear('I was not through')
  assert.equal(last(m.judge.longs).now, 'asked')
  assert.equal(last(m.voice.clips), 'go_on')
  await m.hear('forget the whole idea then')
  await m.quiet(3)
  assert.equal(m.asked(), 2, 'not dropped on a guess: she asks')
  await m.hear('go for it champ')
  assert.deepEqual(m.did(), ['Write the report. Mail it to Rahul forget the whole idea then'])
}))

test('the small AI fails or is slow: every piece is a part of what he tells', () => runTest(async (s) => {
  const m = make(s, { read: () => null })
  await m.hear(ON)
  await m.hear('Write the report.')
  m.judge.long = (ask, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('late'))))
  await m.hear('Mail it to Rahul.')
  assert.equal(m.c.long.reading, false)
  assert.equal(m.c.long.text, 'Write the report. Mail it to Rahul.')
  await m.hear("That's it.")
  await m.quiet(3)
  assert.equal(m.asked(), 1)
}))

test('results, cards and Dak wait while he tells it; a stop word is a part of it', () => runTest(async (s) => {
  const m = make(s)
  const t = m.tl.add('turn off the lights', 'lights off', 'en', { holdS: 0 })
  await m.hear(ON)
  m.tl.finish(t, 'done', { answer: 'The lights are off.' })
  await m.quiet(10)
  assert.deepEqual(m.voice.said, [])
  m.c.onPartial('stop')
  await m.hear('Stop the music at nine.')
  assert.equal(m.c.long.text, 'Stop the music at nine.')
  await m.hear("That's it.")
  await m.quiet(3)
  await m.hear('yes')
  await m.quiet(10)
  assert.equal(m.voice.said.length, 1, 'now')
}))

test('the judge says long_plan: an announcement begins it, a whole command goes to the brain at once', () => runTest(async (s) => {
  const WHOLE = 'Nandi, go through the shops one by one, compare them, make a table and send it to me'
  const COMING = 'Nandi, get ready, there is quite a lot coming'
  const pairs = [[WHOLE, new Verdict('nandi', 'long_plan', 0.9, 'Okay.', '', 'en', 0, {}, false, 'low')], [COMING, v('nandi', 'long_plan', 0.9)],
    ['Nandi, about this listening mode you have', v('nandi', 'chat', 0.9, 'Sure.')]]
  const m = make(s, { pairs, read: ask => ({ is: ask.piece === WHOLE ? 'task' : ask.piece === COMING ? 'announces' : 'task', ending: '' }) })
  await m.hear(COMING)
  assert.deepEqual([m.c.mode, m.c.long.text, m.did()], [LiveMode.LONG, '', []])
  m.c.endLong()
  const rec = await m.hear(WHOLE)
  assert.notEqual(m.c.mode, LiveMode.LONG)
  assert.deepEqual([rec.what, m.did(), m.tl.tasks[0].dictated, m.tl.tasks[0].quick], ['quick_command', [WHOLE], true, null])
  assert.equal(m.tl.tasks[0].readyAt > m.clock.t, true, '"send" is risky: it is held for a moment like any other')
  await m.hear('Nandi, about this listening mode you have')
  assert.deepEqual([m.c.mode === LiveMode.LONG, last(m.voice.said)], [false, 'Sure.'])
}))

test('switched off, or an older pack: nothing begins, a long command still goes to the brain', () => runTest(async (s) => {
  const TEXT = 'Nandi, listen carefully, there is quite a lot coming'
  const m = make(s, { pairs: [[ON, v('nandi', 'chat', 0.9, 'Sure.')], [TEXT, v('nandi', 'long_plan', 0.9)]], read: () => ({ is: 'announces', ending: '' }) })
  m.c.canLong = false
  await m.hear(ON)
  await m.hear(TEXT)
  assert.notEqual(m.c.mode, LiveMode.LONG)
  assert.deepEqual([m.did(), m.tl.tasks[0].dictated], [[TEXT], true])
  const raw = JSON.parse(packText)
  delete raw.words.long
  delete raw.judge.long_system
  assert.deepEqual([parsePack(raw).words.long, parsePack(raw).judge.long], [null, null])
}))

test('in the PC agent mode: what he tells is for Nandi, and the PC agent is still on after it', () => runTest(async (s) => {
  const m = make(s, { mode: pcMode })
  await m.hear('Nandi, activate the PC agent')
  assert.equal(m.c.pcOn, true)
  await m.hear(ON)
  await m.hear('Open the browser.')
  await m.hear("That's it.")
  await m.quiet(3)
  await m.hear('yes')
  assert.deepEqual(m.tl.tasks.map(t => [t.text, t.pc]), [['Open the browser.', false]])
  assert.equal(m.c.pcOn, true)
}))
