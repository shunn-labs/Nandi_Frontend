// Spec L-025, the cards on his screen: "close the second card" is done by the brain at once, not made a task. Live asks
// the brain's door about a line that may be one, while Haiku starts on it; "screen" ends the line with a sound, "none"
// leaves it an ordinary line. A free sentence goes there once the judge says it was for Nandi and the brain can do it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePack } from './pack.js'
import { LiveMode } from './conductor.js'
import { Clock, brainMode, doorMode, gate, lines, makeConductor, onScreen, pack, packText, pcMode, runTest, said, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const LIGHTS = 'lights band karo'
const FREE = 'make the camera bigger and remove the other one'

/** Brain mode with a door whose brain can do the cards; answers(frame) → onScreen(…) or null ("none"). */
function make(s, answers = () => null, { verdicts = [], voices = {}, canScreen = true } = {}) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap([[LIGHTS, v('nandi', 'quick_command', 0.95, 'Okay.', 'turn off the lights', 'hi')], ...verdicts]))
  m.clock = clock
  m.c.voiceGate = gate(voices)
  Object.assign(m, doorMode(s, m, clock, answers))
  m.door.canScreen = canScreen
  m.sounds = []
  m.c.sound = async (kind) => { m.sounds.push(kind) }
  m.hear = async (text) => {
    await m.c.handle(said(text, clock.t))
    await s.advanceUntilIdle()
    return last(lines(m.c))
  }
  return m
}

test('a line about the cards: done at the door, a sound, and nothing else', () => runTest(async (s) => {
  const m = make(s, () => onScreen())
  const l = await m.hear('close the second card')
  assert.equal(m.door.calls.length, 1, 'asked once')
  assert.deepEqual(m.door.calls[0].about, { only: true, judged: false, talk: false, pc: false })
  assert.deepEqual([m.door.calls[0].words, m.door.calls[0].speaker.verdict], ['close the second card', 'owner'])
  assert.deepEqual(m.sounds, ['ok'])
  assert.deepEqual([m.voice.said, m.voice.clips], [[], []], 'no "okay", no report')
  assert.equal(m.tl.tasks.length, 0, 'no task')
  assert.deepEqual([l.to, l.what, l.source, l.door], ['nandi', 'screen', 'door', 'screen'])
  assert.equal(m.judge.calls.length, 1, 'Haiku had started on it')
  assert.equal(m.judge.signals[0].aborted, true, '… and was stopped')
  assert.equal(m.c.thinking, 0)
  assert.equal(m.c.meter.count('screen'), 1)
}))

test('he must know more: one sentence instead of the sound; another device did it: silence', () => runTest(async (s) => {
  const answers = { 'close card 9': onScreen('no', 'There is no card 9.'), 'close it': onScreen('') }
  const m = make(s, f => answers[f.words])
  await m.hear('close card 9')
  assert.deepEqual(m.voice.said, ['There is no card 9.'])
  await m.hear('close it')
  assert.deepEqual(m.voice.said, ['There is no card 9.'])
  assert.deepEqual(m.sounds, [])
}))

test('"none": an ordinary line, and Haiku was not asked twice', () => runTest(async (s) => {
  const m = make(s)
  const l = await m.hear(LIGHTS)
  assert.equal(m.door.calls.length, 1, '"band karo" may be about a card')
  assert.equal(m.judge.calls.length, 1, 'the early answer is used')
  assert.deepEqual(m.tl.tasks.map(t => t.text), ['turn off the lights'])
  assert.deepEqual([l.to, l.what, l.source], ['nandi', 'quick_command', 'judge'])
}))

test('a line with nothing about the cards in it never asks', () => runTest(async (s) => {
  const m = make(s, () => onScreen())
  await m.hear('what is the time')
  await m.hear('okay')
  assert.equal(m.door.calls.length, 0)
  assert.deepEqual(m.sounds, [])
}))

