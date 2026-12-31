// Spec L-016 (pack v13), Dak: the brain offers what waits in the owner's Dak to ONE awake Live. Nandi says
// the brain's line at his next quiet moment; a short yes shows it (the page opens his Dak, Nandi says up to
// 3 headlines), no or silence leaves it for later, an item's proposal is asked last and his yes makes its
// command a task. Spec L-032 (pack v26): "read it to me" is a yes too, a line with another wish in it is not.
// The rig of conductor.test.js, in brain mode.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { HeardLine } from './types.js'
import { Clock, brainMode, heard, lines, makeConductor, pack, runTest, v, verdictMap } from './test/testRig.js'

const d = pack.brain.dak
const LINE = 'I have 2 things for you from the backend. Shall I show you?'
const last = xs => xs[xs.length - 1]

function offer(extra = {}) {
  return {
    offer_id: 'dak-1', text: LINE, count: 2, more: 0, wait_s: 60,
    headlines: [{ id: 'a', text: 'Time for the gym', then: null }, { id: 'b', text: 'The nightly backup finished' }],
    ...extra,
  }
}

/** A rig in brain mode whose `dak` events are kept (they are not in the bus history). */
function rig(s, clock, verdicts = () => null) {
  const m = makeConductor(s, clock, verdicts)
  const b = brainMode(s, m, clock)
  const daks = []
  m.c.bus.subscribe((e) => { if (e.kind === 'dak') daks.push({ ...e }) })
  return { ...m, ...b, daks, outcomes: () => daks.map(e => e.outcome) }
}

/** The offer taken and said: Nandi asked "Shall I show you?". */
async function asked(s, m, o = offer()) {
  assert.equal(m.c.offer(o), true)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.said), o.text)
  assert.equal(m.c.dak.phase, 'asked')
  assert.equal(m.c.mode, LiveMode.TALKING, 'his answer needs no name')
}

test('the pack has Dak (v13)', () => {
  assert.ok(pack.version >= 13)
  assert.equal(d.answerS, 10)
  assert.equal(d.waitS, 60)
  assert.ok(d.answerMaxWords >= 3)
  assert.ok(d.more.en.includes('{n}'))
})

test('an offer is said at a quiet moment; "haan dikhao" shows it and Nandi says the headlines', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  await asked(s, m)
  await m.c.handle(heard('haan dikhao'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.daks.map(e => [e.offer_id, e.outcome]), [['dak-1', 'shown']])
  assert.equal(last(m.voice.said), 'Time for the gym. The nightly backup finished.')
  assert.equal(m.c.dak, null)
  assert.equal(m.judge.calls.length, 0, 'no model call')
  assert.equal(last(lines(m.c)).what, 'dak')
}))

test('"show me" and "dikhao" alone are a yes too; more items are counted', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  await asked(s, m, offer({ more: 4 }))
  await m.c.handle(heard('show me'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['shown'])
  assert.equal(last(m.voice.said), `Time for the gym. The nightly backup finished. ${d.more.en.replace('{n}', '4')}`)
}))

test('spec L-032: the many ways to say yes, and no, to an offer; a line with a wish of its own is no answer', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  const read = (text, phase = 'asked') => {
    m.c.dak = { phase }
    const yn = m.c.rules.wordCount(text) > d.answerMaxWords ? null : m.c.dakYesNo(text)
    m.c.dak = null
    return yn
  }
  for (const text of ['Yes.', 'Yeah.', 'Yeah, tell me.', 'Open it.', 'Read it to me.', 'Okay, read it out.', 'Tell me more about it.', "Let's hear it.", "What is it?", "What's it about?",
    'I would like to hear it.', 'Go ahead.', 'Sure, go for it.', 'Show me the details.', 'haan zara dikhao', 'khol do', 'padh ke sunao', 'Yes please bhai', 'ठीक है, सुनाओ।', 'हाँ, पढ़ दो।', 'मुझे पूरी बात बताओ।',
    'खोल दो इसको।', 'क्या है?', 'Nandi, open it now, please.']) assert.equal(read(text), true, text)
  for (const text of ['No.', 'Nahi.', 'Not now.', 'No, leave it.', "I'm busy.", 'baad mein dekhte hain', 'रहने दो।', 'नहीं, अभी नहीं।', 'Of course not.', 'No thanks, some other time.']) {
    assert.equal(read(text), false, text)
  }
  for (const text of ['Yes, turn off the light.', 'haan light band karo', 'Open YouTube.', 'Time batao.', 'gaana sunao', 'Tell me a joke.', 'Show me the front door camera.', 'No, call Rahul about the pump.',
    'Remind me later to call Rahul.', 'No, you can sleep now.', 'Yes, and then you can sleep.', 'The weather is nice.', 'hmm']) assert.equal(read(text), null, text)
  for (const [text, want] of [['Yes.', true], ['Go ahead.', true], ['kar do', true], ['ठीक है।', true], ['Tell me more.', null], ['Read it.', null], ['No.', false], ['Not now.', false]]) {
    assert.equal(read(text, 'action'), want, `to an item's own question: ${text}`)
  }
}))

