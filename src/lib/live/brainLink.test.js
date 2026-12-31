// Kotlin BrainLinkTest.kt: the wire to the brain, against a stand-in /ws/chat (the task list itself is
// tested in tasks.test.js). The stand-in is a fake browser WebSocket whose events arrive on later turns
// of the event loop, as a real socket's do.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { BrainLink, ChatProtocol, UNREAD_FRAMES } from './brainLink.js'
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
  // spec L-015: Live's tasks say where they come from, so the brain keeps the spoken report short
  assert.equal(JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { voice: true, lang: 'en', stream: false, source: 'live' })).source, 'live')
  // spec L-020: the judge's quick-action pick rides as `quick`, after source; none = no key (an older brain sees nothing new)
  const pick = { tool: 'ubuntu_control.set_volume', device: 'pc', args: { percent: '30' }, confidence: 0.9 }
  const withPick = JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { voice: true, lang: 'en', stream: false, source: 'live', quick: pick }))
  assert.deepEqual(withPick.quick, pick)
  assert.deepEqual(Object.keys(withPick), ['query', 'client_id', 'device_name', 'request_id', 'attachments', 'stream', 'speech', 'mode', 'lang', 'source', 'quick'])
  assert.ok(!('quick' in JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { voice: true, lang: 'en', stream: false, source: 'live', quick: null }))))
  // spec L-021: the judge's effort level rides as `effort`, last; '' = no key (an older brain sees nothing new, the brain takes auto)
  const withEffort = JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { voice: true, lang: 'en', stream: false, source: 'live', quick: pick, effort: 'quick' }))
  assert.equal(withEffort.effort, 'quick')
  assert.deepEqual(Object.keys(withEffort), ['query', 'client_id', 'device_name', 'request_id', 'attachments', 'stream', 'speech', 'mode', 'lang', 'source', 'quick', 'effort'])
  assert.equal(JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { effort: 'deep' })).effort, 'deep')
  assert.ok(!('effort' in JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { voice: true, lang: 'en', stream: false, source: 'live', effort: '' }))))
  assert.ok(!('effort' in JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { voice: true, lang: 'en', stream: false }))))
  // spec L-028: a line that may not be his says so, last; his own voice = no key
  const unsure = JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { source: 'live', speaker: { verdict: 'unsure', score: 0.31, via: 'live' } }))
  assert.deepEqual(unsure.speaker, { verdict: 'unsure', score: 0.31, via: 'live' })
  assert.equal(Object.keys(unsure).at(-1), 'speaker')
  assert.ok(!('speaker' in JSON.parse(ChatProtocol.query('q', 'c', 'd', 'r', { source: 'live', speaker: null }))))
  assert.deepEqual(JSON.parse(ChatProtocol.cancel('r')), { type: 'cancel', request_id: 'r' })
  assert.equal(ChatProtocol.parse('{"error":"Invalid or expired token"}').type, 'auth_failed')
  assert.equal(ChatProtocol.parse('{"type":"pong"}').type, 'pong')
  assert.equal(ChatProtocol.parse('not json').type, 'other')
  const r = ChatProtocol.parse('{"type":"response","conversation_output":"hi","status":"duplicate","errors":["x",{"hint":"h"},{"message":" "}]}')
  assert.deepEqual([r.type, r.response, r.duplicate, r.errors], ['response', 'hi', true, ['h']])
  assert.equal(ChatProtocol.parse('{"response":"old style"}').status, 'ok')
})

test('a_task_with_a_quick_pick_sends_it_in_the_query_frame', async () => {
  // spec L-020: the task's pick goes to the brain with the query, which the brain checks before its quick road runs it
  up()
  const seen = []
  server.enqueue(brain({}, (q, ws) => {
    seen.push(q)
    ws.send(JSON.stringify({ type: 'response', request_id: q.request_id, status: 'ok', response: 'Done.', speech: 'Done.', errors: [] }))
  }))
  const t = task('set the PC volume to 30', 'hi')
  t.quick = { tool: 'ubuntu_control.set_volume', device: 'pc', args: { percent: '30' }, confidence: 0.95 }
  const l = link()
  const a = await l.run(t, () => {})
  assert.equal(a.status, 'ok')
  assert.deepEqual(seen[0].quick, t.quick)
  assert.deepEqual([seen[0].query, seen[0].lang, seen[0].source, seen[0].mode], ['set the PC volume to 30', 'hi', 'live', 'voice'])
  server.enqueue(brain({}, (q, ws) => {
    seen.push(q)
    ws.send(JSON.stringify({ type: 'response', request_id: q.request_id, status: 'ok', response: '', speech: 'Ten.', errors: [] }))
  }))
  await l.run(task(), () => {})                                   // no pick: no key at all
  assert.equal(seen.length, 2)
  assert.ok(!('quick' in seen[1]))
})

