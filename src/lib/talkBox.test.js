// When the Nandi box is up (lib/talkBox.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { HUSH_MS, initialLiveLog, liveLogStep } from './liveLog.js'
import { aboutCards, letGo } from './messages.js'
import { TALK_LINGER_MS, hush, onlyHushed, talkActivity, talkFoldsAt, talkIsUp } from './talkBox.js'

const T = 1_700_000_000_000

test('the default quiet time: 12 seconds', () => {
  assert.equal(TALK_LINGER_MS, 12000)
})

test('nothing yet: down; a line he said: up for 12 s, then down', () => {
  const none = talkActivity({})
  assert.deepEqual(none, { at: 0, ongoing: false, busy: false, busyAt: 0 })
  assert.equal(talkIsUp(none, T), false)
  const a = talkActivity({ messages: [{ role: 'user', text: 'lights off', ts: T }] })
  assert.equal(a.at, T)
  assert.equal(talkIsUp(a, T + 11_999), true)
  assert.equal(talkIsUp(a, T + 12_000), false)
  assert.equal(talkFoldsAt(a), T + TALK_LINGER_MS)
})

test('the owner’s quiet time from Settings is used instead of 12 s', () => {
  const a = talkActivity({ messages: [{ role: 'user', text: 'lights off', ts: T }] })
  assert.equal(talkIsUp(a, T + 4_999, 0, 5000), true)
  assert.equal(talkIsUp(a, T + 5_000, 0, 5000), false)
  assert.equal(talkIsUp(a, T + 59_000, 0, 60_000), true)
  assert.equal(talkFoldsAt(a, 30_000), T + 30_000)
})

test('a pending reply, a running task or an open card keeps it up', () => {
  const pending = talkActivity({ messages: [{ role: 'user', ts: T }, { role: 'ai', thinking: true, ts: T }] })
  assert.equal(pending.ongoing, true)
  assert.equal(talkIsUp(pending, T + 60_000), true)
  assert.equal(talkFoldsAt(pending), 0)
  const running = talkActivity({ cards: [{ state: 'running', changedAt: T, doneAt: 0 }] })
  assert.equal(talkIsUp(running, T + 60_000), true)
  const open = talkActivity({ messages: [{ role: 'prompt', status: 'open', ts: T }] })
  assert.equal(talkIsUp(open, T + 60_000), true)
  const closed = talkActivity({ messages: [{ role: 'prompt', status: 'allowed', ts: T }] })
  assert.equal(talkIsUp(closed, T + 60_000), false)
})

test('talking never opens the box: it opens when a command is sent', () => {
  // He presses Talk (or Live hears him) while the box is down: nothing moved, so it stays down.
  const talking = talkActivity({ busy: true, busyAt: T })
  assert.equal(talkIsUp(talking, T + 100, 0, TALK_LINGER_MS, false), false)
  // He stopped without sending anything: still down (the end of talking is not a move).
  const stopped = talkActivity({ busy: false, busyAt: T + 3000 })
  assert.equal(talkIsUp(stopped, T + 3100, 0, TALK_LINGER_MS, false), false)
  // The command is sent: up.
  const sent = talkActivity({ messages: [{ role: 'user', text: 'lights off', ts: T + 3200 }], busy: false, busyAt: T + 3000 })
  assert.equal(talkIsUp(sent, T + 3300, 0, TALK_LINGER_MS, false), true)
})

test('someone talking keeps an open box up; the quiet time counts from when the talking ended', () => {
  // The last move was long ago, but Nandi is still reading out a long answer: the box stays.
  const speaking = talkActivity({ messages: [{ role: 'user', ts: T }], busy: true, busyAt: T + 1000 })
  assert.equal(talkIsUp(speaking, T + 40_000, 0, TALK_LINGER_MS, true), true)
  assert.equal(talkFoldsAt(speaking), 0)
  // She stopped at T + 40 s: the box stays 12 s from then, not from the last move.
  const done = talkActivity({ messages: [{ role: 'user', ts: T }], busy: false, busyAt: T + 40_000 })
  assert.equal(talkIsUp(done, T + 51_999, 0, TALK_LINGER_MS, true), true)
  assert.equal(talkIsUp(done, T + 52_000, 0, TALK_LINGER_MS, true), false)
  assert.equal(talkFoldsAt(done), T + 52_000)
  // He starts a second command while the box is up: it stays while he talks.
  const second = talkActivity({ messages: [{ role: 'user', ts: T }], busy: true, busyAt: T + 50_000 })
  assert.equal(talkIsUp(second, T + 70_000, 0, TALK_LINGER_MS, true), true)
})