test('spec L-032: "read it to me" shows it; "No, you can sleep now" puts it off and she sleeps', () => runTest(async (s) => {
  const m = rig(s, new Clock(), verdictMap([['No, you can sleep now.', v({ to_nandi: true, kind: 'sleep' })]]))
  await asked(s, m)
  await m.c.handle(heard('Read it to me.'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['shown'])
  assert.equal(m.judge.calls.length, 0, 'no model call')
  await asked(s, m, offer({ offer_id: 'dak-2' }))
  await m.c.handle(heard('No, you can sleep now.'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['shown', 'later'])
  assert.equal(m.judge.calls.length, 1, 'his line went on to the judge')
}))

test('spec L-032: a Hindi offer counts the rest in Hindi; a sentence of an item may have 300 letters', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  const long = `Mecwin ${'सबसे अच्छा '.repeat(24)}निकला।`
  await asked(s, m, offer({ text: 'Pump वाला comparison हो गया, और तीन चीज़ें भी आई हैं। सुनाऊँ?', lang: 'hi', more: 2, headlines: [{ id: 'a', text: long }] }))
  await m.c.handle(heard('हाँ, सुनाओ'))
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.said), `${long} ${d.more.hi.replace('{n}', '2')}`)
}))

test('not while he talks, while Nandi thinks or while a result waits: after his pause', () => runTest(async (s) => {
  const clock = new Clock()
  const m = rig(s, clock)
  m.c.offer(offer())
  m.c.onUserTalking(true)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(m.voice.said.length, 0)
  m.c.onUserTalking(false)
  m.c.tick()
  assert.equal(m.voice.said.length, 0, 'he only just stopped')
  m.c.thinking = 1
  clock.advance(pack.brain.timing.reportQuietS + 0.1)
  m.c.tick()
  assert.equal(m.voice.said.length, 0, 'a line is being judged')
  m.c.thinking = 0
  m.c.mode = LiveMode.LONG
  m.c.tick()
  assert.equal(m.voice.said.length, 0, 'never in the middle of something long')
  m.c.mode = LiveMode.IDLE
  m.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.said, [LINE])
}))

test('"nahi" → later and a short "it is in your Dak"; silence → later, nothing said', () => runTest(async (s) => {
  const clock = new Clock()
  const m = rig(s, clock)
  await asked(s, m)
  await m.c.handle(heard('nahi'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['later'])
  assert.equal(last(m.voice.clips), 'dak_later')

  await asked(s, m, offer({ offer_id: 'dak-2' }))
  const said = m.voice.said.length
  clock.advance(d.answerS - 1)
  m.c.tick()
  assert.equal(m.c.dak.phase, 'asked', 'still waiting for his answer')
  clock.advance(2)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['later', 'later'])
  assert.equal(m.voice.said.length, said)
  assert.equal(m.voice.clips.filter(k => k === 'dak_later').length, 1, 'silence gets no line')
}))

test('"baad mein" is later; "hmm" keeps the question open', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  await asked(s, m)
  await m.c.handle(heard('hmm'))
  await s.advanceUntilIdle()
  assert.equal(m.c.dak.phase, 'asked')
  await m.c.handle(heard('baad mein'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['later'])
}))

