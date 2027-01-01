// Tests for live.js: the page's side of Nandi Live (the Live button, pages that follow, what the panel
// shows). The engine is the real in-page one (lib/live/web/engine.js) on fakes: no browser, no network,
// no keys. Run with `npm test`.

import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { cardOf, createLiveClient, initialLive, liveReduce } from './live.js'
import { BRAIN_URL, LINE, engineRig } from './live/web/test/engineRig.js'
import { FakeLocks, settle } from './live/web/test/fakes.js'

const BRAIN = { getToken: () => 'jwt-test', url: BRAIN_URL, clientId: 'web-test', deviceName: 'Test page' }

/** BroadcastChannel between pages: a message reaches every other open end, never the sender. */
class FakeBus {
  constructor() {
    this.ends = new Set()
  }

  open() {
    const bus = this
    const end = {
      onmessage: null,
      closed: false,
      postMessage(m) {
        if (end.closed) throw new Error('closed')
        const data = structuredClone(m)
        for (const o of bus.ends) if (o !== end) queueMicrotask(() => { if (!o.closed && o.onmessage) o.onmessage({ data }) })
      },
      close() {
        end.closed = true
        bus.ends.delete(end)
      },
    }
    this.ends.add(end)
    return end
  }
}

/** A page: the client with the real engine on fakes (rig() is that engine's rig once it has been made). */
function page({ locks = new FakeLocks(), bus = new FakeBus(), allowed = true, mayStart = true, ...rigOpts } = {}) {
  let r = null
  let made = 0
  const client = createLiveClient({
    brain: BRAIN,
    createEngine: ({ onMessage }) => {
      made++
      r = engineRig({ locks, onMessage, ...rigOpts })
      return r.engine
    },
    audioAllowed: async () => (typeof allowed === 'function' ? allowed() : allowed),
    mayStart: async () => mayStart,
    channel: () => bus.open(),
    locks,
  })
  const states = []
  client.subscribe(s => states.push(s))
  return { client, states, rig: () => r, made: () => made, locks, bus }
}

test('the Live button: connecting, then listening here; Off stops it', async () => {
  const p = page()
  p.client.start()
  assert.deepEqual([p.client.getState().on, p.client.getState().conn], [true, 'connecting'])
  await settle()
  const s = p.client.getState()
  assert.deepEqual([s.on, s.conn, s.control, s.listening, s.link, s.error], [true, 'open', true, true, 'ok', ''])
  assert.notEqual(s.conn, 'down')
  assert.ok(p.states.every(x => x.conn !== 'down'), "there is no service to be down: conn is never 'down'")

  p.client.start()                                              // pressed again while on: nothing new
  assert.equal(p.made(), 1)
  p.client.stop()
  const off = p.client.getState()
  assert.deepEqual([off.on, off.conn, off.control, off.listening, off.partial], [false, 'off', false, false, ''])
  assert.equal(p.rig().engine.on, false)
})

test('what Live hears reaches the panel through liveReduce', async () => {
  const p = page()
  p.client.start()
  await settle()
  const r = p.rig()
  await r.say(LINE)
  await r.feed(5)
  const s = p.client.getState()
  assert.deepEqual(s.lines.map(l => [l.text, l.to]), [[LINE, 'nandi']])
  assert.deepEqual(s.tasks.map(t => [t.text, t.status]), [['Turn off the lights', 'done']])
  assert.equal(s.said, r.net.brainSpeech)
  p.client.stop()
})

test('keys missing: Live stays off, says what to paste, and asks for the settings', async () => {
  const p = page({ keys: false })
  p.client.start()
  await settle()
  const s = p.client.getState()
  assert.deepEqual([s.on, s.conn, s.needKeys, s.error], [false, 'off', true, 'Paste your ElevenLabs key and Anthropic key in Live settings first.'])
})

