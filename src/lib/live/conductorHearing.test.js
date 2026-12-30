// conductorHearing.test.js — hearing him from farther away (spec L-028), in the conductor:
// a voice that may well be his is no longer dropped in silence: harmless things are done, for the rest he is asked to
// say it once more, closer; a line nobody could read is not acted on; a cut sentence waits for its other half.
//
//     node --test src/lib/live/conductorHearing.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { ChatProtocol } from './brainLink.js'
import { HeardLine, Verdict } from './types.js'
import { Clock, doorMode, lines, makeConductor, onScreen, pack, pcMode, runTest, v } from './test/testRig.js'

const last = xs => xs[xs.length - 1]

/** A verdict with what v24 adds: is all of it harmless, and how risky. */
function vv(kind, command, { harmless = false, risk = 'low', conf = 0.95, say = '', to = 'nandi' } = {}) {
  return new Verdict(to, kind, conf, say, command, 'en', 0, {}, false, risk, null, '', '', harmless)
}

const LIGHT = ['turn on the bedroom light', vv('quick_command', 'Turn on the bedroom light', { harmless: true })]
const SEND = ['message Rahul that I am late', vv('quick_command', 'Message Rahul: I am late', { risk: 'high', say: 'Messaging Rahul.' })]
const NOTE = ['note down the meter reading', vv('quick_command', 'Note down the meter reading')]

/**
 * Brain mode with a voice check by hand: voices(text) → verdict, `both` the verdict for two tries together (the check
 * gets a line without a text then). answers: the brain's door.
 */
function make(s, { verdicts = [], voice = { verdict: 'short', score: 0.25 }, both = { verdict: 'short', score: 0.3 }, answers } = {}) {
  const clock = new Clock()
  const map = new Map([LIGHT, SEND, NOTE, ...verdicts])
  const name = t => t.replace(/^nandi,? /i, '')
  const m = makeConductor(s, clock, line => map.get(line) ?? map.get(name(line)) ?? null)
  const b = doorMode(s, m, clock, answers)
  m.checks = []
  m.voiceIs = voice
  m.c.voiceGate = {
    async check(line) {
      m.checks.push([line.text ?? 'both', line.audio.length])
      return line.text == null ? both : m.voiceIs
    },
  }
  /** One line, a second long, right after the last one. */
  m.hear = async (text, extra = {}) => {
    clock.advance(2)
    await m.c.handle(Object.assign(new HeardLine(text, 'en', clock.t - 1, clock.t, 200, new Int16Array(16000).fill(1)), extra))
    await s.advanceUntilIdle()
    return last(lines(m.c))
  }
  return Object.assign(m, b, { clock })
}

test('an unsure voice, in a conversation: what is harmless is done, and the brain is told', () => runTest(async (s) => {
  const m = make(s)
  m.c.openTalk()
  const l = await m.hear(LIGHT[0])
  assert.deepEqual([l.to, l.what, l.voice, l.unsure], ['nandi', 'quick_command', 'short 0.25', true])
  const [t] = m.tl.tasks
  assert.equal(t.text, 'Turn on the bedroom light')
  assert.deepEqual(t.speaker, { verdict: 'unsure', score: 0.25, via: 'voice' })
  const frame = JSON.parse(ChatProtocol.query(t.query(), 'c', 'd', t.id, { source: 'live', speaker: t.speaker }))
  assert.deepEqual(frame.speaker, { verdict: 'unsure', score: 0.25, via: 'voice' })
  assert.ok(!('speaker' in JSON.parse(ChatProtocol.query('x', 'c', 'd', 'id', { source: 'live' }))), 'a sure voice: no key')
}))

test('anything else: "say that once more, a bit closer", and nothing is done', () => runTest(async (s) => {
  const m = make(s)
  m.c.openTalk()
  for (const [text] of [SEND, NOTE]) {
    m.clock.advance(30)
    m.c.openTalk()
    const l = await m.hear(text)
    assert.equal(l.what, 'not sure enough to act: asked to say it again')
  }
  assert.deepEqual(m.voice.clips, ['closer', 'closer'])
  assert.equal(m.tl.tasks.length, 0)
}))

test('she asks at most every 20 s, but always when he says her name', () => runTest(async (s) => {
  const m = make(s)
  m.c.openTalk()
  await m.hear(NOTE[0])
  const l = await m.hear(SEND[0])
  assert.deepEqual([l.to, l.what], ['skip', 'not sure enough to act (asked lately)'])
  assert.deepEqual(m.voice.clips, ['closer'])
  await m.hear(`Nandi, ${SEND[0]}`)
  assert.deepEqual(m.voice.clips, ['closer', 'closer'])
}))