test('several things in one line on the wire (spec L-029): one part says which line it is from; a PC sentence may end in sleep', async () => {
  up()
  const seen = []
  const answers = [{ response: 'Done.', speech: 'Done.' }, { response: '', speech: '', pc: 'done', pc_then: 'sleep' }, { response: '', speech: '', pc: 'done' }]
  for (const a of answers) {
    server.enqueue(brain({}, (q, ws) => {
      seen.push(q)
      ws.send(JSON.stringify({ type: 'response', request_id: q.request_id, status: 'ok', errors: [], ...a }))
    }))
  }
  const line = 'turn on the fan and message Rahul that I left'
  const part = new LiveTask('live-1-1', 'Turn on the fan', line, 'en')
  part.partOf = line + ' x'.repeat(2000)
  const l = link()
  assert.equal((await l.run(part, () => {})).then, '')
  assert.equal(seen[0].query, 'Turn on the fan')
  assert.equal(seen[0].part_of.length, 2000, 'cut to what the brain takes')
  assert.ok(seen[0].part_of.startsWith(line))
  assert.ok(!('pc_then' in seen[0]))

  const pc = new LiveTask('live-1-2', 'close this window and go to sleep', 'close this window and go to sleep', 'en')
  pc.pc = true
  assert.equal((await l.run(pc, () => {})).then, 'sleep')
  assert.deepEqual([seen[1].pc, seen[1].pc_then], [true, true], 'the brain may answer with what he asked of Nandi herself')
  assert.ok(!('part_of' in seen[1]), 'a whole line: no key')
  assert.equal((await l.run(pc, () => {})).then, '', 'an older brain says nothing of it')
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

// ── spec L-002: one kept connection while Live is awake ─────────────────
/** A clock the test moves, and a scheduler pumped from it (as the page's audio frames pump the real one). */
function keptRig({ pingS = 20, pongS = 10, freshS = 5, checkS = 1.5, token = () => TOKEN } = {}) {
  const c = { t: 100 }
  const timed = createScheduler({ now: () => c.t })
  const l = new BrainLink({ url: 'ws://127.0.0.1:8765/ws/chat', getToken: token, clientId: 'c', deviceName: 'd',
    connectS: 3, WebSocket: server.WebSocket, scheduler: timed, clock: () => c.t, pingS, pongS, freshS, checkS })
  const move = (sec) => { c.t += sec; timed.pump(); l.tick() }
  return { c, timed, l, move }
}

/**
 * A stand-in brain that logs every frame with its connection's number, answers pings while `pongs` is on,
 * signs in with `features`, and answers each query at once unless `hold` (then answer(q) does it later).
 */
function loggingBrain({ features = ['speech'] } = {}) {
  const b = { log: [], conns: 0, pongs: true, hold: false, held: [], socks: [] }
  b.make = () => {
    const n = ++b.conns
    return {
      onMessage(text, ws) {
        const o = jsonObj(text)
        if (!o) return
        b.socks[n] = ws
        b.log.push({ n, type: o.type ?? ('query' in o ? 'query' : '?'), o })
        if (o.type === 'auth') ws.send(JSON.stringify({ status: 'authenticated', features }))
        else if (o.type === 'ping') { if (b.pongs) ws.send('{"type":"pong"}') }
        else if (o.type === 'cancel') ws.send(JSON.stringify({ type: 'response', request_id: o.request_id, status: 'cancelled', response: '', speech: '' }))
        else if (o.type === 'control') {                          // the voice door (spec L-013): b.door(frame) → its answer
          const r = b.door ? b.door(o) : null
          if (r) ws.send(JSON.stringify({ type: 'control_result', request_id: o.request_id, ...r }))
        } else if ('query' in o) {
          if (b.hold) b.held.push([o, ws])
          else ws.send(JSON.stringify({ type: 'response', request_id: o.request_id, status: 'ok', response: `did: ${o.query}`, speech: 'Done.' }))
        }
      },
    }
  }
  b.answer = () => {
    for (const [o, ws] of b.held.splice(0)) {
      ws.send(JSON.stringify({ type: 'response', request_id: o.request_id, status: 'ok', response: `did: ${o.query}`, speech: 'Done.' }))
    }
  }
  b.of = type => b.log.filter(x => x.type === type)
  return b
}

const settle = async (n = 20) => { for (let i = 0; i < n; i++) await nextTurn() }

test('kept: one connection and one sign-in serve every task while awake', async () => {
  up()
  const b = loggingBrain({ features: ['speech', 'notes'] })
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()                                                        // at the wake, during the chime
  await until(() => b.of('auth').length === 1)
  await settle()
  assert.deepEqual(l.features, ['speech', 'notes'])
  const t1 = new LiveTask('live-1-1', 'lights off', 'lights off', 'en')
  const t2 = new LiveTask('live-1-2', 'fan on', 'fan on', 'en')
  assert.equal((await l.run(t1, () => {})).response, 'did: lights off')
  assert.equal((await l.run(t2, () => {})).response, 'did: fan on')
  assert.equal(server.requestCount, 1)
  assert.deepEqual(b.of('query').map(x => [x.n, x.o.request_id]), [[1, 'live-1-1'], [1, 'live-1-2']])
  assert.equal(b.of('ping').length, 0, 'a fresh connection needs no check')
  assert.ok(t1.sentAt > 0)
})

test('the PC agent mode on the wire (spec L-024): half sentences ahead, the sentence marked pc, what became of it', async () => {
  up()
  const b = loggingBrain({ features: ['speech', 'pc_mode'] })
  b.hold = true
  server.enqueue(b.make())
  const { l } = keptRig()
  assert.equal(l.canPc, false, 'not known before the sign-in')
  assert.equal(await l.prepare('open'), false)
  l.warm()
  await until(() => b.of('auth').length === 1)
  await settle()
  assert.equal(l.canPc, true)
  assert.equal(await l.prepare(''), true)
  assert.equal(await l.prepare('open the'), true)
  await until(() => b.of('pc_prepare').length === 2)
  assert.deepEqual(b.of('pc_prepare').map(x => x.o), [{ type: 'pc_prepare', words: '', client_id: l.clientId }, { type: 'pc_prepare', words: 'open the', client_id: l.clientId }])

  const t = new LiveTask('live-1-1', 'send it to Rahul', 'send it to Rahul', 'en')
  t.pc = true
  const steps = []
  const run = l.run(t, (...a) => { steps.push(a) })
  await until(() => b.held.length === 1)
  const [q, ws] = b.held.pop()
  assert.deepEqual([q.query, q.pc, q.mode, q.source], ['send it to Rahul', true, 'voice', 'live'])
  ws.send(JSON.stringify({ type: 'pc', request_id: 'live-1-1', status: 'doing', line: 'Send it to Rahul' }))      // spec L-027
  ws.send(JSON.stringify({ type: 'pc', request_id: 'live-1-1', status: 'nandi' }))
  ws.send(JSON.stringify({ type: 'response', request_id: 'live-1-1', status: 'ok', response: 'Sent.', speech: 'Sent.', pc: 'nandi' }))
  assert.equal((await run).pc, 'nandi')
  assert.deepEqual(steps, [['', 'doing', 'Send it to Rahul'], ['', 'nandi', '']])

  b.hold = false                                                  // an ordinary task: no key, and no outcome
  const plain = await l.run(new LiveTask('live-1-2', 'fan on', 'fan on', 'en'), () => {})
  assert.equal('pc' in b.of('query').at(-1).o, false)
  assert.equal(plain.pc, '')
})

test('not kept (a test build, or before the first wake): one connection per task, as before', async () => {
  up()
  const b = loggingBrain()
  server.enqueue(b.make())
  server.enqueue(b.make())
  const { l } = keptRig()
  await l.run(task('one'), () => {})
  await l.run(task('two'), () => {})
  assert.equal(server.requestCount, 2)
  assert.equal(b.of('auth').length, 2)
})

test('kept: a quiet connection is pinged, and given up when the ping goes unanswered', async () => {
  up()
  const b = loggingBrain()
  server.enqueue(b.make())
  server.enqueue(b.make())
  const { l, move } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  move(19)
  assert.equal(b.of('ping').length, 0)
  move(1)                                                         // 20 s quiet: a ping
  await until(() => b.of('ping').length === 1)
  await settle()
  assert.equal(l.sock.pingAt, 0, 'the pong arrived')
  b.pongs = false                                                 // the connection dies quietly
  move(20)
  await until(() => b.of('ping').length === 2)
  move(9.9)
  assert.ok(l.sock, 'still waiting for the pong')
  move(0.1)                                                       // 10 s without an answer: given up
  assert.equal(l.sock, null)
  b.pongs = true
  assert.equal((await l.run(task('lights off'), () => {})).status, 'ok')
  assert.equal(server.requestCount, 2, 'the task opened a new connection')
  assert.deepEqual(b.of('query').map(x => x.n), [2])
})

test('kept: a task after a quiet spell checks the connection first and never trusts a dead one', async () => {
  up()
  const b = loggingBrain()
  server.enqueue(b.make())
  server.enqueue(b.make())
  const { l, c, timed } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  c.t += 6                                                        // past link_fresh_s, before the regular ping
  b.pongs = false
  const job = l.run(task('send the report to Rahul'), () => {})
  await until(() => b.of('ping').length === 1)                    // the check
  c.t += 1.5
  timed.pump()                                                    // no answer in link_check_s: a new connection
  const a = await job
  assert.equal(a.status, 'ok')
  assert.deepEqual(b.of('query').map(x => x.n), [2], 'the task went only over the new connection')
  assert.equal(server.requestCount, 2)
})

test('kept: a checked connection that answers is used', async () => {
  up()
  const b = loggingBrain()
  server.enqueue(b.make())
  const { l, c } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  c.t += 6
  await l.run(task('lights off'), () => {})
  assert.equal(b.of('ping').length, 1)
  assert.equal(server.requestCount, 1)
})

test('kept: a new sign-in drops the connection signed in with the old token', async () => {
  up()
  const b = loggingBrain()
  server.enqueue(b.make())
  server.enqueue(b.make())
  let token = TOKEN
  const { l } = keptRig({ token: () => token })
  l.warm()
  await until(() => l.sock != null)
  token = 'renewed-token'
  l.reset()
  await l.run(task('lights off'), () => {})
  assert.deepEqual(b.of('auth').map(x => [x.n, x.o.token]), [[1, TOKEN], [2, 'renewed-token']])
  assert.deepEqual(b.of('query').map(x => x.n), [2])
})

test('kept: let go at sleep or Live off, the connection closes once the running task ends', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const s = l.sock
  const job = l.run(task('make a long report'), () => {})
  await until(() => b.held.length === 1)
  l.keep(false)                                                   // Live off: the task still finishes
  await settle()
  assert.equal(s.ws.readyState, 1, 'still open while the brain works')
  b.answer()
  assert.equal((await job).status, 'ok')
  await settle()
  assert.equal(s.ws.readyState, 3)
  assert.equal(l.sock, null)
})

test('kept: a task given up here is cancelled on the brain too', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const stop = new AbortController()
  const t = task('make a long report')
  const job = l.run(t, () => {}, stop.signal)
  job.catch(() => {})
  await until(() => b.held.length === 1)
  stop.abort()                                                    // the task list's time limit
  await assert.rejects(job)
  await until(() => b.of('cancel').length === 1)
  assert.equal(b.of('cancel')[0].o.request_id, t.id)
  assert.ok(l.sock && l.sock.alive, 'the connection stays for the next task')
})

