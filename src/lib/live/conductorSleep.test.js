// The agent's tests/test_sleep.py, via the phone's Kotlin ConductorSleepTest.kt: sleep and wake on a
// device that can sleep (the web, like the phone and the Pi). Your words put Nandi to sleep, at once and
// without a question (spec L-029), or five quiet minutes; the listed phrases need the name; nothing is
// acted on while asleep. A conductor without a sleeper (the lab, the old rig) is unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { LiveGate } from './gate.js'
import { parsePack } from './pack.js'
import { LiveRules } from './rules.js'
import { JudgeContext, Verdict } from './types.js'
import { Clock, brainMode, heard, lines, makeConductor, pack, packText, runTest, v, verdictMap } from './test/testRig.js'

const t = pack.timing
const th = pack.thresholds
const rules = new LiveRules(pack.words, pack.thresholds)
const last = xs => xs[xs.length - 1]

const SLEEP_LINES = ['Nandi, you can sleep now', 'Okay Nandi, you can sleep now.', 'Nandi ek kaam karo tum so jao',
  "Nandi let's quit", 'Nandi, shut down.', 'नंदी, अब तुम सो जाओ।', 'नंदी, एक काम करो, तुम सो जाओ।',
  'Hey Nandi, go to sleep.', "Nandi, thank you, that's all for today, you can go to sleep",
  'Nandi abhi ke liye bas, aaram karo', 'Hi Nandi, so jaiye', 'Nandi, quit karo',
  'Okay Nandi, bye bye', 'Nandi, bye for now', 'Okay Nandi, goodbye.', 'नंदी, बाय बाय']
const NEAR_MISSES = ['Nandi PC shut down kar do', 'Nandi shut down the PC', 'Nandi mujhe sona hai', 'Nandi so jao beta',
  'Nandi chup raho', 'Nandi ruko', 'Nandi quiet', 'so jao', 'you can sleep now', 'Nandi bas',
  "Nandi, that's all", 'Nandi sleep timer laga do', 'Nandi laptop ko sleep mode mein daal do',
  'Nandi do you ever sleep?', 'Nandi shut down the Raspberry Pi',
  'Okay bye, rakhta hoon, baad mein baat karte hain', 'bye bye', 'Nandi, say bye to Mummy for me']

const make = (s, clock = new Clock(), verdicts = () => null) => makeConductor(s, clock, verdicts)
const l = (text, at = 1000) => heard(text, at)

/** A device that can sleep: its sleeper puts the conductor to sleep, as the Sleeper does. */
function sleepy(c) {
  const calls = []
  c.sleeper = async (reason) => {
    calls.push(reason)
    await c.fallAsleep({ stopVoice: reason !== 'then' })
  }
  return calls
}

const sleepVerdict = (conf = 0.9) => v('nandi', 'sleep', conf)
const noticed = (c, part) => c.bus.history.some(e => e.kind === 'notice' && String(e.text).includes(part))

// ── the rule ────────────────────────────────────────────────────────────
test('the_listed_phrases_with_the_name_are_sleep', () => {
  for (const x of SLEEP_LINES) assert.ok(rules.isSleep(x), x)
})

test('near_misses_are_never_the_sleep_rule', () => {
  for (const x of NEAR_MISSES) assert.ok(!rules.isSleep(x), x)
})

test('no_sleep_phrase_holds_a_stop_or_busy_word', () => {
  const bad = new Set(['ruko', 'chup', 'stop', 'quiet', 'sona', 'wait', 'cancel'])
  assert.ok(pack.words.sleepPhrases.length > 20)
  for (const p of pack.words.sleepPhrases) {
    assert.ok(!LiveRules.words(p).some(w => bad.has(w)), p)
    assert.ok(!rules.isStop(`Nandi ${p}`), p)
    assert.ok(!rules.isBusyOn(`Nandi ${p}`), p)
  }
})

test('the_name_and_a_listed_phrase_sleep_at_once_without_a_model_call', () => runTest(async (s) => {
  const m = make(s)
  const calls = sleepy(m.c)
  await m.c.handle(l('Nandi ek kaam karo tum so jao'))
  await s.advanceUntilIdle()
  assert.deepEqual(calls, ['rule'])
  assert.ok(m.c.asleep)
  assert.equal(m.judge.calls.length, 0)
  assert.equal(last(lines(m.c)).what, 'sleep')
}))

