// conductorSteps.test.js — several things in one line (spec L-029, pack v25), in the conductor: "turn on the camera on
// my tab, and after that activate the PC agent", "clear the screen and then you can sleep". Each command is a task of its
// own, side by side or one after the other; Nandi's own states (the PC agent, sleep) come after them. Sleep itself is in
// conductorSleep.test.js.
//
//     node --test src/lib/live/conductorSteps.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveRules } from './rules.js'
import { HeardLine, MORE_MAX, Verdict } from './types.js'
import { Clock, doorMode, gate, lines, makeConductor, onScreen, pack, pcMode, runTest, running, said, verdictMap } from './test/testRig.js'

const last = xs => xs[xs.length - 1]
const act = (tool, device, args = {}) => ({ tool, device, args: Object.entries(args).map(([name, value]) => ({ name, value })) })
const FAN = act('home.intent__HassTurnOff', 'home', { name: 'fan' })
const LIGHT = act('home.intent__HassTurnOn', 'home', { name: 'bedroom light' })

/** Haiku's answer, as the API gives it. */
function answer(kind, command, { say = '', risk = 'low', harmless = true, action = null, covers = action ? 'all' : 'none', effort = 'auto', conf = 0.95,
  more = [], then = [] } = {}) {
  return Verdict.parse(JSON.stringify({ to: 'nandi', kind, confidence: conf, parts: (command ? 1 : 0) + more.length, say, command, lang: 'en', risk, harmless, action,
    covers, effort, more, then }))
}

/** One entry of `more`. */
const part = (command, { after = false, risk = 'low', harmless = true, action = null, ask = false } = {}) =>
  ({ do: ask ? 'question' : 'command', after, command, risk, harmless, action, covers: action ? 'all' : 'none', effort: 'auto' })

/** Brain mode with the PC agent mode; hear(text) hands a line over; sure: his voice is known. */
function make(s, verdicts, { canPc = true, sleeps = true } = {}) {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap(verdicts))
  m.gate = gate({})
  m.c.voiceGate = m.gate
  Object.assign(m, pcMode(s, m, clock, { canPc }))
  m.clock = clock
  m.slept = []
  if (sleeps) m.c.sleeper = async (why) => { m.slept.push(why); await m.c.fallAsleep({ stopVoice: why !== 'then' }) }
  m.hear = async (text) => {
    clock.advance(20)
    await m.c.handle(said(text, clock.t))
    await s.advanceUntilIdle()
    return last(lines(m.c))
  }
  m.texts = () => m.tl.tasks.map(t => t.text)
  return m
}

test('two commands: two tasks side by side, each with its own pick, and one "okay"', () => runTest(async (s) => {
  const line = 'Nandi, turn off the fan and turn on the bedroom light'
  const m = make(s, [[line, answer('quick_command', 'Turn off the fan', { action: FAN, more: [part('Turn on the bedroom light', { action: LIGHT })] })]])
  const l = await m.hear(line)
  const [a, b] = m.tl.tasks
  assert.deepEqual(m.texts(), ['Turn off the fan', 'Turn on the bedroom light'])
  assert.deepEqual([a.quick.args.name, b.quick.args.name], ['fan', 'bedroom light'])
  assert.deepEqual([a.partOf, b.partOf, b.after], [line, line, null], 'the brain is told what he said, and to do this part alone')
  assert.equal(b.query(), 'Turn on the bedroom light')
  assert.equal(m.voice.clips.length + m.voice.said.length, 1, 'one okay for the line')
  assert.deepEqual([l.command, l.more], ['Turn off the fan', ['Turn on the bedroom light']])
  assert.equal(m.judge.calls.length, 1)
}))

test('a risky part is held after the okay, the others go at once', () => runTest(async (s) => {
  const line = 'Nandi, message Rahul that I am late and turn off the fan'
  const m = make(s, [[line, answer('quick_command', 'Message Rahul: I am late', { risk: 'high', harmless: false, say: 'Messaging Rahul.', more: [part('Turn off the fan')] })]])
  await m.hear(line)
  const [a, b] = m.tl.tasks
  assert.deepEqual(m.voice.said, ['Messaging Rahul.'])
  assert.equal(a.readyAt, m.clock.t + pack.timing.holdS)
  assert.equal(b.readyAt, m.clock.t)
  await m.c.stopAll()                                            // "ruko" now: only what still waits
  assert.equal(a.status, 'cancelled')
}))

