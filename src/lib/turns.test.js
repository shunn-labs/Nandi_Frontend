// The conversation as turns (lib/turns.js): the chat, Live and the brain's cards joined by request id.
import test from 'node:test'
import assert from 'node:assert/strict'
import { boxTurns, buildTurns, liveTaskTime, requestOf } from './turns.js'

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
    cards: [card('r1', { source: 'chat', startedAt: T - 30_000, seenAt: T - 30_000 })],   // still running (typed)
  })
  assert.deepEqual(boxTurns(turns, T - 1000).map(t => t.id), ['req:r2', 'l1', 'req:r1'])
})

test('a command about the cards is in the Transcript and not in the box', () => {
  const turns = buildTurns({
    messages: [
      { role: 'user', text: 'close the second one', requestId: 'r1', cards: true, ts: T },           // done: no word
      { role: 'user', text: 'close card 5', requestId: 'r2', cards: true, ts: T + 1000 },
      { role: 'ai', id: 'answer-r2', text: 'There is no card 5.', cards: true, ts: T + 1100 },
    ],
    liveLines: [
      { id: 'l1', role: 'live', who: 'you', text: 'lock it', to: 'nandi', what: 'screen', ts: T + 2000 },
      { id: 'l2', role: 'live', who: 'nandi', text: 'It is locked already.', to: '', what: 'screen', ts: T + 2500 },
    ],
    liveTasks: [{ id: 'live-1', text: 'Make the camera bigger', words: 'make the camera bigger', status: 'done', answer: '', screen: 'ok' }],
  }, T + 3000)
  const byId = Object.fromEntries(turns.map(t => [t.id, t]))
  assert.equal(byId['req:r1'].you.text, 'close the second one')
  assert.equal(byId['req:r1'].nandi, null)
  assert.equal(byId['req:r2'].nandi.text, 'There is no card 5.')
  assert.equal(byId['req:live-1'].you.cards, true)
  assert.equal(turns.length, 5)
  assert.deepEqual(boxTurns(turns, T - 1000), [])
})

test('something long is one command in the box, not its pieces (spec L-038)', () => {
  const line = (id, who, text, ts, what = 'long') => ({ id, role: 'live', who, text, to: who === 'you' ? 'nandi' : '', ts, ...(what ? { what } : {}) })
  const turns = buildTurns({
    liveLines: [line('l1', 'you', 'long listening on', T), line('l2', 'you', 'Open the sheet.', T + 1000), line('l3', 'you', 'Add the camera.', T + 9000),
      line('l4', 'nandi', 'Shall I start?', T + 12_000), line('l5', 'you', 'yes', T + 14_000), line('l6', 'nandi', 'The sheet is ready.', T + 20_000, '')],
    liveTasks: [{ id: 'live-1', text: 'Open the sheet. Add the camera.', words: 'Open the sheet. Add the camera.', status: 'done', answer: 'The sheet is ready.' }],
  }, T + 21_000)
  const box = boxTurns(turns, T - 1000)
  assert.deepEqual(box.map(t => [t.you?.text, t.nandi?.text, t.lines.length]), [['Open the sheet. Add the camera.', 'The sheet is ready.', 0]])
  assert.equal(turns.length, 6, 'the Transcript has every line')
})

test('a line without a reply does not take the next command’s', () => {
  // Typed: "close the second one" (done, no word). Then a Live answer's card, which has no line of his before it.
  const turns = buildTurns({
    messages: [
      { role: 'user', text: 'close the second one', requestId: 'r1', cards: true, ts: T },
      { role: 'ai', id: 'live-answer-live-9', text: 'a long list', ts: T + 5000 },
    ],
  }, T + 6000)
  const byId = Object.fromEntries(turns.map(t => [t.id, t]))
  assert.equal(byId['req:r1'].nandi, null)
  assert.equal(byId['req:live-9'].you, null)
  assert.equal(byId['req:live-9'].shown.text, 'a long list')
})

