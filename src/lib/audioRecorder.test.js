// Tests for audioRecorder.js: the Talk button's recording goes to the speech server with the
// voice check on (check_voice, mic), and a voice that is not the owner's comes back as the
// server's "Not authorized…" sentence. Run with `npm test` (node --test, no browser).
//
// endpoints.js reads Vite's import.meta.env, which plain Node does not have, so it is swapped
// for a small stand-in here; fetch, storage and the browser's recorder are fakes.

import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const BASE = 'https://voice.example'
const STUB = `export const AUDIO_BASE = ${JSON.stringify(BASE)}`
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

// ── fakes ──────────────────────────────────────────────────────────────
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
}
mock.method(console, 'warn', () => {})
mock.method(console, 'error', () => {})

let calls = []
let reply = null
globalThis.fetch = async (url, init = {}) => { calls.push({ url, init }); return reply() }
function answer(status, body) {
  reply = () => new Response(typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' } })
}

const { transcribe, startRecording, stopRecording, NOT_YOUR_VOICE } = await import('./audioRecorder.js')
const { VOICE_ID_MIC } = await import('./voiceId.js')

const clip = () => new Blob([new Uint8Array(1200)], { type: 'audio/webm;codecs=opus' })

function signIn() {
  store.clear()
  store.set('user_token', 'tok-1')
  store.set('nandi_voice_lang', 'en')
}

test('transcribe: asks for the voice check, with this microphone\'s Voice ID name', async () => {
  signIn()
  calls = []
  answer(200, { text: '  turn on the fan ', language: 'en' })
  const text = await transcribe(clip(), { micLabel: 'Logitech C270 HD WEBCAM (046d:0825)' })
  assert.equal(text, 'turn on the fan')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${BASE}/v1/stt`)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-1')
  const form = calls[0].init.body
  assert.equal(form.get('check_voice'), '1')
  assert.equal(form.get('mic'), 'web-logitech-c270-hd-webcam')      // the same name the enrollment used
  assert.equal(form.get('language'), 'en')
  assert.equal(form.get('file').name, 'recording.webm')
})

test('transcribe: a microphone with no name sends no `mic` (the check still runs)', async () => {
  signIn()
  calls = []
  answer(200, { text: 'hello' })
  await transcribe(clip())
  const form = calls[0].init.body
  assert.equal(form.get('check_voice'), '1')
  assert.equal(form.has('mic'), false)
})

test('transcribe: someone else\'s voice (403) shows the server\'s own sentence', async () => {
  signIn()
  const sentence = "Not authorized: that didn't sound like your voice."
  answer(403, { detail: { message: sentence, voice: { verdict: 'other', score: 0.12, threshold: 0.45 } } })
  await assert.rejects(transcribe(clip(), { micLabel: 'Built-in mic' }),
    (e) => e.status === 403 && e.userMessage === sentence && e.message === sentence)
})

test('transcribe: a 403 shows whatever reason the server gave, and "Not authorized…" when it gave none', async () => {
  signIn()
  answer(403, 'forbidden')
  await assert.rejects(transcribe(clip()), (e) => e.status === 403 && e.userMessage === 'forbidden')
  answer(403, '')
  await assert.rejects(transcribe(clip()), (e) => e.status === 403 && e.userMessage === NOT_YOUR_VOICE)
  assert.match(NOT_YOUR_VOICE, /^Not authorized/)
})

test('transcribe: other failures keep their own sentences', async () => {
  signIn()
  answer(503, { detail: 'speech engine down' })
  await assert.rejects(transcribe(clip()), (e) => e.status === 503 && /unavailable right now/.test(e.userMessage))
  answer(401, { detail: 'missing or invalid token' })
  await assert.rejects(transcribe(clip()), (e) => e.status === 401 && /session has expired/.test(e.userMessage))
  answer(500, { detail: { message: 'boom' } })
  await assert.rejects(transcribe(clip()), (e) => e.status === 500 && e.detail === 'boom'
    && e.userMessage === 'Speech-to-text failed (HTTP 500).')
  reply = () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(transcribe(clip()), (e) => e.status === 0 && /reach the speech server/.test(e.userMessage))
})

test('transcribe: not signed in, nothing is sent', async () => {
  store.clear()
  calls = []
  await assert.rejects(transcribe(clip()), (e) => /Sign in/.test(e.userMessage))
  assert.equal(calls.length, 0)
})

// ── the recorder: the microphone's name is read while it is open, and goes with the clip ──

function fakeBrowser(label) {
  const asked = []
  const track = { label, stopped: false, stop() { this.stopped = true } }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, writable: true,
    value: { mediaDevices: { getUserMedia: async (c) => { asked.push(c); return stream } } },
  })
  globalThis.window = globalThis
  globalThis.requestAnimationFrame = () => 1
  globalThis.cancelAnimationFrame = () => {}
  globalThis.AudioContext = class {
    createMediaStreamSource() { return { connect() {} } }
    createAnalyser() { return { fftSize: 0, getByteTimeDomainData() {} } }
    close() { return Promise.resolve() }
  }
  globalThis.MediaRecorder = class {
    static isTypeSupported(t) { return t === 'audio/webm;codecs=opus' }
    constructor(s, opts) { this.mimeType = opts?.mimeType || ''; this.state = 'inactive' }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: clip() })
      this.onstop?.()
    }
  }
  return { asked, track }
}

test('startRecording: Voice ID\'s mic settings, and the mic\'s name goes with the clip', async () => {
  signIn()
  calls = []
  answer(200, { text: 'what time is it' })
  const { asked, track } = fakeBrowser('Built-in Audio Analog Stereo')
  const done = startRecording(() => {})
  await new Promise(r => setTimeout(r, 0))          // the mic opens
  stopRecording()
  assert.equal(await done, 'what time is it')
  assert.deepEqual(asked[0], VOICE_ID_MIC)          // the voiceprint was made with these
  assert.equal(track.stopped, true)
  const form = calls[0].init.body
  assert.equal(form.get('mic'), 'web-built-in-audio-analog-st')
  assert.equal(form.get('check_voice'), '1')
})

test('startRecording: refused as not the owner, the recording rejects with that sentence', async () => {
  signIn()
  calls = []
  answer(403, { detail: { message: NOT_YOUR_VOICE, voice: { verdict: 'other' } } })
  fakeBrowser('')
  const done = startRecording(() => {})
  await new Promise(r => setTimeout(r, 0))
  stopRecording()
  await assert.rejects(done, (e) => e.status === 403 && e.userMessage === NOT_YOUR_VOICE)
  assert.equal(calls[0].init.body.has('mic'), false)
})
