// Tests for dictation.js: the typing box's live dictation. Words show while you speak; a pause
// fixes them; stopping fixes the rest. Without a ticket, the audio goes as one clip at the end.
// Run with `npm test` (node --test, no browser).
//
// endpoints.js reads Vite's import.meta.env, which plain Node does not have, so it is swapped for
// a small stand-in here; the mic, the socket, the voice server and storage are fakes.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { register } from 'node:module'

const BASE = 'https://voice.example'
const STUB = `export const AUDIO_BASE = ${JSON.stringify(BASE)}; export const API_BASE = 'https://brain.example'`
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === './endpoints.js') return { url: 'stub:endpoints', shortCircuit: true }
    return next(specifier, context)
  }
  export async function load(url, context, next) {
    if (url === 'stub:endpoints') return { format: 'module', source: ${JSON.stringify(STUB)}, shortCircuit: true }
    return next(url, context)
  }
`)}`)

const store = new Map([['user_token', 'jwt-1']])
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
}
const realWarn = console.warn
console.warn = () => {}
test.after(() => { console.warn = realWarn })

const { DICTATION_MIC, Dictation, LANGUAGES, PauseCommitter, SteadyWords, fetchTicket, joinWords, wavBlob } = await import('./dictation.js')
const { LiveGate } = await import('./live/gate.js')
const { pcmFromBytes } = await import('./live/ears.js')

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms))
const tone = (amp) => { const f = new Int16Array(160); for (let i = 0; i < 160; i++) f[i] = i % 2 ? amp : -amp; return f }
const LOUD = () => tone(8000)
const QUIET = () => tone(20)
const frames = (make, ms) => Array.from({ length: ms / 10 }, make)

class FakeSocket {
  static last = null
  constructor(url) {
    this.url = url
    this.sent = []
    this.readyState = 0
    FakeSocket.last = this
    setTimeout(() => { this.readyState = 1; this.onopen?.() }, 0)
  }
  send(m) { this.sent.push(JSON.parse(m)) }
  close() { this.readyState = 3; this.closed = true }
  hear(o) { this.onmessage?.({ data: JSON.stringify(o) }) }
  get chunks() { return this.sent.filter(m => !m.commit) }
  get commits() { return this.sent.filter(m => m.commit) }
}

function rig({ ticket = async () => ({ token: 'tkt-1', model: 'scribe_v3_live' }), clip = async () => 'from the clip', finalWaitMs = 200, words = null } = {}) {
  const r = { texts: [], notices: [], mic: null, clips: [] }
  r.d = new Dictation({
    onText: (t) => r.texts.push(t),
    onNotice: (t) => r.notices.push(t),
    finalWaitMs,
    deps: {
      openMic: async ({ onFrames }) => { r.mic = { onFrames, stopped: false, stop() { this.stopped = true }, label: 'Test mic' }; return r.mic },
      fetchTicket: ticket,
      transcribe: async (blob, opts) => { r.clips.push({ blob, opts }); return clip() },
      WebSocket: FakeSocket,
      ...(words ? { words } : {}),
    },
  })
  return r
}

