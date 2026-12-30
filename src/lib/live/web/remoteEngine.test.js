// Live on the voice server, from the page (remoteEngine.js): the page wakes, streams, plays Nandi's voice and
// passes the panel's buttons on; the voice server is faked at the socket.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LOCK_NAME, RemoteEngine, closeWhy, pcmQueue } from './remoteEngine.js'
import { FakeLocks, FakeTimers, MemoryStorage, fakeMic, fakeWake, frame, settle } from './test/fakes.js'

const URL_ = 'wss://voice.example.invalid/v1/live/ws'

/** Nandi's voice server, at the socket: records what the page sends, answers as the test says. */
class FakeServer {
  constructor() {
    this.sockets = []
    const srv = this
    this.WebSocket = class {
      constructor(url) {
        this.url = url
        this.readyState = 0
        this.sent = []
        this.bufferedAmount = 0
        srv.sockets.push(this)
        queueMicrotask(() => {
          if (this.readyState !== 0) return
          this.readyState = 1
          if (this.onopen) this.onopen({})
        })
      }

      send(d) { this.sent.push(typeof d === 'string' ? JSON.parse(d) : d) }
      close(code = 1000) {
        if (this.readyState === 3) return
        this.readyState = 3
        this.closedWith = code
      }

      // the server's side
      recv(o) { if (this.onmessage) this.onmessage({ data: o instanceof ArrayBuffer ? o : JSON.stringify(o) }) }
      drop(code, reason = '') {
        this.readyState = 3
        if (this.onclose) this.onclose({ code, reason })
      }
    }
  }

  get ws() { return this.sockets.at(-1) }
  json(t) { return this.ws.sent.filter(x => !(x instanceof ArrayBuffer) && (!t || x.t === t)) }
  get audio() { return this.ws.sent.filter(x => x instanceof ArrayBuffer) }
}

/** A speaker whose stop() cuts the play, as the page's WebSpeaker does. */
class Speaker {
  constructor() { this.played = []; this.stops = 0; this.closed = false; this.it = null }
  async ready() {}
  async play(chunks) {
    this.it = chunks[Symbol.asyncIterator]()
    let n = 0
    let cut = false
    for (;;) {
      const { value, done } = await this.it.next()
      if (done) break
      n += value.length
    }
    if (this.cutNow) { cut = true; this.cutNow = false }
    this.played.push(n)
    return !cut
  }

  stop() {
    this.stops++
    if (this.it) {
      this.cutNow = true
      this.it.return()
    }
  }

  close() { this.closed = true }
}

/** One message of Nandi's voice from the server: the play id, then PCM16. */
function voice(id, samples) {
  const b = new ArrayBuffer(4 + samples * 2)
  new DataView(b).setUint32(0, id, true)
  return b
}

function rig({ token = 'jwt-1', locks = null } = {}) {
  const r = { server: new FakeServer(), mic: fakeMic(), timers: new FakeTimers(), speaker: new Speaker(), msgs: [], wakes: [],
    locks: locks || new FakeLocks(), token, chat: [{ who: 'owner', text: 'hello' }, { who: 'nandi', text: 'Hi' }] }
  r.storage = new MemoryStorage()
  r.storage.setItem('nandi.live.name', 'Sam')
  r.engine = new RemoteEngine({
    url: URL_,
    deps: {
      locks: r.locks,
      openMic: async (o) => { const m = await r.mic.open(o); return { ...m, label: 'USB Audio Device (0d8c:0014)' } },
      loadWake: async () => { const w = fakeWake(); r.wakes.push(w); return w },
      createSpeaker: () => r.speaker,
      WebSocket: r.server.WebSocket,
      setTimer: r.timers.setTimer, clearTimer: r.timers.clearTimer, setRepeat: r.timers.setRepeat, clearRepeat: r.timers.clearRepeat,
    },
    brain: { getToken: () => r.token, clientId: 'web-abc', deviceName: 'Chrome on the PC', recentChat: async () => r.chat },
    storage: r.storage,
    onMessage: m => r.msgs.push(m),
  })
  r.frames = async (seconds, loud = false) => {
    for (let i = 0; i < Math.round(seconds * 10); i++) {
      if (r.mic.onFrames) r.mic.onFrames(Array.from({ length: 10 }, () => frame(loud)))
      await settle(1)
    }
  }
  /** Live on: the server answers the hello with ready (or with `answer`). */
  r.start = async (answer = { t: 'ready', voice_id: true }) => {
    const p = r.engine.start()
    for (let i = 0; i < 20 && !(r.server.ws && r.server.json('hello').length); i++) await settle(1)
    if (typeof answer === 'function') answer(r.server.ws)
    else r.server.ws.recv(answer)
    return p
  }
  return r
}

