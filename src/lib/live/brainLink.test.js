// Kotlin BrainLinkTest.kt: the wire to the brain, against a stand-in /ws/chat (the task list itself is
// tested in tasks.test.js). The stand-in is a fake browser WebSocket whose events arrive on later turns
// of the event loop, as a real socket's do.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { BrainLink, ChatProtocol } from './brainLink.js'
import { createScheduler } from './scheduler.js'
import { LinkDown, LinkLost, LinkRefused, LiveTask } from './tasks.js'
import { jsonObj } from './types.js'

const TOKEN = 'token-for-tests-only'
const later = fn => { setImmediate(fn) }

/** MockWebServer in small: each connection takes the next enqueued brain; down = nothing listens. */
class FakeServer {
  constructor() {
    this.up = true
    this.requestCount = 0
    this.brains = []
    const server = this
    this.WebSocket = class FakeWebSocket {
      constructor(url) {
        this.url = url
        this.readyState = 0
        this.onopen = null
        this.onmessage = null
        this.onclose = null
        this.onerror = null
        this.peer = null
        later(() => server.accept(this))
      }

      send(text) {
        if (this.readyState === 0) throw new Error('InvalidStateError: still connecting')   // as a browser does
        if (this.readyState !== 1) return
        const peer = this.peer
        later(() => peer.brain.onMessage(text, peer))
      }

      close(code = 1005, reason = '') {
        if (this.readyState >= 2) return
        const connecting = this.readyState === 0
        this.readyState = 2
        later(() => {
          this.readyState = 3
          if (connecting) {
            if (this.onerror) this.onerror({ type: 'error' })
            if (this.onclose) this.onclose({ code: 1006, reason: '' })
          } else if (this.onclose) {
            this.onclose({ code, reason })
          }
        })
      }
    }
  }

  enqueue(brain) {
    this.brains.push(brain)
  }

  accept(ws) {
    if (ws.readyState !== 0) return                               // given up while connecting
    if (!this.up) {
      ws.readyState = 3
      if (ws.onerror) ws.onerror({ type: 'error', message: `connect failed: ${ws.url}` })
      if (ws.onclose) ws.onclose({ code: 1006, reason: '' })
      return
    }
    this.requestCount++
    const brain = this.brains.shift()
    const peer = {
      brain,
      send: (text) => later(() => { if (ws.readyState === 1 && ws.onmessage) ws.onmessage({ data: text }) }),
      close: (code, reason) => later(() => {
        if (ws.readyState < 3) {
          ws.readyState = 3
          if (ws.onclose) ws.onclose({ code, reason })
        }
      }),
    }
    ws.peer = peer
    ws.readyState = 1
    if (ws.onopen) ws.onopen({ type: 'open' })
  }
}

let server
const scheduler = createScheduler({ now: () => 0 })   // never pumped: the connect / sign-in limits never run out here

function link(token = TOKEN) {
  return new BrainLink({ url: () => 'ws://127.0.0.1:8765/ws/chat', getToken: () => token, clientId: 'web_react_test',
    deviceName: 'test', connectS: 3, WebSocket: server.WebSocket, scheduler })
}

const task = (text = 'what time is it', lang = 'en') => new LiveTask('live-1-1', text, text, lang)

/** A stand-in brain: signs in (or refuses), answers a cancel, and hands each query to onQuery. */
function brain({ refuse = false } = {}, onQuery = () => {}) {
  return {
    onMessage(text, ws) {
      const o = jsonObj(text)
      if (!o) return
      if (o.type === 'auth') {
        if (refuse || o.token !== TOKEN) ws.close(1008, 'Invalid or expired token.')
        else ws.send('{"status":"authenticated","features":["speech"]}')
      } else if (o.type === 'cancel') {
        ws.send(JSON.stringify({ type: 'response', request_id: o.request_id, status: 'cancelled', response: '', speech: '' }))
      } else if ('query' in o) {
        onQuery(o, ws)
      }
    },
  }
}

const progress = (q, text) => JSON.stringify({ type: 'progress', request_id: q.request_id, message: text })

async function until(cond) {
  for (let i = 0; i < 1000 && !cond(); i++) await nextTurn()
  assert.ok(cond(), 'timed out waiting')
}

function up() {
  server = new FakeServer()
}

test('a_task_is_signed_in_sent_and_answered', async () => {
  up()
  const seen = []
  server.enqueue(brain({}, (q, ws) => {
    seen.push(q)
    ws.send(progress(q, 'Looking at the clock'))
    ws.send(JSON.stringify({ type: 'response', request_id: q.request_id, status: 'ok', response: 'It is 10:00.',
      speech: "Sir, it's ten.", errors: [] }))
  }))
  const steps = []
  const a = await link().run(task('what time is it', 'hi'), (x) => { steps.push(x) })
  assert.equal(a.status, 'ok')
  assert.equal(a.speech, "Sir, it's ten.")
  assert.equal(a.response, 'It is 10:00.')
  assert.deepEqual(steps, ['Looking at the clock'])
  assert.equal(seen.length, 1)
  const q = seen[0]
  assert.equal(q.query, 'what time is it')
  assert.equal(q.request_id, 'live-1-1')
  assert.equal(q.client_id, 'web_react_test')
  assert.equal(q.device_name, 'test')
  assert.equal(q.mode, 'voice')
  assert.equal(q.lang, 'hi')
  assert.equal(q.stream, false)                                   // the whole answer in the final frame
  assert.equal(q.speech, true)
})

