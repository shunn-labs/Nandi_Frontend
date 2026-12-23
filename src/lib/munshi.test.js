// Tests for munshi.js: one card asked aloud on this page and answered by voice, with Live off.
// Run with `npm test` (node --test, no browser, no dependencies).

import test from 'node:test'
import assert from 'node:assert/strict'
import { LISTEN_S, THINK_MS, createMunshi } from './munshi.js'

/** The client wired to fakes: a speaker and ears we drive by hand, a chat socket, fake timers, a clock. */
function rig({ busy = false, blocked = '', online = true } = {}) {
  const env = { busy, blocked, online, clock: 1000, timers: new Map(), nextTimer: 1, nextId: 1 }
  const speaker = { lines: [], stopped: 0 }
  const mic = { opened: 0, closed: 0, windows: [], stopped: 0 }
  const sent = []
  const states = []
  const timers = {
    setTimeout: (fn, ms) => { const id = env.nextTimer++; env.timers.set(id, { fn, at: env.clock + ms }); return id },
    clearTimeout: (id) => { env.timers.delete(id) },
  }
  const munshi = createMunshi({
    speak: (text, cb) => {
      speaker.lines.push({ text, ...cb })
      return { stop: () => { speaker.stopped++; cb.onEnd('stopped') } }
    },
    ears: {
      open: () => { mic.opened++ },
      listen: (seconds, cb) => { mic.windows.push({ seconds, ...cb }); return { stop: () => { mic.stopped++ } } },
      close: () => { mic.closed++ },
    },
    send: (words, { card, heard }) => {
      if (!env.online) return ''
      const id = `r${env.nextId++}`
      sent.push({ id, words, card, heard })
      return id
    },
    isBusy: () => env.busy,
    blocked: () => env.blocked,
    onState: (s) => states.push(s),
    timers,
    now: () => env.clock,
  })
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
  const r = { munshi, env, speaker, mic, sent, states, advance }
  r.line = () => speaker.lines.at(-1)
  r.win = () => mic.windows.at(-1)
  r.phase = () => states.at(-1)?.phase
  /** Asked, said to the end, listening. */
  r.asked = (more = {}) => { munshi.ask({ ...ASK, ...more }); r.line().onEnd('ended', { quietMs: 250 }); return r }
  return r
}

const ASK = { action: 'prompt_ask', id: 'c1', n: 1, say: 'Rahul ko bata doon ki aap late honge?', lang: 'hi', listen_s: 20 }

test('asked, answered, done: the mic is open before she is done, and closes with the answer', () => {
  const r = rig()
  assert.equal(r.munshi.ask(ASK), true)
  assert.equal(r.line().text, ASK.say)
  assert.equal(r.mic.opened, 1, 'the mic opens while the question is being said')
  assert.equal(r.mic.windows.length, 0, '…but nothing counts yet')
  assert.equal(r.phase(), 'speaking')

  r.line().onEnd('ended', { quietMs: 250 })
  assert.equal(r.win().seconds, 20)
  assert.equal(r.win().quietMs, 250, 'the ears know when her last word was over')
  assert.equal(r.phase(), 'listening')
  r.win().onHearing(true)
  assert.equal(r.states.at(-1).hearing, true)
  r.win().onHearing(false)

  r.win().onWords('haan bhej do', { voice: { verdict: 'owner', score: 0.7 } })
  assert.deepEqual(r.sent, [{ id: 'r1', words: 'haan bhej do', card: 'c1', heard: { voice: { verdict: 'owner', score: 0.7 } } }])
  assert.equal(r.phase(), 'thinking')
  assert.equal(r.munshi.owns('r1'), true)

  assert.deepEqual(r.munshi.reply('r1', { say: 'Theek hai, bhej raha hoon.' }), { text: 'haan bhej do', used: true })
  assert.equal(r.line().text, 'Theek hai, bhej raha hoon.')
  assert.equal(r.mic.stopped, 1)
  assert.equal(r.phase(), '', 'the card shows how it closed, not what Munshi does')
  r.munshi.closed('c1')
  assert.equal(r.speaker.stopped, 0, 'her closing words are not cut by the card closing')
  r.line().onEnd('ended')
  assert.equal(r.munshi.current(), null)
  assert.equal(r.env.timers.size, 0)
})