// ── Haiku's guesses ─────────────────────────────────────────────────────
test('without_the_name_a_sure_haiku_puts_nandi_to_sleep_and_never_asks', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['you can go to sleep now', sleepVerdict(0.95)]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('you can go to sleep now'))
  await s.advanceUntilIdle()
  assert.ok(m.judge.calls.length > 0 && m.judge.calls[0].canSleep)
  assert.deepEqual(calls, ['asked'])
  assert.ok(m.c.asleep)
  assert.deepEqual([m.voice.clips, m.voice.said], [[], []], 'no question (spec L-029); the goodbye is the sleeper\'s')
  assert.equal(last(lines(m.c)).what, 'sleep')
}))

test('by_name_or_while_they_talk_it_needs_no_certainty', () => runTest(async (s) => {
  const verdicts = verdictMap([['Nandi chalo ab bas', sleepVerdict(0.6)], ['थोड़ा सा सो जा', sleepVerdict(0.6)]])
  const named = make(s, new Clock(), verdicts)
  const a = sleepy(named.c)
  await named.c.handle(l('Nandi chalo ab bas'))
  assert.deepEqual(a, ['asked'])
  const talking = make(s, new Clock(), verdicts)
  const b = sleepy(talking.c)
  talking.c.openTalk()
  await talking.c.handle(l('थोड़ा सा सो जा'))
  assert.deepEqual(b, ['asked'])
}))

test('an_unsure_sleep_out_of_the_blue_keeps_nandi_awake_without_a_word', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['chalo ab bas', sleepVerdict(th.sleepConf - 0.05)]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('chalo ab bas'))
  await s.advanceUntilIdle()
  assert.ok(calls.length === 0 && !m.c.asleep)
  assert.deepEqual([m.voice.clips, m.voice.said], [[], []])
  assert.ok(noticed(m.c, 'so jao'))
  assert.equal(last(lines(m.c)).what, 'sleep: not sure, stays awake')
}))

test('a_sleep_verdict_for_someone_else_is_never_done', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['Nandi, beta ko bolo so jaye', v('person', 'sleep', 0.95)]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('Nandi, beta ko bolo so jaye'))
  await s.advanceUntilIdle()
  assert.ok(calls.length === 0 && m.voice.clips.length === 0)
}))

// ── "… and then you can sleep" (spec L-029) ─────────────────────────────
const LIGHT_SLEEP = 'Nandi lights off karo aur tum bhi so jao'
const QUICK = { tool: 'home.intent__HassTurnOff', device: 'home', args: { name: 'light' } }

/** Brain mode, asleep on a word; `verdict`: what Haiku makes of LIGHT_SLEEP. tick(sec): the clock and Live's timers go on. */
async function thenSleep(s, { say = '', action = QUICK, risk = 'low', more = [{ do: 'sleep' }], others = [] } = {}) {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([[LIGHT_SLEEP, new Verdict('nandi', 'quick_command', 0.93, say, 'Turn off the lights', 'hi', 0, {}, false,
    risk, action, '', action ? 'all' : 'none', true, more)], ...others]))
  Object.assign(m, brainMode(s, m, clock))
  m.calls = sleepy(m.c)
  m.clock = clock
  m.tick = async (sec) => {
    for (let i = 0; i < Math.round(sec / 0.25); i++) {
      clock.advance(0.25)
      m.c.tick()
      await s.advanceUntilIdle()
    }
  }
  m.end = (task, status, extra = {}) => m.tl.finish(task, status, extra)
  await m.c.handle(l(LIGHT_SLEEP))
  await s.advanceUntilIdle()
  return m
}

test('a_command_then_sleep_the_command_is_done_first_and_only_the_goodbye_is_said', () => runTest(async (s) => {
  const m = await thenSleep(s)
  assert.deepEqual(m.tl.tasks.map(x => [x.text, x.partOf]), [['Turn off the lights', LIGHT_SLEEP]])
  assert.ok(!m.c.asleep, 'the light first')
  assert.deepEqual([m.voice.clips, m.voice.said], [[], []], 'a quick action: no "okay" before the goodbye')
  assert.deepEqual([last(lines(m.c)).command, last(lines(m.c)).more, last(lines(m.c)).ack], ['Turn off the lights', ['sleep'], 'skipped: answered next'])
  await m.tick(1)
  m.end(m.tl.tasks[0], 'done', { answer: 'Done.' })
  await m.tick(0.25)
  assert.deepEqual(m.calls, ['then'])
  assert.ok(m.c.asleep)
  assert.deepEqual(m.voice.said, [], 'what simply worked needs no words of its own')
  assert.equal(m.rep.box.length, 0)
}))