test('a failed start: off, with the reason; the next press tries again', async () => {
  const p = page()
  p.client.start()
  await settle()
  p.client.stop()
  p.rig().mic.deny = Object.assign(new Error('denied'), { name: 'NotAllowedError' })
  p.client.start()
  await settle()
  const s = p.client.getState()
  assert.deepEqual([s.on, s.needKeys, s.error], [false, false, 'Nandi needs the microphone permission.'])
  p.rig().mic.deny = null
  p.client.start()
  await settle()
  assert.equal(p.client.getState().listening, true)
  assert.equal(p.client.getState().error, '', 'the old error is cleared')
  p.client.stop()
})

test('the engine cannot be loaded: off, with the reason', async () => {
  const client = createLiveClient({ createEngine: () => { throw new Error('Failed to fetch dynamically imported module') }, channel: () => null })
  client.start()
  await settle()
  assert.deepEqual([client.getState().on, client.getState().error], [false, "Live couldn't start: Failed to fetch dynamically imported module"])
})

test('Off while Live is still starting: nothing is left on', async () => {
  const p = page()
  p.client.start()
  p.client.stop()
  await settle()
  assert.equal(p.client.getState().on, false)
  assert.ok(!p.rig() || p.rig().engine.on === false)
  assert.equal(p.locks.held.size, 0)
})

test('another page drives Live: this one follows, sees what it hears, and its Stop all / Allow / Off reach it', async () => {
  const locks = new FakeLocks()
  const bus = new FakeBus()
  const a = page({ locks, bus })
  const b = page({ locks, bus })
  a.client.start()
  await settle()
  const ra = a.rig()
  await ra.say(LINE)
  ra.net.brainAnswer = 'hold'
  b.client.start()
  await settle()
  let s = b.client.getState()
  assert.deepEqual([s.on, s.conn, s.control, s.listening], [true, 'open', false, true], 'following: on, but not in control')
  assert.deepEqual(s.lines.map(l => l.text), [LINE], 'the snapshot: what was heard before this page joined')
  assert.equal(b.rig().mic.opened, 0, "this page's mic stays off")

  await ra.feed(3)                                               // the task runs on page A
  s = b.client.getState()
  assert.equal(ra.net.held.length, 1)
  assert.equal(s.tasks[0].status, 'running', "page A's task, as page B shows it")

  const calls = []
  const needsYou = ra.engine.needsYou.bind(ra.engine)
  ra.engine.needsYou = (title, open, card) => { calls.push(['needs_you', title, open, ...(card ? [card] : [])]); needsYou(title, open, card) }
  const cancelAll = ra.engine.cancelAll.bind(ra.engine)
  ra.engine.cancelAll = () => { calls.push(['cancel_all']); cancelAll() }
  ra.engine.pcModeOff = () => { calls.push(['pc_mode_off']) }
  b.client.needsYou('Allow the camera?', true)
  b.client.cancelAll()
  await settle()
  assert.deepEqual(calls, [['needs_you', 'Allow the camera?', true], ['cancel_all']])
  b.client.pcModeOff()                                            // the PC agent badge's button (spec L-024)
  await settle()
  assert.deepEqual(calls.at(-1), ['pc_mode_off'])
  assert.equal(b.client.getState().control, false, 'control stays with page A')
  calls.length = 0
  b.client.needsYou('Send to Rahul', true, { id: 'p1', say: 'Shall I tell Rahul?', lang: 'en', listen_s: 20, more: 'dropped' })   // spec L-017
  b.client.needsYou('', false, { id: 'p1', outcome: 'accept' })
  await settle()
  assert.deepEqual(calls, [['needs_you', 'Send to Rahul', true, { id: 'p1', say: 'Shall I tell Rahul?', lang: 'en', listen_s: 20 }],
    ['needs_you', '', false, { id: 'p1', outcome: 'accept' }]])
  calls.length = 0
  b.client.needsYou('Allow the PC?', true, { id: 'p2', requestId: 'live-1-7' })                                   // spec L-021
  b.client.needsYou('Allow the camera?', true, { requestId: 'live-1-8' })
  await settle()
  assert.deepEqual(calls, [['needs_you', 'Allow the PC?', true, { id: 'p2', requestId: 'live-1-7' }],
    ['needs_you', 'Allow the camera?', true, { requestId: 'live-1-8' }]], 'the task a card waits on travels with it')

  b.client.stop()                                                // Off on the following page stops Live on page A
  await settle()
  assert.equal(b.client.getState().on, false)
  assert.equal(a.client.getState().on, false)
  assert.equal(ra.engine.on, false)
})