test('"and after that": the second waits for the first; when that fails it is not done, and he is told', () => runTest(async (s) => {
  const line = 'Nandi, find the invoice, and after that open my mail'
  const m = make(s, [[line, answer('quick_command', 'Find the invoice', { say: 'On it.', more: [part('Open my mail', { after: true })] })]])
  await m.hear(line)
  const [a, b] = m.tl.tasks
  assert.equal(b.after, a)
  m.tl.finish(a, 'error', { error: 'no such file' })
  assert.equal(b.status, 'cancelled')
  assert.match(b.error, /^not started: "Find the invoice" before it did not work/)
  assert.deepEqual(m.rep.box.map(t => t.text), ['Find the invoice', 'Open my mail'])
}))

test('he stops the first: the second goes with it, without a word about it', () => runTest(async (s) => {
  const line = 'Nandi, find the invoice, and after that open my mail'
  const m = make(s, [[line, answer('quick_command', 'Find the invoice', { say: 'On it.', more: [part('Open my mail', { after: true })] })]])
  await m.hear(line)
  const [a, b] = m.tl.tasks
  a.status = 'running'
  m.tl.running.add(a)
  await m.tl.cancelAll()
  assert.deepEqual([m.link.cancelled, b.status], [[a.id], 'cancelled'])
  assert.equal(m.rep.box.length, 0)
}))

test('a command, then the PC agent: the mode starts as soon as the command is handed over, and its line is the answer', () => runTest(async (s) => {
  const line = 'Okay Nandi, turn on the camera on my tab, and after that activate the PC agent'
  const m = make(s, [[line, answer('quick_command', 'Turn on the camera on my tab', { then: ['pc_on'] })]])
  await m.hear(line)
  assert.deepEqual(m.texts(), ['Turn on the camera on my tab'])
  assert.ok(m.c.pcOn)
  assert.deepEqual([m.voice.clips, m.voice.said], [['pc_on'], []])
}))

test('the PC agent in any words: on, off, and off when it was off already', () => runTest(async (s) => {
  const m = make(s, [['Nandi, let us work on my computer, start the agent thing', answer('pc_on', '')], ['Nandi, that will do with the PC thing', answer('pc_off', '')]])
  await m.hear('Nandi, that will do with the PC thing')
  assert.deepEqual([m.c.pcOn, m.voice.clips], [false, ['pc_off']])
  await m.hear('Nandi, let us work on my computer, start the agent thing')
  assert.deepEqual([m.c.pcOn, m.tl.tasks.length, last(m.voice.clips), last(lines(m.c)).what], [true, 0, 'pc_on', 'pc_on'])
}))

test('written down as a command all the same: Nandi switches the mode herself, the brain gets the rest', () => runTest(async (s) => {
  const line = 'Nandi, activate the PC agent and open the downloads folder'
  const m = make(s, [[line, answer('quick_command', 'Activate the PC agent', { more: [part('Open the downloads folder on the PC')], then: ['pc_on'] })],
    ['Nandi, wake the PC agent thing up', answer('quick_command', 'Activate the PC agent')]])
  await m.hear(line)
  assert.deepEqual(m.texts(), ['Open the downloads folder on the PC'])
  assert.ok(m.c.pcOn)
  m.c.endPc('button', true)
  await m.hear('Nandi, wake the PC agent thing up')
  assert.deepEqual([m.tl.tasks.length, m.c.pcOn], [1, true])
}))

test('a brain without the mode gets it as a command, and says so itself', () => runTest(async (s) => {
  const m = make(s, [['Nandi, start the agent thing on my PC', answer('pc_on', '')]], { canPc: false })
  await m.hear('Nandi, start the agent thing on my PC')
  assert.deepEqual([m.texts(), m.c.pcOn], [['Activate the PC agent'], false])
}))

test('stop the work, one more command, then sleep', () => runTest(async (s) => {
  const line = 'Nandi, cancel the task, clear my screen and you can sleep'
  const m = make(s, [[line, answer('cancel', '', { more: [part('Clear my Nandi screen', { action: act('screen.close', 'screen', { what: 'all' }) })], then: ['sleep'] })]])
  const old = running(m.tl, 'make a report')
  await m.hear(line)
  assert.deepEqual(m.link.cancelled, [old.id])
  assert.deepEqual([m.voice.clips, m.voice.said], [['cancelled'], []], 'one line only')
  assert.deepEqual(m.texts().slice(1), ['Clear my Nandi screen'])
  assert.deepEqual(m.slept, [])
  m.tl.finish(last(m.tl.tasks), 'done', { answer: 'Done.' })
  m.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(m.slept, ['then'])
}))