test('Live on: the page signs in at the voice server and says who it is; nothing streams while asleep', async () => {
  const r = rig()
  assert.deepEqual(await r.start(), { ok: true })
  assert.equal(r.server.ws.url, `${URL_}?token=jwt-1`)
  assert.equal(r.server.ws.binaryType, 'arraybuffer')
  assert.deepEqual(r.server.json('hello'), [{ t: 'hello', client_id: 'web-abc', device_name: 'Chrome on the PC', name: 'Sam',
    mic: 'web-usb-audio-device', recent: r.chat }])
  assert.equal(r.locks.held.has(LOCK_NAME), true)
  r.server.ws.recv({ t: 'mic', on: false })
  r.server.ws.recv({ t: 'm', m: { type: 'hello_ok', control: true, listening: true, asleep: true, link: 'none', tasks: [] } })
  await r.frames(1, true)
  assert.equal(r.server.audio.length, 0, 'asleep: nothing is sent')
  assert.equal(r.engine.asleep, true)
  assert.deepEqual(r.msgs[0], { type: 'hello_ok', control: true, listening: true, asleep: true, link: 'none', tasks: [] })
})

test('"hey Nandi" here: the 2 s before it, the wake, then every frame until the server says asleep', async () => {
  const r = rig()
  await r.start()
  r.server.ws.recv({ t: 'mic', on: false })
  await r.frames(3)                                               // a quiet room: kept, not sent
  r.wakes[0].armed = true
  await r.frames(0.6, true)                                       // "hey Nandi"
  await r.frames(0.1)                                             // the quiet frame after it: the word fires
  const json = r.server.json()
  const at = json.findIndex(m => m.t === 'wake_word')
  assert.ok(at > 0)
  assert.deepEqual(json[at], { t: 'wake_word', score: 0.995, recent: r.chat })
  const [pre, rest] = r.server.audio
  assert.equal(pre.byteLength, 200 * 160 * 2, 'exactly the 2 s before the word, in one message')
  assert.equal(rest.byteLength, 9 * 160 * 2, 'then the rest of that 100 ms')
  await r.frames(0.5, true)                                       // awake: streamed as it comes
  assert.equal(r.server.audio.length, 2 + 5)
  assert.ok(r.server.audio.slice(1).every(b => b.byteLength % 320 === 0))

  r.server.ws.recv({ t: 'mic', on: false })                       // "so jao": the server sleeps
  const sent = r.server.audio.length
  await r.frames(1, true)
  assert.equal(r.server.audio.length, sent, 'asleep again: nothing more is sent')
  assert.equal(r.wakes[0].resets, 1)
})

test("Nandi's voice: played here as it arrives; the server hears when it has played, or was cut", async () => {
  const r = rig()
  await r.start()
  const ws = r.server.ws
  ws.recv({ t: 'audio_start', id: 3, rate: 24000 })
  ws.recv(voice(3, 2400))
  ws.recv(voice(9, 100))                                          // a play that was stopped: dropped
  ws.recv(voice(3, 2400))
  ws.recv({ t: 'audio_end', id: 3 })
  await settle()
  assert.deepEqual(r.speaker.played, [4800])
  assert.deepEqual(r.server.json('played'), [{ t: 'played', id: 3, ok: true }])

  ws.recv({ t: 'audio_start', id: 4, rate: 24000 })
  ws.recv(voice(4, 1200))
  await settle()
  ws.recv({ t: 'audio_stop', id: 4 })
  await settle()
  assert.deepEqual(r.server.json('played').at(-1), { t: 'played', id: 4, ok: false })
})