test('the driving page stops (or closes): the following page lets go', async () => {
  const locks = new FakeLocks()
  const bus = new FakeBus()
  const a = page({ locks, bus })
  const b = page({ locks, bus })
  a.client.start()
  await settle()
  b.client.start()
  await settle()
  assert.equal(b.client.getState().listening, true)
  a.client.stop()
  await settle()
  const s = b.client.getState()
  assert.deepEqual([s.on, s.conn, s.listening], [false, 'off', false])

  // page A closed without a word: its lock goes, and B notices through the lock alone
  const c = page({ locks, bus: new FakeBus() })
  const d = page({ locks, bus: new FakeBus() })
  c.client.start()
  await settle()
  d.client.start()
  await settle()
  assert.equal(d.client.getState().on, true)
  c.client.dispose()
  await settle()
  assert.equal(d.client.getState().on, false)
})

test('after a reload: Live starts again by itself when sound is allowed, else waits for one tap', async () => {
  let allowed = false
  const p = page({ allowed: () => allowed })
  await p.client.resume()
  let s = p.client.getState()
  assert.deepEqual([s.on, s.conn, s.tap], [true, 'connecting', true], '"Tap anywhere to resume Live"')
  assert.equal(p.made(), 0, 'nothing loaded before the tap')
  p.client.start()                                               // the tap
  await settle()
  s = p.client.getState()
  assert.deepEqual([s.on, s.conn, s.listening, !!s.tap], [true, 'open', true, false])
  p.client.stop()

  allowed = true
  const q = page({ allowed: () => allowed })
  await q.client.resume()
  await settle()
  assert.equal(q.client.getState().listening, true)
  await q.client.resume()                                        // already on: nothing
  assert.equal(q.made(), 1)
  q.client.stop()
})

test('dispose: Live off; a start still loading is dropped; the client works again (React StrictMode)', async () => {
  let release
  const made = []
  const client = createLiveClient({
    createEngine: ({ onMessage }) => new Promise((resolve) => {
      release = () => {
        const r = engineRig({ onMessage })
        made.push(r)
        resolve(r.engine)
      }
    }),
    channel: () => null,
  })
  client.start()
  client.dispose()
  assert.deepEqual(client.getState(), initialLive())
  await settle(1)                                                // the engine module "arrives" late
  release()
  await settle()
  assert.equal(made[0].engine.root.signal.aborted, true, 'the late engine is disposed')
  assert.equal(made[0].mic.opened, 0)
  assert.deepEqual(client.getState(), initialLive())

  client.start()
  await settle(1)
  release()
  await settle()
  assert.equal(client.getState().listening, true)
  assert.equal(made[1].mic.opened, 1)
  client.dispose()
  assert.equal(made[1].engine.on, false)
})

test('Live stops by itself (the mic went away): the page shows it off, and why', async () => {
  const p = page()
  p.client.start()
  await settle()
  p.rig().mic.onEnded()
  await settle()
  const s = p.client.getState()
  assert.deepEqual([s.on, s.conn, s.listening, s.error], [false, 'off', false, 'The microphone stopped (unplugged or taken away), so Live is off.'])
})

test('Stop all and an Allow card go to the engine on the driving page; with Live never started they do nothing', async () => {
  const idle = page()
  idle.client.cancelAll()
  idle.client.needsYou('x')
  assert.equal(idle.made(), 0)

  const p = page()
  p.client.start()
  await settle()
  const calls = []
  const e = p.rig().engine
  e.cancelAll = () => calls.push(['cancel_all'])
  e.needsYou = (t, o) => calls.push(['needs_you', t, o])
  p.client.cancelAll()
  p.client.needsYou('A'.repeat(300), true)
  p.client.needsYou('', false)
  assert.deepEqual(calls, [['cancel_all'], ['needs_you', 'A'.repeat(200), true], ['needs_you', '', false]])
  p.client.stop()
})

