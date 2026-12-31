// Scribe from the page: a single-use token per session, in the URL (a page's socket can't send headers).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ScribeProtocol } from '../ears.js'
import { CancelledError } from '../scheduler.js'
import { ScribeSession, TOKEN_MAX_AGE_S, TOKEN_URL, TokenPool, fetchToken, scribeFactory, scribeUrl } from './scribe.js'
import { FakeNet, FakeTimers, pack, settle } from './test/fakes.js'

const BASE = ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms, true, pack.micRate)

test('the session URL is the core URL plus the token', () => {
  assert.equal(scribeUrl(BASE, 'abc'), `${BASE}&token=abc`)
  assert.equal(scribeUrl(BASE, 'a b/+'), `${BASE}&token=a%20b%2F%2B`)
  assert.ok(BASE.startsWith('wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000'))
})

test('a token is minted with the key in the xi-api-key header', async () => {
  const net = new FakeNet()
  assert.equal(await fetchToken('xi-key', { fetch: net.fetch }), 'tok-1')
  const r = net.requests[0]
  assert.equal(r.url, TOKEN_URL)
  assert.equal(r.url, 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe')
  assert.equal(r.init.method, 'POST')
  assert.deepEqual(r.init.headers, { 'xi-api-key': 'xi-key' })
})

test('a refused token says why, and a 400 never reads as "400" (the core would drop multilingual mode)', async () => {
  const net = new FakeNet()
  net.tokenStatus = 401
  await assert.rejects(fetchToken('bad', { fetch: net.fetch }), /ElevenLabs key was refused \(HTTP 401\)/)
  net.tokenStatus = 400
  await assert.rejects(fetchToken('bad', { fetch: net.fetch }), (e) => !e.message.includes('400') && /bad request/.test(e.message))
  net.tokenStatus = 500
  await assert.rejects(fetchToken('k', { fetch: net.fetch }), /transcriber token: HTTP 500/)
  const noToken = async () => ({ ok: true, status: 200, json: async () => ({}) })
  await assert.rejects(fetchToken('k', { fetch: noToken }), /no token in the answer/)
  const offline = async () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(fetchToken('k', { fetch: offline }), /transcriber token: Failed to fetch/)
})

test('the pool keeps one spare ready and refills it right after each use', async () => {
  let n = 0
  const mints = []
  const pool = new TokenPool({ mint: async () => { mints.push(++n); return `t${n}` }, now: () => 0 })
  await pool.prime()
  assert.deepEqual(mints, [1])
  assert.equal(await pool.take(), 't1')                      // the spare: no wait
  await settle()
  assert.deepEqual(mints, [1, 2], 'a new spare right after')
  assert.equal(await pool.take(), 't2')
  assert.equal(await pool.take(), 't3')
  await settle()
  assert.equal(mints.length, 4)
})

test('every session gets its own token, even when two ask at once', async () => {
  let n = 0
  const pool = new TokenPool({ mint: async () => `t${++n}`, now: () => 0 })
  pool.refill()
  const [a, b] = await Promise.all([pool.take(), pool.take()])
  assert.notEqual(a, b)
})

test('a spare older than 10 minutes is thrown away', async () => {
  let t = 0
  let n = 0
  const pool = new TokenPool({ mint: async () => `t${++n}`, now: () => t })
  await pool.prime()
  t = TOKEN_MAX_AGE_S + 1
  assert.equal(await pool.take(), 't2', 'the old spare t1 is not used')
  assert.equal(TOKEN_MAX_AGE_S, 600)
})

test('a failed spare is replaced by a fresh token; a cancelled wait keeps the spare', async () => {
  let n = 0
  let fail = true
  const pool = new TokenPool({ mint: async () => { n++; if (fail) { fail = false; throw new Error('offline') } return `t${n}` }, now: () => 0 })
  pool.refill()
  assert.equal(await pool.take(), 't2')

  let release
  const slow = new TokenPool({ mint: () => new Promise((r) => { release = r }), now: () => 0 })
  slow.refill()
  const ctl = new AbortController()
  const p = slow.take(ctl.signal)
  ctl.abort(new CancelledError())
  await assert.rejects(p, { name: 'AbortError' })
  release('kept')
  assert.equal(await slow.take(), 'kept')
})

test('a closed pool gives no more tokens', async () => {
  const pool = new TokenPool({ mint: async () => 't', now: () => 0 })
  pool.close()
  await assert.rejects(pool.take(), /Live is off/)
})

function session(net, timers, extra = {}) {
  let n = 0
  const tokens = new TokenPool({ mint: async () => `tok-${++n}`, now: () => 0, keepSpare: false })
  const got = []
  let t = 10
  const s = new ScribeSession({ url: BASE, tokens, onMessage: m => got.push(m), WebSocket: net.WebSocket,
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, now: () => (t += 0.05), ...extra })
  return { s, got }
}

test('a session opens with a fresh token in its URL, sends 100 ms chunks and the commit, and hands on JSON', async () => {
  const net = new FakeNet()
  const timers = new FakeTimers()
  const { s, got } = session(net, timers)
  await s.open()
  const ws = net.sockets[0]
  assert.equal(ws.url, `${BASE}&token=tok-1`)
  assert.ok(s.connectMs > 0)
  assert.equal(timers.pending.size, 0, 'the open timeout is cleared')
  await s.send(new Uint8Array([1, 0, 255, 127]))
  await s.commit()
  assert.deepEqual(ws.sent[0], { message_type: 'input_audio_chunk', audio_base_64: 'AQD/fw==', commit: false, sample_rate: 16000 })
  assert.deepEqual(ws.sent[1], { message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: 16000 })
  await settle()
  ws.recv({ message_type: 'session_started' })
  ws.onmessage({ data: 'not json' })                              // ignored
  ws.onmessage({ data: new ArrayBuffer(2) })                      // ignored
  assert.deepEqual(got.map(m => m.message_type), ['partial_transcript', 'committed_transcript_with_timestamps', 'session_started'])
  await s.close()
  assert.equal(s.isClosed, true)
  assert.equal(ws.closedWith, 1000)
  await assert.rejects(s.send(new Uint8Array(2)), /closed/)
})

test('a refused handshake fails the open (the browser hides the HTTP code); a dropped socket is closed', async () => {
  const net = new FakeNet()
  const timers = new FakeTimers()
  const Refused = class extends net.WebSocket {
    constructor(url) { super(url); this.readyState = 2 }          // the handshake never completes
  }
  const { s } = session(net, timers, { WebSocket: Refused })
  const opening = s.open()
  await settle(1)
  const ws = net.sockets[0]
  ws.readyState = 3
  ws.onerror({})
  ws.onclose({ code: 1006, reason: '' })
  await assert.rejects(opening, /^Error: transcriber connection failed$/)
  assert.equal(s.isClosed, true)
  assert.equal(timers.pending.size, 0)

  const b = session(net, timers)
  await b.s.open()
  assert.equal(b.s.isClosed, false)
  net.sockets[1].drop(1006)
  assert.equal(b.s.isClosed, true)
  await assert.rejects(b.s.send(new Uint8Array(2)), /transcriber connection closed/)
})

test('no answer in 6 s: the open fails and the socket is closed', async () => {
  const net = new FakeNet()
  const timers = new FakeTimers()
  const Never = class extends net.WebSocket {
    constructor(url) { super(url); this.readyState = 2 }          // never opens
  }
  const { s } = session(net, timers, { WebSocket: Never })
  const opening = s.open()
  for (let i = 0; i < 5 && timers.pending.size === 0; i++) await Promise.resolve()
  assert.equal([...timers.pending.values()][0].ms, 6000)
  timers.fire()
  await assert.rejects(opening, /no answer in 6 s/)
  assert.equal(s.isClosed, true)
})

test('stopped while connecting: the open is cancelled and the socket closed', async () => {
  const net = new FakeNet()
  const timers = new FakeTimers()
  const Never = class extends net.WebSocket {
    constructor(url) { super(url); this.readyState = 2 }
  }
  const { s } = session(net, timers, { WebSocket: Never })
  const ctl = new AbortController()
  const opening = s.open(ctl.signal)
  for (let i = 0; i < 5 && net.sockets.length === 0; i++) await Promise.resolve()
  ctl.abort(new CancelledError())
  await assert.rejects(opening, { name: 'AbortError' })
  assert.equal(s.isClosed, true)
  assert.equal(timers.pending.size, 0)
})

test('the factory builds the core URL (multilingual or not) and the pack mic rate', async () => {
  const net = new FakeNet()
  let n = 0
  const tokens = new TokenPool({ mint: async () => `t${++n}`, now: () => 0, keepSpare: false })
  const make = scribeFactory({ pack, tokens, WebSocket: net.WebSocket, setTimer: () => 0, clearTimer: () => {}, now: () => 0 })
  const a = make(true, () => {})
  const b = make(false, () => {})
  await a.open()
  await b.open()
  const langs = { languages: pack.models.sttLanguages, times: true }                   // spec L-028
  assert.equal(net.sockets[0].url, `${ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms, true, pack.micRate, langs)}&token=t1`)
  assert.equal(net.sockets[1].url, `${ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms, false, pack.micRate)}&token=t2`)
  assert.ok(!/multilang_mode|language_code|include_timestamps/.test(net.sockets[1].url), 'refused before: none of it')
})

test('his word list: its key words in the URL, its sentence with the first sound only; without it, or refused before, neither (spec L-031)', async () => {
  const net = new FakeNet()
  let n = 0
  const tokens = new TokenPool({ mint: async () => `t${++n}`, now: () => 0, keepSpare: false })
  const words = { focus: ['Nandi', 'PC agent'], context: 'Nandi, मेरा Dak खोलो।', terms(own) { return this.focus.length ? this.focus : own } }
  const make = scribeFactory({ pack, tokens, words, WebSocket: net.WebSocket, setTimer: () => 0, clearTimer: () => {}, now: () => 0 })
  const open = async (...a) => {
    const s = make(true, () => {}, ...a)
    await s.open()
    await s.send(new Uint8Array(2))
    await s.send(new Uint8Array(2))
    await s.commit()
    const ws = net.sockets.at(-1)
    return [new URL(ws.url).searchParams.getAll('keyterms'), ws.sent.map(m => m.previous_text)]
  }
  assert.deepEqual(await open(), [['Nandi', 'PC agent'], ['Nandi, मेरा Dak खोलो।', undefined, undefined]])
  assert.deepEqual(await open(false), [pack.models.sttKeyterms, [undefined, undefined, undefined]], 'refused before')
  words.focus = ['Bhringi']                                         // a newer list: the next connection has it
  words.context = ''
  assert.deepEqual(await open(), [['Bhringi'], [undefined, undefined, undefined]])
  words.focus = []
  assert.deepEqual(await open(), [pack.models.sttKeyterms, [undefined, undefined, undefined]], 'an empty list')
})
