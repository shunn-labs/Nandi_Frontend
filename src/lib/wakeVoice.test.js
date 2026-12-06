// Tests for wakeVoice.js's talk-mode parts: the listening window after a talk
// (listenFor), the wake word kept deaf while her line plays (holdWake), and the
// wake claim. The WebRTC session, the wake-word model and the beeps need a
// browser, so they are swapped for small stand-ins here. Run with `npm test`.

import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const STUBS = {
  'stub:voiceSession': `export class VoiceSession {
    constructor(handlers) { this.h = handlers; this.connected = false; this.serverMic = true; this.botSpeaking = false; this.mic = [] }
    async connect() { this.connected = true }
    setServerMic(on) { this.serverMic = on; this.mic.push(on) }
    duck() {}
    dispose() { this.connected = false }
    localMicTrack() { return null }
    sendText() { return true }
    setMuted() {}
    resumeAudio() {}
  }`,
  'stub:wakeListener': `export class WakeListener {
    constructor(handlers) { this.handlers = handlers; this.paused = false; globalThis.__listener = this }
    init() { return Promise.resolve(this) }
    attach() { return Promise.resolve() }
    detach() {}
    pause() { this.paused = true }
    resume() { this.paused = false }
    dispose() {}
    snrDb() { return 21.5 }
  }`,
  'stub:beeps': 'export const beeps = []; export function playBeep(name) { beeps.push(name) }',
}
register(`data:text/javascript,${encodeURIComponent(`
  const map = { './voiceSession.js': 'stub:voiceSession', './wakeword/wakeListener.js': 'stub:wakeListener', './beeps.js': 'stub:beeps' }
  const STUBS = ${JSON.stringify(STUBS)}
  export async function resolve(specifier, context, next) {
    if (map[specifier] && context.parentURL && context.parentURL.endsWith('/wakeVoice.js')) return { url: map[specifier], shortCircuit: true }
    if (STUBS[specifier]) return { url: specifier, shortCircuit: true }
    return next(specifier, context)
  }
  export async function load(url, context, next) {
    if (STUBS[url]) return { format: 'module', source: STUBS[url], shortCircuit: true }
    return next(url, context)
  }
`)}`)

const { WakeVoice, PHASE } = await import('./wakeVoice.js')
const { beeps } = await import('stub:beeps')

/** A voice engine connected and asleep (or, wake off, with its mic open). */
async function asleep(options = {}) {
  const phases = []
  const wv = new WakeVoice({ onPhase: (p) => phases.push(p) }, { beeps: true, ...options })
  await wv.connect()
  wv.session.h.onState('listening')          // the session is up: asleep with the wake word on
  return { wv, phases, session: wv.session, listener: globalThis.__listener }
}

test('listenFor: the mic opens without the wake word, and his voice is "heard"', async () => {
  const { wv, session } = await asleep()
  assert.equal(wv.phase, PHASE.SLEEPING)
  const calls = []
  const ok = wv.listenFor(5, { onListening: () => calls.push('listening'), onHeard: () => calls.push('heard'), onEnded: () => calls.push('ended') })
  assert.equal(ok, true)
  assert.equal(wv.phase, PHASE.LISTEN)
  assert.equal(session.serverMic, true)
  session.h.onUserSpeaking(true)
  assert.equal(wv.phase, PHASE.HEARING)
  assert.deepEqual(calls, ['listening', 'heard'])
  wv.dispose()
})

test('listenFor: nothing said before listen_s ends → ended, back to sleep', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { wv, session } = await asleep()
  const calls = []
  wv.listenFor(5, { onListening: () => calls.push('listening'), onHeard: () => calls.push('heard'), onEnded: () => calls.push('ended') })
  t.mock.timers.tick(4900)
  assert.equal(wv.phase, PHASE.LISTEN)
  t.mock.timers.tick(200)
  assert.equal(wv.phase, PHASE.SLEEPING)
  assert.equal(session.serverMic, false)
  assert.deepEqual(calls, ['listening', 'ended'])
  wv.dispose()
})

