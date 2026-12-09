// Tests for live.js: the page's side of Nandi Live (the button, the hello, what the panel shows).
// Run with `npm test` (node --test, no browser, no dependencies).

import test from 'node:test'
import assert from 'node:assert/strict'
import { createLiveClient, initialLive, liveReduce } from './live.js'

const HELLO = { token: 'tok', chat_ws: 'wss://dev-brain.shunnlabs.in/ws/chat', client_id: 'web_react_pc', device_name: 'pc' }

/** A fake WebSocket the test drives by hand. */
class FakeSocket {
  static all = []
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    this.closed = false
    FakeSocket.all.push(this)
  }
  send(text) { this.sent.push(JSON.parse(text)) }
  close() { this.closed = true; this.readyState = 3 }
  // test side
  open() { this.readyState = 1; this.onopen?.() }
  recv(msg) { this.onmessage?.({ data: JSON.stringify(msg) }) }
  drop() { this.readyState = 3; this.onclose?.() }
}

function rig(hello = () => HELLO) {
  FakeSocket.all = []
  const timers = []
  const client = createLiveClient({
    url: 'ws://127.0.0.1:8790/ws/live', hello, WebSocketImpl: FakeSocket,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
    setRepeat: () => 0, clearRepeat: () => {},
  })
  const states = []
  client.subscribe(s => states.push(s))
  const sock = () => FakeSocket.all[FakeSocket.all.length - 1]
  const runTimers = () => { const due = timers.splice(0); for (const t of due) t.fn() }
  return { client, states, sock, timers, runTimers }
}

test('pressing Live connects, hands over the sign-in, then starts', () => {
  const { client, sock } = rig()
  client.start()
  assert.equal(client.getState().on, true)
  assert.equal(client.getState().conn, 'connecting')
  sock().open()
  assert.deepEqual(sock().sent, [{ type: 'hello', ...HELLO }, { type: 'start' }])
  sock().recv({ type: 'hello_ok', control: false, listening: false, link: 'none', tasks: [] })
  assert.equal(client.getState().on, true, 'a hello_ok before the start is confirmed does not turn it off')
  sock().recv({ type: 'control', control: true, listening: true })
  const s = client.getState()
  assert.equal(s.conn, 'open')
  assert.equal(s.listening, true)
  assert.equal(s.control, true)
})

test('pressing Live again stops it and lets go of the socket', () => {
  const { client, sock } = rig()
  client.start()
  sock().open()
  sock().recv({ type: 'control', control: true, listening: true })
  client.stop()
  assert.deepEqual(sock().sent.at(-1), { type: 'stop' })
  assert.equal(sock().closed, true)
  const s = client.getState()
  assert.equal(s.on, false)
  assert.equal(s.listening, false)
  assert.equal(s.conn, 'off')
})

test('pressing Live again starts with a clean panel: what Live sends, not the last session', () => {
  const { client, sock } = rig()
  client.start()
  sock().open()
  sock().recv({ type: 'control', control: true, listening: true })
  sock().recv({ kind: 'task', id: 'old', text: 'turn off the lights', status: 'done' })
  sock().recv({ kind: 'line', id: '1', text: 'Nandi lights off', to: 'nandi' })
  client.stop()
  client.start()
  assert.deepEqual(client.getState().tasks, [])
  assert.deepEqual(client.getState().lines, [])
})

test('when Live stops elsewhere (another page, its own timer) the page lets go too', () => {
  const { client, sock } = rig()
  client.start()
  sock().open()
  sock().recv({ type: 'control', control: true, listening: true })
  sock().recv({ type: 'control', control: false, listening: false })
  assert.equal(client.getState().on, false)
  assert.equal(sock().closed, true)
})

test('the service is not running: the panel says so and it keeps trying', () => {
  const { client, sock, timers, runTimers } = rig()
  client.start()
  sock().drop()
  assert.equal(client.getState().conn, 'down')
  assert.equal(client.getState().on, true)
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 1000)
  runTimers()
  assert.equal(FakeSocket.all.length, 2, 'tried again')
  sock().open()
  assert.deepEqual(sock().sent, [{ type: 'hello', ...HELLO }, { type: 'start' }], 'the start was not forgotten')
})