test('the PC agent off, and sleep: one goodbye, not two lines', () => runTest(async (s) => {
  const line = 'Nandi, that is it with the PC, and you rest as well'
  for (const v of [answer('pc_off', '', { then: ['sleep'] }), answer('sleep', '', { then: ['pc_off', 'sleep'] })]) {
    const m = make(s, [[line, v]])
    m.c.startPc()
    await s.advanceUntilIdle()
    m.c.pc.on = true
    m.voice.clips.length = 0
    await m.c.act(v, line, { id: 'x', text: line }, null, true)
    await s.advanceUntilIdle()
    assert.deepEqual([m.c.pcOn, m.slept, m.voice.clips], [false, ['then'], []])
  }
}))

test('a further question: he gets its answer, not a "done"', () => runTest(async (s) => {
  const line = 'Nandi, turn off the fan and tell me the weather'
  const m = make(s, [[line, answer('quick_command', 'Turn off the fan', { more: [part('What is the weather?', { ask: true, harmless: false })] })]])
  await m.hear(line)
  assert.deepEqual(m.tl.tasks.map(t => t.kind), ['quick_command', 'question'])
  assert.ok(!m.rep.isPlain(Object.assign(m.tl.tasks[1], { status: 'done', answer: 'Sunny.' })))
}))

test('a line with several things does not wait for his next one', () => runTest(async (s) => {
  const line = 'Nandi, turn off the fan and turn on the bedroom light'
  const m = make(s, [[line, answer('quick_command', 'Turn off the fan', { more: [part('Turn on the bedroom light')] })],
    ['Nandi, turn off the fan', answer('quick_command', 'Turn off the fan')]])
  m.clock.advance(20)
  const l = said(line, m.clock.t)
  const early = m.c.handle(l)
  m.c.onUserTalking(true)
  m.c.userStartedAt = l.ended + 0.2
  await early
  assert.equal(m.c.parked, null)
  assert.equal(m.tl.tasks.length, 2)
}))

test('not surely his voice: every part must be harmless, and the PC agent is never switched on for it', () => runTest(async (s) => {
  const both = 'Nandi, turn off the fan and the light', note = 'Nandi, turn off the fan and note the meter reading', pc = 'Nandi, turn off the fan and start the PC thing'
  const m = make(s, [[both, answer('quick_command', 'Turn off the fan', { more: [part('Turn off the light')] })],
    [note, answer('quick_command', 'Turn off the fan', { more: [part('Note the meter reading', { harmless: false })] })],
    [pc, answer('quick_command', 'Turn off the fan', { then: ['pc_on'] })]])
  m.c.voiceGate = { check: async () => ({ verdict: 'short', score: 0.3 }) }
  const hear = async (text) => {
    m.clock.advance(30)
    await m.c.handle(new HeardLine(text, 'en', m.clock.t - 1, m.clock.t, 200, new Int16Array(16000).fill(1)))
    await s.advanceUntilIdle()
  }
  await hear(both)
  assert.equal(m.tl.tasks.length, 2)
  assert.ok(m.tl.tasks.every(t => t.speaker.verdict === 'unsure'), 'the brain checks both once more')
  await hear(note)
  await hear(pc)
  assert.deepEqual([m.tl.tasks.length, m.c.pcOn], [2, false])
  assert.deepEqual(m.voice.clips.filter(x => x === 'closer'), ['closer', 'closer'])
}))

test('Haiku\'s list is read with care: at most three more, each state once, nothing unknown', () => {
  const v = Verdict.parse(JSON.stringify({ to: 'nandi', kind: 'quick_command', confidence: 0.9, say: '', command: 'a', lang: 'en',
    more: [part('b'), { do: 'sleep' }, null, 'x', part(''), { ...part('c'), after: 'true' }, part('d', { ask: true }), part('e')], then: ['sleep', 'sleep', 'pc_on', 'dance'] }))
  assert.equal(MORE_MAX, 3)
  assert.deepEqual(v.commands.map(x => [x.command, x.after, x.ask]), [['b', false, false], ['c', true, false], ['d', false, true]])
  assert.deepEqual([v.wants('sleep'), v.wants('pc_on'), v.wants('pc_off')], [true, true, false])
  assert.equal(v.more.length, 5)
  assert.deepEqual(answer('sleep', '', { then: ['sleep'] }).more, [], 'said once is enough')
  assert.deepEqual(Verdict.parse('{"to":"nandi","kind":"chat","confidence":0.9,"more":"b","then":"sleep"}').more, [])
})

