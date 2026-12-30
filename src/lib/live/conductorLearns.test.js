// conductorLearns.test.js — he says whom a line was for (LiveRules.whom), or says it again (spec L-035, pack v27): the line is
// marked, what was begun is stopped or what was left out is done, and the same sentence goes his way from then on (learned.js).
//
//     node --test src/lib/live/conductorLearns.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { Learned } from './learned.js'
import { Clock, brainMode, gate, lines, makeConductor, runTest, said, v, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const FAN = 'turn off the fan'
const LEFT = v('person', 'none', 0.7)
const DO = v('nandi', 'quick_command', 0.9, '', 'Turn off the fan')

function make(s, verdicts, voices = {}) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap(verdicts))
  Object.assign(m, brainMode(s, m, clock), { clock })
  m.c.voiceGate = gate(voices)
  m.c.learned = new Learned({ wallMs: () => 1e12 + clock.t * 1000 })
  m.hear = async (text, after = 5) => {
    clock.advance(after)
    await m.c.handle(said(text, clock.t))
    await s.advanceUntilIdle()
    return last(lines(m.c))
  }
  m.marks = () => m.c.bus.history.filter(e => e.kind === 'label').map(e => [e.id, e.label])
  m.taught = () => m.c.learned.list().map(x => [x.text, x.to])
  return m
}

test('"not you" in his own words: the line is marked, its task stopped, and Nandi no longer takes part', () => runTest(async (s) => {
  const m = make(s, [[FAN, DO], ['open the door', v('nandi', 'quick_command', 0.95, '', 'Open the door')]])
  await m.hear('Nandi, hello')
  const door = await m.hear('open the door')
  const fan = await m.hear(FAN)
  assert.deepEqual(m.tl.tasks.map(t => t.status), ['waiting', 'waiting'])
  const said_ = await m.hear('arre, tumse nahi bol raha tha')
  assert.deepEqual([said_.to, said_.what, said_.source], ['nandi', 'not for you', 'rule'])
  assert.equal(m.judge.calls.length, 2, 'the judge is not asked about it')
  assert.deepEqual(m.marks(), [[fan.id, 'not_nandi']])
  assert.deepEqual(m.tl.tasks.map(t => t.status), ['waiting', 'cancelled'], 'only what that line began')
  assert.equal(last(m.voice.clips), 'my_mistake')
  m.c.tick()
  assert.equal(m.c.mode, LiveMode.IDLE)
  assert.deepEqual(m.taught(), [], 'in an open conversation the same words are for her the next time')
  assert.notEqual(door.id, fan.id)
}))

test('out of the blue, that sentence again: left out without a guess; with her name it is for her', () => runTest(async (s) => {
  const m = make(s, [[FAN, DO], [`Nandi, ${FAN}`, DO]])
  for (let i = 0; i < 2; i++) {
    const fan = await m.hear(FAN)
    if (i === 0) assert.equal((await m.hear('tumse nahi yaar')).what, 'not for you')
    else assert.deepEqual([fan.to, fan.source, m.judge.calls.filter(c => c.line === FAN).length], ['person', 'learned', 1])
    m.c.tick()
    assert.equal(m.c.mode, LiveMode.IDLE)
  }
  assert.equal(m.tl.tasks.length, 1)
  await m.hear(`Nandi, ${FAN}`)                                    // she was wrong to leave it out: his newest word
  assert.deepEqual([m.tl.tasks.length, m.taught()], [2, [[FAN, 'nandi']]])
}))

test('a sentence he said was for her: from then on as if said by name', () => runTest(async (s) => {
  const m = make(s, [])
  m.judge.verdicts = (line, ctx) => null
  const asked = []
  m.judge.judge = async (ctx) => { asked.push([ctx.line, ctx.mode]); return ctx.mode.includes('name') ? v('unclear', 'quick_command', 0.6, '', 'Turn off the fan') : LEFT }
  assert.equal((await m.hear(FAN)).to, 'person')
  await m.hear(`Nandi, ${FAN}`)
  m.clock.advance(100)
  m.c.tick()
  assert.equal(m.c.mode, LiveMode.IDLE)
  const again = await m.hear(FAN)
  assert.deepEqual([again.to, last(asked)], ['nandi', [FAN, 'idle (you said the name)']])
  assert.equal(asked.length, 3, 'one judge call a line, the early one included')
}))

test('"I was talking to you" in his own words: the line left out is judged again as his, and done', () => runTest(async (s) => {
  const m = make(s, [])
  let first = true
  m.judge.verdicts = line => (line === FAN ? (first ? (first = false, LEFT) : DO) : v('nandi', 'correction', 0.8))
  const left = await m.hear(FAN)
  assert.equal(left.to, 'person')
  const again = await m.hear('Nandi tumhe hi bola tha')
  assert.deepEqual([again.to, again.what], ['nandi', 'quick_command'])
  assert.deepEqual(m.tl.tasks.map(t => t.text), ['Turn off the fan'])
  assert.deepEqual([m.marks(), m.taught()], [[[left.id, 'nandi']], [[FAN, 'nandi']]])
  assert.equal((await m.hear('Nandi tumhe hi bola tha')).source, 'judge', 'nothing is left out: a line like any other')
  assert.equal(m.marks().length, 1)
}))