test('a weaker voice that may be his counts, a clearly different one never', () => runTest(async (s) => {
  const m = make(s, { voice: { verdict: 'other', score: 0.34 } })
  m.c.openTalk()
  assert.equal((await m.hear(LIGHT[0])).what, 'quick_command')
  m.voiceIs = { verdict: 'other', score: 0.12 }
  assert.equal((await m.hear(LIGHT[0])).what, "not the owner's voice")
  assert.equal((await m.hear(`Nandi, ${LIGHT[0]}`)).what, "refused: not the owner's voice")
  assert.equal(m.tl.tasks.length, 1)
}))

test('without her name and with no conversation open it is dropped, as before', () => runTest(async (s) => {
  const m = make(s)
  assert.equal(m.c.mode, LiveMode.IDLE)
  assert.equal((await m.hear(LIGHT[0])).what, 'too short to know the voice')
  assert.equal((await m.hear(`Nandi, ${LIGHT[0]}`)).what, 'quick_command', 'with her name it counts')
}))

test('an unsure voice without her name needs a surer judge', () => runTest(async (s) => {
  const m = make(s, { verdicts: [['the light is on', vv('quick_command', 'Turn on the light', { harmless: true, conf: 0.6 })]] })
  m.c.openTalk()
  await m.hear('the light is on')
  assert.equal(m.tl.tasks.length, 0)
  m.voiceIs = { verdict: 'owner', score: 0.7 }
  await m.hear('the light is on')
  assert.equal(m.tl.tasks.length, 1, 'his voice: as before')
}))

test('a risky word or a high risk is never harmless, whatever the judge says', () => runTest(async (s) => {
  const m = make(s, { verdicts: [['delete the light scene', vv('quick_command', 'Delete the light scene', { harmless: true })],
    ['lights and more', vv('quick_command', 'Turn off the lights', { harmless: true, risk: 'high' })]] })
  m.c.openTalk()
  await m.hear('Nandi, delete the light scene')
  await m.hear('Nandi, lights and more')
  assert.equal(m.tl.tasks.length, 0)
  assert.deepEqual(m.voice.clips, ['closer', 'closer'])
}))

test('small talk, status and sleep need no sure voice; something to write down and the PC agent do', () => runTest(async (s) => {
  const m = make(s, { verdicts: [['how are you', vv('chat', '', { say: 'All good.' })], ['my plan for tomorrow is gym at six, then the review', vv('long_plan', '', { say: 'Go on.' })]] })
  m.c.openTalk()
  await m.hear('how are you')
  assert.deepEqual(m.voice.said, ['All good.'])
  assert.equal((await m.hear('Nandi, my plan for tomorrow is gym at six, then the review')).what, 'not sure enough to act: asked to say it again')
  assert.equal(m.c.mode, LiveMode.TALKING)
}))

test('switching the PC agent on needs his voice, a card needs it too: the door is told what was heard', () => runTest(async (s) => {
  const clock = new Clock()
  const m = makeConductor(s, clock)
  const b = pcMode(s, m, clock)
  m.c.voiceGate = { async check() { return { verdict: 'other', score: 0.33 } } }
  await m.c.handle(new HeardLine('Nandi, activate the PC agent', 'en', 999, 1000, 200, new Int16Array(16000)))
  await s.advanceUntilIdle()
  assert.deepEqual(b.modes(), [])
  assert.deepEqual(m.voice.clips, ['closer'])

  const closer = 'Could you say that again, a bit closer?'
  const d = make(s, { voice: { verdict: 'other', score: 0.33 }, both: { verdict: 'owner', score: 0.5 },
    answers: f => (f.speaker.verdict === 'owner' ? { status: 'answered', sayKey: 'allowed', say: 'On it.' } : { status: 'ask', sayKey: 'chose', say: closer }) })
  d.c.openTalk()
  d.c.needsYou('Send it?', true)
  assert.equal((await d.hear('yes, allow it')).what, 'door: ask')
  assert.deepEqual(d.door.calls[0].speaker, { verdict: 'unsure', score: 0.33, via: 'voice' }, 'the brain approves nothing on it')
  assert.equal(last(d.voice.said), closer)
  const l = await d.hear('yes, allow it')
  assert.deepEqual([l.what, l.voice], ['door: answered', 'other 0.33 → owner 0.5 (both tries)'], 'the same again: both tries count together')
}))

