// Spec L-024, the PC agent mode: "activate my PC agent" puts Live in a mode where every sentence of the owner
// goes to the brain as heard (no judge, no name, no hold), and the brain says what became of it. Fixed words
// switch it, only his voice switches it on, and a sound answers instead of a sentence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PcMode } from './pcMode.js'
import { LiveRules } from './rules.js'
import { Clock, gate, lines, makeConductor, pack, pcMode, runTest, said, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const ON = 'Nandi, activate my PC agent'
const OFF = 'Close the PC agent'
const LIGHTS = v('nandi', 'quick_command', 0.95, 'Okay.', 'turn off the lights')

/** A conductor in brain mode whose brain has the mode; on: switched on already. */
async function make(s, { on = true, verdicts = {}, ...more } = {}) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap([['turn off the lights', LIGHTS]]))
  m.clock = clock
  m.gate = gate(verdicts)
  m.c.voiceGate = m.gate
  Object.assign(m, pcMode(s, m, clock, more))
  m.hear = async (text) => {
    await m.c.handle(said(text, clock.t))
    await s.advanceUntilIdle()
    return last(m.tl.tasks)
  }
  if (on) {
    await m.hear(ON)
    m.voice.clips.length = 0
    m.link.prepared.length = 0
  }
  return m
}

test('the words that switch it: the PC, "agent" or "mode", a start or stop word, and nothing else', () => {
  const pc = new PcMode(pack.brain.pcMode, new LiveRules(pack.words, pack.thresholds))
  for (const t of ['Activate PC agent', 'activate the PC agent mode', 'Nandi, please turn on my PC agent.', 'P.C. agent on', 'Start the computer agent',
    'Hey Nandi, PC agent mode start karo', 'नंदी, पीसी एजेंट चालू करो', 'PC agent शुरू कर दो', 'मेरा PC एजेंट एक्टिवेट करो।', 'Can you switch on the laptop agent mode?']) {
    assert.equal(pc.wants(t), 'on', t)
  }
  for (const t of ['Close the PC agent', 'stop the PC agent', 'PC agent off', 'Nandi, turn off the PC agent mode now', 'पीसी एजेंट बंद करो', 'PC agent mode band kar do',
    'Deactivate PC agent.', 'exit the computer mode']) {
    assert.equal(pc.wants(t), 'off', t)
  }
  for (const t of ['Turn on dark mode on my PC', 'turn on the PC', 'PC agent', "don't activate the PC agent", 'activate my PC agent and open YouTube',
    'stop the music on my PC', 'close this window', 'what is a PC agent', 'open agent mode', 'start stop PC agent', '']) {
    assert.equal(pc.wants(t), '', t)
  }
})

test('switched on by his voice: one line, the badge, the brain is told, a shorter pause ends a sentence', () => runTest(async (s) => {
  const m = await make(s, { on: false })
  await m.hear(ON)
  assert.equal(m.c.pcOn, true)
  assert.deepEqual(m.voice.clips, ['pc_on'])
  assert.deepEqual(m.modes(), [[true, 'asked']])
  assert.deepEqual(m.link.prepared, [''], 'the brain warms up')
  assert.equal(last(m.hangs), pack.brain.pcMode.hangMs)
  assert.ok(pack.brain.pcMode.hangMs < pack.timing.hangMs)
  assert.equal(m.judge.calls.length, 0, 'fixed words: no AI')
  assert.equal(m.tl.tasks.length, 0, 'and not a command')
  await m.hear(ON)
  assert.deepEqual(m.modes(), [[true, 'asked']], 'on already: only the line again')
}))

test('someone else, and a voice too short to know, cannot switch it on; anyone can switch it off', () => runTest(async (s) => {
  const m = await make(s, { on: false, verdicts: { [ON]: { verdict: 'other', score: 0.1 }, 'PC agent on': { verdict: 'short' }, [OFF]: { verdict: 'other', score: 0.1 } } })
  await m.hear(ON)
  await m.hear('PC agent on')
  assert.equal(m.c.pcOn, false)
  await m.hear('activate the PC agent')
  assert.equal(m.c.pcOn, true)
  m.voice.clips.length = 0
  await m.hear(OFF)
  assert.equal(m.c.pcOn, false)
  assert.deepEqual(m.voice.clips, ['pc_off'])
  assert.deepEqual(m.modes(), [[true, 'asked'], [false, 'asked']])
  assert.equal(last(m.hangs), pack.timing.hangMs)
  await m.hear('turn off the lights')
  assert.equal(m.judge.calls.length, 1, 'the ordinary Live again')
}))

