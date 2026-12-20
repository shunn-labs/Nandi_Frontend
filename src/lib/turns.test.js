// The conversation as turns (lib/turns.js): the chat, Live and the brain's cards joined by request id.
import test from 'node:test'
import assert from 'node:assert/strict'
import { boxTurns, buildTurns, requestOf } from './turns.js'

const T = 1_700_000_000_000
const card = (id, extra = {}) => ({ id, state: 'running', status: '', title: `Task ${id}`, source: 'live', startedAt: T, seenAt: T,
  changedAt: T, doneAt: 0, steps: [], ...extra })

test('the request id of a reply: its placeholder, its id, or Live’s answer card', () => {
  assert.equal(requestOf({ role: 'ai', thinking: true, requestId: 'r1' }), 'r1')
  assert.equal(requestOf({ role: 'ai', id: 'answer-r2' }), 'r2')
  assert.equal(requestOf({ role: 'ai', id: 'live-answer-r3' }), 'r3')
  assert.equal(requestOf({ role: 'ai', id: 'hist-9' }), '')
})

test('typed: his line, the pending reply, then the card and the answer make one turn; newest first', () => {
  let messages = [
    { role: 'user', text: 'lights off', ts: T, id: 'u1' },
    { role: 'ai', thinking: true, requestId: 'r1', ts: T },
  ]
  let turns = buildTurns({ messages })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].id, 'req:r1')
  assert.equal(turns[0].you.text, 'lights off')
  assert.equal(turns[0].pending, true)
  assert.equal(turns[0].source, 'chat')
  // the card arrives (a prompt between his line and the placeholder, as insertCard puts it)
  messages = [messages[0], { role: 'prompt', id: 'p1', requestId: 'r1', status: 'open', title: 'Allow', ts: T + 500 }, messages[1]]
  turns = buildTurns({ messages, cards: [card('r1')] })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].card.id, 'r1')
  assert.equal(turns[0].pending, false)
  assert.deepEqual(turns[0].prompts.map(p => p.id), ['p1'])
  // the answer replaces the placeholder; a second, newer turn goes on top
  messages = [messages[0], messages[1], { role: 'ai', id: 'answer-r1', text: 'Done.', ts: T + 2000 },
    { role: 'user', text: 'and the fan', ts: T + 5000 }, { role: 'ai', thinking: true, requestId: 'r2', ts: T + 5000 }]
  turns = buildTurns({ messages, cards: [card('r1', { state: 'done', status: 'ok' })] })
  assert.deepEqual(turns.map(t => t.id), ['req:r2', 'req:r1'])
  assert.equal(turns[1].nandi.text, 'Done.')
  assert.equal(turns[1].ts, T)
})

test('Live: the task, its card, the line heard and the line said make one turn; room talk stands alone', () => {
  const liveTasks = [{ id: 'r9', text: 'Turn the lights off', words: 'lights off please', status: 'done', answer: 'Lights are off.' }]
  const liveLines = [
    { id: 'live-heard-1', role: 'live', who: 'you', text: 'what a day', to: 'ignored', ts: T + 100 },
    { id: 'live-heard-2', role: 'live', who: 'you', text: 'Lights off, please.', to: 'nandi', ts: T + 1000 },
    { id: 'live-said-1', role: 'live', who: 'nandi', text: 'Lights are off.', to: '', ts: T + 4000 },
  ]
  const turns = buildTurns({ liveTasks, liveLines, cards: [card('r9', { state: 'done', status: 'ok', startedAt: T + 1500 })] })
  assert.deepEqual(turns.map(t => t.id), ['req:r9', 'live-heard-1'])
  const t = turns[0]
  assert.equal(t.source, 'live')
  assert.equal(t.you.text, 'lights off please')         // his own words, dated by the line Live heard
  assert.equal(t.you.ts, T + 1000)
  assert.equal(t.ts, T + 1000)
  assert.equal(t.nandi.text, 'Lights are off.')
  assert.equal(t.nandi.ts, T + 4000)
  assert.equal(t.card.id, 'r9')
  assert.equal(turns[1].single.to, 'ignored')
})

