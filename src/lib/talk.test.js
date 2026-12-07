// Tests for talk.js: one talk on this device, from talk_say to the last state
// it reports. Run with `npm test` (node --test, no browser, no dependencies).

import test from 'node:test'
import assert from 'node:assert/strict'
import { createTalkClient, talkOutcomeText } from './talk.js'

/** A client wired to fakes: a speaker and a mic we drive by hand, fake timers, a clock. */
function rig({ busy = false, blocked = '', listenOk = true } = {}) {
  const sent = []
  const env = { busy, blocked, clock: 1000, timers: new Map(), nextTimer: 1 }
  const speaker = { calls: [], stopped: 0 }
  const mic = { calls: [], stopped: 0 }
  const timers = {
    setTimeout: (fn, ms) => { const id = env.nextTimer++; env.timers.set(id, { fn, at: env.clock + ms }); return id },
    clearTimeout: (id) => { env.timers.delete(id) },
  }
  const client = createTalkClient({
    speak: (text, cb) => {
      speaker.calls.push({ text, ...cb })
      return { stop: () => { speaker.stopped++; cb.onEnd('stopped') } }
    },
    listen: (seconds, cb) => {
      mic.calls.push({ seconds, ...cb })
      return listenOk ? { stop: () => { mic.stopped++ } } : null
    },
    isBusy: () => env.busy,
    blockedReason: () => env.blocked,
    send: (frame) => { sent.push(frame); return true },
    timers,
    now: () => env.clock,
  })
  /** Moves the clock on, running every timer that falls due (in order). */
  const advance = (ms) => {
    const until = env.clock + ms
    for (;;) {
      const due = [...env.timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      env.timers.delete(due[0])
      env.clock = due[1].at
      due[1].fn()
    }
    env.clock = until
  }
  const states = () => sent.filter(f => f.type === 'talk_state').map(f => (f.reason ? `${f.state}:${f.reason}` : f.state))
  return { client, sent, env, speaker, mic, advance, states }
}

const SAY = { action: 'talk_say', talk_id: 't1', attempt: 2, text: 'The gate camera saw someone.', title: 'Gate', listen_s: 8, expect: 'ack' }

test('the whole happy path: speaking, spoken, listening, heard', () => {
  const r = rig()
  assert.equal(r.client.say(SAY), true)
  assert.equal(r.speaker.calls.length, 1)
  assert.equal(r.speaker.calls[0].text, SAY.text)
  assert.deepEqual(r.states(), [])                    // nothing until sound really starts
  r.speaker.calls[0].onStart()
  r.speaker.calls[0].onEnd('ended')
  assert.equal(r.mic.calls.length, 1)
  assert.equal(r.mic.calls[0].seconds, 8)
  r.mic.calls[0].onListening()
  r.mic.calls[0].onHeard()
  assert.deepEqual(r.states(), ['speaking', 'spoken', 'listening', 'heard'])
  assert.equal(r.mic.stopped, 0)                      // the conversation goes on: the window stays open
  assert.equal(r.client.current(), null)
  // Every frame echoes the talk and its attempt.
  for (const f of r.sent) assert.deepEqual([f.talk_id, f.attempt], ['t1', 2])
})

test('nothing said in the window: ended', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onStart()
  r.speaker.calls[0].onEnd('ended')
  r.mic.calls[0].onListening()
  r.mic.calls[0].onEnded()
  assert.deepEqual(r.states(), ['speaking', 'spoken', 'listening', 'ended'])
})

test('a window that never reports its end is closed after listen_s + 3 s', () => {
  const r = rig()
  r.client.say({ ...SAY, listen_s: 5 })
  r.speaker.calls[0].onStart()
  r.speaker.calls[0].onEnd('ended')
  r.mic.calls[0].onListening()
  r.advance(7900)
  assert.deepEqual(r.states(), ['speaking', 'spoken', 'listening'])
  r.advance(200)
  assert.deepEqual(r.states(), ['speaking', 'spoken', 'listening', 'ended'])
  assert.equal(r.mic.stopped, 1)
})

test('listen_s is kept within 2..30 s, 8 when missing', () => {
  for (const [given, used] of [[undefined, 8], [0, 8], [1, 2], [12, 12], [99, 30], ['x', 8]]) {
    const r = rig()
    r.client.say({ ...SAY, listen_s: given })
    r.speaker.calls[0].onEnd('ended')
    assert.equal(r.mic.calls[0].seconds, used, `listen_s ${given}`)
  }
})