test('an older brain or an older pack: Live as before', () => runTest(async (s) => {
  const m = make(s, () => onScreen(), { canScreen: false })
  await m.hear(LIGHTS)
  assert.equal(m.door.calls.length, 0)
  assert.equal(m.tl.tasks.length, 1)
  const old = JSON.parse(packText)
  delete old.screen
  assert.equal(parsePack(old).screen, null)
  const n = make(s, () => onScreen())
  n.c.screenLine = null
  await n.hear(LIGHTS)
  assert.equal(n.door.calls.length, 0)
}))

test('"close it" counts when he speaks with Nandi: her name, or a conversation that runs', () => runTest(async (s) => {
  const m = make(s, () => onScreen())
  await m.hear('close it')
  await m.hear('close it')                                       // she had answered the first with a sound
  await m.hear('Nandi, close it')
  assert.deepEqual(m.door.calls.map(f => f.about.talk), [false, true, true])
  assert.equal(m.c.mode, LiveMode.TALKING)
}))

test('his voice: someone else never; too short to know is enough for the cards', () => runTest(async (s) => {
  const m = make(s, f => (f.words === 'clear the screen' ? onScreen() : null),
    { voices: { 'close the second card': { verdict: 'other', score: 0.1 }, 'clear the screen': { verdict: 'short' }, 'next song': { verdict: 'short' } } })
  assert.equal((await m.hear('close the second card')).what, "not the owner's voice")
  assert.equal(m.door.calls.length, 0)
  const l = await m.hear('clear the screen')
  assert.deepEqual([l.to, l.what], ['nandi', 'screen'])
  assert.equal(m.door.calls[0].speaker.verdict, 'short', 'the brain is told the truth')
  assert.deepEqual(m.sounds, ['ok'])
  assert.equal((await m.hear('next song')).what, 'none', '"none": the judge hears it, as a voice that is not surely his (L-028)')
  assert.equal(m.tl.tasks.length, 0)
}))

test('not in a dictation; in busy only with her name', () => runTest(async (s) => {
  const m = make(s, () => onScreen())
  m.c.startDictation('note this')
  await m.hear('next the second card')
  assert.equal(m.door.calls.length, 0)
  assert.deepEqual(m.c.draft, ['note this', 'next the second card'])
  m.c.endDictation()
  m.c.switchMode(LiveMode.BUSY)
  m.c.busyLast = m.clock.t
  await m.hear('close the second card')
  assert.equal(m.door.calls.length, 0)
  await m.hear('Nandi, close the second card')
  assert.equal(m.door.calls.length, 1)
}))

test('a stop that names a card stops nothing else, and is asked once', () => runTest(async (s) => {
  const m = make(s, f => (f.words === 'cancel the second card' ? onScreen() : null))
  const t = m.tl.add('send the report', 'send the report', 'en', { holdS: 0 })
  t.status = 'running'
  m.tl.running.add(t)
  const l = await m.hear('cancel the second card')
  assert.equal(m.door.calls.length, 1)
  assert.equal(m.door.calls[0].about.only, false, 'a job may be meant too')
  assert.equal(l.what, 'screen')
  assert.deepEqual(m.link.cancelled, [])
}))

test('while a card waits for him one question to the door covers both', () => runTest(async (s) => {
  const m = make(s, f => (f.words === 'close the second card' ? onScreen() : null))
  m.c.needsYou('Send a WhatsApp to Rahul?', true, { id: 'p-1' })
  await s.advanceUntilIdle()
  m.clock.advance(5)
  const l = await m.hear('close the second card')
  assert.equal(m.door.calls.length, 1)
  assert.deepEqual(m.door.calls[0].about, { only: false, judged: false, talk: false, pc: false })
  assert.equal(l.what, 'screen')
  await m.hear('close the sheet')
  assert.equal(m.door.calls.length, 2, '"none" is not asked again')
}))

test('a free sentence: Haiku says it was for Nandi, the brain can do it: the same door, marked judged; no "okay"', () => runTest(async (s) => {
  const free = v('nandi', 'quick_command', 0.95, 'On it.', 'make the camera bigger and remove the other one')
  free.screen = true
  const m = make(s, f => (f.about.judged ? onScreen() : null), { verdicts: [[FREE, free]] })
  const l = await m.hear(FREE)
  assert.deepEqual(m.door.calls.map(f => f.about.judged), [false, true])
  assert.deepEqual(m.door.calls[1].about, { only: true, judged: true, talk: false, pc: false })
  assert.equal(m.judge.calls.length, 1)
  assert.deepEqual([m.voice.said, m.voice.clips, m.sounds, m.tl.tasks.length], [[], [], ['ok'], 0])
  assert.deepEqual([l.to, l.what, l.door], ['nandi', 'screen', 'screen'])
}))