test('kept: the sign-in at the wake is shared, never doubled', async () => {
  up()
  const b = loggingBrain()
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  const a = await l.run(task('lights off'), () => {})            // sent while the wake's sign-in is under way
  assert.equal(a.status, 'ok')
  assert.equal(server.requestCount, 1)
  assert.equal(b.of('auth').length, 1)
})

// ── spec L-008: Live's own small talk into Nandi's conversation ─────────
test('notes: sent over the kept connection only when the brain takes them, cut to its limits', async () => {
  up()
  const old = loggingBrain({ features: ['speech'] })
  server.enqueue(old.make())
  const a = keptRig()
  a.l.warm()
  await until(() => a.l.sock != null)
  assert.equal(await a.l.note([{ who: 'owner', text: 'kaisa hai?', lang: 'hi' }]), false, 'an older brain: nothing sent')
  await settle()
  assert.equal(old.of('note').length, 0)

  const b = loggingBrain({ features: ['speech', 'notes'] })
  server.enqueue(b.make())
  const k = keptRig()
  k.l.warm()
  await until(() => k.l.sock != null)
  const lines = [{ who: 'owner', text: 'kaisa hai?', lang: 'hi' }, { who: 'nandi', text: 'x'.repeat(600), lang: 'hi' },
    { who: 'owner', text: '3' }, { who: 'nandi', text: '4' }, { who: 'owner', text: '5' }]
  assert.equal(await k.l.note(lines), true)
  await until(() => b.of('note').length === 1)
  const n = b.of('note')[0].o
  assert.equal(n.source, 'live')
  assert.equal(n.client_id, 'c')
  assert.equal(n.lines.length, 4)
  assert.equal(n.lines[1].text.length, 500)
  assert.deepEqual(n.lines[0], { who: 'owner', text: 'kaisa hai?', lang: 'hi' })
  assert.ok(n.request_id.startsWith('live-note-'))
  assert.equal(server.requestCount, 2, 'no new connection for a note')
  assert.equal((await k.l.run(task('lights off'), () => {})).status, 'ok', 'a task after a note still gets its own answer')
})

