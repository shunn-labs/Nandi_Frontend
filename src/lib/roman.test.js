// Hindi in English letters (lib/roman.js): the cases are the brain's own file, so both write a word the same way.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { roman, hasHindi } from './roman.js'
import { popupLines } from './livePopup.js'
import { initialWork, workReduce } from './work.js'
import { dakItem } from './dak.js'
import { answerRow } from './munshiView.js'

const CASES = JSON.parse(readFileSync(new URL('./roman/cases.json', import.meta.url), 'utf8'))

test('every shared case', () => {
  for (const [hindi, wanted] of CASES) {
    assert.equal(roman(hindi), wanted, hindi)
    assert.equal(roman(wanted), wanted)
  }
})

test('English, empty and odd texts', () => {
  assert.equal(roman('Turn on the light.\n\n  two  spaces'), 'Turn on the light.\n\n  two  spaces')
  assert.equal(roman(null), '')
  assert.equal(roman(undefined), '')
  assert.ok(!hasHindi(roman('ॐ नमः शिवाय')))
  assert.equal(typeof roman('क्'.repeat(300)), 'string')
})

test('what was said shows in English letters: the pop-up, a task card, a Dak question, a card asked aloud', () => {
  const popup = popupLines({ on: true, listening: true, partial: 'पंखा बंद कर दो', said: 'हो गया।' })
  assert.equal(popup.heard.text, '“Pankha band kar do”')
  assert.equal(popup.said, 'Nandi: Ho gaya.')
  const s = workReduce(initialWork(), { action: 'work', request_id: 'live-1-1', seq: 1, state: 'running', title: 'Turn off the fan',
    words: 'पंखा बंद कर दो', source: 'live', steps: [] })
  assert.equal(s.cards['live-1-1'].words, 'Pankha band kar do')
  assert.equal(dakItem({ id: 'a', title: 'T', action: { say: 'भेज दूँ?', then: 'भेज दो' } }).action.then, 'भेज दो', 'the command itself is not re-spelled')
  assert.ok(!hasHindi(dakItem({ id: 'a', title: 'T', action: { say: 'भेज दूँ?', then: 'x' } }).action.say))
  assert.equal(answerRow({ role: 'prompt', id: 'c1', status: 'open', kind: 'confirm' }, { on: true, canListen: true, id: 'c1', phase: 'speaking', say: 'भेज दूँ?' }).said, roman('भेज दूँ?'))
})
