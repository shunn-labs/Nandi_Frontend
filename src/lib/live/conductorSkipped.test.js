// conductorSkipped.test.js — "the previous command was for you": the line she left out is found and done (spec L-037, pack v28);
// and a line for her that the judge had nothing for goes to the brain instead of vanishing.
//
//     node --test src/lib/live/conductorSkipped.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Learned } from './learned.js'
import { HeardLine, Verdict } from './types.js'
import { Clock, brainMode, lines, makeConductor, runTest, said, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const LAMP = 'turn on the lamp near the window'
const CAM = 'show me the front camera of my phone'
const CHAT = 'mummy is coming tomorrow'
const LEFT = v('person', 'none', 0.7)
const cmd = command => v('nandi', 'quick_command', 0.9, '', command)

/** Every line is left out the first time; judged again as his, it is the command given here. */
function make(s, commands = {}, more = []) {
  const clock = new Clock()
  const seen = new Set()
  const map = verdictMap(more)
  const m = makeConductor(s, clock, (line) => {
    if (map(line) != null) return map(line)
    if (commands[line] != null && seen.has(line)) return commands[line]
    seen.add(line)
    return commands[line] != null || line === CHAT ? LEFT : null
  })
  Object.assign(m, brainMode(s, m, clock), { clock })
  m.c.learned = new Learned({ wallMs: () => 1e12 + clock.t * 1000 })
  m.hear = async (text, after = 5) => {
    clock.advance(after)
    await m.c.handle(said(text, clock.t))
    await s.advanceUntilIdle()
    return last(lines(m.c))
  }
  m.did = () => m.tl.tasks.map(t => t.text)
  return m
}

const TWO = { [LAMP]: cmd('Turn on the lamp near the window'), [CAM]: cmd('Show the front camera of the phone') }

test('one line was left out, and he says it was a command: done at once, and she says which', () => runTest(async (s) => {
  const m = make(s, TWO)
  const left = await m.hear(LAMP)
  assert.equal(left.to, 'person')
  const rec = await m.hear('The previous command was for you, Nandi.', 20)
  assert.deepEqual([rec.to, rec.what, rec.back], ['nandi', 'quick_command', [left.id]])
  assert.deepEqual(m.did(), ['Turn on the lamp near the window'])
  assert.equal(m.judge.finds.length, 0, 'no doubt which one')
  assert.deepEqual(m.voice.said, ['Okay, that one: turn on the lamp near the window.'])
  assert.deepEqual(m.c.learned.list().map(x => [x.text, x.to]), [[LAMP, 'nandi']])
  assert.equal(m.c.skipped.list().length, 0)
}))

test('several were left out: the small AI reads the list and picks; what it picked is done, in his order', () => runTest(async (s) => {
  for (const [picked, did] of [[[0], ['Turn on the lamp near the window']], [[0, 1], ['Turn on the lamp near the window']], [[], []], [[0, 1, 2, 3], []]]) {
    const both = `${LAMP}. ${CAM}`
    const m = make(s, TWO, [[both, cmd('Turn on the lamp near the window')]])
    await m.hear(LAMP)
    await m.hear(CAM, 60)
    await m.hear(CHAT, 60)
    m.judge.found = () => picked
    const rec = await m.hear('Nandi, that earlier command about the lamp, do that')
    assert.deepEqual(m.judge.finds.map(f => [f.lines.map(x => [x.text, Math.round(x.ago), x.other]), f.words]),
      [[[[LAMP, 125, false], [CAM, 65, false], [CHAT, 5, false]], 'Nandi, that earlier command about the lamp, do that']])
    assert.deepEqual(m.did(), did)
    assert.equal(m.c.skipped.list().length, did.length ? 3 - picked.length : 3)
    if (!did.length) assert.equal(rec.source, 'judge', 'an ordinary line')
  }
}))

test('minutes later "I was talking to you" is still understood; without her name only while they talk', () => runTest(async (s) => {
  const m = make(s, TWO, [['Nandi, hello', v('nandi', 'chat', 0.9, 'Hello')]])
  m.judge.found = xs => [xs.findIndex(x => x.text === LAMP)]
  await m.hear(LAMP)
  await m.hear(CHAT)
  await m.hear('I was talking to you', 400)
  assert.deepEqual([m.judge.finds.length, m.did()], [0, []], 'said to somebody in the room')
  await m.hear('Nandi, I was talking to you')
  assert.deepEqual(m.did(), ['Turn on the lamp near the window'])

  const later = make(s, TWO)
  await later.hear(LAMP)
  later.clock.advance(1800)
  await later.hear('Nandi, do the previous command')
  assert.deepEqual([later.judge.finds.length, later.did()], [0, []], 'after half an hour it is gone')
}))

test('the judge hears a correction and nothing to do in it: the list is looked at then too', () => runTest(async (s) => {
  const HE = 'Nandi, no no, why did you not do that'
  const m = make(s, TWO, [[HE, v('nandi', 'correction', 0.8, 'Sorry, what should I do?')]])
  m.judge.found = () => [0]
  await m.hear(LAMP)
  await m.hear(CHAT)
  await m.hear(HE)
  assert.deepEqual([m.did(), m.judge.finds.length], [['Turn on the lamp near the window'], 1])

  const none = make(s, TWO, [[HE, v('nandi', 'correction', 0.8, 'Sorry, what should I do?')]])
  await none.hear(LAMP)
  await none.hear(CHAT)
  await none.hear(HE)
  assert.deepEqual([none.did(), none.voice.said], [[], ['Sorry, what should I do?']])
}))

test('the small AI fails or takes too long: the last line of this minute when he was sure, else an ordinary line', () => runTest(async (s) => {
  for (const found of [() => null, () => new Promise(() => {}), () => { throw new Error('503') }]) {
    const m = make(s, TWO)
    m.judge.found = found
    await m.hear(CHAT)
    await m.hear(LAMP)
    await m.hear('Nandi, do the previous command')
    assert.deepEqual(m.did(), ['Turn on the lamp near the window'])
    const o = make(s, TWO)
    o.judge.found = found
    await o.hear(CHAT)
    await o.hear(LAMP)
    assert.equal((await o.hear('Nandi, what was the last command?')).source, 'judge')
    assert.deepEqual([o.did(), o.c.thinking], [[], 0])
  }
}))

test('a voice that is not surely his: nothing that could do harm is taken from the list, and the line stays there', () => runTest(async (s) => {
  const HE = 'Nandi, do the previous command'
  for (const [harmless, voice, did] of [[false, 'short', 0], [true, 'short', 1], [false, 'owner', 1], [true, 'other', 0]]) {
    const m = make(s, { [LAMP]: Object.assign(cmd('Turn on the lamp near the window'), { harmless, risk: 'low' }) })
    m.c.voiceGate = { check: async () => ({ verdict: voice, score: voice === 'other' ? 0.05 : 0.4 }) }
    await m.hear(LAMP)
    m.clock.advance(5)
    await m.c.handle(new HeardLine(HE, 'en', m.clock.t - 1, m.clock.t, 200, new Int16Array(16000).fill(1)))
    await s.advanceUntilIdle()
    const rec = last(lines(m.c))
    assert.equal(m.did().length, did, `${harmless} ${voice}`)
    assert.deepEqual(m.c.skipped.list().map(x => x.rec.text), did ? [] : [LAMP], 'his "do the previous command" is not on the list')
    if (!did && voice === 'short') assert.equal(rec.what, 'not sure enough to act: asked to say it again')
  }
}))

test('switched off: only the last line, for a minute', () => runTest(async (s) => {
  const m = make(s, TWO)
  m.c.findsSkipped = false
  await m.hear(LAMP)
  await m.hear(CAM)
  await m.hear('Nandi, that earlier command about the lamp, do that')
  await m.hear('Nandi, I was talking to you', 70)
  assert.deepEqual([m.judge.finds.length, m.did()], [0, []])
  await m.hear(CAM)
  await m.hear('Nandi, the previous command was for you')
  assert.deepEqual(m.did(), ['Show the front camera of the phone'])
}))

test('a line for her that the judge had neither work nor an answer for goes to the brain in his own words', () => runTest(async (s) => {
  const ASK = 'So do you have a word list for custom checking?'
  for (const [text, verdict, did] of [
    [ASK, v('nandi', 'question', 0.9), [ASK]],
    ['turn on my phone front camera', v('nandi', 'quick_command', 0.8), ['turn on my phone front camera']],
    ['can it be conflict-', v('nandi', 'question', 0.8), []],                    // half a sentence
    ['openai key', v('nandi', 'question', 0.8), []],
    ['no no not like this one', v('nandi', 'correction', 0.6), []],               // the judge is not sure it was for her
    ['that is really nice', v('nandi', 'chat', 0.9), []],
  ]) {
    const m = make(s, {}, [[text, verdict], ['Nandi, hello', v('nandi', 'chat', 0.9, 'Hello')]])
    await m.hear('Nandi, hello')
    const rec = await m.hear(text)
    assert.deepEqual(m.did(), did, text)
    assert.equal(rec.to, 'nandi')
    assert.equal(m.c.skipped.list().length, !did.length && verdict.kind !== 'chat' ? 1 : 0, text)
  }
  const m = make(s, {}, [[ASK, v('nandi', 'question', 0.9)]])
  await m.hear(ASK)
  assert.deepEqual([m.tl.tasks[0].kind, m.tl.tasks[0].words], ['question', ASK])
}))

test('… and she stays awake after it: how risky it is goes with the command, not into "and then sleep"', () => runTest(async (s) => {
  const clock = new Clock()
  const words = 'turn on the front camera of my phone'
  const m = makeConductor(s, clock, () => new Verdict('nandi', 'quick_command', 0.9, '', '', 'en', 0, {}, false, 'low'))
  const slept = []
  m.c.sleeper = async (why) => { slept.push(why) }
  const b = brainMode(s, m, clock)
  await m.c.handle(said(`Nandi, ${words}`, clock.t))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(b.tl.tasks[0].readyAt, clock.t, 'nothing risky: at once')
  b.tl.finish(b.tl.tasks[0], 'done', { answer: 'Here it is.' })
  for (let i = 0; i < 12; i++) { clock.advance(1); m.c.tick(); await s.advanceUntilIdle() }
  assert.deepEqual(slept, [])
}))