// ── spec L-013: the voice door ──────────────────────────────────────────
const doorAnswer = {
  status: 'stopped', say_key: 'stopped', say_args: { what: 'Send Rahul a WhatsApp' }, lang: 'en', card: null,
  stopped: [{ request_id: 'live-9-2', step_id: null, title: 'Send Rahul a WhatsApp' }], cancel_live: ['live-9-3'], options: [],
}

test('door: nothing is sent to a brain without it; with it, the words go over the kept connection and the answer comes back', async () => {
  up()
  const old = loggingBrain({ features: ['speech', 'notes'] })
  server.enqueue(old.make())
  const a = keptRig()
  a.l.warm()
  await until(() => a.l.sock != null)
  assert.equal(a.l.canControl, false)
  assert.equal(await a.l.control({ words: 'stop the WhatsApp one', lang: 'en' }), null, 'an older brain: Live goes on as before')
  await settle()
  assert.equal(old.of('control').length, 0)

  const b = loggingBrain({ features: ['speech', 'notes', 'control'] })
  b.door = () => doorAnswer
  server.enqueue(b.make())
  const seen = []
  const c = { t: 100 }
  const timed = createScheduler({ now: () => c.t })
  const l = new BrainLink({ url: 'ws://127.0.0.1:8765/ws/chat', getToken: () => TOKEN, clientId: 'c', deviceName: 'd',
    connectS: 3, WebSocket: server.WebSocket, scheduler: timed, clock: () => c.t, onFeatures: f => seen.push([...f]) })
  l.warm()
  await until(() => l.sock != null)
  assert.deepEqual(seen, [['speech', 'notes', 'control']], 'the engine hears what the brain can do at each sign-in')
  assert.equal(l.canControl, true)
  const tasks = Array.from({ length: 25 }, (_, i) => ({ id: `live-9-${i}`, text: 'x'.repeat(400), status: 'waiting' }))
  const r = await l.control({ words: 'w'.repeat(600), lang: 'hi', speaker: { verdict: 'owner', score: 0.7, via: 'voice' }, tasks })
  const f = b.of('control')[0].o
  assert.equal(f.words.length, 500)
  assert.equal(f.lang, 'hi')
  assert.deepEqual(f.speaker, { verdict: 'owner', score: 0.7, via: 'voice' })
  assert.equal(f.live_tasks.length, 20)
  assert.equal(f.live_tasks[0].text.length, 300)
  assert.deepEqual([f.client_id, f.device_name], ['c', 'd'])
  assert.ok(f.request_id.startsWith('live-door-'))
  assert.deepEqual(r, {
    type: 'control_result', requestId: f.request_id, status: 'stopped', sayKey: 'stopped', sayArgs: { what: 'Send Rahul a WhatsApp' },
    lang: 'en', card: null, stopped: [{ requestId: 'live-9-2', stepId: '', title: 'Send Rahul a WhatsApp' }], cancelLive: ['live-9-3'],
    options: [], say: '', about: '', listenS: 0, sound: '',
  })
  assert.equal(server.requestCount, 2, 'no new connection for the door')
  await l.control({ words: 'stop' })
  assert.equal('speaker' in b.of('control')[1].o, false, 'no voice ID here: no speaker is sent')
  assert.equal('card' in b.of('control')[1].o, false, 'he was not asked about a card')

  // spec L-017: the card he was asked about goes along; the brain's own words, and what it asked back, come back
  b.door = () => ({ status: 'ask', say: 'Which Rahul: Sharma or Verma?', about: 'p-7', listen_s: 20, lang: 'en', card: null })
  const back = await l.control({ words: 'send it to him', lang: 'en', card: 'p-7' })
  assert.equal(b.of('control')[2].o.card, 'p-7')
  assert.deepEqual([back.status, back.say, back.about, back.listenS, back.card], ['ask', 'Which Rahul: Sharma or Verma?', 'p-7', 20, null])
})