test('the card closes before her closing words come: they are still said', () => {
  const r = rig().asked()
  r.win().onWords('yes', {})
  r.munshi.closed('c1')
  assert.equal(r.mic.stopped, 1, 'the mic closes with the card')
  assert.equal(r.munshi.owns('r1'), true)
  r.munshi.reply('r1', { say: 'Okay, sending it.' })
  assert.equal(r.line().text, 'Okay, sending it.')
  r.line().onEnd('ended')
  assert.equal(r.munshi.current(), null)
})

test('…and when they never come, nothing hangs', () => {
  const r = rig().asked()
  r.win().onWords('yes', {})
  r.munshi.closed('c1')
  r.advance(5000)
  assert.equal(r.munshi.current(), null)
  assert.equal(r.munshi.reply('r1', { say: 'Okay.' }), null, 'too late: an ordinary reply')
})

test('asked again: the new question is said and it listens again, for as long as the brain says', () => {
  const r = rig().asked()
  r.win().onWords('the thing', {})
  assert.deepEqual(r.munshi.reply('r1', { say: 'Which one: Rahul Sharma or Rahul Verma?', listenS: 45 }), { text: 'the thing', used: true })
  assert.equal(r.phase(), 'speaking')
  assert.equal(r.mic.opened, 2)
  r.line().onEnd('ended', { quietMs: 0 })
  assert.equal(r.win().seconds, 45)
  assert.equal(r.phase(), 'listening')
})

test('asked again about a card that was tapped meanwhile: she says nothing', () => {
  const r = rig().asked()
  r.win().onWords('hmm', {})
  r.munshi.closed('c1')
  r.munshi.reply('r1', { say: 'Shall I?', listenS: 20 })
  assert.equal(r.speaker.lines.length, 1)
  assert.equal(r.munshi.current(), null)
})

test('room talk: nothing is said, and it goes on listening', () => {
  const r = rig().asked()
  r.win().onWords('pass me the salt', {})
  assert.deepEqual(r.munshi.reply('r1', { quiet: true }), { text: 'pass me the salt', used: false })
  assert.equal(r.phase(), 'listening')
  assert.equal(r.mic.windows.length, 1, 'the same window')
  r.win().onWords('haan', {})
  assert.equal(r.sent.at(-1).words, 'haan')
})

test('room talk, and the time was up meanwhile: over', () => {
  const r = rig().asked()
  r.win().onWords('pass me the salt', {})
  r.win().onEnded('time')
  assert.equal(r.phase(), 'thinking', 'the line in hand still counts')
  r.munshi.reply('r1', { quiet: true })
  assert.equal(r.munshi.current(), null)
})

test('more words while the first are being read: sent after them, or dropped with the answer', () => {
  const r = rig().asked()
  r.win().onWords('hmm', { voice: null })
  r.win().onWords('theek hai', { voice: null })
  r.win().onWords('bhej do', { voice: { verdict: 'owner' } })
  assert.equal(r.sent.length, 1)
  r.munshi.reply('r1', { quiet: true })
  assert.deepEqual([r.sent[1].words, r.sent[1].heard], ['theek hai bhej do', { voice: { verdict: 'owner' } }])
  r.win().onWords('jaldi', {})
  r.munshi.reply('r2', { say: 'Ho gaya.' })
  assert.equal(r.sent.length, 2, 'answered: what came after is not sent')
})

test('his words were a new command: they are handed over, and Munshi is out of it', () => {
  const r = rig().asked()
  r.win().onWords('play some music instead', {})
  assert.equal(r.munshi.taken('other'), null)
  assert.equal(r.munshi.taken('r1'), 'play some music instead')
  assert.equal(r.munshi.current(), null)
  assert.equal(r.mic.stopped, 1)
  assert.equal(r.munshi.reply('r1', { say: 'Playing.' }), null)
})

test('nobody answers: the mic closes and the card just waits', () => {
  const r = rig().asked()
  r.win().onEnded('time')
  assert.deepEqual(r.states.at(-1), { id: 'c1', phase: '', hearing: false, note: '', say: '' })
  assert.equal(r.munshi.current(), null)
  assert.ok(r.mic.closed >= 1)
})

test('somebody else speaks: the card says so, and it goes on listening', () => {
  const r = rig().asked()
  r.win().onOther()
  assert.deepEqual(r.states.at(-1), { id: 'c1', phase: 'listening', hearing: false, note: 'other', say: ASK.say })
  assert.equal(r.sent.length, 0)
  r.win().onWords('yes', {})
  assert.equal(r.states.at(-1).note, '', 'his own voice clears it')
})