test('cannot at all: failed with the reason, at once, nothing played', () => {
  for (const reason of ['speak_off', 'dnd', 'in_call', 'no_mic']) {
    const r = rig({ blocked: reason })
    r.client.say(SAY)
    assert.deepEqual(r.states(), [`failed:${reason}`])
    assert.equal(r.speaker.calls.length, 0)
    assert.equal(r.client.current(), null)
  }
})

test('busy: waiting, then it starts once free', () => {
  const r = rig({ busy: true })
  r.client.say(SAY)
  assert.deepEqual(r.states(), ['waiting'])
  assert.equal(r.speaker.calls.length, 0)
  r.advance(2000)
  assert.equal(r.speaker.calls.length, 0)
  r.env.busy = false
  r.advance(500)
  assert.equal(r.speaker.calls.length, 1)
  r.speaker.calls[0].onStart()
  assert.deepEqual(r.states(), ['waiting', 'speaking'])
})

test('poke() starts a waiting talk without waiting for the next look', () => {
  const r = rig({ busy: true })
  r.client.say(SAY)
  r.env.busy = false
  r.client.poke()
  assert.equal(r.speaker.calls.length, 1)
})

test('switched off while it waited: failed with that reason', () => {
  const r = rig({ busy: true })
  r.client.say(SAY)
  r.env.blocked = 'speak_off'
  r.advance(500)
  assert.deepEqual(r.states(), ['waiting', 'failed:speak_off'])
  assert.equal(r.speaker.calls.length, 0)
})

test('busy for over a minute: dropped quietly (the brain has moved on)', () => {
  const r = rig({ busy: true })
  r.client.say(SAY)
  r.advance(61000)
  assert.deepEqual(r.states(), ['waiting'])
  assert.equal(r.client.current(), null)
  r.env.busy = false
  r.advance(5000)
  assert.equal(r.speaker.calls.length, 0)
})

test('the speech server fails, or the browser wants a tap', () => {
  const r1 = rig()
  r1.client.say(SAY)
  r1.speaker.calls[0].onEnd('failed')
  assert.deepEqual(r1.states(), ['failed:tts_failed'])
  const r2 = rig()
  r2.client.say(SAY)
  r2.speaker.calls[0].onEnd('blocked')
  assert.deepEqual(r2.states(), ['failed:blocked'])
  const r3 = rig()
  r3.client.say({ ...SAY, text: '   ' })
  assert.deepEqual(r3.states(), ['failed:tts_failed'])
  assert.equal(r3.speaker.calls.length, 0)
})

test('a player that never said it started still reports speaking before spoken', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onEnd('ended')
  assert.deepEqual(r.states(), ['speaking', 'spoken'])
})

test('no voice session to listen with: failed no_session', () => {
  const r = rig({ listenOk: false })
  r.client.say(SAY)
  r.speaker.calls[0].onStart()
  r.speaker.calls[0].onEnd('ended')
  assert.deepEqual(r.states(), ['speaking', 'spoken', 'failed:no_session'])
})

test('talk_cancel while speaking: stopped, and nothing more is said', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onStart()
  assert.equal(r.client.cancel({ action: 'talk_cancel', talk_id: 't1', attempt: 2 }), true)
  assert.equal(r.speaker.stopped, 1)
  assert.deepEqual(r.states(), ['speaking'])
  assert.equal(r.sent.some(f => f.type === 'talk_ack'), false)   // our own stop is not his "Got it"
  assert.equal(r.client.current(), null)
})

test('talk_cancel while listening closes the window', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onEnd('ended')
  r.mic.calls[0].onListening()
  r.client.cancel({ talk_id: 't1' })
  assert.equal(r.mic.stopped, 1)
  r.mic.calls[0].onEnded()                             // late: ignored
  assert.deepEqual(r.states(), ['speaking', 'spoken', 'listening'])
})

test('talk_cancel drops a waiting talk', () => {
  const r = rig({ busy: true })
  r.client.say(SAY)
  r.client.cancel({ talk_id: 't1' })
  r.env.busy = false
  r.advance(5000)
  assert.equal(r.speaker.calls.length, 0)
  assert.deepEqual(r.states(), ['waiting'])
})

test('a cancel for another talk, or an older attempt, changes nothing', () => {
  const r = rig()
  r.client.say(SAY)
  assert.equal(r.client.cancel({ talk_id: 'other' }), false)
  assert.equal(r.client.cancel({ talk_id: 't1', attempt: 1 }), false)
  assert.equal(r.speaker.stopped, 0)
  assert.deepEqual(r.client.current(), { id: 't1', attempt: 2, phase: 'speaking' })
})