test('what_did_not_work_is_told_before_nandi_sleeps', () => runTest(async (s) => {
  const m = await thenSleep(s)
  m.judge.reportLine = 'The lights did not answer.'
  await m.tick(1)
  m.end(m.tl.tasks[0], 'error', { error: 'the switch is offline' })
  await m.tick(0.25)
  assert.deepEqual(m.calls, [], 'not yet: he has to hear it')
  await m.tick(6)
  assert.deepEqual(m.voice.said, ['The lights did not answer.'])
  assert.deepEqual(m.calls, ['then'])
}))

test('a_long_one_goes_on_without_her', () => runTest(async (s) => {
  const m = await thenSleep(s, { action: null, say: 'ठीक है।' })
  assert.deepEqual(m.voice.said, ['ठीक है।'], 'it takes a while: he hears that it was taken')
  m.tl.tasks[0].status = 'running'
  await m.tick(t.sleepWaitS - 0.5)
  assert.deepEqual(m.calls, [])
  await m.tick(1)
  assert.deepEqual(m.calls, ['then'])
  assert.equal(m.tl.tasks[0].status, 'running', 'sleep is not "ruko"')
}))

test('while_a_card_asks_him_she_waits_for_that', () => runTest(async (s) => {
  const m = await thenSleep(s, { action: null, risk: 'high' })
  m.c.needsYou('Send the message?', true, { id: 'c1', say: 'Shall I send it?', listen_s: 20 })
  await m.tick(t.sleepWaitS + 4)
  assert.deepEqual(m.calls, [])
  assert.ok(m.voice.said.includes('Shall I send it?'))
  m.c.needsYou('Send the message?', false, { id: 'c1', outcome: 'approved' })
  m.end(m.tl.tasks[0], 'done', { answer: 'Sent.' })
  await m.tick(1)
  assert.deepEqual(m.calls, ['then'])
}))

test('one_more_command_before_she_sleeps_is_done_too', () => runTest(async (s) => {
  const fan = new Verdict('nandi', 'quick_command', 0.9, '', 'Turn off the fan', 'hi', 0, {}, false, 'low', QUICK, '', 'all', true)
  const m = await thenSleep(s, { others: [['aur fan bhi', fan]] })
  await m.tick(2)
  await m.c.handle(l('aur fan bhi', m.clock.t))
  m.end(m.tl.tasks[0], 'done', { answer: 'Done.' })
  await m.tick(1)
  assert.deepEqual(m.calls, [], 'the fan still runs')
  m.end(m.tl.tasks[1], 'done', { answer: 'Done.' })
  await m.tick(0.25)
  assert.deepEqual(m.calls, ['then'])
}))

test('anything_else_he_says_to_nandi_meanwhile_keeps_her_awake_other_talk_does_not', () => runTest(async (s) => {
  const m = await thenSleep(s, { others: [['kya time hua?', v('nandi', 'question', 0.9, 'Nine.')]] })
  await m.c.handle(l('Rahul, chai lao', m.clock.t))               // (unclear: not for Nandi)
  assert.ok(m.c.sleepSoon != null)
  await m.c.handle(l('kya time hua?', m.clock.t))
  assert.equal(m.c.sleepSoon, null)
  m.end(m.tl.tasks[0], 'done', { answer: 'Done.' })
  await m.tick(t.sleepWaitS + 1)
  assert.deepEqual(m.calls, [])
}))

test('without_the_brain_a_command_then_sleep_works_as_it_did', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([[LIGHT_SLEEP, Verdict.parse(
    '{"to":"nandi","kind":"quick_command","confidence":0.93,"say":"Okay.","command":"turn off the lights","lang":"hi","then_sleep":true}')]]))
  const calls = sleepy(m.c)
  await m.c.handle(l(LIGHT_SLEEP))
  await s.advanceUntilIdle()
  assert.deepEqual(m.ex.ran, ['turn off the lights'])
  assert.deepEqual(calls, ['then'])
}))

// ── by herself, after quiet minutes (spec L-029) ────────────────────────
const QUIET = pack.timing.idleSleepS

/** Awake, nothing going on. go(sec): time passes, the timers run. */
function idling(s, { brain = true, verdicts = [] } = {}) {
  const clock = new Clock()
  const m = make(s, clock, verdictMap(verdicts))
  if (brain) Object.assign(m, brainMode(s, m, clock))
  m.calls = sleepy(m.c)
  m.clock = clock
  m.c.wake('word')
  m.go = async (sec) => {
    for (let i = 0; i < Math.round(sec); i++) {
      clock.advance(1)
      m.c.tick()
      await s.advanceUntilIdle()
    }
  }
  return m
}