test('errors_in_the_answer_are_passed_on', async () => {
  up()
  server.enqueue(brain({}, (q, ws) => {
    ws.send(JSON.stringify({ type: 'response', request_id: q.request_id, status: 'error', response: '', speech: '',
      errors: [{ message: 'Camera offline' }] }))
  }))
  const a = await link().run(task(), () => {})
  assert.equal(a.status, 'error')
  assert.deepEqual(a.errors, ['Camera offline'])
})

test('a_refused_sign_in_is_refused_not_down', async () => {
  up()
  server.enqueue(brain({ refuse: true }))
  await assert.rejects(link().run(task(), () => {}), (e) => {
    assert.ok(e instanceof LinkRefused)
    assert.ok(e.message.includes('refused'))
    return true
  })
  server.enqueue(brain({ refuse: true }))
  const [ok, why] = await link().check()
  assert.equal(ok, false)
  assert.ok(why.includes('refused'))
})

test('signed_out_is_refused_without_connecting', async () => {
  up()
  await assert.rejects(link(null).run(task(), () => {}), LinkRefused)
  await assert.rejects(link('').run(task(), () => {}), LinkRefused)   // (an empty token counts as signed out)
  assert.equal(server.requestCount, 0)
})

test('an_unreachable_brain_is_down', async () => {
  up()
  server.up = false
  const l = link()
  await assert.rejects(l.run(task(), () => {}), (e) => {
    assert.ok(e instanceof LinkDown)
    assert.ok(!(e instanceof LinkRefused))
    assert.ok(e.message.includes('unreachable'), e.message)
    return true
  })
  const [ok, why] = await l.check()
  assert.equal(ok, false)
  assert.ok(!why.includes('refused'))
})

test('a_link_lost_after_the_query_is_lost_not_down', async () => {
  up()
  server.enqueue(brain({}, (q, ws) => {
    ws.send(progress(q, 'Working'))
    ws.close(1001, 'going away')
  }))
  const steps = []
  await assert.rejects(link().run(task(), (x) => { steps.push(x) }), (e) => {
    assert.ok(e instanceof LinkLost)
    assert.ok(e.message.includes('closed'), e.message)
    return true
  })
  assert.deepEqual(steps, ['Working'])
})

test('cancel_asks_the_brain_to_stop_the_running_task', async () => {
  up()
  let asked = false
  server.enqueue(brain({}, () => { asked = true }))               // never answers by itself
  const l = link()
  const t = task('make a long report')
  const job = l.run(t, () => {})
  await until(() => asked)                                        // the query is on its way
  await l.cancel(t)
  assert.equal((await job).status, 'cancelled')
})

test('check_signs_in_and_hangs_up', async () => {
  up()
  let asked = false
  server.enqueue(brain({}, () => { asked = true }))
  assert.deepEqual(await link().check(), [true, 'ok'])
  for (let i = 0; i < 5; i++) await nextTurn()
  assert.equal(asked, false, 'nothing should be asked')
})

test('to_string_never_shows_the_token', () => {
  up()
  assert.ok(!String(link()).includes(TOKEN))
})

// ── beyond the Kotlin tests: the protocol's frames ──────────────────────
test('chat_protocol_frames', () => {
  assert.deepEqual(JSON.parse(ChatProtocol.auth('t')), { type: 'auth', token: 't' })
  assert.deepEqual(Object.keys(JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { voice: true, lang: 'en', stream: false }))),
    ['query', 'client_id', 'device_name', 'request_id', 'attachments', 'stream', 'speech', 'mode', 'lang'])
  assert.deepEqual(JSON.parse(ChatProtocol.cancel('r')), { type: 'cancel', request_id: 'r' })
  assert.equal(ChatProtocol.parse('{"error":"Invalid or expired token"}').type, 'auth_failed')
  assert.equal(ChatProtocol.parse('{"type":"pong"}').type, 'pong')
  assert.equal(ChatProtocol.parse('not json').type, 'other')
  const r = ChatProtocol.parse('{"type":"response","conversation_output":"hi","status":"duplicate","errors":["x",{"hint":"h"},{"message":" "}]}')
  assert.deepEqual([r.type, r.response, r.duplicate, r.errors], ['response', 'hi', true, ['h']])
  assert.equal(ChatProtocol.parse('{"response":"old style"}').status, 'ok')
})

test('no_sign_in_answer_in_connect_s_is_down', async () => {
  up()
  const c = { t: 0 }
  const timed = createScheduler({ now: () => c.t })               // the page pumps this one with its audio frames
  let authSeen = false
  server.enqueue({ onMessage: (text) => { if (jsonObj(text)?.type === 'auth') authSeen = true } })   // never answers
  const l = new BrainLink({ url: 'ws://127.0.0.1:8765/ws/chat', getToken: () => TOKEN, clientId: 'c', deviceName: 'd',
    connectS: 3, WebSocket: server.WebSocket, scheduler: timed })
  const p = l.run(task(), () => {})
  p.catch(() => {})
  await until(() => authSeen)
  c.t = 2.9
  timed.pump()
  c.t = 6
  timed.pump()                                                    // 3 s after the sign-in was sent
  await assert.rejects(p, (e) => {
    assert.ok(e instanceof LinkDown && !(e instanceof LinkRefused))
    assert.equal(e.message, 'no sign-in answer from the brain')
    return true
  })
})