test('the cards on his screen on the wire (spec L-025): asked only of a brain that has it, the flags, the sound', async () => {
  up()
  const about = { only: true, judged: false, talk: true, pc: false }
  const old = loggingBrain({ features: ['speech', 'control'] })
  old.door = () => ({ status: 'none' })
  server.enqueue(old.make())
  const a = keptRig()
  a.l.warm()
  await until(() => a.l.sock != null)
  await a.l.control({ words: 'close it', about })
  assert.equal(a.l.canScreen, false)
  assert.equal(a.l.canUnsure, false, 'spec L-028: it would run anything for an unsure voice')
  for (const k of ['screen', 'only', 'talk']) assert.equal(k in old.of('control')[0].o, false, `an older brain gets no "${k}"`)

  const b = loggingBrain({ features: ['speech', 'control', 'unsure_voice', 'screen'] })
  b.door = o => (o.screen ? { status: 'screen', sound: 'ok', say: '', lang: 'en' } : { status: 'none' })
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  assert.equal(l.canScreen, true)
  assert.equal(l.canUnsure, true)
  const r = await l.control({ words: 'close it', lang: 'en', about })
  const f = b.of('control')[0].o
  assert.deepEqual([f.screen, f.only, f.talk, 'judged' in f, 'pc' in f], [true, true, true, false, false], 'only what is true is sent')
  assert.deepEqual([r.status, r.sound, r.say], ['screen', 'ok', ''])
  assert.equal((await l.control({ words: 'yes, allow' })).status, 'none')
  assert.equal('screen' in b.of('control')[1].o, false)

  // a query the brain found to be about the cards: the answer says so
  const f2 = ChatProtocol.parse(JSON.stringify({ type: 'response', request_id: 'x', response: 'Done.', speech: '', status: 'ok', screen: 'ok', show_card: false }))
  assert.equal(f2.screen, 'ok')
  assert.equal(ChatProtocol.parse(JSON.stringify({ type: 'response', request_id: 'x', response: 'Hi.' })).screen, '')
})