test('a tap, typing or Esc: she stops at once and does not listen', () => {
  const r = rig()
  r.munshi.ask(ASK)
  r.munshi.stop()
  assert.equal(r.speaker.stopped, 1)
  assert.equal(r.mic.windows.length, 0)
  assert.equal(r.munshi.current(), null)

  const q = rig().asked()
  q.munshi.stop()
  assert.equal(q.mic.stopped, 1)
  q.win().onWords('yes', {})
  assert.equal(q.sent.length, 0, 'a late transcript changes nothing')
})

test('Space or the core cuts her off: he wants to answer, so it listens at once', () => {
  const r = rig()
  r.munshi.ask(ASK)
  r.line().onEnd('stopped')
  assert.equal(r.phase(), 'listening')
  assert.equal(r.win().quietMs, 0)
})

test('the card is tapped elsewhere while she asks: she stops', () => {
  const r = rig()
  r.munshi.ask(ASK)
  r.munshi.closed('c0')
  assert.equal(r.speaker.stopped, 0)
  r.munshi.closed('c1')
  assert.equal(r.speaker.stopped, 1)
  assert.equal(r.mic.windows.length, 0)
})

test('somebody is talking: she waits her turn, and starts when it is free', () => {
  const r = rig({ busy: true })
  r.munshi.ask(ASK)
  assert.equal(r.phase(), 'waiting')
  r.advance(3000)
  assert.equal(r.speaker.lines.length, 0)
  r.env.busy = false
  r.munshi.poke()
  assert.equal(r.speaker.lines.length, 1)

  const q = rig({ busy: true })
  q.munshi.ask(ASK)
  q.advance(1000)
  q.env.busy = false
  q.advance(300)
  assert.equal(q.speaker.lines.length, 1, 'found free without being told')
})

test('no free moment while the brain keeps the floor: dropped, another device may have it', () => {
  const r = rig({ busy: true })
  r.munshi.ask(ASK)
  r.advance(27900)
  assert.equal(r.munshi.current()?.phase, 'waiting')
  r.advance(600)
  assert.equal(r.munshi.current(), null)
  r.env.busy = false
  r.munshi.poke()
  assert.equal(r.speaker.lines.length, 0)
})

test('another line of hers cuts the question off: it listens after that line', () => {
  const r = rig()
  r.munshi.ask(ASK)
  r.env.busy = true
  r.line().onEnd('stopped')
  assert.equal(r.mic.windows.length, 0)
  r.env.busy = false
  r.munshi.poke()
  assert.equal(r.phase(), 'listening')
})

test('this page may not ask now: refused, nothing happens', () => {
  const r = rig({ blocked: 'live' })
  assert.equal(r.munshi.ask(ASK), false)
  assert.equal(r.speaker.lines.length, 0)
  assert.equal(r.munshi.ask({}), false)
})

test('the same question twice is asked once; a newer one replaces it', () => {
  const r = rig()
  r.munshi.ask(ASK)
  assert.equal(r.munshi.ask(ASK), true)
  assert.equal(r.speaker.lines.length, 1)
  r.munshi.ask({ ...ASK, n: 2, say: 'So, shall I tell Rahul?' })
  assert.deepEqual(r.speaker.lines.map(l => l.text), [ASK.say, 'So, shall I tell Rahul?'])
  assert.equal(r.speaker.stopped, 1)
  r.munshi.ask({ ...ASK, id: 'c2', say: 'Print it?' })
  assert.equal(r.line().text, 'Print it?')
  assert.deepEqual(r.munshi.current(), { id: 'c2', phase: 'speaking' })
})

test('the next card waits for her closing words on the last one', () => {
  const r = rig().asked()
  r.win().onWords('yes', {})
  r.munshi.reply('r1', { say: 'Okay, done.' })
  r.env.busy = true                                  // her closing words are still being said
  r.munshi.ask({ ...ASK, id: 'c2', say: 'And print it?' })
  assert.equal(r.speaker.stopped, 0)
  assert.equal(r.line().text, 'Okay, done.')
  r.env.busy = false
  r.line().onEnd('ended')
  r.munshi.poke()
  assert.equal(r.line().text, 'And print it?')
})

test('the speech fails or the browser wants a tap: the card waits, and no mic stays open', () => {
  for (const [outcome, note] of [['failed', 'failed'], ['blocked', '']]) {
    const r = rig()
    r.munshi.ask(ASK)
    r.line().onEnd(outcome)
    assert.equal(r.mic.windows.length, 0)
    assert.equal(r.states.at(-1).note, note)
    assert.equal(r.munshi.current(), null)
    assert.equal(r.mic.closed, 1)
  }
})