test('a finished task counts from when it ended (this screen’s clock), not from the brain’s start', () => {
  const a = talkActivity({ cards: [{ state: 'done', startedAt: T + 99_000_000, changedAt: T + 3000, doneAt: T + 3000 }] })
  assert.equal(a.at, T + 3000)
  assert.equal(a.ongoing, false)
  assert.equal(talkIsUp(a, T + 3000 + 11_000), true)
  assert.equal(talkIsUp(a, T + 3000 + 12_001), false)
})

test('Live: a line heard for Nandi or said by her counts; room talk does not; an earlier visit does not', () => {
  const a = talkActivity({ liveLines: [
    { who: 'you', to: 'ignored', ts: T + 5000 },
    { who: 'you', to: 'nandi', ts: T + 1000 },
    { who: 'nandi', to: '', ts: T + 2000 },
  ], messages: [{ role: 'user', ts: T + 9000, history: true }] })
  assert.equal(a.at, T + 2000)
})

test('closed by hand: down until something newer happens', () => {
  const a = talkActivity({ cards: [{ state: 'running', changedAt: T }] })
  assert.equal(talkIsUp(a, T + 100, T + 50), false)               // closed after the last move
  const b = talkActivity({ cards: [{ state: 'running', changedAt: T + 200 }] })
  assert.equal(talkIsUp(b, T + 300, T + 50), true)                // a new step arrived
})

test('a second command restarts the quiet time: the box goes 12 s after the last move, not the first', () => {
  // Command 1 at T, its task done and answered by T + 3 s.
  const cmd1 = [{ role: 'user', ts: T }, { role: 'ai', ts: T + 3000 }]
  const card1 = { state: 'done', changedAt: T + 2500, doneAt: T + 2500 }
  const first = talkActivity({ messages: cmd1, cards: [card1] })
  assert.equal(talkFoldsAt(first), T + 15_000)
  // Command 2 at T + 6 s: running until T + 8 s, answered at T + 9 s.
  const sent = talkActivity({ messages: [...cmd1, { role: 'user', ts: T + 6000 }, { role: 'ai', thinking: true, ts: T + 6000 }],
    cards: [card1, { state: 'running', changedAt: T + 7000, doneAt: 0 }] })
  assert.equal(talkIsUp(sent, T + 15_500, 0, TALK_LINGER_MS, true), true)   // past the first fold: still up
  assert.equal(talkFoldsAt(sent), 0)                                         // nothing counts while it works
  const answered = talkActivity({ messages: [...cmd1, { role: 'user', ts: T + 6000 }, { role: 'ai', ts: T + 9000 }],
    cards: [card1, { state: 'done', changedAt: T + 8000, doneAt: T + 8000 }] })
  assert.equal(talkIsUp(answered, T + 13_000, 0, TALK_LINGER_MS, true), true)
  assert.equal(talkIsUp(answered, T + 20_999, 0, TALK_LINGER_MS, true), true)
  assert.equal(talkIsUp(answered, T + 21_000, 0, TALK_LINGER_MS, true), false)
  assert.equal(talkFoldsAt(answered), T + 21_000)                            // 12 s after the second answer
  // She reads the second answer out until T + 11 s: 12 s from the end of her voice.
  const spoken = talkActivity({ messages: [...cmd1, { role: 'user', ts: T + 6000 }, { role: 'ai', ts: T + 9000 }],
    cards: [card1, { state: 'done', changedAt: T + 8000, doneAt: T + 8000 }], busy: false, busyAt: T + 11_000 })
  assert.equal(talkFoldsAt(spoken), T + 23_000)
})