test('door: answered at once while a task runs on the same connection; the task never sees the answer', async () => {
  up()
  const b = loggingBrain({ features: ['speech', 'control'] })
  b.hold = true                                                   // the brain is still working on the task
  b.door = o => ({ ...doorAnswer, stopped: [], cancel_live: [], status: 'answered', say_key: 'allowed', card: { id: 'p1', outcome: 'ok' },
    say_args: { what: o.words } })
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const t = task('call Mummy')
  const progressSeen = []
  const running = l.run(t, m => progressSeen.push(m))
  await until(() => b.held.length === 1)
  const r = await l.control({ words: 'yes, allow', lang: 'en', speaker: { verdict: 'owner', score: 0.8, via: 'voice' } })
  assert.equal(r.status, 'answered')
  assert.deepEqual(r.card, { id: 'p1', outcome: 'ok' })
  assert.equal(r.sayArgs.what, 'yes, allow')
  b.answer()
  const a = await running
  assert.equal(a.status, 'ok')
  assert.equal(a.response, 'did: call Mummy')
  assert.deepEqual(progressSeen, [])
  assert.equal(l.controlWaits.size, 0)
})

test('door: no answer within door_s is null, and nothing is resent', async () => {
  up()
  const b = loggingBrain({ features: ['speech', 'control'] })
  b.door = () => null                                             // an answer that never comes
  server.enqueue(b.make())
  const { l, move } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const p = l.control({ words: 'stop the WhatsApp one' })
  await until(() => b.of('control').length === 1)
  move(2.9)
  await settle()
  move(0.2)                                                       // 3 s: the pack's door_s
  assert.equal(await p, null)
  assert.equal(b.of('control').length, 1)
  assert.equal(l.controlWaits.size, 0)
  assert.equal(l.users, 0, 'the connection is not held')
})

test('door: the answer frame is read defensively', () => {
  const r = ChatProtocol.parse(JSON.stringify({ type: 'control_result', request_id: 'live-door-1', status: 'ask', say_args: 'odd',
    stopped: [{ request_id: 'a', step_id: 's1', title: 'WhatsApp' }, 'odd', null], cancel_live: ['x', null, ''], options: ['A', 2, null], card: 'odd' }))
  assert.equal(r.type, 'control_result')
  assert.equal(r.status, 'ask')
  assert.deepEqual(r.sayArgs, {})
  assert.equal(r.card, null)
  assert.deepEqual(r.stopped, [{ requestId: 'a', stepId: 's1', title: 'WhatsApp' }])
  assert.deepEqual(r.cancelLive, ['x'])
  assert.deepEqual(r.options, ['A', '2'])
  assert.equal(ChatProtocol.parse('{"type":"control_result"}').status, 'none')
})

// ── spec L-021: several tasks at once on the one connection ─────────────
/** The held query with this request id, answered now (status ok unless said otherwise). */
function answerOne(b, requestId, { status = 'ok', speech = 'Done.' } = {}) {
  const i = b.held.findIndex(([o]) => o.request_id === requestId)
  assert.ok(i >= 0, `${requestId} is held`)
  const [[o, ws]] = b.held.splice(i, 1)
  ws.send(JSON.stringify({ type: 'response', request_id: o.request_id, status, response: `did: ${o.query}`, speech }))
}