test('he goes on to something else: later, and his line is his own', () => runTest(async (s) => {
  const cmd = 'Nandi turn off the lights'
  const m = rig(s, new Clock(), verdictMap([[cmd, v('nandi', 'quick_command', 0.95, 'Okay.', 'Turn off the lights', 'en')]]))
  await asked(s, m)
  await m.c.handle(heard(cmd))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['later'])
  assert.equal(m.voice.clips.includes('dak_later'), false)
  assert.deepEqual(m.tl.openTasks().map(t => t.text), ['Turn off the lights'])
}))

test('never said within wait_s → no_answer; asleep → not taken; asleep before it was said → no_answer', () => runTest(async (s) => {
  const clock = new Clock()
  const m = rig(s, clock)
  m.c.offer(offer())
  m.c.onUserTalking(true)                                        // a long talk: never a quiet moment
  clock.advance(d.waitS + 1)
  m.c.tick()
  assert.deepEqual(m.outcomes(), ['no_answer'])
  m.c.onUserTalking(false)

  await m.c.fallAsleep()
  assert.equal(m.c.offer(offer({ offer_id: 'dak-2' })), false, 'asleep: the page answers no_answer')
  m.c.wake('word')
  assert.equal(m.c.offer(offer({ offer_id: 'dak-3' })), true)
  await m.c.fallAsleep()
  assert.deepEqual(m.daks.map(e => [e.offer_id, e.outcome]), [['dak-1', 'no_answer'], ['dak-3', 'no_answer']])

  m.c.wake('word')
  clock.advance(pack.brain.timing.reportQuietS + 0.1)            // falling asleep counts as the end of his talk
  await asked(s, m, offer({ offer_id: 'dak-4' }))
  await m.c.fallAsleep()                                         // "Nandi, so jao" after hearing it: later
  assert.deepEqual(last(m.daks), { ...last(m.daks), offer_id: 'dak-4', outcome: 'later' })
}))

test('a newer offer replaces one not said yet; a broken one is refused', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  m.c.onUserTalking(true)
  assert.equal(m.c.offer(offer()), true)
  assert.equal(m.c.offer(offer({ offer_id: 'dak-2' })), true)
  assert.deepEqual(m.daks.map(e => [e.offer_id, e.outcome]), [['dak-1', 'no_answer']])
  assert.equal(m.c.dak.id, 'dak-2')
  assert.equal(m.c.offer({ offer_id: '', text: LINE }), false)
  assert.equal(m.c.offer({ offer_id: 'x', text: '  ' }), false)
  assert.equal(m.c.offer(null), false)
  m.c.dakPack = null                                             // an older pack: no offers
  assert.equal(m.c.offer(offer({ offer_id: 'dak-3' })), false)
}))

test('an item that proposes something is asked last; his yes makes its command a task', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  const o = offer({ more: 1, headlines: [
    { id: 'x', text: 'Shall I open the report on your PC?', then: 'open the report on my PC' },
    { id: 'y', text: 'The nightly backup finished' },
  ] })
  await asked(s, m, o)
  await m.c.handle(heard('haan'))
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.said), `The nightly backup finished. ${d.more.en.replace('{n}', '1')} Shall I open the report on your PC?`)
  assert.equal(m.c.dak.phase, 'action')
  await m.c.handle(heard('yes'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.daks.map(e => [e.outcome, e.item_id ?? null]), [['shown', null], ['action_yes', 'x']])
  assert.deepEqual(m.tl.openTasks().map(t => t.text), ['open the report on my PC'])
  assert.equal(last(m.voice.clips), 'ok')
  assert.equal(m.c.dak, null)
}))