test('the cards on his screen move for an unsure voice', () => runTest(async (s) => {
  const m = make(s, { voice: { verdict: 'other', score: 0.31 }, answers: () => onScreen() })
  m.link.canScreen = true
  m.c.openTalk()
  assert.equal((await m.hear('close the second card')).what, 'screen')
  assert.deepEqual(m.door.calls.map(c => [c.speaker.verdict, c.about.only]), [['unsure', true]])
  m.voiceIs = { verdict: 'other', score: 0.1 }
  assert.equal((await m.hear('close the second card')).what, "not the owner's voice")
  assert.equal(m.door.calls.length, 1, 'somebody else: the brain is not even asked')
}))

test('a brain that does not know an unsure voice: such a line is dropped, as before', () => runTest(async (s) => {
  for (const voice of [{ verdict: 'short', score: 0.25 }, { verdict: 'other', score: 0.34 }]) {
    const m = make(s, { voice })
    m.link.canUnsure = false
    m.c.openTalk()
    const l = await m.hear(LIGHT[0])
    assert.deepEqual([l.to, l.unsure], ['skip', undefined])
    assert.equal(m.tl.tasks.length, 0)
    assert.deepEqual(m.voice.clips, [])
  }
}))

test('the same words again: both recordings together may be enough to know him', () => runTest(async (s) => {
  const m = make(s, { both: { verdict: 'owner', score: 0.52 } })
  m.c.openTalk()
  await m.hear(NOTE[0])
  assert.equal(m.tl.tasks.length, 0)
  const l = await m.hear('note down the meter reading')
  assert.equal(l.voice, 'short 0.25 → owner 0.52 (both tries)')
  assert.deepEqual(m.checks, [[NOTE[0], 16000], [NOTE[0], 16000], ['both', 32000]])
  assert.equal(m.tl.tasks.length, 1)
  assert.equal(m.tl.tasks[0].speaker, null, 'his voice now')
}))

test('… but not other words, and not much later', () => runTest(async (s) => {
  const m = make(s, { both: { verdict: 'owner', score: 0.52 } })
  m.c.openTalk()
  await m.hear(NOTE[0])
  await m.hear(`Nandi, ${SEND[0]}`)
  assert.deepEqual(m.checks.map(c => c[0]), [NOTE[0], `Nandi, ${SEND[0]}`])
  m.clock.advance(20)
  await m.hear(`Nandi, ${SEND[0]}`)
  assert.equal(m.checks.length, 3)
  assert.equal(m.tl.tasks.length, 0)
}))

test('a line the transcriber could hardly read is not acted on, unless it is harmless', () => runTest(async (s) => {
  const m = make(s, { voice: { verdict: 'owner', score: 0.7 } })
  m.c.openTalk()
  const l = await m.hear(SEND[0], { sure: -1.3, unclear: ['Rahul'] })
  assert.deepEqual([l.what, l.garbled, l.sure, l.unclear], ['not sure enough to act: asked to say it again', true, -1.3, ['Rahul']])
  await m.hear(LIGHT[0], { sure: -1.3 })
  await m.hear(SEND[0], { sure: -0.9 })
  assert.deepEqual(m.tl.tasks.map(t => t.text), ['Turn on the bedroom light', 'Message Rahul: I am late'])
}))

test('the record says how it was heard; a slow line notes how busy the server was', () => runTest(async (s) => {
  const m = make(s, { voice: { verdict: 'owner', score: 0.7 } })
  m.c.load = () => 4.2
  const a = await m.hear(LIGHT[0], { db: -47.6, gainDb: 21.5, sure: -0.123 })
  assert.deepEqual([a.db, a.gain, a.sure, a.load, a.unclear], [-48, 22, -0.12, undefined, undefined])
  const b = await m.hear(NOTE[0], { sttMs: 4100 })
  assert.equal(b.load, 4.2)
}))

test('only a recording that is surely his is kept', () => runTest(async (s) => {
  const m = make(s)
  const kept = []
  m.c.keepClip = async (id, line) => { kept.push([id, line.text]) }
  const raw = { raw: new Int16Array(16000) }
  m.c.openTalk()
  await m.hear(LIGHT[0], raw)                                      // short: not kept
  m.voiceIs = { verdict: 'owner', score: 0.7 }
  const l = await m.hear(NOTE[0], raw)
  await m.hear(NOTE[0])                                            // no raw sound (recordings are off)
  m.voiceIs = { verdict: 'short', score: 0.3 }
  await m.hear(LIGHT[0], raw)                                      // counts as his (follow), is not surely his
  m.voiceIs = { verdict: 'other', score: 0.1 }
  await m.hear(LIGHT[0], raw)
  assert.deepEqual(kept, [[l.id, NOTE[0]]])
}))