test('Live: a second command heard restarts the quiet time the same way', () => {
  const lines = [
    { who: 'you', to: 'nandi', text: 'lights off', ts: T },
    { who: 'nandi', text: 'Done.', ts: T + 2000 },
  ]
  assert.equal(talkFoldsAt(talkActivity({ liveLines: lines })), T + 14_000)
  const more = [...lines, { who: 'you', to: 'nandi', text: 'and the fan', ts: T + 7000 }, { who: 'nandi', text: 'Fan off.', ts: T + 9000 }]
  assert.equal(talkFoldsAt(talkActivity({ liveLines: more })), T + 21_000)
})

test('a command about the cards does not open the box again; the next one does', () => {
  const clear = T + 1000                                         // "clear the screen", asked at T, done a second later
  const hushes = hush([], 'r1', clear)
  const his = { role: 'user', text: 'clear the screen', ts: T }
  const up = (more, now) => talkIsUp(talkActivity({ ...more, hushes }), now, clear)
  // still running, its last step, its reply (typed), its answer card (Live)
  assert.equal(up({ messages: [his, { role: 'ai', thinking: true, requestId: 'r1', ts: T }] }, clear + 10), false)
  assert.equal(up({ cards: [{ id: 'r1', state: 'running', changedAt: clear + 200 }] }, clear + 300), false)
  assert.equal(up({ cards: [{ id: 'r1', state: 'done', changedAt: clear + 900, doneAt: clear + 900 }] }, clear + 1000), false)
  assert.equal(up({ messages: [his, { role: 'ai', id: 'answer-r1', ts: clear + 900 }] }, clear + 1000), false)
  assert.equal(up({ messages: [{ role: 'ai', id: 'live-answer-r1', ts: clear + 900 }] }, clear + 1000), false)
  // another command's reply does
  assert.equal(up({ messages: [his, { role: 'ai', id: 'answer-r2', ts: clear + 900 }] }, clear + 1000), true)
  // and so does this one, when it also does something else ("close this and tell me the weather")
  const step = (domain, call) => ({ id: call, domain, call, state: 'ok' })
  const card = (...steps) => ({ id: 'r1', state: 'done', changedAt: clear + 900, doneAt: clear + 900, steps })
  assert.equal(up({ cards: [card(step('screen', 'close(front)'), step('files', 'hide(a.xlsx)'))] }, clear + 1000), false)
  assert.equal(up({ cards: [card(step('screen', 'close(front)'), step('research', 'weather()'))] }, clear + 1000), true)
})

test('several such commands in a row: none of them opens it', () => {
  const hushes = hush(hush(hush([], 'r1', T), 'r2', T + 4000), 'r1', T + 5000)
  assert.deepEqual(hushes.map(h => h.id), ['r2', 'r1'], 'each once, the latest last')
  const reply = (id, ts) => ({ role: 'ai', id: `answer-${id}`, ts })
  assert.equal(talkActivity({ messages: [reply('r1', T + 100), reply('r2', T + 4100)], hushes }).at, 0)
  assert.equal(talkActivity({ messages: [reply('r1', T + 100), reply('r3', T + 6000)], hushes }).at, T + 6000)
})

test('the box goes when all it holds is about the cards', () => {
  const hushes = hush([], 'live-1', T)
  assert.equal(onlyHushed([{ id: 'req:live-1' }], hushes), true)
  assert.equal(onlyHushed([], hushes), true)
  assert.equal(onlyHushed([{ id: 'req:live-1' }, { id: 'req:r2' }], hushes), false, 'an answer he still reads')
  assert.equal(onlyHushed([{ id: 'live-said-1' }], hushes), false)
})

test('what Nandi says about it does not either: until his next line, or 20 seconds', () => {
  const hushes = hush([], 'live-1', T)
  const hers = (ts) => ({ who: 'nandi', text: 'Cleared. The camera stays.', ts })
  const his = (ts, to = 'nandi') => ({ who: 'you', text: 'what is the time', to, ts })
  const at = (...liveLines) => talkActivity({ liveLines, hushes }).at
  assert.equal(at(his(T - 2000), hers(T + 1500)), T - 2000)
  assert.equal(at(hers(T + 1500), his(T + 5000), hers(T + 6000)), T + 6000)
  assert.equal(at(hers(T + 1500), his(T + 5000, 'ignored'), hers(T + 6000)), 0, 'room talk is not his next line')
  assert.equal(at(hers(T + HUSH_MS + 1)), T + HUSH_MS + 1)
})