test('live: the words show as they come, a pause fixes them, stopping fixes the rest', async () => {
  const r = rig()
  await r.d.start()
  await r.d.connecting
  const ws = FakeSocket.last
  assert.ok(ws.url.startsWith('wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live'))
  assert.match(ws.url, /commit_strategy=manual/)
  assert.match(ws.url, /&token=tkt-1$/)
  r.mic.onFrames(frames(LOUD, 600))
  assert.equal(ws.chunks.length, 6)                         // 100 ms per message
  ws.hear({ message_type: 'partial_transcript', text: 'remind me to' })
  assert.equal(r.texts.length, 0)                           // one guess alone shows nothing yet
  ws.hear({ message_type: 'partial_transcript', text: 'remind me to call' })
  assert.equal(r.texts.at(-1), 'remind me to')              // agreed twice; "call" may still grow
  r.mic.onFrames(frames(QUIET, 800))                        // a pause: what was said is fixed
  assert.equal(ws.commits.length, 1)
  ws.hear({ message_type: 'committed_transcript_with_timestamps', text: 'Remind me to call the plumber.' })
  assert.equal(r.texts.at(-1), 'Remind me to call the plumber.')
  r.mic.onFrames(frames(LOUD, 300))
  ws.hear({ message_type: 'partial_transcript', text: 'tomorrow at' })
  ws.hear({ message_type: 'partial_transcript', text: 'tomorrow at ten' })
  assert.equal(r.texts.at(-1), 'Remind me to call the plumber. tomorrow at')
  const stopping = r.d.stop()
  await tick()
  assert.equal(ws.commits.length, 2)                        // the rest
  ws.hear({ message_type: 'committed_transcript_with_timestamps', text: 'Tomorrow at ten.' })
  assert.equal(await stopping, 'Remind me to call the plumber. Tomorrow at ten.')
  assert.ok(r.mic.stopped && ws.closed)
  assert.equal(r.clips.length, 0)                           // nothing left for a clip
})

test('live: what was said while the socket opened goes first', async () => {
  let open
  const r = rig({ ticket: () => new Promise(res => { open = () => res({ token: 't', model: 'm' }) }) })
  await r.d.start()
  r.mic.onFrames(frames(LOUD, 250))                         // before the ticket
  open()
  await r.d.connecting
  assert.equal(FakeSocket.last.chunks.length, 3)            // 100 + 100 + 50 ms
  assert.match(FakeSocket.last.url, /model_id=m/)
})

test('his word list helps here too: its key words and its sentence, never waited for; a known mishearing is put right (spec L-031)', async () => {
  const words = { asked: 0, focus: [], context: '', refresh() { this.asked++; return new Promise(() => {}) }, terms(own) { return this.focus.length ? this.focus : own },
    correct: t => t.replace('Brinki', 'Bhringi') }
  const dictate = async () => {
    const r = rig({ words })
    await r.d.start()
    await r.d.connecting
    r.mic.onFrames(frames(LOUD, 300))
    const ws = FakeSocket.last
    r.d.stop()
    return [new URL(ws.url).searchParams.getAll('keyterms'), ws.sent.map(m => m.previous_text).filter(Boolean), 'previous_text' in ws.sent[0]]
  }
  assert.deepEqual(await dictate(), [['Nandi'], [], false], 'the list has not come yet: as before')
  Object.assign(words, { focus: ['Nandi', 'Bhringi'], context: 'Nandi, मेरा Bhringi खोलो।' })
  assert.deepEqual(await dictate(), [['Nandi', 'Bhringi'], ['Nandi, मेरा Bhringi खोलो।'], true])
  assert.equal(words.asked, 2, 'asked for at each dictation')

  const r = rig({ words })
  await r.d.start()
  await r.d.connecting
  r.mic.onFrames(frames(LOUD, 600))
  r.mic.onFrames(frames(QUIET, 800))
  FakeSocket.last.hear({ message_type: 'committed_transcript_with_timestamps', text: 'Open Brinki.' })
  assert.equal(r.texts.at(-1), 'Open Bhringi.')
  r.d.cancel()
})

test('no answer to the last commit in time: the words stay as they were shown', async () => {
  const r = rig({ finalWaitMs: 30 })
  await r.d.start()
  await r.d.connecting
  r.mic.onFrames(frames(LOUD, 300))
  FakeSocket.last.hear({ message_type: 'partial_transcript', text: 'switch off the fan' })
  assert.equal(await r.d.stop(), 'switch off the fan')
})