test('five_quiet_minutes_and_she_sleeps_without_a_word', () => runTest(async (s) => {
  assert.equal(QUIET, 300)
  const m = idling(s)
  await m.go(QUIET - 1)
  assert.deepEqual(m.calls, [])
  await m.go(2)
  assert.deepEqual(m.calls, ['idle'])
  assert.deepEqual([m.voice.said, m.voice.clips], [[], []])
}))

test('what_he_says_to_nandi_starts_the_minutes_again_other_talk_does_not', () => runTest(async (s) => {
  const m = idling(s, { verdicts: [['Nandi kya time hua?', v('nandi', 'question', 0.9, 'Nine.')]] })
  await m.go(200)
  await m.c.handle(l('Nandi kya time hua?', m.clock.t))
  for (let i = 0; i < 10; i++) {                                  // … and then he talks with somebody else all the time
    await m.go(29)
    assert.deepEqual(m.calls, [], `${i}`)
    await m.c.handle(l('Rahul, idhar aa', m.clock.t))
  }
  await m.go(12)
  assert.deepEqual(m.calls, ['idle'])
}))

test('the_minutes_stand_still_while_something_is_open', () => runTest(async (s) => {
  const open = {
    'a task runs': (m) => { const x = m.tl.add('make a report', 'make a report', 'en', { holdS: 0 }); x.status = 'running'; return () => m.tl.finish(x, 'cancelled', { notify: false }) },
    'a card asks him': (m) => { m.c.cardAsked = { id: 'c1', words: 'x', from: 0, until: Infinity, listenS: 20 }; return () => { m.c.cardAsked = null } },
    'a plan is dictated': (m) => { m.c.startDictation('a plan'); m.c.finishing = true; return () => { m.c.finishing = false; m.c.endDictation() } },
    'he is in a meeting': (m) => { m.c.setBusy(true); m.c.busyLast = Infinity; return () => m.c.setBusy(false) },
    'she speaks': (m) => { m.voice.speaking = true; return () => { m.voice.speaking = false; m.c.onVoiceChange(false) } },
  }
  for (const [what, start] of Object.entries(open)) {
    const m = idling(s)
    const over = start(m)
    await m.go(QUIET + 60)
    assert.deepEqual(m.calls, [], what)
    over()
    await m.go(QUIET - 5)
    assert.deepEqual(m.calls, [], `${what}: from the start again`)
    await m.go(10)
    assert.deepEqual(m.calls, ['idle'], what)
  }
}))

test('a_sentence_he_is_saying_is_waited_for_a_tv_is_not', () => runTest(async (s) => {
  const m = idling(s)
  await m.go(QUIET - 1)
  m.c.onUserTalking(true)
  await m.go(10)
  assert.deepEqual(m.calls, [])
  await m.go(15)
  assert.deepEqual(m.calls, ['idle'], 'somebody who never stops does not hold her')
}))

test('no_minutes_in_the_pack_or_none_wanted_she_stays_awake', () => runTest(async (s) => {
  const m = idling(s)
  m.c.idleSleepS = 0
  await m.go(QUIET * 3)
  assert.deepEqual(m.calls, [])
  assert.equal(parsePack(packText.replace('"idle_sleep_min": 5,', '')).timing.idleSleepS, 0, 'an older pack: never by herself')
}))

// ── asleep ──────────────────────────────────────────────────────────────
test('asleep_nothing_heard_is_acted_on', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['Nandi lights off', v('nandi', 'quick_command', 0.95, 'Okay sir.', 'lights off')]]))
  sleepy(m.c)
  await m.c.handle(l('Nandi so jao'))
  await s.advanceUntilIdle()
  m.voice.speaking = true
  m.c.onPartial('Nandi ruko ruko')
  await m.c.handle(l('Nandi lights off'))
  await s.advanceUntilIdle()
  assert.equal(m.judge.calls.length, 0)
  assert.equal(m.voice.stopped, 0)
}))

test('a_verdict_that_comes_back_after_sleep_is_dropped', () => runTest(async (s) => {
  const m = make(s)
  const c = m.c
  c.judge = {                                                     // e.g. the Sleep button on the page meanwhile
    lastError: '',
    async judge() {
      await c.fallAsleep()
      return v('nandi', 'quick_command', 0.95, 'Okay sir.', 'lights off')
    },
    async tidy() { return null },
  }
  sleepy(c)
  await c.handle(l('Nandi lights off kar do'))
  await s.advanceUntilIdle()
  assert.equal(m.ex.ran.length, 0)
  assert.equal(last(lines(c)).what, 'asleep before the answer came')
}))