test('"no" to the proposal leaves it in his Dak; silence too', () => runTest(async (s) => {
  const clock = new Clock()
  const m = rig(s, clock)
  const o = offer({ headlines: [{ id: 'x', text: 'Shall I open the report on your PC?', then: 'open the report on my PC' }] })
  await asked(s, m, o)
  await m.c.handle(heard('haan'))
  await s.advanceUntilIdle()
  await m.c.handle(heard('nahi'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['shown'])
  assert.equal(m.tl.openTasks().length, 0)
  assert.equal(last(m.voice.clips), 'dak_later')

  await asked(s, m, { ...o, offer_id: 'dak-2' })
  await m.c.handle(heard('haan'))
  await s.advanceUntilIdle()
  clock.advance(d.answerS + 1)
  m.c.tick()
  assert.equal(m.c.dak, null)
  assert.deepEqual(m.outcomes(), ['shown', 'shown'])
  assert.equal(m.tl.openTasks().length, 0)
}))

test('voice ID: a bare "haan" too short to know the voice shows his Dak, never approves a command', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  m.c.voiceGate = { async check() { return { verdict: 'short', score: 0.2 } } }
  const said = text => new HeardLine(text, 'hi', 999, 1000, 200, new Int16Array(4000))
  await asked(s, m, offer({ headlines: [{ id: 'x', text: 'Shall I open the report on your PC?', then: 'open the report on my PC' }] }))
  await m.c.handle(said('haan'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.outcomes(), ['shown'])
  await m.c.handle(said('haan'))
  await s.advanceUntilIdle()
  assert.equal(m.tl.openTasks().length, 0, 'a command needs his voice')
  assert.equal(last(m.voice.clips), 'closer', 'spec L-041: "say that once more, a bit closer?"')
}))

// ── spec L-041: a question that waits for him ─────────────────────────────

const ASK = 'The copy is finished. Shall I shut down the GPU PC?'
const DO = 'Q12: shut down the GPU PC'
const question = (extra = {}) => offer({ offer_id: 'dak-q', text: ASK, count: 1, headlines: [{ id: 'q', text: ASK, then: DO }], ...extra })

/** Nandi has asked the question itself. */
async function put(s, m, o = question()) {
  assert.equal(m.c.offer(o), true)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.equal(last(m.voice.said), ASK)
  assert.equal(m.c.dak.phase, 'action')
  assert.equal(m.c.mode, LiveMode.TALKING, 'his answer needs no name')
}
const told = m => m.daks.map(e => [e.outcome, e.item_id ?? null])

test('spec L-041: a question that waits is asked itself, once; his yes makes its command a task, word for word', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  await put(s, m)
  await m.c.handle(heard('haan'))
  await s.advanceUntilIdle()
  assert.deepEqual(told(m), [['action_yes', 'q']], 'and no "shown": his Dak box stays closed')
  assert.deepEqual(m.tl.openTasks().map(t => t.text), [DO])
  assert.equal(last(m.voice.clips), 'ok')
  assert.deepEqual(m.voice.said, [ASK])
  for (const [text, want] of [['Yes, shut it down.', true], ['Yes, shut down the PC.', true], ['ok kar do', true], ['haan band kar do', true], ['Yes, the other PC.', null],
    ['Yes, shut down the other PC.', null], ['Yes, but not now.', false], ["Don't shut down the PC.", false], ['Please do not do it.', false], ["No, don't shut it down.", false], ['No, I need the PC.', false]]) {
    m.c.dak = { phase: 'action', action: { text: ASK } }
    assert.equal(m.c.dakYesNo(text), want, text)
    m.c.dak = null
  }
  assert.equal(m.c.dak, null)
  assert.equal(m.judge.calls.length, 0, 'no model call')
}))

test('spec L-041: a no is a no; "not now" puts it off', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  for (const text of ['nahi', 'No.', 'No, leave it.', 'mat karo', 'nahi nahi', 'रहने दो।', 'Nope.', "Don't.", 'Cancel.', 'Nandi, no.']) {
    m.daks.length = 0
    await put(s, m)
    await m.c.handle(heard(text))
    await s.advanceUntilIdle()
    assert.deepEqual(told(m), [['action_no', 'q']], text)
    assert.equal(last(m.voice.clips), 'dak_no', text)
  }
  for (const text of ['Not now.', 'baad mein', 'No, not now, later.', 'नहीं, अभी नहीं।', "I'm busy."]) {
    m.daks.length = 0
    await put(s, m)
    await m.c.handle(heard(text))
    await s.advanceUntilIdle()
    assert.deepEqual(told(m), [['later', null]], text)
    assert.equal(last(m.voice.clips), 'dak_later', text)
  }
  assert.equal(m.tl.openTasks().length, 0)
}))

