// Spec L-014 (pack v11): a dictation ends when he says so in his own words, and a line that only
// sounds like the end gets "Is that all?" instead of a guess. The rig of conductor.test.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { Clock, heard, lines, makeConductor, pack, runTest, v, verdictMap } from './test/testRig.js'

const t = pack.timing
const l = (text, at = 1000) => heard(text, at)
const last = xs => xs[xs.length - 1]

/** Live is dictating: the opening line was judged long_plan, nothing else was paid for. */
async function dictating(s, clock) {
  const m = makeConductor(s, clock, verdictMap([['Nandi note this plan', v('nandi', 'long_plan', 0.95, 'हाँ sir')]]))
  await m.c.handle(l('Nandi note this plan'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.DICTATION)
  await m.c.handle(l('subah chhe baje gym'))
  assert.equal(m.judge.calls.length, 1)
  return m
}

test('a natural closing line ends the dictation', () => runTest(async (s) => {
  const m = await dictating(s, new Clock())
  await m.c.handle(l("No, that's it. इतना ही बोलना था।"))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.equal(last(lines(m.c)).what, 'dictation end')
  assert.deepEqual(m.judge.tidyCalls[0], ['Nandi note this plan', 'subah chhe baje gym'])   // the closing line is not content
  assert.ok(!m.voice.clips.includes('end_ask'))
}))

test('a longer closing with a request still ends it', () => runTest(async (s) => {
  const m = await dictating(s, new Clock())
  await m.c.handle(l("Yeah, that's it complete. Please note that."))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.equal(m.judge.tidyCalls.length, 1)
}))

test('a line that opens with an end phrase but goes on: Nandi asks, and "yes" ends it', () => runTest(async (s) => {
  const clock = new Clock()
  const m = await dictating(s, clock)
  await m.c.handle(l("that's it about the motor, now the battery"))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.DICTATION)
  assert.equal(last(m.voice.clips), 'end_ask')
  assert.equal(m.c.draft.length, 3)                              // the line is kept: it may have been content
  assert.equal(last(lines(m.c)).what, 'dictation: is that all?')
  clock.advance(t.dictationPauseS + 0.1)                         // no "go on" on top of the question
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(m.voice.clips.filter(x => x === 'go_on').length, 0)
  await m.c.handle(l('haan'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.deepEqual(m.judge.tidyCalls[0], ['Nandi note this plan', 'subah chhe baje gym', "that's it about the motor, now the battery"])
}))

test('…and "more" keeps the dictation going', () => runTest(async (s) => {
  const m = await dictating(s, new Clock())
  await m.c.handle(l("that's it about the motor, now the battery"))
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.clips), 'end_ask')
  await m.c.handle(l('nahi, aur hai'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.DICTATION)
  assert.equal(last(m.voice.clips), 'go_on')
  assert.equal(m.c.draft.length, 3)                              // "nahi, aur hai" is an answer, not content
  await m.c.handle(l('battery 4S lipo, 5000 mAh'))
  assert.equal(m.c.draft.length, 4)
  await m.c.handle(l('bas'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.TALKING)
  assert.equal(last(m.judge.tidyCalls[0]), 'battery 4S lipo, 5000 mAh')
}))

test('the answer window closes after dictation_end_answer_s', () => runTest(async (s) => {
  const clock = new Clock()
  const m = await dictating(s, clock)
  await m.c.handle(l("that's it about the motor, now the battery"))
  await s.advanceUntilIdle()
  clock.advance(t.dictationEndAnswerS + 1)
  await m.c.handle(l('haan theek hai'))                          // too late to be the answer: content again
  assert.equal(m.c.mode, LiveMode.DICTATION)
  assert.equal(m.c.draft.length, 4)
}))

test('an end word inside content is content', () => runTest(async (s) => {
  const m = await dictating(s, new Clock())
  await m.c.handle(l('the PCB layout is done, next the enclosure'))
  await m.c.handle(l('and now the firmware is done'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.DICTATION)
  assert.equal(m.c.draft.length, 4)
  assert.ok(!m.voice.clips.includes('end_ask'))
}))