test("the panel's buttons go to the server; its messages come back unchanged", async () => {
  const r = rig()
  await r.start()
  const ws = r.server.ws
  const woke = r.engine.wake('shortcut')
  await settle()
  const call = r.server.json('call').at(-1)
  assert.deepEqual([call.method, call.args], ['wake', ['shortcut', r.chat]])
  ws.recv({ t: 'result', id: call.id, value: true })
  assert.equal(await woke, true)

  r.engine.cancelAll()
  r.engine.needsYou('Allow: send WhatsApp?', true)
  const echo = r.engine.echoCheck()
  await settle()
  const calls = r.server.json('call')
  r.engine.pcModeOff()                                            // spec L-024
  assert.equal(r.server.json('call').at(-1).method, 'pcModeOff')
  assert.deepEqual(calls.slice(-3).map(c => [c.method, c.args]), [['cancelAll', []], ['needsYou', ['Allow: send WhatsApp?', true]], ['echoCheck', []]])
  const card = { id: 'p1', say: 'Shall I tell Rahul?', lang: 'en', listen_s: 20 }                    // spec L-017
  r.engine.needsYou('Send to Rahul', true, card)
  await settle()
  assert.deepEqual(r.server.json('call').at(-1).args, ['Send to Rahul', true, card])
  ws.recv({ t: 'result', id: calls.at(-1).id, value: { text: 'Echo: +4 dB over the room' } })
  assert.deepEqual(await echo, { text: 'Echo: +4 dB over the room' })

  const line = { kind: 'line', id: 'l1', text: 'Nandi, lights off', to: 'nandi', what: 'quick_command', voice: 'owner 0.72', seq: 5, ts: 1 }
  ws.recv({ t: 'm', m: { type: 'hello_ok', control: true, listening: true, asleep: false, link: 'ok', tasks: [] } })
  ws.recv({ t: 'm', m: line })
  ws.recv({ t: 'm', m: { kind: 'level', db: -40.2, open: false } })
  assert.deepEqual(r.msgs.slice(-2), [line, { kind: 'level', db: -40.2, open: false }])
  const snap = r.engine.snapshot()
  assert.deepEqual([snap[0].type, snap[0].control, snap[0].listening, snap[0].link], ['hello_ok', false, true, 'ok'])
  assert.deepEqual(snap.slice(1), [line])

  r.token = 'jwt-2'
  r.timers.tick()                                                 // a fresh login is offered to the server
  r.timers.tick()
  assert.deepEqual(r.server.json('token'), [{ t: 'token', token: 'jwt-2' }])
})

test('a call on this device (spec L-034) goes to Live on the server; one that does not know calls changes nothing', async () => {
  const r = rig()
  assert.equal(await r.engine.callState('on'), false, 'Live off')
  await r.start()
  const ws = r.server.ws
  const told = r.engine.callState('on')
  await settle()
  const call = r.server.json('call').at(-1)
  assert.deepEqual([call.method, call.args], ['callState', ['on']])
  ws.recv({ t: 'result', id: call.id, value: true })
  assert.equal(await told, true)
  ws.recv({ t: 'm', m: { type: 'hello_ok', control: true, listening: true, asleep: false, link: 'ok', tasks: [] } })
  ws.recv({ t: 'm', m: { kind: 'call', state: 'on', seq: 3, ts: 1 } })
  assert.equal(r.engine.snapshot()[0].call, 'on', 'a page that follows sees it too')
  const old = r.engine.callState('')
  await settle()
  ws.recv({ t: 'result', id: r.server.json('call').at(-1).id, error: 'unknown call callState' })
  assert.equal(await old, false)
})