test('no ticket: the audio goes as one clip (with the voice check) when you stop', async () => {
  FakeSocket.last = null
  const r = rig({ ticket: async () => { throw Object.assign(new Error('dictation ticket: HTTP 503'), { status: 503 }) } })
  await r.d.start()
  await r.d.connecting
  assert.equal(FakeSocket.last, null)
  r.mic.onFrames(frames(LOUD, 1000))
  assert.equal(await r.d.stop(), 'from the clip')
  assert.equal(r.clips.length, 1)
  assert.equal(r.clips[0].blob.type, 'audio/wav')
  assert.equal(r.clips[0].blob.size, 44 + 16000 * 2)        // one second, 16 kHz
  assert.equal(r.clips[0].opts.micLabel, 'Test mic')
})

test('the socket drops halfway: the live words stay and the rest comes from a clip', async () => {
  const r = rig()
  await r.d.start()
  await r.d.connecting
  const ws = FakeSocket.last
  r.mic.onFrames(frames(LOUD, 300))
  ws.hear({ message_type: 'partial_transcript', text: 'turn on' })
  ws.hear({ message_type: 'partial_transcript', text: 'turn on the' })
  r.mic.onFrames(frames(QUIET, 800))
  ws.hear({ message_type: 'committed_transcript_with_timestamps', text: 'Turn on' })
  r.d.session.isClosed = true                               // the connection went
  r.mic.onFrames(frames(LOUD, 500))
  assert.match(r.notices[0], /live words stopped/)
  assert.equal(await r.d.stop(), 'Turn on from the clip')
})

test('cancel throws it all away', async () => {
  const r = rig()
  await r.d.start()
  await r.d.connecting
  r.mic.onFrames(frames(LOUD, 300))
  r.d.cancel()
  assert.ok(r.mic.stopped && FakeSocket.last.closed)
  assert.equal(r.clips.length, 0)
})

test('steady words: a guess the transcriber revises never shows, and a shown word never changes', () => {
  const w = new SteadyWords()
  const shown = []
  for (const g of ['remind', 'remind me', 'remind me two', 'remind me to call', 'remind me to call the']) {
    w.partial(g)
    shown.push(w.text)
  }
  assert.deepEqual(shown, ['', 'remind', 'remind me', 'remind me', 'remind me to call'])
  assert.equal(w.finish('Remind me to call the plumber.'), 'Remind me to call the plumber.')   // capitals and full stop
  assert.equal(w.text, '')                                  // the next phrase starts clean
})

test('steady words: case and punctuation do not count; a final answer never swaps a shown word', () => {
  const w = new SteadyWords()
  w.partial('Okay, Nandi. check')
  w.partial('okay nandi check the')
  assert.equal(w.text, 'okay nandi check')
  w.partial('okay Andy check the vault')                     // it changed its mind about a shown word
  w.partial('okay Andy check the vault scan')
  assert.equal(w.text, 'okay nandi check')                 // nothing swapped, nothing added
  assert.equal(w.finish('Okay Andy, check the vault scan.'), 'okay nandi check the vault scan.')
})

test('a long sentence is fixed after 12 s between two words, or at 15 s anyway', () => {
  const p = new PauseCommitter()
  assert.equal(frames(QUIET, 200).some(f => p.feed(f)), false)
  assert.equal(frames(LOUD, 12500).some(f => p.feed(f)), false)   // still talking: wait for a gap
  assert.equal(p.feed(QUIET()), true)                       // the first quieter moment after 12 s
  const q = new PauseCommitter()
  frames(QUIET, 200).forEach(f => q.feed(f))
  const due = frames(LOUD, 16000).map(f => q.feed(f))
  assert.equal(due.indexOf(true), 1479)                     // 15 s after the start (20 quiet frames + 1480 loud)
})

test('the dictation mic: the browser takes the noise out, and leaves the microphone level of the computer alone', () => {
  assert.deepEqual(DICTATION_MIC, { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } })
})

