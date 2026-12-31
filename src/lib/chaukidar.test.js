import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countText, stateText, stepNow, thenText } from './chaukidar.js'

const COPY = { what: 'the copy is finished', say: 'The copy is finished.', asks: true, then: 'shut down the PC' }
const LATER = { what: 'ten minutes are over', say: 'Ten minutes later.', asks: false, then: '' }
const job = (more = {}) => ({ number: 1, title: 'After the copy', state: 'waiting', step: 1, steps: [COPY], question: 0, story: [], ...more })

test('what he does now', () => {
  assert.equal(stateText(job()), 'waits until the copy is finished')
  assert.equal(stateText(job({ steps: [COPY, LATER], step: 2 })), 'step 2 of 2: waits until ten minutes are over')
  assert.equal(stateText(job({ state: 'asked', question: 12 })), 'asked you (Q12): the answer waits in Dak')
  assert.equal(stateText(job({ state: 'asked' })), 'asked you: the answer waits in Dak')
  assert.equal(stateText(job({ state: 'doing' })), 'is being done now')
})

test('how it ended', () => {
  for (const [state, text] of [['done', 'done'], ['no', 'you said no, nothing was done'], ['over', 'its time was over, nothing was done'],
    ['cancelled', 'cancelled'], ['failed', 'did not work']]) assert.equal(stateText(job({ state })), text)
})

test('what happens then', () => {
  assert.equal(thenText(COPY), 'Then, after your yes: shut down the PC')
  assert.equal(thenText({ ...COPY, asks: false }), 'Then, without asking: shut down the PC')
  assert.equal(thenText(LATER), 'Then you are told')
  assert.equal(thenText({ ...LATER, tell: 'Send the invoice.' }), 'Then you hear: Send the invoice.')
})

test('a job without steps does not break the page', () => {
  assert.equal(stateText({ state: 'waiting', step: 1 }), 'waits until ')
  assert.equal(thenText(stepNow({})), 'Then you are told')
})

test('the head of the list', () => {
  assert.match(countText([]), /^Chaukidar waits for nothing/)
  assert.equal(countText([job()]), 'Chaukidar waits for one thing')
  assert.equal(countText([job(), job({ state: 'asked' })]), 'Chaukidar waits for 2 things · 1 needs your answer')
})