// ── a cut sentence ──────────────────────────────────────────────────────

/** Lines through onLine (the queue), as the ears give them; the loop runs. */
function flow(s, opts) {
  const m = make(s, { voice: { verdict: 'owner', score: 0.7 }, ...opts })
  s.launch(sig => m.c.run(sig), { background: true })
  m.give = async (text, from, to) => {
    m.clock.t = to + 0.3
    m.c.onLine(new HeardLine(text, 'en', from, to, 300, new Int16Array(16000)))
    await s.advanceUntilIdle()
  }
  m.at = async (t) => { m.clock.t = t; m.c.tick(); await s.advanceUntilIdle() }
  return m
}

test('two halves are judged and sent as one command', () => runTest(async (s) => {
  const whole = 'Turn on the light and open the camera on my tab.'
  const m = flow(s, { verdicts: [[whole, vv('quick_command', 'Turn on the light and open the camera on my tab')]] })
  m.c.openTalk()
  await m.give('Turn on the light and', 1000, 1002)
  assert.equal(m.judge.calls.length, 0)
  assert.ok(m.c.reportHold, 'nothing is told meanwhile')
  const shown = []
  const off = m.c.bus.subscribe((e) => { if (e.kind === 'partial') shown.push(e.text) })
  m.c.onPartial('open the camera')
  off()
  assert.deepEqual(shown, ['Turn on the light and open the camera'], 'the screen shows the whole sentence')
  await m.give('open the camera on my tab.', 1002.9, 1005)
  assert.deepEqual(m.tl.tasks.map(t => t.text), ['Turn on the light and open the camera on my tab'])
  assert.deepEqual(lines(m.c).map(l => [l.text, l.pieces]), [[whole, 2]])
}))

test('nobody goes on: the half is judged as it is, 1.6 s later', () => runTest(async (s) => {
  const m = flow(s, {})
  m.c.openTalk()
  await m.give('note down the meter reading...', 1000, 1002)
  await m.at(1003.4)
  assert.equal(lines(m.c).length, 0)
  await m.at(1003.7)
  assert.equal(lines(m.c).length, 1)
}))

test('stop, sleep and "Nandi?" never wait; long listening takes every line at once', () => runTest(async (s) => {
  const m = flow(s, {})
  const slept = []
  m.c.sleeper = async (why) => { slept.push(why); await m.c.fallAsleep() }
  await m.give('Nandi...', 1000, 1001)
  assert.deepEqual(m.voice.clips, ['presence'])
  await m.give('Nandi, long listening mode', 1005, 1006)
  await m.give('milk, bread and', 1010, 1012)
  assert.equal(m.c.long.text, 'milk, bread and')
  m.c.endLong()
  await m.give('Nandi, you can sleep now...', 1020, 1022)
  assert.deepEqual(slept, ['rule'])
}))

test('"Clear the screen and… no, stop": what he had begun is given up', () => runTest(async (s) => {
  const m = flow(s, {})
  m.c.openTalk()
  await m.give('Clear the screen and', 1000, 1002)
  await m.give('no, stop.', 1003, 1003.5)
  assert.deepEqual(lines(m.c).map(l => [l.text, l.what])[0], ['Clear the screen and', 'he gave it up half way'])
  assert.equal(m.tl.tasks.length, 0)
}))

test('asleep, a half is forgotten', () => runTest(async (s) => {
  const m = flow(s, {})
  m.c.sleeper = async () => {}
  m.c.openTalk()
  await m.give('Clear the screen and', 1000, 1002)
  await m.c.fallAsleep()
  assert.ok(!m.c.halfSaid)
  await m.at(1010)
  assert.equal(lines(m.c).length, 0)
}))

test('an older pack: every line at once, an unsure voice dropped, nothing asked', () => runTest(async (s) => {
  const m = make(s)
  m.c.vid = { followS: 20, refuseEveryS: 60, minSpeechS: 1, unsureMin: null, unsureConf: 1 }
  m.c.joiner = null
  m.c.openTalk()
  assert.equal((await m.hear(LIGHT[0])).what, 'too short to know the voice')
  assert.equal(v('nandi').harmless, false)
  assert.ok(pack.version >= 24)
}))