test('Check echo: runs on the driving page; a page that follows asks it; with Live off it says so', async () => {
  const idle = page()
  assert.deepEqual(await idle.client.echoCheck(), { error: 'Turn Live on first.' })
  assert.equal(idle.made(), 0)

  const locks = new FakeLocks()
  const bus = new FakeBus()
  const a = page({ locks, bus })
  const b = page({ locks, bus })
  a.client.start()
  await settle()
  const calls = []
  a.rig().engine.echoCheck = async () => { calls.push('echo'); return { text: 'Echo check (3 lines): ok' } }
  assert.deepEqual(await a.client.echoCheck(), { text: 'Echo check (3 lines): ok' })
  b.client.start()
  await settle()
  const res = await b.client.echoCheck()
  await settle()
  assert.match(res.text, /page that drives Live/)
  assert.deepEqual(calls, ['echo', 'echo'], "the following page's press reached the driving page")
  a.client.stop()
  await settle()
})

test('asleep and awake, as the panel sees it: Wake and Sleep here, and from a page that follows', async () => {
  const locks = new FakeLocks()
  const bus = new FakeBus()
  const a = page({ locks, bus, sleeps: true })
  const b = page({ locks, bus, sleeps: true })
  a.client.start()
  await settle()
  assert.deepEqual([a.client.getState().listening, a.client.getState().asleep], [true, true])
  b.client.start()
  await settle()
  assert.deepEqual([b.client.getState().control, b.client.getState().asleep], [false, true], 'the hello says it sleeps')

  const levels = []
  const offLevel = a.client.onLevel(l => levels.push(l))
  a.client.wake()
  await settle()
  const s = a.client.getState()
  assert.deepEqual([s.asleep, s.lastWake, s.wakes], [false, 'tap', { tap: 1 }])
  assert.equal(b.client.getState().asleep, false, 'the page that follows sees it wake')
  const renders = a.states.length
  await a.rig().feed(1)
  assert.ok(levels.length >= 4 && levels.length <= 9 && levels.every(l => typeof l.db === 'number'), 'the level, at most ~8 a second')
  assert.equal(a.states.length, renders, 'the mic level does not re-render the panel')
  offLevel()

  b.client.sleep()                                              // the following page's Sleep reaches the driving page
  await settle()
  await settle()
  assert.deepEqual([a.client.getState().asleep, b.client.getState().asleep], [true, true])
  assert.equal(a.rig().of('sleep').at(-1).reason, 'tap')
  b.client.wake('shortcut')
  await settle()
  await settle()
  assert.deepEqual([a.client.getState().asleep, a.client.getState().lastWake, a.client.getState().wakes], [false, 'shortcut',
    { tap: 1, shortcut: 1 }])

  a.client.stop()
  assert.equal(a.client.getState().asleep, false)
  await settle()
  assert.equal(b.client.getState().on, false)
})

