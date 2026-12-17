// The conversation's card helpers (lib/messages.js): a card frame, and how a card is answered by voice.
import test from 'node:test'
import assert from 'node:assert/strict'
import { promptMessage, voiceHint } from './messages.js'

test('a card frame keeps the task it was asked for (its task card waits on it)', () => {
  const m = promptMessage({ id: 'p1', kind: 'confirm', title: 'Place a call?', request_id: 'live-1700000000-1' })
  assert.equal(m.requestId, 'live-1700000000-1')
  assert.equal(promptMessage({ id: 'p2' }).requestId, '')
})

test('the voice hint follows the brain: allow / deny, yes / no, an option, or tap', () => {
  const card = (extra) => promptMessage({ id: 'p', kind: 'form', ...extra })
  assert.equal(voiceHint(promptMessage({ id: 'p', kind: 'confirm' })), 'Say “allow” or “deny”')
  assert.equal(voiceHint(card({ fields: [{ name: 'ok', type: 'boolean' }] })), 'Say “yes” or “no”')
  assert.equal(voiceHint(card({ fields: [{ name: 'n', type: 'string', enum: ['a', 'b'] }] })), 'Say an option, or “the first one”')
  assert.equal(voiceHint(card({ fields: [{ name: 'answer', type: 'string' }], suggestions: ['Home', 'Office'] })),
    'Say an option, or “the first one”', 'a question with ready answers')
  assert.match(voiceHint(card({ fields: [{ name: 'answer', type: 'string' }] })), /^Tap to answer/, 'typed text')
  assert.match(voiceHint(card({ fields: [{ name: 'a', type: 'string' }, { name: 'b', type: 'string' }] })), /^Tap to answer/,
    'two fields')
  assert.match(voiceHint(card({ fields: [{ name: 'n', type: 'number' }], suggestions: ['1'] })), /^Tap to answer/,
    'ready answers count only for a text field (as in the brain)')
  assert.match(voiceHint(promptMessage({ id: 'p', kind: 'confirm', source: 'vault' })), /^Tap to answer/, 'a secret: tap only')
})