test('more than a minute later it says nothing about that line', () => runTest(async (s) => {
  const m = make(s, [[FAN, LEFT], ['Nandi tumhe hi bola tha', LEFT], ['Nandi, fan off', DO]])
  await m.hear(FAN)
  assert.equal((await m.hear('Nandi tumhe hi bola tha', 61)).source, 'judge')
  await m.hear('Nandi, fan off')
  await m.hear('Nandi nahi yaar, tumse nahi', 61)
  assert.deepEqual([m.marks(), m.tl.tasks[0].status], [[], 'waiting'])
  assert.equal(last(m.voice.clips), 'my_mistake')
}))

test('the same words again with her name mark the line that was left out; other words, or half a minute later, do not', () => runTest(async (s) => {
  const verdicts = [[FAN, LEFT], [`Nandi, ${FAN}`, DO], ['Nandi, open the calculator', DO]]
  const m = make(s, verdicts)
  const left = await m.hear(FAN)
  await m.hear(`Nandi, ${FAN}`)
  assert.deepEqual([m.marks(), m.taught(), m.tl.tasks.length], [[[left.id, 'nandi']], [[FAN, 'nandi']], 1])
  for (const [again, after] of [['Nandi, open the calculator', 5], [`Nandi, ${FAN}`, 31]]) {
    const o = make(s, verdicts)
    await o.hear(FAN)
    await o.hear(again, after)
    assert.deepEqual([o.marks(), o.taught(), o.tl.tasks.length], [[], [], 1], again)
  }
}))

test('a line dropped for its voice can still be asked for; the judge had no part in it, so it learns nothing', () => runTest(async (s) => {
  const short = { verdict: 'short', score: 0.3 }
  const m = make(s, [[FAN, DO], ['haan theek', DO]], { [FAN]: short, 'haan theek': short })
  const left = await m.hear(FAN)
  assert.equal(left.source, 'voice id')
  await m.hear('haan theek')                                       // two words from somebody: not what he means
  const again = await m.hear('Nandi, I was talking to you')
  assert.equal(again.to, 'nandi')
  assert.deepEqual([m.tl.tasks.map(t => t.text), m.marks(), m.taught()], [['Turn off the fan'], [[left.id, 'nandi']], []])
}))

test('without her name it counts in an open conversation, right after she did something; else the judge reads it', () => runTest(async (s) => {
  const m = make(s, [[FAN, DO], ['open the window', LEFT], ['not you', LEFT], ['I was talking to you', LEFT]])
  await m.hear('open the window')
  assert.equal((await m.hear('I was talking to you')).source, 'judge', 'said to somebody in the room')
  assert.equal((await m.hear('not you')).source, 'judge')
  assert.deepEqual([m.marks(), m.tl.tasks.length], [[], 0])
  await m.hear(FAN)
  assert.equal((await m.hear('not you')).source, 'rule')
  assert.equal(m.tl.tasks[0].status, 'cancelled')
}))

test('his word counts, also when the judge still thinks the line was for somebody else, or cannot be reached', () => runTest(async (s) => {
  for (const judged of [LEFT, v('person', 'chat', 0.95), null]) {
    const m = make(s, [[FAN, judged ?? LEFT]])
    await m.hear(FAN)
    m.judge.fail = judged == null
    assert.equal((await m.hear('Nandi, I was talking to you')).to, 'nandi')
    assert.deepEqual([m.tl.tasks.length, m.tl.tasks[0]?.text, m.taught()], [1, FAN, [[FAN, 'nandi']]], 'his own words go to the brain')
    m.clock.advance(100)
    m.c.tick()
    assert.equal(m.c.mode, LiveMode.IDLE)
    assert.equal((await m.hear(FAN)).to, 'nandi', 'and the next time without asking')
    assert.equal(m.tl.tasks.length, 2)
  }
}))

test('such a sentence in a voice that is not surely his: she asks for it once more, and does nothing', () => runTest(async (s) => {
  const LONG = 'turn off the fan in the small room upstairs'
  const m = make(s, [[LONG, LEFT], [`Nandi, ${LONG}`, LEFT]], { [`Nandi, ${LONG}`]: { verdict: 'short', score: 0.35 } })
  await m.hear(LONG)
  await m.hear('Nandi, I was talking to you')
  m.clock.advance(100)
  m.c.tick()
  await m.hear(`Nandi, ${LONG}`)
  assert.deepEqual([m.tl.tasks.length, last(m.voice.clips)], [1, 'closer'])
}))