test('sleep_keeps_a_dictated_plan_and_never_cancels_tasks', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi mujhe kal ka plan likhwana hai', v('nandi', 'long_plan', 0.95, 'हाँ sir')]]))
  const b = brainMode(s, m, clock)
  sleepy(m.c)
  const running = b.tl.add('send the report to Rahul', 'send the report to Rahul', 'en', { holdS: 0 })
  running.status = 'running'
  await m.c.handle(l('Nandi mujhe kal ka plan likhwana hai'))
  await s.advanceUntilIdle()
  assert.equal(m.c.mode, LiveMode.DICTATION)
  await m.c.handle(l('subah gym jaana hai'))
  await m.c.handle(l('Nandi so jao'))
  await s.advanceUntilIdle()
  assert.ok(m.c.asleep)
  assert.equal(m.c.mode, LiveMode.IDLE)
  assert.equal(m.judge.tidyCalls.length, 0)                       // no Haiku for the plan
  assert.ok(m.store.notes().some(n => n.name.endsWith('.md')))
  assert.equal(running.status, 'running')                         // sleep is not "ruko"
  assert.ok(b.tl.tasks.some(x => x.text.startsWith('I dictated this to you, starting with: "Nandi mujhe kal ka plan likhwana hai"')))
}))

// ── waking ──────────────────────────────────────────────────────────────
test('waking_opens_a_conversation_and_skips_the_wake_word_line', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['lights off kar do', v('nandi', 'quick_command', 0.6, 'Okay sir.', 'turn off the lights')]]))
  sleepy(m.c)
  await m.c.handle(l('Nandi so jao'))
  await s.advanceUntilIdle()
  m.c.wake('word')
  assert.ok(!m.c.asleep && m.c.mode === LiveMode.TALKING)
  await m.c.handle(l('Hey Nandi.'))                               // the wake word, replayed from before the wake
  await m.c.handle(l('lights off kar do'))                        // no name needed: a conversation is open
  await s.advanceUntilIdle()
  assert.ok(!m.voice.clips.includes('presence'))
  assert.deepEqual(m.judge.calls.map(x => x.line), ['lights off kar do'])
  assert.deepEqual(m.ex.ran, ['turn off the lights'])
  const ls = lines(m.c)
  assert.equal(ls[ls.length - 2].what, 'the wake word (the chime answered it)')
}))

test('a_wake_word_with_a_command_in_one_breath_is_acted_on', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['Hey Nandi, lights off kar do', v('nandi', 'quick_command', 0.95, 'Okay sir.', 'turn off the lights')]]))
  sleepy(m.c)
  await m.c.handle(l('Nandi so jao'))
  await s.advanceUntilIdle()
  m.c.wake('word')
  await m.c.handle(l('Hey Nandi, lights off kar do'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.ex.ran, ['turn off the lights'])
}))

test('a_button_wake_answers_a_bare_hey_nandi_as_presence', () => runTest(async (s) => {
  const m = make(s)
  sleepy(m.c)
  await m.c.handle(l('Nandi so jao'))
  await s.advanceUntilIdle()
  m.c.wake('manual')                                              // no wake word was said: "Hey Nandi?" is a real question
  await m.c.handle(l('Hey Nandi?'))
  await s.advanceUntilIdle()
  assert.deepEqual(m.voice.clips, ['presence'])
}))

// ── a conductor that never sleeps ───────────────────────────────────────
test('without_a_sleeper_live_never_sleeps', () => runTest(async (s) => {
  // no sleeper (the lab, the old rig; the phone's "the_pc_never_sleeps"): "Nandi so jao" is an ordinary line for Haiku
  const m = make(s, new Clock(), verdictMap([['Nandi so jao', v('nandi', 'chat', 0.9, 'Okay sir.')]]))
  await m.c.handle(l('Nandi so jao'))
  await s.advanceUntilIdle()
  assert.ok(!m.c.asleep)
  assert.equal(m.judge.calls.length, 1)
  assert.ok(!m.judge.calls[0].canSleep)
}))