test('what the brain wrote to be shown reaches onAnswer once, here and on a page that follows, and is not state', async () => {
  const locks = new FakeLocks()
  const bus = new FakeBus()
  const a = page({ locks, bus })
  const b = page({ locks, bus })
  a.client.start()
  await settle()
  b.client.start()
  await settle()
  const got = { a: [], b: [] }
  const offA = a.client.onAnswer(x => got.a.push(x))
  const offB = b.client.onAnswer(x => got.b.push(x))
  const r = a.rig()
  await r.say(LINE)
  await r.feed(5)
  await settle()
  const task = a.client.getState().tasks[0]
  assert.equal(task.status, 'done')
  assert.deepEqual(got.a, [{ id: task.id, text: 'Lights off.', asked: 'Turn off the lights' }])
  assert.deepEqual(got.b, got.a, 'the page that follows gets the card too')
  assert.ok(!('answer' in a.client.getState()), 'kept out of the panel state')

  r.net.brainSpeech = 'Lights off.'                              // the text is only the spoken line: no card
  await r.say('Turn on the fan')
  await r.feed(5)
  await settle()
  assert.equal(got.a.length, 1)
  offA()
  offB()
  a.client.stop()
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
  assert.equal(s.lastHeard, 'Nandi lights off', 'the last line meant for Nandi')

  s = liveReduce(s, { kind: 'sleep', asleep: true, reason: 'rule' })
  assert.deepEqual([s.asleep, s.lastWake, s.wakes], [true, '', {}])
  s = liveReduce(s, { kind: 'sleep', asleep: false, reason: 'word', score: 0.99, wakes: { word: 2, tap: 1 } })
  assert.deepEqual([s.asleep, s.lastWake, s.wakes], [false, 'word', { word: 2, tap: 1 }])
  s = liveReduce(s, { kind: 'sleep', asleep: true, reason: 'tap' })
  assert.deepEqual([s.asleep, s.lastWake], [true, 'word'])
  assert.equal(liveReduce(s, { kind: 'listening', on: false }).asleep, false, 'Live off is not asleep')
  assert.equal(liveReduce(s, { type: 'hello_ok', listening: true, asleep: true }).asleep, true)

  // spec L-013: whether he can answer cards by voice (the brain's voice door, with voice ID)
  assert.equal(s.door, false)
  s = liveReduce(s, { kind: 'door', on: true })
  assert.equal(s.door, true)
  assert.equal(liveReduce(s, { type: 'hello_ok', listening: true }).door, false, 'an older engine says nothing: no voice hints')
  assert.equal(liveReduce(initialLive(), { type: 'hello_ok', listening: true, door: true }).door, true)

  // spec L-024: the PC agent mode's badge
  assert.equal(s.pcMode, false)
  s = liveReduce(s, { kind: 'pc_mode', on: true, why: 'asked' })
  assert.equal(s.pcMode, true)
  s = liveReduce(s, { kind: 'pc_line', id: 't1', state: 'doing', line: 'Open YouTube in Brave' })          // spec L-027
  assert.deepEqual(s.pcLine, { id: 't1', state: 'doing', line: 'Open YouTube in Brave' })
  assert.deepEqual([liveReduce(s, { kind: 'pc_mode', on: false, why: 'idle' })].map(x => [x.pcMode, x.pcLine]), [[false, null]])
  assert.equal(liveReduce(s, { kind: 'listening', on: false }).pcMode, false, 'Live off: no badge')
  assert.equal(liveReduce(initialLive(), { type: 'hello_ok', listening: true, pc_mode: true }).pcMode, true, 'a screen that opens later')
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

test('the timing marks reach the panel (spec L-004)', () => {
  let s = initialLive()
  assert.equal(s.speed, null)
  s = liveReduce(s, { kind: 'speed', start: 1400, brain: 2100, speak: null, n: 3 })
  assert.deepEqual(s.speed, { start: 1400, brain: 2100, speak: null, n: 3 })
  s = liveReduce(s, { kind: 'speed', start: 'x', n: '2' })
  assert.deepEqual(s.speed, { start: null, brain: null, speak: null, n: 2 })
})

test('the talk key from Off: a wake asked for as Live first listens is kept until this page drives it, then Live is awake', async () => {
  const p = page({ sleeps: true })
  let asked = false
  p.client.subscribe((st) => {                                  // as ChatView does: wake the moment it listens
    if (!asked && st.on && st.conn === 'open' && st.listening && st.asleep) {
      asked = true
      p.client.wake('shortcut')
    }
  })
  p.client.start()
  for (let i = 0; i < 6; i++) await settle()
  assert.ok(asked, 'the wake was asked for while Live was still starting')
  const s = p.client.getState()
  assert.deepEqual([s.asleep, s.lastWake], [false, 'shortcut'])
  p.client.stop()
  await settle()
})

test('a call on this device (spec L-034): Live sleeps through it; one that starts in the middle of a call is told too', async () => {
  const p = page({ sleeps: true })
  p.client.callState('on')                                       // Live is off: kept for when it starts
  p.client.start()
  await settle()
  const s = () => p.client.getState()
  assert.deepEqual([s().call, s().asleep], ['on', true])
  p.client.callState('')
  await settle()
  assert.deepEqual([s().call, s().asleep], ['', true], 'it was asleep before it')
  p.client.wake('tap')
  await settle()
  const told = []
  const callState = p.rig().engine.callState.bind(p.rig().engine)
  p.rig().engine.callState = (c) => { told.push(c); return callState(c) }
  p.client.callState('ringing')
  p.client.callState('ringing')
  p.client.callState('on')
  await settle()
  assert.deepEqual([told, s().call, s().asleep], [['ringing', 'on'], 'on', true])
  p.client.callState('over')
  await settle()
  assert.deepEqual([told.at(-1), s().call, s().asleep, s().lastWake], ['', '', false, 'call'])

  p.client.callState('on')
  p.client.stop()
  p.client.callState('')                                         // hung up while Live was off
  p.client.start()
  await settle()
  assert.deepEqual([s().call, s().asleep], ['', true], 'an ordinary start')
  p.client.stop()
})

test('a Dak offer (spec L-016): Live says it at a quiet moment, "haan" → the page hears shown', async () => {
  const p = page()
  const daks = []
  p.client.onDak(e => daks.push(e))
  const offer = { offer_id: 'dak-1', text: 'I have something for you from the backend. Shall I show you?', count: 1,
    headlines: [{ id: 'a', text: 'Time for the gym', then: null }], more: 0, wait_s: 60 }
  assert.equal(await p.client.offer(offer), false, 'Live off: not taken (the page answers no_answer)')
  p.client.start()
  await settle()
  const r = p.rig()
  assert.equal(await p.client.offer(offer), true)
  await r.feed(3)                                               // a quiet room: Nandi asks
  assert.ok(r.of('said').some(m => m.text === offer.text), 'the offer was said')
  await r.say('haan')
  await r.feed(1)
  assert.deepEqual(daks, [{ offer_id: 'dak-1', outcome: 'shown' }])
  assert.ok(r.of('said').some(m => m.text === 'Time for the gym.'), 'and its headline')
  assert.ok(!p.client.getState().lines.some(l => l.what === 'dak' && l.to !== 'nandi'))
  p.client.stop()
})

const urgent = { offer_id: 'u1', text: 'Someone is at the lab camera.', lang: 'en', headlines: [], more: 0, wait_s: 15, wake: 'urgent', listen_s: 30, stay: true, plain: true }

test('Live off, and something urgent comes (spec L-044): it is switched on for that, and off again once she sleeps', async () => {
  const p = page({ sleeps: true })
  const daks = []
  p.client.onDak(e => daks.push(e.outcome))
  assert.equal(await p.client.offer({ ...urgent, wake: 'middle' }), false, 'only for something urgent')
  assert.equal(p.made(), 0)
  assert.equal(await p.client.offer(urgent), true)
  const r = p.rig(), s = () => p.client.getState()
  assert.deepEqual([s().on, s().asleep, s().lastWake], [true, false, 'urgent'])
  await r.feed(3)
  assert.ok(r.of('said').some(m => m.text === urgent.text))
  await r.say('Okay.')
  await r.feed(1)
  assert.deepEqual(daks, ['heard'])
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    p.client.sleep('rule')
    await settle()
    assert.deepEqual([s().on, s().asleep], [true, true], 'her goodbye first')
    mock.timers.tick(6500)
    assert.equal(s().on, false, 'as he had left it')
  } finally {
    mock.timers.reset()
  }
})

test('spec L-044: where the browser would ask him for the microphone first, nothing starts; a refused one leaves it off', async () => {
  const p = page({ mayStart: false })
  assert.equal(await p.client.offer(urgent), false)
  assert.deepEqual([p.client.getState().on, p.made()], [false, 0])
  const q = page({ sleeps: true })
  q.client.callState('on')
  assert.equal(await q.client.offer(urgent), false, 'he is on a call here')
  assert.equal(q.client.getState().on, false)
  const own = page({ sleeps: true })
  own.client.start()
  await settle()
  assert.equal(await own.client.offer(urgent), true)
  own.client.sleep('rule')
  await settle()
  assert.deepEqual([own.client.getState().on, own.client.getState().asleep], [true, true], 'switched on by him: it stays on')
  own.client.stop()
})

test('a Dak offer still open when Live goes off goes back to the brain', async () => {
  const p = page()
  const daks = []
  p.client.onDak(e => daks.push(e))
  p.client.start()
  await settle()
  assert.equal(await p.client.offer({ offer_id: 'dak-2', text: 'Shall I show you?', headlines: [] }), true)
  p.client.stop()
  assert.deepEqual(daks, [{ offer_id: 'dak-2', outcome: 'no_answer' }])
})

test('cardOf keeps the task a card waits on (spec L-021) and still drops what Live does not need', () => {
  assert.deepEqual(cardOf({ id: 'p1', requestId: 'live-1-1', more: 'dropped' }), { id: 'p1', requestId: 'live-1-1' })
  assert.deepEqual(cardOf({ requestId: 'live-1-1' }), { requestId: 'live-1-1' }, "an older brain's card has no id, the page still knows its task")
  assert.deepEqual(cardOf({ id: 'p1' }), { id: 'p1' })
  assert.equal(cardOf({ requestId: '' }), null)
  assert.equal(cardOf({}), null)
  assert.equal(cardOf(null), null)
  assert.equal(cardOf('p1'), null)
  assert.equal(cardOf({ id: 'p1', requestId: 'r'.repeat(100) }).requestId.length, 80)
  assert.deepEqual(cardOf({ id: 'p1', requestId: 'live-1-1', say: 'Shall I?', lang: 'en', listen_s: 20, outcome: 'accept' }),
    { id: 'p1', requestId: 'live-1-1', say: 'Shall I?', lang: 'en', listen_s: 20, outcome: 'accept' })
})

/** A page whose engine is only a notebook: the test speaks for it. */
function bare(r, { allowed = true, chan = () => null } = {}) {
  const b = { starts: [], calls: [] }
  b.client = createLiveClient({
    audioAllowed: async () => allowed, channel: chan,
    createEngine: ({ onMessage }) => {
      b.say = onMessage
      return { start: async (o) => { b.starts.push(o); return r }, stop() {}, dispose() {}, snapshot: () => [],
        callState: async (c) => { b.calls.push(c) }, wake: async () => true }
    },
  })
  return b
}
const HELLO = { type: 'hello_ok', control: true, listening: true, asleep: true, tasks: [] }

test('the voice server goes away and comes back: Live stays on, shown as connecting meanwhile', async () => {
  const b = bare({ ok: true })
  b.client.start()
  await settle()
  b.say(HELLO)
  b.say({ kind: 'sleep', asleep: false, reason: 'word' })
  b.say({ kind: 'partial', text: 'turn on' })
  b.say({ kind: 'again', why: 'the connection dropped' })
  let s = b.client.getState()
  assert.deepEqual([s.on, s.conn, s.listening, s.partial, s.error], [true, 'connecting', false, '', ''])
  b.say(HELLO)
  s = b.client.getState()
  assert.deepEqual([s.on, s.conn, s.listening, s.asleep], [true, 'open', true, true])
})

test('after a reload Live waits for a voice server that is not there yet; a press does not', async () => {
  const b = bare({ ok: true, waiting: true })
  await b.client.resume()
  await settle()
  assert.deepEqual(b.starts, [{ keep: true }])
  assert.deepEqual([b.client.getState().on, b.client.getState().conn], [true, 'connecting'])
  b.say(HELLO)
  assert.equal(b.client.getState().conn, 'open')
  const p = bare({ ok: true })
  p.client.start()
  await settle()
  assert.deepEqual(p.starts, [{ keep: false }])
})

test('a page that follows shows the same: connecting, then open again', () => {
  const on = { ...initialLive(), on: true, conn: 'open', listening: true, speaking: true, call: 'on' }
  const away = liveReduce(on, { kind: 'again', why: '' })
  assert.deepEqual([away.on, away.conn, away.listening, away.speaking, away.call], [true, 'connecting', false, false, ''])
  assert.equal(liveReduce(away, { ...HELLO, control: false }).conn, 'open')
  assert.equal(liveReduce(initialLive(), HELLO).conn, 'off', 'a page with Live off does not come on by a message')
})