test('"stop the PC agent" ends the mode, and stops nothing else', () => runTest(async (s) => {
  const m = await make(s)
  const t = m.tl.add('send the report', 'send the report', 'en', { holdS: 0 })
  t.status = 'running'
  m.tl.running.add(t)
  await m.hear('Nandi, stop the PC agent')
  assert.equal(m.c.pcOn, false)
  assert.deepEqual(m.link.cancelled, [])
}))

test('an older brain without the mode: the words are an ordinary line for the judge', () => runTest(async (s) => {
  const m = await make(s, { on: false, canPc: false })
  await m.hear(ON)
  assert.equal(m.c.pcOn, false)
  assert.equal(m.judge.calls.length, 1)
}))

test('a sentence goes to the brain as heard: no judge, no hold, hidden until the brain says it was for the PC', () => runTest(async (s) => {
  const m = await make(s)
  const partials = []
  m.c.bus.subscribe((e) => { if (e.kind === 'partial') partials.push(e.text) })
  const t = await m.hear('open the downloads folder')
  assert.equal(m.judge.calls.length, 0)
  assert.equal(t.pc, true)
  assert.equal(t.query(), 'open the downloads folder')
  assert.equal(t.readyAt, m.clock.t)
  assert.equal(m.c.bus.history.filter(e => e.kind === 'task').length, 0)
  assert.deepEqual(partials, [''], 'the screen drops the half sentence')
  assert.equal(last(lines(m.c)).what, 'pc agent on', 'whom it was for is not known yet')
  m.end(t, 'done')
  await s.advanceUntilIdle()
  assert.deepEqual(m.sounds, ['ok'])
  assert.deepEqual(m.voice.said, [])
  assert.deepEqual(m.voice.clips, [])
  assert.equal(m.rep.box.length, 0, 'no report')
  assert.equal(last(lines(m.c)).to, 'nandi')
  assert.equal(last(lines(m.c)).what, 'pc agent: done')
  assert.equal(last(m.c.bus.history.filter(e => e.kind === 'task')).status, 'done')
}))

test('the same words twice are two commands, one word is enough, a bare "okay" is nothing', () => runTest(async (s) => {
  const m = await make(s)
  await m.hear('next tab')
  await m.hear('next tab')
  await m.hear('undo')
  await m.hear('okay')
  assert.deepEqual(m.tl.tasks.map(t => t.text), ['next tab', 'next tab', 'undo'])
}))

test('his voice counts for the whole mode, also for a sentence too short to know it; someone else never', () => runTest(async (s) => {
  const m = await make(s, { verdicts: { 'next tab': { verdict: 'short' }, 'close everything': { verdict: 'other', score: 0.1 } } })
  m.clock.advance(pack.voiceId.followS + 60)
  await m.hear('next tab')
  await m.hear('close everything')
  assert.deepEqual(m.tl.tasks.map(t => t.text), ['next tab'])
  assert.equal(last(lines(m.c)).what, "not the owner's voice")
}))

test('a card in the mode: his answer goes to the card, and a voice too short to know approves nothing', () => runTest(async (s) => {
  const m = await make(s, { answers: () => null, verdicts: { yes: { verdict: 'short' } } })
  const t = await m.hear('press the send button')
  t.status = 'running'
  m.c.needsYou('Press “Send”?', true, { id: 'card-1', requestId: t.id })
  assert.equal(t.status, 'needs_you')
  assert.equal(last(m.c.bus.history.filter(e => e.kind === 'task')).status, 'needs_you', 'a card waits: the screen may see it')
  m.clock.advance(pack.voiceId.followS + 60)
  await m.hear('yes')
  assert.equal(last(m.link.calls).words, 'yes')
  assert.equal(last(m.link.calls).speaker.verdict, 'short', 'the brain is told the truth about the voice')
  assert.equal(m.tl.tasks.length, 1, '"yes" is no command')
}))

test('not for the PC: no sound, no words, no task on the screen; it can still be called back', () => runTest(async (s) => {
  const m = await make(s)
  const t = await m.hear('mummy is coming tomorrow')
  m.end(t, 'ignored')
  await s.advanceUntilIdle()
  assert.deepEqual([m.sounds, m.voice.said, m.voice.clips], [[], [], []])
  assert.equal(m.tl.tasks.length, 0)
  assert.equal(m.c.bus.history.filter(e => e.kind === 'task').length, 0)
  assert.equal(last(lines(m.c)).to, 'person')
  assert.equal(m.c.skipped.last(60).rec.text, 'mummy is coming tomorrow')
}))