test('spec L-041: silence or a line of his own puts it off; not said, or she falls asleep: as with every offer', () => runTest(async (s) => {
  const clock = new Clock(), cmd = 'Nandi turn off the lights'
  const m = rig(s, clock, verdictMap([[cmd, v('nandi', 'quick_command', 0.95, 'Okay.', 'Turn off the lights', 'en')]]))
  await put(s, m)
  await m.c.handle(heard('hmm'))
  assert.equal(m.c.dak.phase, 'action', 'he is thinking')
  const clips = m.voice.clips.length
  clock.advance(d.answerS + 1)
  m.c.tick()
  assert.deepEqual([told(m), m.c.dak, m.voice.clips.length], [[['later', null]], null, clips], 'silence gets no line')

  await put(s, m)
  await m.c.handle(heard(cmd))
  await s.advanceUntilIdle()
  assert.deepEqual(told(m), [['later', null], ['later', null]])
  assert.deepEqual(m.tl.openTasks().map(t => t.text), ['Turn off the lights'])

  const r = rig(s, clock)
  r.c.offer(question())
  await r.c.fallAsleep()
  r.c.wake('word')
  clock.advance(pack.brain.timing.reportQuietS + 0.1)
  await put(s, r)
  await r.c.fallAsleep()
  assert.deepEqual(told(r), [['no_answer', null], ['later', null]])
}))

test('spec L-041: with something beside it, or other words, it is an offer like the others', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  for (const o of [question({ more: 1 }), question({ text: 'Something came in. Want to hear it?' }), question({ headlines: [{ id: 'q', text: ASK }] })]) {
    m.c.offer(o)
    m.c.tick()
    await s.advanceUntilIdle()
    assert.equal(m.c.dak.phase, 'asked')
  }
}))

test('spec L-041: "nahi nahi" into her question: she is quiet, and it is his no; "stop" only makes her quiet', () => runTest(async (s) => {
  const m = rig(s, new Clock())
  await put(s, m)
  m.voice.speaking = true
  await m.c.handle(heard('nahi nahi'))
  await s.advanceUntilIdle()
  assert.deepEqual(told(m), [['action_no', 'q']])
  assert.equal(m.voice.stopped, 1)
  await put(s, m)
  m.voice.speaking = true
  await m.c.handle(heard('stop'))
  await s.advanceUntilIdle()
  assert.equal(m.c.dak?.phase, 'action', 'the question is still open')
  assert.equal(m.daks.length, 1)
}))

test('spec L-041: in a voice that may be his a no counts, a yes is asked for once more, twice at most; another voice does nothing', () => runTest(async (s) => {
  let voice = { verdict: 'short', score: 0.2 }, both = { verdict: 'short', score: 0.3 }, m
  const open = async () => {
    m = rig(s, new Clock())
    m.c.voiceGate = { async check(line) { return line.audio.length > 4000 ? both : voice } }
    await put(s, m)
  }
  const said = text => new HeardLine(text, 'hi', 999, 1000, 200, new Int16Array(4000))
  const says = async (text) => { await m.c.handle(said(text)); await s.advanceUntilIdle() }

  await open()
  await says('haan')
  assert.equal(last(m.voice.clips), 'closer')
  assert.equal(m.c.dak.phase, 'action', 'the question stays open')
  both = { verdict: 'owner', score: 0.6 }                        // the two recordings together are surely his
  await says('haan')
  assert.deepEqual(told(m), [['action_yes', 'q']])
  assert.deepEqual(m.tl.openTasks().map(t => t.text), [DO])

  both = { verdict: 'short', score: 0.3 }
  await open()
  for (const clip of ['closer', 'closer', 'dak_later']) {
    await says('haan')
    assert.equal(last(m.voice.clips), clip)
  }
  assert.deepEqual([told(m), m.tl.openTasks()], [[['later', null]], []], 'then it is a tap')

  await open()
  await says('nahi')
  assert.deepEqual(told(m), [['action_no', 'q']])

  voice = { verdict: 'other', score: 0.05 }
  await open()
  await says('haan')
  await says('nahi')
  assert.deepEqual([told(m), m.tl.openTasks()], [[], []])
}))