test('a line held back shows in the box with its first step or its answer; one answered after the box came up too', () => {
  const mine = { role: 'user', text: 'show the second mail', requestId: 'r1', held: true, ts: T }
  const waiting = { role: 'ai', thinking: true, requestId: 'r1', held: true, ts: T }
  const box = (state, since) => boxTurns(buildTurns(state, T + 5000), since).map(t => t.id)
  assert.deepEqual(box({ messages: [mine, waiting] }, T - 1000), [])
  assert.deepEqual(box({ messages: [mine, waiting], cards: [card('r1', { source: 'chat', seenAt: T + 900 })] }, T - 1000), ['req:r1'])
  const answer = { role: 'ai', id: 'answer-r1', text: 'Here it is.', ts: T + 2500 }
  assert.deepEqual(box({ messages: [mine, answer] }, T + 500), ['req:r1'])          // the box came up with the answer
  assert.deepEqual(box({ messages: [mine, answer] }, T + 2600), [])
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

test('Live: what she says while a command is with the brain stays in that command, not above it', () => {
  const made = 1766390000                                   // live-<seconds>-<n>
  const id = `live-${made}-1`
  const at = made * 1000
  const liveTasks = [{ id, text: 'Turn off the bedroom lights', words: 'nandi turn the bedroom lights off', status: 'done',
    answer: 'The bedroom light is off. Anything else?' }]
  const liveLines = [
    { id: 'h1', role: 'live', who: 'you', text: 'nandi turn the bedroom lights off', to: 'nandi', ts: at + 300 },
    { id: 's1', role: 'live', who: 'nandi', text: 'On it.', to: '', ts: at + 900 },
    // her answer, said sentence by sentence
    { id: 's2', role: 'live', who: 'nandi', text: 'The bedroom light is off.', to: '', ts: at + 6000 },
    { id: 's3', role: 'live', who: 'nandi', text: 'Anything else?', to: '', ts: at + 7000 },
  ]
  const cards = [card(id, { state: 'done', status: 'ok', seenAt: at + 1200, steps: [{ id: 'x', call: 'home.turn_off({})', state: 'ok' }] })]
  const turns = buildTurns({ liveTasks, liveLines, cards }, at + 8000)
  assert.equal(turns.length, 1)                             // nothing floats above the command
  const t = turns[0]
  assert.equal(t.ts, at + 300)                              // dated by when he said it
  assert.equal(t.command, 'Turn off the bedroom lights')
  assert.equal(t.card.id, id)
  assert.deepEqual(t.lines.map(l => l.text), ['On it.'])
  assert.equal(t.nandi.ts, at + 6000)
})

test('Live: a quick next command does not take the previous command\'s "On it"', () => {
  const made = 1766390000
  const at = made * 1000
  const liveTasks = [
    { id: `live-${made + 1}-2`, text: 'Weather tomorrow', words: 'and the weather tomorrow', status: 'running' },
    { id: `live-${made}-1`, text: 'Lights off', words: 'lights off', status: 'running' },
  ]
  const liveLines = [
    { id: 'h1', role: 'live', who: 'you', text: 'lights off', to: 'nandi', ts: at + 300 },
    { id: 's1', role: 'live', who: 'nandi', text: 'On it.', to: '', ts: at + 900 },
    { id: 'h2', role: 'live', who: 'you', text: 'and the weather tomorrow', to: 'nandi', ts: at + 1500 },
  ]
  const turns = buildTurns({ liveTasks, liveLines }, at + 3000)
  assert.deepEqual(turns.map(t => t.id), [`req:live-${made + 1}-2`, `req:live-${made}-1`])
  assert.deepEqual(turns[0].lines, [])
  assert.deepEqual(turns[1].lines.map(l => l.text), ['On it.'])
})

test('Live: a line she says after the answer, or with no command open, stands on its own', () => {
  const made = 1766390000
  const at = made * 1000
  const liveTasks = [{ id: `live-${made}-1`, text: 'Lights off', words: 'lights off', status: 'done', answer: 'Done.' }]
  const liveLines = [
    { id: 'h1', role: 'live', who: 'you', text: 'lights off', to: 'nandi', ts: at + 100 },
    { id: 's1', role: 'live', who: 'nandi', text: 'Done.', to: '', ts: at + 3000 },
    { id: 's2', role: 'live', who: 'nandi', text: 'By the way, it is raining outside.', to: '', ts: at + 20_000 },
  ]
  const turns = buildTurns({ liveTasks, liveLines }, at + 30_000)
  assert.deepEqual(turns.map(t => t.id), ['s2', `req:live-${made}-1`])
  assert.deepEqual(turns[1].lines, [])
})

test('Live: commands are ordered by when he gave them; the newer one is on top', () => {
  const a = 1766390000
  const b = a + 40
  const liveTasks = [
    { id: `live-${b}-2`, text: 'Weather tomorrow', words: 'weather tomorrow', status: 'running' },
    { id: `live-${a}-1`, text: 'Lights off', words: 'lights off', status: 'done', answer: 'Done.' },
  ]
  const turns = buildTurns({ liveTasks }, b * 1000 + 5000)
  assert.deepEqual(turns.map(t => t.id), [`req:live-${b}-2`, `req:live-${a}-1`])
  assert.equal(liveTaskTime(`live-${a}-1`), a * 1000)
  assert.equal(liveTaskTime('r1'), 0)
})

test('an earlier visit: the steps the brain saved come back as the turn\'s card, joined by request id', () => {
  const at = T - 3_600_000
  const messages = [
    { role: 'user', id: 'hist-1-human-0', text: 'Turn off the bedroom lights', ts: at, history: true, requestId: 'live-1766390000-1' },
    { role: 'ai', id: 'hist-1-assistant-1', text: 'It is offline.', ts: at + 4000, history: true, requestId: 'live-1766390000-1',
      steps: [{ label: 'home.list', call: 'home.list({})', ok: true, result: '3 devices', ms: 120 },
        { label: 'home.off', call: 'home.off({"room":"bed"})', ok: false, result: 'device offline' }] },
    { role: 'user', id: 'hist-2-human-2', text: 'weather?', ts: at + 9000, history: true, requestId: '' },
    { role: 'ai', id: 'hist-2-assistant-3', text: 'Sunny.', ts: at + 12_000, history: true, requestId: '',
      steps: [{ label: 'w.get', call: 'w.get({})', ok: null, result: 'sunny' }] },
  ]
  // The Live task restored from this browser: his own words win over the command the brain kept.
  const liveTasks = [{ id: 'live-1766390000-1', text: 'Turn off the bedroom lights', words: 'bedroom lights off please', status: 'done', answer: 'It is offline.' }]
  const turns = buildTurns({ messages, liveTasks }, T)
  assert.equal(turns.length, 2)
  const [w, l] = turns
  assert.deepEqual(w.card.steps.map(x => x.state), ['kept'])          // saved before ✓ / ✗ were kept
  assert.equal(l.id, 'req:live-1766390000-1')
  assert.equal(l.you.text, 'bedroom lights off please')
  assert.equal(l.command, 'Turn off the bedroom lights')
  assert.deepEqual(l.card.steps.map(x => [x.call, x.state, x.result]),
    [['home.list({})', 'ok', '3 devices'], ['home.off({"room":"bed"})', 'failed', 'device offline']])
  assert.equal(l.card.state, 'done')
})