test('the languages are the ones Live listens for', async () => {
  const pack = JSON.parse(await readFile(new URL('./live/pack/conversation-pack.json', import.meta.url), 'utf8'))
  assert.deepEqual(LANGUAGES, pack.models.stt_languages)
  const r = rig()
  await r.d.start()
  await r.d.connecting
  assert.match(FakeSocket.last.url, /&multilang_mode=true&language_code=hi&secondary_languages=en&secondary_languages=bn&token=/)
})

/** Speech like a voice: a 220 Hz tone at this level (dBFS), in a room at -65. */
const voice = (db) => () => Int16Array.from({ length: 160 }, (_, i) => Math.round(Math.SQRT2 * 32768 * 10 ** (db / 20) * Math.sin(2 * Math.PI * 220 * i / 16000)))
const ROOM = () => tone(18)
const sentDb = (ws) => ws.chunks.map(m => LiveGate.levelDb(pcmFromBytes(Uint8Array.from(Buffer.from(m.audio_base_64, 'base64')))))

test('a quiet voice goes out at a normal volume, a loud one as it is; the pauses are found all the same', async () => {
  for (const [db, sent] of [[-48, -26], [-38, -26], [-20, -20]]) {
    const r = rig()
    await r.d.start()
    await r.d.connecting
    const ws = FakeSocket.last
    r.mic.onFrames(frames(ROOM, 300))
    for (let i = 0; i < 20; i++) r.mic.onFrames(frames(voice(db), 100))
    const got = sentDb(ws).at(-1)
    assert.ok(Math.abs(got - sent) < 1.5, `${db} dBFS went out at ${got.toFixed(1)}`)
    assert.equal(ws.commits.length, 0, 'not while he talks')
    r.mic.onFrames(frames(ROOM, 1500))
    assert.equal(ws.commits.length, 1, `the pause after a voice at ${db} dBFS fixes the words, once`)
    r.d.cancel()
  }
})

test('without the live words the clip has the normal volume too', async () => {
  const r = rig({ ticket: async () => { throw new Error('no ticket') } })
  await r.d.start()
  await r.d.connecting
  r.mic.onFrames(frames(ROOM, 300))
  r.mic.onFrames(frames(voice(-46), 2000))
  assert.equal(await r.d.stop(), 'from the clip')
  const wav = new Uint8Array(await r.clips[0].blob.arrayBuffer())
  const last = LiveGate.levelDb(pcmFromBytes(wav.slice(wav.length - 3200)))
  assert.ok(Math.abs(last + 26) < 1.5, `${last.toFixed(1)} dBFS`)
})

test('a pause after speech fixes the words once; silence alone never does', () => {
  const p = new PauseCommitter()
  assert.equal(frames(QUIET, 2000).some(f => p.feed(f)), false)
  assert.equal(frames(LOUD, 500).some(f => p.feed(f)), false)
  const due = frames(QUIET, 1500).map(f => p.feed(f))
  assert.equal(due.filter(Boolean).length, 1)
  assert.equal(due.indexOf(true), 69)                       // 700 ms into the pause
})

test('the ticket comes from the voice server with the login; a refusal says its status', async () => {
  const calls = []
  const ok = await fetchTicket({ fetch: async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ token: 'abc', model: 'scribe_v3_live' }), { status: 200 }) } })
  assert.deepEqual(ok, { token: 'abc', model: 'scribe_v3_live' })
  assert.equal(calls[0].url, `${BASE}/v1/stt/realtime-token`)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer jwt-1')
  await assert.rejects(fetchTicket({ fetch: async () => new Response('no', { status: 503 }) }), e => e.status === 503)
  await assert.rejects(fetchTicket({ fetch: async () => { throw new TypeError('offline') } }), e => e.status === 0)
  await assert.rejects(fetchTicket({ fetch: async () => new Response('{}', { status: 200 }) }), /no token/)
})

test('helpers: words joined by one space; a WAV header', () => {
  assert.equal(joinWords(' a ', '', null, 'b'), 'a b')
  assert.equal(wavBlob(new Int16Array(10)).size, 64)
})