test('talk_closed drops it; after heard it changes nothing', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onStart()
  assert.equal(r.client.closed({ talk_id: 't1', outcome: 'acked', by: 'Phone' }), true)
  assert.equal(r.speaker.stopped, 1)
  const r2 = rig()
  r2.client.say(SAY)
  r2.speaker.calls[0].onEnd('ended')
  r2.mic.calls[0].onHeard()
  assert.equal(r2.client.closed({ talk_id: 't1', outcome: 'acked', by: 'PC' }), false)
  assert.equal(r2.mic.stopped, 0)
})

test('a newer talk_say replaces the one in hand, quietly', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onStart()
  r.client.say({ ...SAY, talk_id: 't2', attempt: 1, text: 'Second line' })
  assert.equal(r.speaker.stopped, 1)
  assert.equal(r.speaker.calls.length, 2)
  assert.equal(r.speaker.calls[1].text, 'Second line')
  r.speaker.calls[1].onStart()
  assert.deepEqual(r.sent.map(f => `${f.talk_id}:${f.state}`), ['t1:speaking', 't2:speaking'])
})

test('cut off here by the owner: a talk_ack, no failure', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onStart()
  r.speaker.calls[0].onEnd('stopped')
  assert.deepEqual(r.sent.at(-1), { type: 'talk_ack', talk_id: 't1' })
  assert.deepEqual(r.states(), ['speaking'])
  assert.equal(r.mic.calls.length, 0)
})

test('"Got it" pressed here stops it at once, without another frame', () => {
  const r = rig()
  r.client.say(SAY)
  r.speaker.calls[0].onStart()
  assert.equal(r.client.ackedHere('t1'), true)
  assert.equal(r.speaker.stopped, 1)
  assert.deepEqual(r.states(), ['speaking'])
  assert.equal(r.sent.filter(f => f.type === 'talk_ack').length, 0)   // the card sends its own
})

test('a talk_say without an id is ignored; a missing attempt goes back as null', () => {
  const r = rig()
  assert.equal(r.client.say({ text: 'hi' }), false)
  r.client.say({ talk_id: 't9', text: 'hi' })
  r.speaker.calls[0].onStart()
  assert.equal(r.sent[0].attempt, null)
})

test('a failing send or speaker never throws into the caller', () => {
  const client = createTalkClient({
    speak: () => { throw new Error('no audio') },
    listen: () => null,
    send: () => { throw new Error('socket gone') },
  })
  assert.doesNotThrow(() => client.say(SAY))
  assert.equal(client.current(), null)
})

test('the card line once a talk is over', () => {
  assert.equal(talkOutcomeText({ outcome: 'acked', by: 'Phone' }), 'Answered on Phone')
  assert.equal(talkOutcomeText({ outcome: 'acked', by: '' }), 'Answered')
  assert.equal(talkOutcomeText({ outcome: 'fallback', via: 'whatsapp' }), 'Sent to WhatsApp')
  assert.equal(talkOutcomeText({ outcome: 'fallback', via: 'digest' }), 'Saved for later')
  assert.equal(talkOutcomeText({ outcome: 'fallback', via: '' }), '')
  assert.equal(talkOutcomeText({ outcome: 'dropped' }), '')
  assert.equal(talkOutcomeText(), '')
})

test('the Devices tab: saved order first, then the places the brain knows', async () => {
  const { orderedPlaces, movePlace } = await import('./talk.js')
  const settings = {
    order: ['phone', 'pc'],
    places: [
      { place: 'pc', label: 'PC', eligible: true },
      { place: 'tab', label: 'Tab', eligible: false },
    ],
  }
  const list = orderedPlaces(settings)
  assert.deepEqual(list.map(p => p.place), ['phone', 'pc', 'tab'])
  assert.equal(list[0].status, 'offline')             // saved, but not seen lately
  assert.equal(list[0].label, 'phone')
  assert.deepEqual(orderedPlaces(null), [])
  assert.deepEqual(movePlace(['a', 'b', 'c'], 2, -1), ['a', 'c', 'b'])
  assert.deepEqual(movePlace(['a', 'b', 'c'], 0, 1), ['b', 'a', 'c'])
  assert.deepEqual(movePlace(['a', 'b', 'c'], 0, -1), ['a', 'b', 'c'])
  assert.deepEqual(movePlace(['a', 'b', 'c'], 2, 1), ['a', 'b', 'c'])
})
