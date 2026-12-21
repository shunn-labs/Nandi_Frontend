// What he is saying right now, above the typing box (lib/liveWords.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { liveWordsMemory, liveWordsStep } from './liveWords.js'

const awake = (extra = {}) => ({ on: true, listening: true, asleep: false, partial: '', lines: [], ...extra })

/** Feeds states in order; returns what is shown after each. */
function run(states) {
  const mem = liveWordsMemory()
  let shown = null
  return states.map(s => (shown = liveWordsStep(shown, s, mem)))
}

test('his words show while he speaks, and go as soon as Live sends them to Nandi', () => {
  const out = run([
    awake(),
    awake({ partial: 'turn off' }),
    awake({ partial: 'turn off the lights' }),
    awake({ lines: [{ id: '1', text: 'turn off the lights', to: 'nandi' }] }),
  ])
  assert.equal(out[0], null)
  assert.deepEqual(out[1], { text: 'turn off', final: false, to: '' })
  assert.equal(out[2].text, 'turn off the lights')
  assert.equal(out[3], null)                     // the box at the top right has it now
})

test('a line Live did not send stays, marked, until it fades', () => {
  const out = run([
    awake(),
    awake({ partial: 'what a day' }),
    awake({ lines: [{ id: '1', text: 'what a day', to: 'ignored' }] }),
    awake({ lines: [{ id: '1', text: 'what a day', to: 'ignored' }] }),       // nothing new
  ])
  assert.deepEqual(out[2], { text: 'what a day', final: true, to: 'ignored' })
  assert.equal(out[3], out[2])                   // the same object: no redraw
})

test('a sentence split by a pause shows as one, growing (spec L-015)', () => {
  const out = run([
    awake(),
    awake({ partial: 'put the lab camera' }),
    awake({ lines: [{ id: '1', text: 'put the lab camera on the screen', to: 'merged' }] }),
    awake({ lines: [{ id: '1', text: 'put the lab camera on the screen', to: 'merged' }], partial: 'and check it' }),
    awake({ lines: [{ id: '1', to: 'merged', text: 'x' }, { id: '2', text: 'put the lab camera on the screen and check it', to: 'nandi' }] }),
  ])
  assert.equal(out[2].text, 'put the lab camera on the screen')
  assert.equal(out[2].final, false)
  assert.equal(out[3].text, 'put the lab camera on the screen and check it')
  assert.equal(out[4], null)
})

test('a line from before is not shown again; asleep or off shows nothing', () => {
  const old = [{ id: '9', text: 'an old line', to: 'ignored' }]
  const out = run([
    awake({ lines: old }),                                   // just mounted: the old line stays unseen
    awake({ lines: old, partial: 'hello' }),
    { on: true, listening: true, asleep: true, partial: '', lines: old },
    { on: true, listening: true, asleep: true, partial: '', lines: [...old, { id: '10', text: 'Hey Nandi', to: 'ignored' }] },
    awake({ lines: [...old, { id: '10', text: 'Hey Nandi', to: 'ignored' }] }),   // woke: the line from asleep is not shown
    { on: false, listening: false, partial: 'x', lines: [] },
  ])
  assert.equal(out[0], null)
  assert.equal(out[1].text, 'hello')
  assert.equal(out[2], null)
  assert.equal(out[3], null)
  assert.equal(out[4], null)
  assert.equal(out[5], null)
})

test('he stopped and nothing came of it: the words go', () => {
  const out = run([awake(), awake({ partial: 'umm' }), awake({ partial: '' })])
  assert.equal(out[1].text, 'umm')
  assert.equal(out[2], null)
})
