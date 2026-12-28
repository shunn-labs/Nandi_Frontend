// The conversation's card helpers (lib/messages.js): a card frame, and how a card is answered by voice.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  aboutCards, answerKind, jobPlanOf, letGo, memoryPlanOf, skipped, MEMORY_STORES, promptMessage, voiceHint,
} from './messages.js'

test('a card frame keeps the task it was asked for (its task card waits on it)', () => {
  const m = promptMessage({ id: 'p1', kind: 'confirm', title: 'Place a call?', request_id: 'live-1700000000-1' })
  assert.equal(m.requestId, 'live-1700000000-1')
  assert.equal(promptMessage({ id: 'p2' }).requestId, '')
  assert.deepEqual([promptMessage({ id: 'p2' }).quiet, promptMessage({ id: 'p2', quiet: true }).quiet], [false, true])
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
  assert.equal(skipped(steps, new Set([1, 2, 3, 4])), '', 'all ticked: leave nothing out')
  assert.equal(skipped(steps, new Set([1, 4])), '2,3')
  assert.equal(skipped(steps, new Set()), '1,2,3,4')
})

test('a prompt frame with a long job\'s plan gets its own card data', () => {
  const m = promptMessage({
    id: 'p20', kind: 'form', source: 'job', title: 'Start this job: Compare laptops?', expires_at: Date.now() + 1000,
    fields: [{ name: 'skip', type: 'string', required: false, default: '' }], can_change: true, answers: 'steps',
    job_plan: {
      job_id: 'job-1a', revision: 2, title: 'Compare laptops', size: 'big', effort: 'mixed', cost_usd: 0.31, limit_usd: 0.5,
      steps: [
        { n: 1, line: 'Prices of the three', uses: 'web', effort: 'high' },
        { n: 2, line: 'What you own today', uses: 'my data', effort: 'low' },
        { n: 3, line: ' ' },
      ],
      found: ['Your budget note of May', ''], assumptions: ['Prices in rupees'],
      left_out: [{ text: 'Buy one', why: 'only you pay' }, { why: 'no text' }, 'nonsense'],
    },
  })
  assert.equal(m.plan, null)
  assert.equal(m.memoryPlan, null)
  assert.equal(answerKind({ ...m, answers: '' }), 'steps', 'also from a brain that does not say how it is answered')
  const { jobPlan: j } = m
  assert.deepEqual([j.job_id, j.revision, j.title, j.size, j.cost, j.limit], ['job-1a', 2, 'Compare laptops', 'big', 0.31, 0.5])
  assert.deepEqual(j.steps, [
    { n: 1, line: 'Prices of the three', uses: 'web', effort: 'high' },
    { n: 2, line: 'What you own today', uses: 'my data', effort: 'medium' },
  ], 'a step without a line is dropped; effort is medium or high, nothing else')
  assert.deepEqual([j.found, j.assumptions], [['Your budget note of May'], ['Prices in rupees']])
  assert.deepEqual(j.left_out, [{ text: 'Buy one', why: 'only you pay' }])
  assert.equal(skipped(j.steps, new Set([1])), '2')
})

test('a long job\'s plan in a bad shape breaks nothing', () => {
  assert.equal(jobPlanOf(null), null)
  assert.equal(jobPlanOf([]), null)
  assert.equal(jobPlanOf('plan'), null)
  assert.deepEqual(jobPlanOf({ steps: 'x', found: 3, left_out: {}, cost_usd: 'a lot', revision: -1 }),
    { job_id: '', revision: 1, title: '', steps: [], found: [], assumptions: [], left_out: [], size: 'small', cost: 0, limit: 0 })
  assert.equal(promptMessage({ id: 'p21' }).jobPlan, null, 'an ordinary card has none')
})

// ── His line was about the cards on the screen (spec L-025) ────────────────────
const line = (id, held = true) => [
  { role: 'user', text: `line ${id}`, requestId: id, held },
  { role: 'ai', text: '', thinking: true, requestId: id, held },
]

test('about the cards: his line is marked and its placeholder goes; the other lines are not touched', () => {
  const list = [{ role: 'notification', id: 'n1' }, ...line('r1'), ...line('r2')]
  const out = aboutCards(list, 'r1')
  assert.deepEqual(out.map(m => m.id || `${m.role} ${m.requestId}`), ['n1', 'user r1', 'user r2', 'ai r2'])
  assert.deepEqual([out[1].cards, out[1].held], [true, false])
  assert.equal(out[2], list[3])
})

test('about the cards, and Nandi has one line to say: it takes the placeholder’s place', () => {
  const out = aboutCards(line('r1'), 'r1', 'There is no card 5.')
  assert.equal(out.length, 2)
  assert.deepEqual([out[1].id, out[1].text, out[1].thinking, out[1].cards], ['answer-r1', 'There is no card 5.', undefined, true])
})

test('a line that was held back is let go, his and its placeholder; nothing to let go: the same list', () => {
  const list = [...line('r1'), ...line('r2')]
  assert.deepEqual(letGo(list, 'r1').map(m => m.held), [false, false, true, true])
  const none = [...line('r1', false)]
  assert.equal(letGo(none, 'r1'), none)
})