test('listenFor refuses when it cannot listen: not asleep, muted, or no session', async () => {
  const a = await asleep()
  a.wv._enter(PHASE.REPLYING)
  assert.equal(a.wv.listenFor(5, {}), false)
  a.wv.dispose()
  const b = await asleep()
  b.wv.setMuted(true)
  assert.equal(b.wv.listenFor(5, {}), false)
  b.wv.dispose()
  const c = await asleep()
  c.session.connected = false
  assert.equal(c.wv.listenFor(5, {}), false)
  c.wv.dispose()
})

test('cancelListen closes the window quietly: no callback, no beep', async () => {
  const { wv } = await asleep()
  const calls = []
  wv.listenFor(5, { onHeard: () => calls.push('heard'), onEnded: () => calls.push('ended') })
  const beepsBefore = beeps.length
  wv.cancelListen()
  assert.equal(wv.phase, PHASE.SLEEPING)
  assert.deepEqual(calls, [])
  assert.equal(beeps.length, beepsBefore)
  wv.dispose()
})

test('open mic (wake word off): listening at once, heard on speech, ended on time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { wv, session } = await asleep({ wake: false })
  const calls = []
  assert.equal(wv.listenFor(3, { onListening: () => calls.push('listening'), onHeard: () => calls.push('heard'), onEnded: () => calls.push('ended') }), true)
  session.h.onUserSpeaking(true)
  assert.deepEqual(calls, ['listening', 'heard'])
  wv.listenFor(3, { onListening: () => calls.push('listening2'), onEnded: () => calls.push('ended2') })
  t.mock.timers.tick(3100)
  assert.deepEqual(calls, ['listening', 'heard', 'listening2', 'ended2'])
  wv.dispose()
})

test('holdWake keeps the wake word deaf while her line plays, even through sleep', async () => {
  const { wv, listener } = await asleep()
  assert.equal(listener.paused, false)
  wv.holdWake(true)
  assert.equal(listener.paused, true)
  wv._enter(PHASE.SLEEPING, { beep: false })
  assert.equal(listener.paused, true)          // asleep again, but still held
  wv.holdWake(false)
  assert.equal(listener.paused, false)
  wv.dispose()
})

test('a real wake word asks the brain first: go → wakes, no → stays asleep', async () => {
  const asked = []
  let answer
  const { wv, listener } = await asleep({
    claim: (c) => { asked.push(c); return new Promise((resolve) => { answer = resolve }) },
  })
  listener.handlers.onWake(0.97)
  assert.deepEqual(asked, [{ score: 0.97, snrDb: 21.5 }])
  assert.equal(wv.phase, PHASE.SLEEPING)        // held until the answer
  listener.handlers.onWake(0.98)                // a second detection meanwhile: ignored
  assert.equal(asked.length, 1)
  answer(false)
  await new Promise((r) => setImmediate(r))
  assert.equal(wv.phase, PHASE.SLEEPING)        // another device answers: no beep, no listening
  listener.handlers.onWake(0.99)
  answer(true)
  await new Promise((r) => setImmediate(r))
  assert.equal(wv.phase, PHASE.LISTEN)
  wv.dispose()
})

test('no referee (claim answers null): wakes at once; a tap never asks', async () => {
  const asked = []
  const { wv, listener } = await asleep({ claim: (c) => { asked.push(c); return null } })
  listener.handlers.onWake(0.96)
  assert.equal(wv.phase, PHASE.LISTEN)
  assert.equal(asked.length, 1)
  wv._enter(PHASE.SLEEPING, { beep: false })
  wv.wake()                                     // the Wake button / a tap on the globe
  assert.equal(wv.phase, PHASE.LISTEN)
  assert.equal(asked.length, 1)
  wv.dispose()
})

test('a claim that fails goes ahead (fail-open)', async () => {
  const { wv, listener } = await asleep({ claim: () => Promise.reject(new Error('socket gone')) })
  listener.handlers.onWake(0.96)
  await new Promise((r) => setImmediate(r))
  assert.equal(wv.phase, PHASE.LISTEN)
  wv.dispose()
})

mock.reset()