test('a refused card has its own sound; a question is answered at once in the brain\'s words', () => runTest(async (s) => {
  const m = await make(s)
  m.end(await m.hear('delete this file'), 'no')
  m.end(await m.hear('what is playing'), 'answer', 'Kesariya, by Arijit Singh, on YouTube Music in the first Brave window, with four minutes left.')
  await s.advanceUntilIdle()
  assert.deepEqual(m.sounds, ['no'])
  assert.deepEqual(m.voice.said, ['Kesariya, by Arijit Singh, on YouTube Music in the first Brave window, with four minutes left.'])
  assert.equal(m.judge.reports.length, 0, 'never rewritten')
}))

test('an answer that comes while he talks waits for his next pause', () => runTest(async (s) => {
  const m = await make(s)
  const t = await m.hear('what is playing')
  m.c.onUserTalking(true)
  m.end(t, 'answer', 'A song.')
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, [])
  assert.deepEqual(m.rep.box, [t])
  m.c.onUserTalking(false)
  m.clock.advance(5)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, ['A song.'])
}))

test('handed to Nandi: a soft sound, then the usual report', () => runTest(async (s) => {
  const m = await make(s)
  const t = await m.hear('send Rahul the notes from yesterday')
  m.c.pcOutcome(t, 'handed')
  await s.advanceUntilIdle()
  assert.deepEqual(m.sounds, ['work'])
  m.end(t, 'nandi', 'Sent to Rahul.')
  await s.advanceUntilIdle()
  assert.deepEqual(m.sounds, ['work'], 'the report is the answer')
  assert.deepEqual(m.rep.box, [t])
}))

test('a half sentence that stays unchanged goes to the brain once, and no judge starts on it', () => runTest(async (s) => {
  const m = await make(s)
  const settle = async (text) => {
    m.c.onPartial(text)
    m.clock.advance(pack.timing.earlyJudgeMs / 1000 + 0.05)
    m.c.tick()
    await s.advanceUntilIdle()
  }
  await settle('open the')
  await settle('Open the')
  await settle('open the calculator')
  await settle('okay')
  await settle('close the PC agent')
  assert.deepEqual(m.link.prepared, ['open the', 'open the calculator'])
  assert.equal(m.judge.calls.length, 0)
}))

test('it ends by itself after a long silence, but not while a sentence runs, and what was not for the PC does not keep it', () => runTest(async (s) => {
  const m = await make(s)
  const idle = pack.brain.pcMode.idleS
  const t = await m.hear('find the big files')
  m.clock.advance(idle + 1)
  m.c.tick()
  assert.equal(m.c.pcOn, true, 'the brain still works on it')
  m.end(t, 'done')
  m.clock.advance(idle - 1)
  m.end(await m.hear('mummy is coming tomorrow'), 'ignored')
  m.clock.advance(2)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(m.c.pcOn, false)
  assert.deepEqual(last(m.modes()), [false, 'idle'])
  assert.deepEqual(m.voice.clips, ['pc_off'])
}))

test('sleep ends it without a word of its own', () => runTest(async (s) => {
  const m = await make(s)
  await m.c.fallAsleep()
  await s.advanceUntilIdle()
  assert.equal(m.c.pcOn, false)
  assert.deepEqual(last(m.modes()), [false, 'sleep'])
  assert.deepEqual(m.voice.clips, [])
}))

test('the screen follows each sentence (spec L-027): the short line first, no sound for it, then its end', () => runTest(async (s) => {
  const m = await make(s)
  const steps = []
  m.c.bus.subscribe((e) => { if (e.kind === 'pc_line') steps.push([e.id, e.state, e.line]) })
  const t = await m.hear('can you please open the YouTube website in my Brave browser')
  m.tl.onPc(t, 'doing', 'Open YouTube in Brave')
  await s.advanceUntilIdle()
  assert.deepEqual(m.sounds, [])
  assert.equal(last(lines(m.c)).what, 'pc agent on', 'whom it was for is decided only at its end')
  m.end(t, 'done')
  await s.advanceUntilIdle()
  const talk = await m.hear('mummy is coming')
  m.end(talk, 'ignored')
  await s.advanceUntilIdle()
  assert.deepEqual(steps, [[t.id, 'doing', 'Open YouTube in Brave'], [t.id, 'done', ''], [talk.id, 'ignored', '']], 'and nothing of what was not for the PC')
  assert.deepEqual(m.sounds, ['ok'])
}))
