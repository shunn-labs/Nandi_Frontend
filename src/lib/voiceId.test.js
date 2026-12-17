// Tests for voiceId.js: the calls to the voice server's voice ID and the line recorder.
// Run with `npm test` (node --test, no browser): fetch, storage and the recorder are fakes.

import test from 'node:test'
import assert from 'node:assert/strict'

import { readFileSync } from 'node:fs'
import { VOICE_ID_MIC, micSlug, recordLine, voiceIdClient } from './voiceId.js'

const BASE = 'https://voice.example'
let calls = []
let reply = null
const client = voiceIdClient({
  base: BASE,
  headers: () => ({ Authorization: 'Bearer tok-1' }),
  fetchFn: async (url, init = {}) => { calls.push({ url, init }); return reply() },
})

function answer(status, body) {
  reply = () => new Response(typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'content-type': 'application/json' } })
}

test('the microphone settings are Live\'s own (lib/live/web/mic.js)', () => {
  const mic = readFileSync(new URL('./live/web/mic.js', import.meta.url), 'utf8')
  const line = mic.split('\n').find(l => l.startsWith('export const MIC_CONSTRAINTS'))
  assert.ok(line, 'mic.js still exports MIC_CONSTRAINTS')
  const literal = line.slice(line.indexOf('=') + 1).trim()
  assert.deepEqual(VOICE_ID_MIC, Function(`return (${literal})`)())
})

test('micSlug: one name per microphone, without its hardware ids', () => {
  assert.equal(micSlug('Logitech C270 HD WEBCAM (046d:0825)'), 'web-logitech-c270-hd-webcam')
  assert.equal(micSlug('Built-in Audio Analog Stereo'), 'web-built-in-audio-analog-st')
  assert.equal(micSlug(''), 'web')
  assert.equal(micSlug(undefined), 'web')
  assert.ok(!micSlug('Mic ---------------------------- x').endsWith('-'))
})

test('status: null where the server has no voice ID, else its answer, with the login', async () => {
  calls = []
  answer(404, { detail: 'Not Found' })
  assert.equal(await client.status(), null)
  answer(200, { enabled: true, enrolled: 3, prompts: ['a'] })
  const s = await client.status()
  assert.equal(s.enrolled, 3)
  assert.equal(calls.at(-1).url, `${BASE}/v1/voiceid/status`)
  assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer tok-1')
  answer(401, { detail: 'missing or invalid token' })
  await assert.rejects(client.status(), (e) => e.status === 401 && /sign in/.test(e.userMessage))
  answer(503, { detail: 'voice ID is not running' })
  await assert.rejects(client.status(), (e) => /not running/.test(e.userMessage))
  reply = () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(client.status(), (e) => e.status === 0 && /reach the voice server/.test(e.userMessage))
})

test('enroll and verify send the line as a file, with the microphone', async () => {
  calls = []
  answer(200, { accepted: true, quality: 0.9, enrolled: 4, ready: false })
  const blob = new Blob(['x'], { type: 'audio/webm' })
  const r = await client.enroll(blob, 'web-c270')
  assert.equal(r.accepted, true)
  assert.equal(calls[0].url, `${BASE}/v1/voiceid/enroll?mic=web-c270`)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.body.get('file').name, 'line.webm')
  answer(200, { verdict: 'owner', score: 0.7, threshold: 0.45 })
  assert.equal((await client.verify(new Blob(['y'], { type: 'audio/ogg' }), 'web a')).verdict, 'owner')
  assert.equal(calls[1].url, `${BASE}/v1/voiceid/verify?mic=web%20a`)
  assert.equal(calls[1].init.body.get('file').name, 'line.ogg')
  answer(400, { detail: 'a line may be at most 15 seconds' })
  await assert.rejects(client.enroll(blob, 'web'),
    (e) => e.status === 400 && e.detail.includes('15 seconds') && e.userMessage.includes('15 seconds'))
})

test('delete the voiceprint', async () => {
  calls = []
  answer(200, { deleted: 'all', enrolled: 0 })
  assert.equal((await client.deleteAll()).deleted, 'all')
  assert.equal(calls[0].init.method, 'DELETE')
  assert.equal(calls[0].url, `${BASE}/v1/voiceid`)
})

/** A microphone and a MediaRecorder, by hand. */
function fakes() {
  const stopped = []
  const track = { label: 'USB Mic (1234:5678)', stop: () => stopped.push('track') }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  let asked = null
  const media = { getUserMedia: async (c) => { asked = c; return stream } }
  class Recorder {
    static isTypeSupported(t) { return t === 'audio/webm' }
    constructor(s, opts) { this.state = 'inactive'; this.mimeType = opts?.mimeType || '' }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable({ data: new Blob(['abc'], { type: this.mimeType }) })
      this.onstop()
    }
  }
  return { media, Recorder, stopped, asked: () => asked }
}

test('recordLine: Live\'s microphone settings, stops on stop() and frees the mic', async () => {
  const f = fakes()
  const session = await recordLine({ media: f.media, Recorder: f.Recorder, maxMs: 60000 })
  assert.equal(session.mic, 'web-usb-mic')
  assert.deepEqual(f.asked(), { audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } })
  session.stop()
  const { blob, mic } = await session.done
  assert.equal(mic, 'web-usb-mic')
  assert.equal(blob.type, 'audio/webm')
  assert.equal(blob.size, 3)
  assert.deepEqual(f.stopped, ['track'])
  session.stop()                                   // a second stop changes nothing
})

test('recordLine: stops by itself after maxMs', async () => {
  const f = fakes()
  const session = await recordLine({ media: f.media, Recorder: f.Recorder, maxMs: 5 })
  const { blob } = await session.done
  assert.equal(blob.size, 3)
})

test('recordLine: a browser without a recorder says so', async () => {
  await assert.rejects(recordLine({ media: null, Recorder: null }), (e) => /cannot record/.test(e.userMessage))
})