test('a task out of sight, a quiet question and a question that waits as a chip do not hold the box', () => {
  assert.deepEqual(talkActivity({ cards: [{ id: 'a', state: 'running', tucked: true, changedAt: T }] }),
    { at: 0, ongoing: false, busy: false, busyAt: 0 })
  const ask = (more) => ({ role: 'prompt', id: 'p1', status: 'open', ts: T, ...more })
  assert.deepEqual(talkActivity({ messages: [ask({ quiet: true })] }), { at: 0, ongoing: false, busy: false, busyAt: 0 })
  const chip = talkActivity({ messages: [ask()], small: new Set(['p1']) })
  assert.deepEqual([chip.at, chip.ongoing], [T, false])
  assert.equal(talkActivity({ messages: [ask()], small: new Set() }).ongoing, true)
})

// ── A command the brain's client control did at once (spec L-025) ──────────────
const typed = (id, held) => [
  { role: 'user', text: 'close the second one', requestId: id, held, ts: T },
  { role: 'ai', thinking: true, requestId: id, held, ts: T },
]

test('a typed line about the cards never brings the box up, with or without a word from Nandi', () => {
  const up = (messages, now) => talkIsUp(talkActivity({ messages }), now)
  const line = typed('r1', true)
  assert.equal(up(line, T + 50), false, 'held back until the brain has said what it is')
  assert.equal(up(aboutCards(line, 'r1'), T + 300), false)
  assert.equal(up(aboutCards(line, 'r1', 'There is no card 5.'), T + 300), false)
})

test('a line that was held back and is something else brings the box up after all', () => {
  const up = (messages, cards, now) => talkIsUp(talkActivity({ messages, cards }), now)
  const line = typed('r1', true)
  assert.equal(up(line, [{ id: 'r1', state: 'running', changedAt: T + 900, doneAt: 0, steps: [] }], T + 950), true, 'its first step')
  assert.equal(up(letGo(line, 'r1'), [], T + 3001), true, 'the brain kept him waiting')
  const answered = [line[0], { role: 'ai', id: 'answer-r1', text: 'It is five.', ts: T + 1200 }]
  assert.equal(up(answered, [], T + 1250), true, 'its answer')
})

test('it takes nothing away from a box that is up for something else', () => {
  const other = { id: 'r0', state: 'running', changedAt: T - 5000, doneAt: 0, steps: [] }
  assert.equal(talkIsUp(talkActivity({ messages: aboutCards(typed('r1', true), 'r1'), cards: [other] }), T + 300), true)
})

test('Live: neither his line about the cards nor what she says about it is a move; his next line is', () => {
  const steps = [
    [{ lines: [{ id: 'a', text: 'close card 5', to: 'nandi', what: 'screen' }] }, T],
    [{ said: 'There is no card 5.' }, T + 700],
  ]
  let log = initialLiveLog()
  for (const [s, now] of steps) log = liveLogStep(log, s, now)
  assert.equal(talkActivity({ liveLines: log.entries }).at, 0)
  log = liveLogStep(log, { lines: [{ id: 'b', text: 'what time is it', to: 'nandi' }] }, T + 3000)
  log = liveLogStep(log, { said: 'It is five.' }, T + 3500)
  assert.equal(talkActivity({ liveLines: log.entries }).at, T + 3500)
})

test('while he tells something long the box may go: neither the pieces nor "Shall I start?" are moves (spec L-038)', () => {
  const lines = [{ id: 'a', text: 'Open the sheet.', to: 'nandi', what: 'long listening' }]
  const log = liveLogStep(initialLiveLog(), { on: true, listening: true, mode: 'dictation', lines, said: 'Shall I start?' }, T)
  assert.equal(talkActivity({ liveLines: log.entries }).at, 0)
})