test('a free sentence the door leaves alone after all is an ordinary command', () => runTest(async (s) => {
  const free = v('nandi', 'quick_command', 0.95, 'On it.', FREE)
  free.screen = true
  const m = make(s, () => null, { verdicts: [[FREE, free]] })
  await m.hear(FREE)
  assert.equal(m.door.calls.length, 2)
  assert.deepEqual(m.tl.tasks.map(t => t.text), [FREE])
}))

test('… and one that was not for Nandi never reaches it', () => runTest(async (s) => {
  const other = v('person', 'none', 0.9)
  other.screen = true
  const m = make(s, f => (f.about.judged ? onScreen() : null), { verdicts: [[FREE, other]] })
  const l = await m.hear(FREE)
  assert.deepEqual(m.door.calls.map(f => f.about.judged), [false], 'only the first look, by the rules')
  assert.equal(l.to, 'person')
  assert.deepEqual(m.sounds, [])
}))

test('a command waiting for his next words is not lost when those are about a card', () => runTest(async (s) => {
  const m = make(s, f => (f.words === 'close the second card' ? onScreen() : null))
  m.c.voiceGate = null
  m.c.queue.send(['line', said('close the second card', 1002)])  // he goes on at once
  await m.c.handle(said(LIGHTS, 1000))
  assert.ok(m.c.parked != null, 'the lights wait for what he says next')
  await m.c.handle(said('close the second card', 1002))
  await s.advanceUntilIdle()
  assert.equal(last(lines(m.c)).what, 'screen')
  assert.equal(m.c.releaseParked(), true)
  assert.deepEqual(m.tl.tasks.map(t => t.text), ['turn off the lights'])
}))

test('in the PC agent mode: a named card is the screen\'s, "close this window" the PC\'s; the mode does not run out', () => runTest(async (s) => {
  const clock = new Clock()
  const m = makeConductor(s, clock)
  m.c.voiceGate = gate()
  const b = pcMode(s, m, clock, { answers: f => (f.words === 'close the second card' ? onScreen() : null) })
  b.link.canScreen = true
  const hear = async (text) => {
    await m.c.handle(said(text, clock.t))
    await s.advanceUntilIdle()
  }
  await hear('Nandi, activate my PC agent')
  clock.advance(100)
  await hear('close the second card')
  assert.deepEqual(b.link.calls.map(f => [f.words, f.about]), [['close the second card', { only: true, judged: false, talk: true, pc: true }]])
  assert.deepEqual(b.sounds, ['ok'])
  assert.equal(b.tl.tasks.length, 0)
  assert.equal(m.c.pc.usedAt, clock.t)
  await hear('close this window')
  assert.equal(b.link.calls.length, 1, 'not asked')
  await hear('read the password field')
  assert.equal(b.link.calls.length, 2, '"password" may be the key card: asked, and left to the PC')
  assert.deepEqual(b.tl.tasks.map(t => t.text), ['close this window', 'read the password field'])
  assert.equal(m.judge.calls.length, 0)
}))

test('no brain mode at all: nothing to ask', () => runTest(async (s) => {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap([[LIGHTS, v('nandi', 'quick_command', 0.95, 'Okay.', 'lights off')]]))
  await m.c.handle(said(LIGHTS, clock.t))
  await s.advanceUntilIdle()
  assert.deepEqual(m.ex.ran, ['lights off'])
  const n = makeConductor(s, clock, verdictMap([[LIGHTS, v('nandi', 'quick_command', 0.95, 'Okay.', 'lights off')]]))
  const b = brainMode(s, n, clock)                               // a link without the door
  await n.c.handle(said(LIGHTS, clock.t))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
}))