test('the_instructions_without_sleep_are_unchanged', () => {
  const reply = 'Reply with the JSON object only.\n'
  const sl = pack.sleep
  for (const [base, sleep] of [[pack.judge.system, sl.system], [pack.brain.system, sl.brainSystem]]) {
    assert.ok(base.endsWith(reply))
    assert.ok(sleep.startsWith(base.slice(0, -reply.length)) && sleep.endsWith(reply))
    assert.ok(sleep.includes('kind "sleep"'))
    assert.ok(!base.includes('kind "sleep"'))
  }
  const kinds = schema => schema.properties.kind.enum
  for (const schema of [pack.judge.verdictSchema, pack.brain.verdictSchema]) {
    assert.ok(!kinds(schema).includes('sleep'))
    assert.ok(!('then_sleep' in schema.properties))
  }
  for (const schema of [sl.verdictSchema, sl.brainVerdictSchema]) assert.ok(kinds(schema).includes('sleep'))
  assert.ok(sl.verdictSchema.required.includes('then_sleep'), 'the test build says it with a field')
  assert.ok(!('then_sleep' in sl.brainVerdictSchema.properties), 'brain mode: the last entry of `more` (spec L-029)')
  const ctx = new JudgeContext({ mode: 'idle', sinceNandiSpoke: null, nandiLastSaid: '', commandRunning: false, recent: [],
    line: 'hello', canSleep: true })
  assert.equal(ctx.render(), 'mode: idle\nnandi_last_spoke: never\ncommand_running: no\nrecent:\n(nothing)\nNEW LINE: "hello"')
})

// ── results while asleep ────────────────────────────────────────────────
test('results_told_while_asleep_use_no_haiku', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock)
  const b = brainMode(s, m, clock)
  assert.ok(!b.rep.asleep)                                        // off unless the sleeper says so
  b.rep.asleep = true
  const a = b.tl.add('lights off', 'lights off', 'en', { holdS: 0 })
  const f = b.tl.add('fan off', 'fan off', 'en', { holdS: 0 })
  a.status = 'done'
  a.answer = 'Lights are off, sir.'
  f.status = 'error'
  f.error = 'the fan is offline'
  const said = await b.rep.compose([a, f], 'en', false)
  assert.equal(m.judge.reports.length, 0)
  assert.ok(said.startsWith('Lights are off, sir.'), said)
  assert.ok(said.includes('did not work'), said)
}))

// ── the gate after a wake ───────────────────────────────────────────────
test('the_gate_starts_clean_after_a_wake', () => {
  const vad = {
    resets: 0,
    n: 0,
    feed(frame) {
      this.n += frame.length
      const out = []
      while (this.n >= 512) { this.n -= 512; out.push(0.9) }
      return out
    },
    reset() { this.resets++ },
  }
  const g = new LiveGate({ vad, prerollMs: t.prerollMs, hangMs: t.hangMs, echoTailS: t.echoTailS, clock: () => 0 })
  const loud = new Int16Array(160).fill(0x4000)
  for (let i = 0; i < 20; i++) g.feed(loud)
  assert.ok(g.isOpen)
  g.reset(-45)
  assert.ok(!g.isOpen)
  assert.equal(g.noiseDb, -45)
  assert.equal(vad.resets, 1)
})

// ── the judge's request (phone: LiveNet ClaudeJudge's prompt choice) ────
test('a_device_that_can_sleep_gets_the_sleep_instructions', async () => {
  const { judgeRequest } = await import('./types.js')
  const ctx = (canSleep, tasks) => new JudgeContext({ mode: 'idle', line: 'hello', canSleep, tasks })
  assert.equal(judgeRequest(pack, ctx(false, null)).system, pack.judge.system)
  assert.equal(judgeRequest(pack, ctx(false, '')).system, pack.brain.system)
  assert.equal(judgeRequest(pack, ctx(true, null)).system, pack.sleep.system)
  assert.equal(judgeRequest(pack, ctx(true, null)).schema, pack.sleep.verdictSchema)
  assert.equal(judgeRequest(pack, ctx(true, '')).system, pack.sleep.brainSystem)
  assert.equal(judgeRequest(pack, ctx(true, '')).schema, pack.sleep.brainVerdictSchema)
  assert.equal(Verdict.parse('{"to":"nandi","kind":"quick_command","then_sleep":true}').wants('sleep'), true)
  assert.equal(Verdict.parse('{"to":"nandi","kind":"quick_command","then_sleep":"TRUE"}').wants('sleep'), true)
  assert.equal(Verdict.parse('{"to":"nandi","kind":"quick_command"}').wants('sleep'), false)
})