/** A frame from the brain on the connection of a held query (any held one: there is one connection). */
function fromBrain(b, frame) {
  const ws = b.held.length ? b.held[0][1] : b.socks.findLast(x => x)
  ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame))
}

test('L-021: two tasks run at once on one connection, and each gets only its own frames', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const t1 = new LiveTask('live-1-1', 'lights off', 'lights off', 'en')
  const t2 = new LiveTask('live-1-2', 'make a report', 'make a report', 'en')
  t2.effort = 'deep'
  const steps = { [t1.id]: [], [t2.id]: [] }
  const r1 = l.run(t1, m => steps[t1.id].push(m))
  const r2 = l.run(t2, m => steps[t2.id].push(m))
  await until(() => b.held.length === 2)
  assert.equal(server.requestCount, 1, 'both went over the one kept connection')
  assert.deepEqual(b.of('query').map(x => [x.o.request_id, x.o.effort ?? null]), [['live-1-1', null], ['live-1-2', 'deep']], 'the effort rides with the task that has one')
  assert.equal(l.inFlight(l.sock), 2)
  assert.ok(t1.sentAt > 0 && t2.sentAt > 0)
  // the brain works on both and speaks of them in a mix
  fromBrain(b, { type: 'progress', request_id: t2.id, message: 'Reading the files' })
  fromBrain(b, { type: 'progress', request_id: t1.id, message: 'Switching' })
  fromBrain(b, { type: 'progress', request_id: t2.id, message: 'Writing' })
  await settle()
  assert.deepEqual(steps, { [t1.id]: ['Switching'], [t2.id]: ['Reading the files', 'Writing'] })
  answerOne(b, t1.id, { speech: 'Lights are off.' })
  const a1 = await r1
  assert.deepEqual([a1.status, a1.speech, a1.response], ['ok', 'Lights are off.', 'did: lights off'])
  await settle()
  assert.equal(l.inFlight(l.sock), 1, 'the second still runs')
  assert.ok(l.sock && l.sock.alive, 'the connection stays open for it')
  answerOne(b, t2.id, { status: 'partial', speech: 'Half done.' })
  const a2 = await r2
  assert.deepEqual([a2.status, a2.speech, a2.response], ['partial', 'Half done.', 'did: make a report'])
  assert.equal(l.inFlight(l.sock), 0)
  assert.equal(l.waits.size, 0)
  assert.equal(l.users, 0)
})

test('L-021: a frame for nobody reaches no task and never piles up', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const t1 = new LiveTask('live-1-1', 'lights off', 'lights off', 'en')
  const steps = []
  const r1 = l.run(t1, m => steps.push(m))
  await until(() => b.held.length === 1)
  fromBrain(b, { type: 'progress', message: 'no id at all' })                       // an older brain's frame without an id
  fromBrain(b, { type: 'progress', request_id: 'live-9-9', message: 'someone else' })   // a task this link never sent
  fromBrain(b, { type: 'noted', request_id: 'live-note-1-1' })                         // a note's receipt
  await settle()
  assert.deepEqual(steps, [], 'the task saw none of them')
  assert.equal(l.sock.events.size, 3, 'kept on the connection (nobody reads them after the sign-in)')
  for (let i = 0; i < UNREAD_FRAMES * 2; i++) fromBrain(b, { type: 'noted', request_id: `live-note-${i}` })
  await settle(UNREAD_FRAMES * 2 + 10)
  assert.ok(l.sock.events.size <= UNREAD_FRAMES, `never more than ${UNREAD_FRAMES} unread: ${l.sock.events.size}`)
  answerOne(b, t1.id)
  assert.equal((await r1).status, 'ok', 'the task itself is untouched')
})

test('L-021: the connection drops with two tasks in flight: both are lost, neither is sent again', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const t1 = new LiveTask('live-1-1', 'send the report to Rahul', 'send the report', 'en')
  const t2 = new LiveTask('live-1-2', 'fan on', 'fan on', 'en')
  const r1 = l.run(t1, () => {})
  const r2 = l.run(t2, () => {})
  r1.catch(() => {})
  r2.catch(() => {})
  await until(() => b.held.length === 2)
  const dead = l.sock
  b.held[0][1].close(1001, 'going away')
  await assert.rejects(r1, (e) => { assert.ok(e instanceof LinkLost, e); assert.ok(e.message.includes('1001'), e.message); return true })
  await assert.rejects(r2, (e) => { assert.ok(e instanceof LinkLost); return true })
  assert.equal(l.waits.size, 0)
  assert.notEqual(l.sock, dead, 'the dead connection is forgotten')
  assert.deepEqual(b.of('query').map(x => x.o.request_id), ['live-1-1', 'live-1-2'], 'each was sent once')
  b.hold = false
  assert.equal((await l.run(task('lights off'), () => {})).status, 'ok', 'the next task opens a new connection')
  assert.equal(server.requestCount, 2)
})