// ── the voice door ──────────────────────────────────────────────────────
test('the cards done at the door, "and then you can sleep": she sleeps at once', () => runTest(async (s) => {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap([]))
  const b = doorMode(s, m, clock, () => onScreen())
  b.door.canScreen = true
  m.c.voiceGate = gate({})
  const slept = []
  m.c.sleeper = async (why) => { slept.push(why); await m.c.fallAsleep({ stopVoice: why !== 'then' }) }
  const report = running(b.tl, 'make a report')
  await m.c.handle(said('Nandi clear the screen and then you can sleep', clock.t))
  await s.advanceUntilIdle()
  assert.deepEqual(slept, ['then'], 'a report that still runs does not hold her')
  assert.equal(report.status, 'running')
}))

test('"yes, allow it, and then you can sleep": what he allowed is done first', () => runTest(async (s) => {
  const clock = new Clock()
  const m = makeConductor(s, clock, verdictMap([]))
  const b = doorMode(s, m, clock, () => ({ status: 'ok', say: 'Sending it.', card: { id: 'c1', outcome: 'approved' } }))
  m.c.voiceGate = gate({})
  const slept = []
  m.c.sleeper = async (why) => { slept.push(why); await m.c.fallAsleep({ stopVoice: why !== 'then' }) }
  const send = b.tl.add('send it', 'send it', 'en', { holdS: 0 })
  send.status = 'needs_you'
  m.c.needsYou('Send?', true, { id: 'c1', say: 'Shall I send it?', listen_s: 20, requestId: send.id })
  m.c.tick()
  await s.advanceUntilIdle()
  clock.advance(1)
  m.c.lastUserEnd = -1e9
  await m.c.handle(said('yes, allow it, and then you can sleep', clock.t + 1))
  await s.advanceUntilIdle()
  assert.deepEqual(slept, [])
  b.tl.finish(send, 'done', { answer: 'Sent.' })
  clock.advance(1)
  m.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual(slept, ['then'])
}))

// ── in the PC agent mode ────────────────────────────────────────────────
test('a sentence of the PC agent mode may end it, or put Nandi to sleep', () => runTest(async (s) => {
  const m = make(s, [])
  await m.hear('Nandi, activate my PC agent')
  m.voice.clips.length = 0
  await m.hear('close this window and that was all with the PC')
  const a = last(m.tl.tasks)
  a.then = 'off'
  m.end(a, 'done')
  await s.advanceUntilIdle()
  assert.deepEqual([m.c.pcOn, m.voice.clips, m.sounds], [false, ['pc_off'], []], 'her line, not a sound as well')

  await m.hear('Nandi, activate my PC agent')
  await m.hear('pause the video and go and rest')
  const b = last(m.tl.tasks)
  b.then = 'sleep'
  m.end(b, 'done')
  m.c.tick()
  await s.advanceUntilIdle()
  assert.deepEqual([m.slept, m.sounds], [['then'], []])
  assert.ok(m.c.asleep && !m.c.pcOn)
}))

// ── spec L-042 (pack v31): a sentence that waits is one command ──────────────
test('what follows a waiting command is joined to it: nothing of it is done at once', () => runTest(async (s) => {
  const line = 'Nandi, after the render is through, mute the PC and then lock it'
  const MUTE = act('ubuntu_control.set_volume', 'pc', { mute: 'true' })
  const m = make(s, [[line, answer('quick_command', 'After the render is through, mute the PC.', { action: MUTE, more: [part('Lock the PC', { after: true })] })]])
  const l = await m.hear(line)
  assert.deepEqual(m.texts(), ['After the render is through, mute the PC, then lock the PC'], 'one task')
  const [t] = m.tl.tasks
  assert.deepEqual([t.quick, t.partOf, t.after], [null, '', null], 'never by the quick road, and no part of something')
  assert.equal(t.query(), `After the render is through, mute the PC, then lock the PC\n\n(His exact words: "${line}")`, 'the brain reads his own words beside it')
  assert.deepEqual([l.command, l.more], ['After the render is through, mute the PC, then lock the PC', undefined])
}))

test('a waiting command alone in its line never goes the quick road either', () => runTest(async (s) => {
  const line = 'Nandi, in ten minutes turn off the fan'
  const m = make(s, [[line, answer('quick_command', 'In ten minutes, turn off the fan', { action: FAN })]])
  await m.hear(line)
  assert.deepEqual(m.tl.tasks.map(t => [t.text, t.quick]), [['In ten minutes, turn off the fan', null]], 'that road acts at once')
}))