test('a reload while Live was on picks it up; a reload after it stopped lets go', () => {
  let r = rig()
  r.client.resume()
  r.sock().open()
  assert.deepEqual(r.sock().sent, [{ type: 'hello', ...HELLO }], 'resume never starts Live by itself')
  r.sock().recv({ type: 'hello_ok', control: true, listening: true, link: 'ok', tasks: [] })
  assert.equal(r.client.getState().on, true)
  assert.equal(r.client.getState().listening, true)

  r = rig()
  r.client.resume()
  r.sock().open()
  r.sock().recv({ type: 'hello_ok', control: false, listening: false, link: 'none', tasks: [] })
  assert.equal(r.client.getState().on, false)
  assert.equal(r.sock().closed, true)
})

test('signed out: no hello, no start, and the panel says why', () => {
  const { client, sock } = rig(() => ({ ...HELLO, token: '' }))
  client.start()
  sock().open()
  assert.deepEqual(sock().sent, [])
  assert.match(client.getState().error, /Sign in/)
})

test('Stop all and an Allow card reach Live; nothing is sent while closed', () => {
  const { client, sock } = rig()
  assert.equal(client.cancelAll(), false)
  client.start()
  sock().open()
  assert.equal(client.cancelAll(), true)
  client.needsYou('Allow Nandi to control the PC?', true)
  client.needsYou('', false)
  assert.deepEqual(sock().sent.slice(2), [
    { type: 'cancel_all' },
    { type: 'needs_you', title: 'Allow Nandi to control the PC?', open: true },
    { type: 'needs_you', title: '', open: false },
  ])
})

test('what the panel shows: heard lines, tasks newest first, the brain link', () => {
  let s = initialLive()
  s = liveReduce(s, { type: 'hello_ok', control: true, listening: true, link: 'ok',
    tasks: [{ id: 'a', text: 'turn off the lights', status: 'done' }, { id: 'b', text: 'what time is it', status: 'running' }] })
  assert.deepEqual(s.tasks.map(t => t.id), ['b', 'a'])
  s = liveReduce(s, { kind: 'task', id: 'c', text: 'play music', status: 'waiting' })
  s = liveReduce(s, { kind: 'task', id: 'b', text: 'what time is it', status: 'done', answer: 'It is 9 pm, sir.' })
  assert.deepEqual(s.tasks.map(t => [t.id, t.status]), [['c', 'waiting'], ['b', 'done'], ['a', 'done']])
  assert.equal(s.tasks[1].answer, 'It is 9 pm, sir.')

  s = liveReduce(s, { kind: 'partial', text: 'Nandi lights' })
  assert.equal(s.partial, 'Nandi lights')
  s = liveReduce(s, { kind: 'line', id: '1', text: 'Nandi lights off', to: 'nandi', what: 'quick_command' })
  s = liveReduce(s, { kind: 'line', id: '2', text: 'Okay sir', to: 'echo', what: "Nandi's own voice" })
  s = liveReduce(s, { kind: 'line', id: '3', text: 'Rahul kal aa jana', to: 'person', what: 'none' })
  assert.equal(s.partial, '')
  assert.deepEqual(s.lines.map(l => l.id), ['1', '3'], "Nandi's own echo is not listed")

  s = liveReduce(s, { kind: 'link', state: 'refused', why: 'sign in again' })
  assert.equal(s.link, 'refused')
  s = liveReduce(s, { kind: 'said', text: 'Okay sir.', how: 'clip' })
  assert.equal(s.said, 'Okay sir.')
  const same = liveReduce(s, { kind: 'level', db: -30 })
  assert.equal(same, s, 'the mic level does not re-render the panel')
})

test('only the last lines and tasks are kept', () => {
  let s = initialLive()
  for (let i = 0; i < 20; i++) {
    s = liveReduce(s, { kind: 'line', id: `l${i}`, text: `line ${i}`, to: 'person' })
    s = liveReduce(s, { kind: 'task', id: `t${i}`, text: `task ${i}`, status: 'done' })
  }
  assert.equal(s.lines.length, 8)
  assert.equal(s.lines.at(-1).id, 'l19')
  assert.equal(s.tasks.length, 12)
  assert.equal(s.tasks[0].id, 't19')
})