test("a Dak offer (spec L-016) goes to Live on the server; a server without offers refuses it", async () => {
  const r = rig()
  assert.equal(await r.engine.offer({ offer_id: 'dak-0', text: 'Shall I show you?' }), false, 'Live off')
  await r.start()
  const ws = r.server.ws
  const o = { offer_id: 'dak-1', text: 'I have something for you from the backend. Shall I show you?', headlines: [], more: 0, wait_s: 60 }
  const took = r.engine.offer(o)
  await settle()
  const call = r.server.json('call').at(-1)
  assert.deepEqual([call.method, call.args], ['offer', [o]])
  ws.recv({ t: 'result', id: call.id, value: true })
  assert.equal(await took, true)
  const old = r.engine.offer({ ...o, offer_id: 'dak-2' })
  await settle()
  ws.recv({ t: 'result', id: r.server.json('call').at(-1).id, error: 'unknown call offer' })
  assert.equal(await old, false, 'an older voice server: the page answers no_answer')
  const outcome = { kind: 'dak', offer_id: 'dak-1', outcome: 'shown', seq: 9, ts: 1 }
  ws.recv({ t: 'm', m: outcome })
  assert.deepEqual(r.msgs.at(-1), outcome, 'its outcome comes back as a message, unchanged')
})

test('Off, and a connection that drops: the page lets go and says why', async () => {
  const r = rig()
  await r.start()
  r.engine.stop()
  assert.equal(r.server.json('call').at(-1).method, 'stop')
  assert.equal(r.server.sockets[0].closedWith, 1000)
  assert.deepEqual(r.msgs.slice(-3), [{ type: 'control', control: false, listening: false }, { kind: 'listening', on: false },
    { kind: 'notice', text: 'Live is off' }])
  assert.equal(r.mic.stopped, 1)
  assert.equal(r.speaker.closed, true)
  await settle()
  assert.equal(r.locks.held.has(LOCK_NAME), false)

  const d = rig()
  await d.start()
  d.server.ws.drop(1006)
  assert.deepEqual(d.msgs.slice(-3), [{ type: 'control', control: false, listening: false }, { kind: 'listening', on: false },
    { type: 'error', error: 'Lost Live on the voice server (the connection dropped), so Live is off.' }])
  assert.equal(d.engine.on, false)
})

test('what a start that fails says', async () => {
  const a = rig()
  assert.deepEqual(await a.start({ t: 'failed', error: "Live couldn't start: ElevenLabs refused the key" }),
    { error: "Live couldn't start: ElevenLabs refused the key" })
  assert.equal(a.mic.stopped, 1)

  const b = rig()
  assert.deepEqual(await b.start(ws => ws.drop(4404, 'Live is not offered on this voice server')),
    { error: "Live couldn't start: the voice server does not offer Live" })

  const c = rig({ token: '' })
  assert.deepEqual(await c.engine.start(), { error: "Live couldn't start: sign in first" })

  const locks = new FakeLocks()
  const held = rig({ locks })
  await held.start()
  const other = rig({ locks })
  assert.deepEqual(await other.engine.start(), { busy: true })

  const off = rig()
  const p = off.engine.start()
  off.engine.stop()                                               // Off while it starts
  assert.deepEqual(await p, { stopped: true })
  assert.equal(closeWhy(4401), 'the voice server did not accept your login: sign in again')
})

test('the voice queue: chunks in order, ended by the server, cut by a stop', async () => {
  const q = pcmQueue()
  q.push(Int16Array.of(1))
  const it = q[Symbol.asyncIterator]()
  assert.deepEqual([...(await it.next()).value], [1])
  const waiting = it.next()
  q.push(Int16Array.of(2))
  assert.deepEqual([...(await waiting).value], [2])
  q.end()
  assert.equal((await it.next()).done, true)
  const cut = pcmQueue()
  const it2 = cut[Symbol.asyncIterator]()
  const w2 = it2.next()
  await it2.return()
  assert.equal((await w2).done, true)
  cut.push(Int16Array.of(3))
  assert.equal((await it2.next()).done, true)
})