test('Live: a sentence split by a pause shows once, as the task he gave (spec L-015)', () => {
  const liveTasks = [{ id: 'r7', text: 'Show the lab camera and check it', words: 'put the lab camera on the screen and check it', status: 'running', answer: '' }]
  const liveLines = [
    { id: 'live-heard-1', role: 'live', who: 'you', text: 'put the lab camera on the screen', to: 'merged', ts: T + 100 },
    { id: 'live-heard-2', role: 'live', who: 'you', text: 'put the lab camera on the screen and check it', to: 'nandi', ts: T + 1200 },
  ]
  const turns = buildTurns({ liveTasks, liveLines })
  assert.deepEqual(turns.map(t => t.id), ['req:r7'])
  assert.equal(turns[0].you.text, 'put the lab camera on the screen and check it')
  assert.equal(turns[0].you.ts, T + 1200)
})

test('Live: a task sent and not yet answered is pending; its Answer card is what was shown', () => {
  const liveTasks = [{ id: 'r5', text: 'read my sheet', words: 'read my sheet', status: 'running', answer: '' }]
  let turns = buildTurns({ liveTasks })
  assert.equal(turns[0].pending, true)
  turns = buildTurns({ liveTasks, cards: [card('r5')], messages: [{ role: 'ai', id: 'live-answer-r5', text: '| a | b |', panel: true, ts: T }] })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].pending, false)
  assert.equal(turns[0].shown.text, '| a | b |')
})

test('a notification, a job without a request, an earlier visit’s pair', () => {
  const messages = [
    { role: 'user', id: 'h1', text: 'hello', ts: T - 9000, history: true },
    { role: 'ai', id: 'h2', text: 'Hello.', ts: T - 8000, history: true },
    { role: 'notification', id: 'n1', title: 'Mail', ts: T - 5000 },
    { role: 'activity', id: 'j1', state: 'done', title: 'Job', ts: T - 3000 },
    { role: 'activity', id: 'j2', state: 'running', title: 'Phone job', request_id: 'r7', ts: T - 1000 },
  ]
  const turns = buildTurns({ messages, cards: [card('r7', { source: 'chat' })] })
  assert.deepEqual(turns.map(t => t.id), ['req:r7', 'j1', 'n1', 'msg:h1'])
  assert.equal(turns[3].you.text, 'hello')
  assert.equal(turns[3].nandi.text, 'Hello.')
  assert.equal(turns[0].jobs[0].id, 'j2')
  assert.equal(turns[1].single.role, 'activity')
})

test('the box shows the recent turns newest first, anything still moving, and Live’s own lines only', () => {
  const turns = buildTurns({
    messages: [
      { role: 'user', text: 'old', ts: T - 60_000 }, { role: 'ai', id: 'answer-r0', text: 'old answer', ts: T - 59_000 },
      { role: 'notification', id: 'n1', title: 'Mail', ts: T - 100 },
      { role: 'user', text: 'new', ts: T }, { role: 'ai', thinking: true, requestId: 'r2', ts: T },
    ],
    liveLines: [
      { id: 'l1', role: 'live', who: 'nandi', text: 'Is that all?', to: '', ts: T - 50 },
      { id: 'l2', role: 'live', who: 'you', text: 'hmm', to: 'ignored', ts: T - 40 },
    ],
    cards: [card('r1', { startedAt: T - 30_000, seenAt: T - 30_000 })],   // still running
  })
  assert.deepEqual(boxTurns(turns, T - 1000).map(t => t.id), ['req:r2', 'l1', 'req:r1'])
})

test('Live: the command Nandi took from his words shows when it differs from them', () => {
  const liveTasks = [
    { id: 'r1', text: 'Turn the lights off', words: 'lights off please', status: 'done', answer: 'Done.' },
    { id: 'r2', text: 'Play music', words: 'play music', status: 'done', answer: 'Playing.' },
  ]
  const turns = buildTurns({ liveTasks })
  const byId = Object.fromEntries(turns.map(t => [t.id, t]))
  assert.equal(byId['req:r1'].command, 'Turn the lights off')
  assert.equal(byId['req:r2'].command, '')                     // the same words: nothing extra to show
  // A typed message has no command of its own.
  const typed = buildTurns({ messages: [{ role: 'user', text: 'lights off', ts: T }] })
  assert.equal(typed[0].command, '')
})