test('L-021: a cancel names the right one of several running tasks, and only that one ends', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  const { l } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const t1 = new LiveTask('live-1-1', 'make a long report', 'report', 'en')
  const t2 = new LiveTask('live-1-2', 'lights off', 'lights off', 'en')
  const t3 = new LiveTask('live-1-3', 'what time is it', 'time', 'en')
  const runs = [t1, t2, t3].map(t => l.run(t, () => {}))
  await until(() => b.held.length === 3)
  await l.cancel(t2)
  await until(() => b.of('cancel').length === 1)
  assert.equal(b.of('cancel')[0].o.request_id, t2.id)
  b.held.splice(b.held.findIndex(([o]) => o.request_id === t2.id), 1)                // loggingBrain answered the cancel itself
  assert.equal((await runs[1]).status, 'cancelled')
  await settle()
  assert.equal(l.inFlight(l.sock), 2, 'the other two still run')
  answerOne(b, t1.id)
  answerOne(b, t3.id)
  assert.deepEqual((await Promise.all([runs[0], runs[2]])).map(a => a.status), ['ok', 'ok'])
})

test('L-021: a new sign-in or letting go never closes a connection with tasks in flight; it closes after the last one', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  server.enqueue(b.make())
  let token = TOKEN
  const { l, move } = keptRig({ token: () => token })
  l.warm()
  await until(() => l.sock != null)
  const old = l.sock
  const t1 = new LiveTask('live-1-1', 'make a long report', 'report', 'en')
  const t2 = new LiveTask('live-1-2', 'find the bills', 'bills', 'en')
  const r1 = l.run(t1, () => {})
  const r2 = l.run(t2, () => {})
  await until(() => b.held.length === 2)
  token = 'renewed-token'
  l.reset()                                                       // the page signed in again
  assert.equal(l.sock, null)
  assert.equal(old.ws.readyState, 1, 'the old connection stays: two tasks run on it')
  l.tick()
  move(0.1)
  assert.equal(old.ws.readyState, 1, 'the ticker leaves it alone too')
  answerOne(b, t1.id)
  assert.equal((await r1).status, 'ok')
  await settle()
  assert.equal(old.ws.readyState, 1, 'one task still runs on it')
  answerOne(b, t2.id)
  assert.equal((await r2).status, 'ok')
  await settle()
  assert.equal(old.ws.readyState, 3, 'closed after its last task')
  b.hold = false
  assert.equal((await l.run(task('lights off'), () => {})).status, 'ok')
  assert.deepEqual(b.of('auth').map(x => [x.n, x.o.token]), [[1, TOKEN], [2, 'renewed-token']], 'the next task signed in anew')
  // let go (sleep / Live off) with a task in flight: closed once it ends, as before, now counted per task
  b.hold = true
  const t3 = new LiveTask('live-1-3', 'one more', 'one more', 'en')
  const r3 = l.run(t3, () => {})
  await until(() => b.held.length === 1)
  const s2 = l.sock
  l.keep(false)
  await settle()
  assert.equal(s2.ws.readyState, 1)
  answerOne(b, t3.id)
  assert.equal((await r3).status, 'ok')
  await settle()
  assert.equal(s2.ws.readyState, 3)
})

test('L-021: a connection given up for an unanswered ping ends every task on it', async () => {
  up()
  const b = loggingBrain()
  b.hold = true
  server.enqueue(b.make())
  const { l, move } = keptRig()
  l.warm()
  await until(() => l.sock != null)
  const r1 = l.run(new LiveTask('live-1-1', 'a', 'a', 'en'), () => {})
  const r2 = l.run(new LiveTask('live-1-2', 'b', 'b', 'en'), () => {})
  r1.catch(() => {})
  r2.catch(() => {})
  await until(() => b.held.length === 2)
  b.pongs = false
  move(20)                                                        // quiet for link_ping_s: a ping
  await until(() => b.of('ping').length === 1)
  move(10)                                                        // no pong in link_pong_s: given up
  await assert.rejects(r1, LinkLost)
  await assert.rejects(r2, LinkLost)
  assert.equal(l.sock, null)
  assert.equal(l.waits.size, 0)
})
