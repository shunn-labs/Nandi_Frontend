// What he is saying right now, above the typing box (lib/liveWords.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { LONG_NOTE, liveWordsMemory, liveWordsStep, longListening } from './liveWords.js'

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

test('something long (spec L-038): all of it stays through his pauses and each line, until it is over', () => {
  const long = (extra) => awake({ mode: 'dictation', ...extra })
  const l1 = { id: '1', text: 'activate long listening mode', to: 'nandi', what: 'long listening on' }
  const l2 = { id: '2', text: 'Open the sheet.', to: 'nandi', what: 'long listening' }
  const l3 = { id: '3', text: 'the news at nine', to: 'skip', what: "not the owner's voice" }
  const out = run([
    awake(),
    awake({ partial: 'activate long listening mode' }),
    long({ partial: 'activate long listening mode' }),
    long({ lines: [l1] }),
    long({ lines: [l1], partial: 'Open the' }),
    long({ lines: [l1], partial: 'Open the sheet.' }),
    long({ lines: [l1, l2] }),                                     // the line came: his text follows at once
    long({ lines: [l1, l2], partial: 'Open the sheet.' }),
    long({ lines: [l1, l2, l3] }),                                 // a TV: his words stay as they are
    long({ lines: [l1, l2, l3], partial: 'Open the sheet. And add' }),
    awake({ mode: 'talking', lines: [l1, l2, l3], partial: '' }),
  ])
  assert.deepEqual(out.map(w => w && w.text), [null, 'activate long listening mode', 'activate long listening mode', 'activate long listening mode', 'Open the', 'Open the sheet.',
    'Open the sheet.', 'Open the sheet.', 'Open the sheet.', 'Open the sheet. And add', null])
  assert.ok(out.slice(2, -1).every(w => w.long && !w.final))
  assert.equal(out[7], out[5], 'no redraw in between')
  const first = run([long()])
  assert.deepEqual(first, [{ text: '', final: false, to: '', long: true }], 'a page opened in the middle: the note at least')
  assert.equal(longListening({ on: true, listening: true, asleep: true, mode: 'dictation' }), false)
  assert.match(LONG_NOTE, /that’s it/)
})
