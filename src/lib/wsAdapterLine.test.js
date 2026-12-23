// Tests for wsAdapter.js's sendLine: his spoken answer to a card (lib/munshi.js). Run with `npm test`.
// endpoints.js reads Vite's import.meta.env, which plain Node does not have: a small stand-in here.
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const STUB = `export const API_BASE = 'http://x'; export const CHAT_WS = 'ws://x/ws/chat'; export const HEALTH_URL = 'http://x/health'`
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
mock.method(console, 'log', () => {})

const store = { user_token: 't' }
globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v }, removeItem: k => { delete store[k] } }
globalThis.document = { cookie: 'nandi_device_id=test' }
class Socket {
  static OPEN = 1
  static CONNECTING = 0
  constructor(url) { this.url = url; this.readyState = 0; this.out = []; Socket.last = this }
  send(text) { this.out.push(JSON.parse(text)) }
  close() { this.readyState = 3 }
}
globalThis.WebSocket = Socket
const { disconnect, ensureConnection, onMessage, resetConnection, sendLine } = await import('./wsAdapter.js')

test('not connected: it does not go, and nothing waits to go later', async () => {
  onMessage(() => {})
  assert.equal(sendLine('haan, bhej do', { card: 'c1' }), '')
  await ensureConnection()
  const ws = Socket.last
  assert.equal(sendLine('haan, bhej do', { card: 'c1' }), '', 'still connecting')
  ws.readyState = 1
  ws.onopen()
  assert.equal(sendLine('haan, bhej do', { card: 'c1' }), '', 'not signed in yet')
  assert.deepEqual(ws.out.map(f => f.type), ['auth'])
})

test('signed in: the words, how they came, and the card they answer', () => {
  const ws = Socket.last
  ws.onmessage({ data: JSON.stringify({ status: 'authenticated' }) })
  const id = sendLine('haan, bhej do', { mode: 'voice', card: 'c1', lang: 'hi', speaker: { verdict: 'owner', score: 0.7, via: 'stt' } })
  const frame = ws.out[ws.out.length - 1]
  assert.ok(id)
  assert.equal(frame.request_id, id)
  assert.equal(frame.query, 'haan, bhej do')
  assert.equal(frame.mode, 'voice')
  assert.equal(frame.card, 'c1')
  assert.equal(frame.lang, 'hi')
  assert.deepEqual(frame.speaker, { verdict: 'owner', score: 0.7, via: 'stt' })
  assert.deepEqual(frame.attachments, [])
  assert.ok(frame.client_id)
  disconnect()
  resetConnection()
})