test('no microphone, or the transcriber is down: the card says so', () => {
  for (const [why, note] of [['no_mic', 'no_mic'], ['failed', 'failed']]) {
    const r = rig().asked()
    r.win().onEnded(why)
    assert.deepEqual(r.states.at(-1), { id: 'c1', phase: '', hearing: false, note, say: '' })
  }
})

test('not connected: the card says so', () => {
  const r = rig({ online: false }).asked()
  r.win().onWords('yes', {})
  assert.equal(r.states.at(-1).note, 'offline')
  assert.equal(r.munshi.current(), null)
})

test('the brain never answers: over after a while', () => {
  const r = rig().asked()
  r.win().onWords('yes', {})
  r.advance(THINK_MS)
  assert.equal(r.munshi.current(), null)
  assert.equal(r.mic.stopped, 1)
})

test('the mic button on a card: listens at once, and again stops it', () => {
  const r = rig()
  assert.equal(r.munshi.listenNow('c7'), true)
  assert.equal(r.phase(), 'listening')
  assert.equal(r.win().seconds, LISTEN_S)
  r.win().onWords('the second one', {})
  assert.equal(r.sent[0].card, 'c7')
  r.munshi.listenNow('c7')
  assert.equal(r.munshi.current(), null)

  const q = rig()
  q.munshi.ask(ASK)
  q.munshi.listenNow('c1')                           // while she is still asking: he is ready
  assert.equal(q.speaker.stopped, 1)
  assert.equal(q.phase(), 'listening')
})

test('nothing to say: it only listens', () => {
  const r = rig()
  r.munshi.ask({ ...ASK, say: ' ' })
  assert.equal(r.speaker.lines.length, 0)
  assert.equal(r.phase(), 'listening')
})

test('a step that throws never reaches the page', () => {
  const warn = console.warn
  console.warn = () => {}
  try {
    const munshi = createMunshi({
      speak: () => { throw new Error('no sound') }, ears: { open() { throw new Error('x') }, listen() { throw new Error('y') }, close() {} },
      send: () => { throw new Error('z') }, onState: () => { throw new Error('ui') },
      timers: { setTimeout: () => 1, clearTimeout: () => {} }, now: () => 0,
    })
    munshi.ask(ASK)
    assert.equal(munshi.current(), null)
    munshi.listenNow('c1')
    assert.equal(munshi.current(), null)
  } finally { console.warn = warn }
})

test('the card can show the question while she says it and he answers, not before', () => {
  const r = rig({ busy: true })
  r.munshi.ask(ASK)
  assert.deepEqual([r.phase(), r.states.at(-1).say], ['waiting', ''])
  r.env.busy = false
  r.munshi.poke()
  assert.deepEqual([r.phase(), r.states.at(-1).say], ['speaking', ASK.say])
  r.line().onEnd('ended', { quietMs: 250 })
  assert.deepEqual([r.phase(), r.states.at(-1).say], ['listening', ASK.say])
  r.win().onWords('hmm', {})
  r.munshi.reply('r1', { say: 'Bhej doon ya nahi?', listenS: 20 })
  assert.deepEqual([r.phase(), r.states.at(-1).say], ['speaking', 'Bhej doon ya nahi?'], 'asked again: the new words')
})

test('room talk, the time was up meanwhile, and the brain says how long is left: the microphone opens again', () => {
  const r = rig().asked()
  r.win().onWords('pass me the salt', {})
  r.win().onEnded('time')
  assert.deepEqual(r.munshi.reply('r1', { quiet: true, listenS: 12 }), { text: 'pass me the salt', used: false })
  assert.equal(r.phase(), 'listening')
  assert.equal(r.speaker.lines.length, 1, 'nothing is said')
  r.win().onWords('haan bhej do', {})
  assert.deepEqual(r.munshi.reply('r2', { say: 'Okay, sending it.' }), { text: 'haan bhej do', used: true })
})

test('a question that crossed the closing of its card is not asked; the same card asked again is', () => {
  const r = rig()
  r.munshi.closed('c1')
  assert.equal(r.munshi.ask(ASK), false)
  assert.equal(r.speaker.lines.length, 0)
  r.munshi.ask({ ...ASK, id: 'c2', n: 1 })
  r.munshi.ask({ ...ASK, id: 'c2', n: 1, say: 'the same frame twice' })
  assert.equal(r.speaker.lines.length, 1)
  r.munshi.ask({ ...ASK, id: 'c2', n: 2, say: 'Still want it sent?' })
  assert.equal(r.line().text, 'Still want it sent?')
})
