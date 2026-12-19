// The conversation's card helpers (lib/messages.js): a card frame, and how a card is answered by voice.
import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryPlanOf, memorySkip, MEMORY_STORES, promptMessage, voiceHint } from './messages.js'

test('a card frame keeps the task it was asked for (its task card waits on it)', () => {
  const m = promptMessage({ id: 'p1', kind: 'confirm', title: 'Place a call?', request_id: 'live-1700000000-1' })
  assert.equal(m.requestId, 'live-1700000000-1')
  assert.equal(promptMessage({ id: 'p2' }).requestId, '')
})

test('the voice hint follows the brain: allow / deny, yes / no, an option, the steps, a typed answer, or tap', () => {
  const card = (extra) => promptMessage({ id: 'p', kind: 'form', ...extra })
  assert.equal(voiceHint(promptMessage({ id: 'p', kind: 'confirm' })), 'Say or type “allow” or “deny”')
  assert.equal(voiceHint(card({ fields: [{ name: 'ok', type: 'boolean' }] })), 'Say or type “yes” or “no”')
  assert.equal(voiceHint(card({ fields: [{ name: 'n', type: 'string', enum: ['a', 'b'] }] })),
    'Say or type an option, or “the first one”')
  assert.equal(voiceHint(card({ fields: [{ name: 'answer', type: 'string' }], suggestions: ['Home', 'Office'] })),
    'Say or type an option, or “the first one”', 'a question with ready answers')
  assert.equal(voiceHint(card({ fields: [{ name: 'answer', type: 'string' }] })), 'Answer in the box, or say it', 'typed text')
  assert.equal(voiceHint(card({ fields: [{ name: 'n', type: 'number' }], suggestions: ['1'] })), 'Answer in the box, or say it',
    'ready answers count only for a text field (as in the brain)')
  assert.match(voiceHint(promptMessage({ id: 'p', kind: 'confirm', source: 'vault' })), /^Tap to answer/, 'a secret: tap only')
  // The brain says how (2026-12-20): its word wins over the card's shape.
  assert.equal(voiceHint(card({ answers: 'steps', can_change: true, ref: 'M12', fields: [{ name: 'skip', type: 'string' }] })),
    'Say or type “yes”, “no” or “leave out 2” · or say what to change')
  assert.match(voiceHint(promptMessage({ id: 'p', kind: 'confirm', answers: 'tap' })), /^Tap to answer/)
  assert.equal(voiceHint(promptMessage({ id: 'p', kind: 'form', source: 'vault', answers: 'pick',
    fields: [{ name: 'decision', type: 'string', enum: ['approve', 'cancel'] }] })),
  'Say or type an option, or “the first one”', 'the coding agent’s plan card answers by voice now')
  const m = promptMessage({ id: 'p', answers: 'nonsense', can_change: 'yes', ref: 'C7' })
  assert.equal(m.answers, '', 'an unknown kind is dropped')
  assert.equal(m.canChange, false, 'only a real true counts')
  assert.equal(m.ref, 'C7')
})

test('a memory plan travels under its own key, never as a job plan', () => {
  const m = promptMessage({
    id: 'p9', kind: 'form', title: 'Remember this?', expires_at: Date.now() + 1800000,
    fields: [{ name: 'skip', type: 'string', required: false, default: '' }],
    memory_plan: {
      kind: 'memory', ref: 'M12', plan_no: 12, revision: 1, title: 'Short answers, Riya',
      steps: [
        { n: 1, store: 'lesson', line: 'Lesson: answer in short sentences', replaces: 'L3' },
        { n: 2, store: 'Name', line: 'Names: “Ri”, “Riyu” → Riya' },
        { n: 3, store: 'diary', line: 'Somewhere new' },
        { n: 4, store: 'fact', line: '' },
      ],
      known: ['F4: he works at a lab', ''], cant_do: ['a reminder at 5 — use a reminder'],
    },
  })
  assert.equal(m.plan, null, 'not a job plan')
  assert.equal(m.memoryPlan.ref, 'M12')
  assert.deepEqual(m.memoryPlan.steps.map(s => [s.n, s.store]), [[1, 'lesson'], [2, 'name'], [3, 'other']],
    'stores are read case-blind, unknown ones are "other", steps without a line are dropped')
  assert.equal(m.memoryPlan.steps[0].replaces, 'L3')
  assert.deepEqual(m.memoryPlan.known, ['F4: he works at a lab'])
  assert.deepEqual(m.memoryPlan.cant_do, ['a reminder at 5 — use a reminder'])
  assert.equal(promptMessage({ id: 'p10', kind: 'confirm' }).memoryPlan, null, 'an ordinary card has none')
})

test('a memory plan without a ref names itself from its number; bad shapes are no plan', () => {
  assert.equal(memoryPlanOf({ plan_no: 7, steps: [] }).ref, 'M7')
  assert.equal(memoryPlanOf({ steps: [] }).revision, 1)
  assert.equal(memoryPlanOf([]), null)
  assert.equal(memoryPlanOf('M7'), null)
  assert.deepEqual(MEMORY_STORES, ['lesson', 'habit', 'fact', 'profile', 'name', 'mydata'],
    'the six places the brain plans into')
})

test('the card answers with the step numbers he unticked', () => {
  const steps = [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]
  assert.equal(memorySkip(steps, new Set([1, 2, 3, 4])), '', 'all ticked: leave nothing out')
  assert.equal(memorySkip(steps, new Set([1, 4])), '2,3')
  assert.equal(memorySkip(steps, new Set()), '1,2,3,4')
})