test('what stands before the waiting stays a task of its own; a stop with a waiting behind it too', () => runTest(async (s) => {
  const line = 'Nandi, turn off the fan, and when Manish comes, tell me and turn on the bedroom light'
  const stop = 'Nandi leave that, and once the copy is done, shut down the PC and then switch off the fan'
  const m = make(s, [[line, answer('quick_command', 'Turn off the fan', { action: FAN,
    more: [part('When Manish comes, tell me', { harmless: false }), part('Turn on the bedroom light', { action: LIGHT })] })],
  [stop, answer('cancel', '', { more: [part('Once the copy is done, shut down the PC', { risk: 'high', harmless: false }), part('Switch off the fan', { after: true, action: FAN })] })]])
  await m.hear(line)
  assert.deepEqual(m.texts(), ['Turn off the fan', 'When Manish comes, tell me, and turn on the bedroom light'])
  assert.deepEqual(m.tl.tasks.map(t => [t.quick?.tool ?? null, t.partOf]), [['home.intent__HassTurnOff', line], [null, line]])
  await m.hear(stop)
  assert.equal(last(m.texts()), 'Once the copy is done, shut down the PC, then switch off the fan')
}))

test('a waiting line with something risky behind it is held; an older pack and ordinary lines are as before', () => {
  const v = (command, more, risk = 'low') => answer('quick_command', command, { risk, more })
  const join = (x, rules = m0) => { x.joinWaiting(c => rules.waits(c)); return [x.command, x.risk, x.commands.map(p => p.command)] }
  const m0 = new LiveRules(pack.words, pack.thresholds)
  assert.deepEqual(join(v('When the copy is finished, tell me', [part('Message Rahul: it is done', { risk: 'high' })])),
    ['When the copy is finished, tell me, and message Rahul: it is done', 'high', []])
  assert.deepEqual(join(v('In ten minutes, mute the PC', [part('Lock the PC', { after: true }), part('Tell me', { after: true })])),
    ['In ten minutes, mute the PC, then lock the PC, then tell me', 'low', []])
  assert.deepEqual(join(v('Turn off the fan', [part('Turn on the bedroom light', { after: true })])), ['Turn off the fan', 'low', ['Turn on the bedroom light']])
  assert.deepEqual(join(v('Turn off the fan', [part('When the copy is finished, tell me')])), ['Turn off the fan', 'low', ['When the copy is finished, tell me']],
    'the waiting is the last: nothing follows it')
  assert.deepEqual(join(v('When the copy is finished, mute the PC', [part('Lock the PC')]), new LiveRules({ ...pack.words, waits: [] }, pack.thresholds)),
    ['When the copy is finished, mute the PC', 'low', ['Lock the PC']], 'an older pack has no such words')
  const states = answer('quick_command', 'Once the copy is done, tell me', { more: [part('Lock the PC')], then: ['sleep'] }).joinWaiting(c => m0.waits(c))
  assert.deepEqual([states.command, states.more], ['Once the copy is done, tell me, and lock the PC', [{ do: 'sleep' }]], 'what the line asks of Nandi herself stays')
})

test('a "cancel" that finds nothing open and names something goes to the brain; a bare one is an "okay"', () => runTest(async (s) => {
  const named = 'Nandi, please cancel that job which waits for Manish'
  const bare = 'Nandi, please just cancel that now, all of it'
  const both = 'Nandi leave that job, and tell me when my next meeting is'
  const m = make(s, [[named, answer('cancel', '')], [bare, answer('cancel', '')],
    [both, answer('cancel', '', { more: [part('When is my next meeting?', { ask: true, harmless: false })] })]])
  const l = await m.hear(named)
  assert.deepEqual(m.texts(), [named], 'the brain keeps the jobs that wait: "okay" alone would be no answer')
  assert.deepEqual([m.tl.tasks[0].quick, l.command, l.risk], [null, named, 'low'])
  assert.ok(!m.voice.clips.includes('cancelled'))
  await m.tl.cancelAll()
  await m.hear(bare)
  assert.deepEqual(m.texts().length, 1, 'nothing named, nothing open: nothing to do')
  await m.hear(both)
  assert.deepEqual(m.texts().slice(1), ['When is my next meeting?'], 'what else the line asks for is done as before')
}))
