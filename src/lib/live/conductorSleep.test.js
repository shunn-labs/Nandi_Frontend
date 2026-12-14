// The agent's tests/test_sleep.py, via the phone's Kotlin ConductorSleepTest.kt: sleep and wake on a
// device that can sleep (the web, like the phone and the Pi). Only your words put Nandi to sleep, the
// listed phrases need the name, Haiku's guesses are asked first, and nothing is acted on while asleep.
// A conductor without a sleeper (the lab, the old rig) is unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMode } from './conductor.js'
import { LiveGate } from './gate.js'
import { LiveRules } from './rules.js'
import { JudgeContext, Verdict } from './types.js'
import { Clock, brainMode, heard, lines, makeConductor, pack, runTest, v, verdictMap } from './test/testRig.js'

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
test('without_the_name_haiku_decides_and_a_sure_sleep_is_asked_first', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['you can go to sleep now', sleepVerdict(0.95)]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('you can go to sleep now'))
  await s.advanceUntilIdle()
  assert.ok(m.judge.calls.length > 0 && m.judge.calls[0].canSleep)
  assert.ok(calls.length === 0 && !m.c.asleep)
  assert.deepEqual(m.voice.clips, ['sleep_ask'])
  await m.c.handle(l('haan'))                                     // "Sir, क्या मैं सो जाऊँ?" → yes
  await s.advanceUntilIdle()
  assert.deepEqual(calls, ['asked'])
  assert.ok(m.c.asleep)
}))

test('no_to_the_sleep_question_keeps_nandi_awake', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['chalo aaram karo', sleepVerdict()]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('chalo aaram karo'))
  await m.c.handle(l('nahi'))
  await s.advanceUntilIdle()
  assert.ok(calls.length === 0 && !m.c.asleep)
  assert.deepEqual(m.voice.clips, ['sleep_ask', 'ok'])
}))

test('no_answer_to_the_sleep_question_keeps_nandi_awake', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['chalo aaram karo', sleepVerdict()]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('chalo aaram karo'))
  await s.advanceUntilIdle()
  assert.ok(m.c.pendingSleep > 0)
  clock.advance(t.sleepConfirmS + 0.1)
  m.c.tick()
  assert.equal(m.c.pendingSleep, 0)
  assert.ok(!m.c.asleep && calls.length === 0)
  assert.ok(noticed(m.c, 'stay awake'))
  await m.c.handle(l('haan'))                                     // too late: just a filler now
  await s.advanceUntilIdle()
  assert.equal(calls.length, 0)
}))

test('moving_on_without_answering_keeps_nandi_awake', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['chalo aaram karo', sleepVerdict()],
    ['Nandi fan chala do', v('nandi', 'quick_command', 0.9, 'Okay sir.', 'turn on the fan')]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('chalo aaram karo'))
  await m.c.handle(l('Nandi fan chala do'))
  await s.advanceUntilIdle()
  assert.ok(calls.length === 0 && !m.c.asleep)
  assert.equal(m.c.pendingSleep, 0)
  assert.deepEqual(m.ex.ran, ['turn on the fan'])
}))

test('an_unsure_sleep_is_neither_asked_nor_done', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['Nandi chalo ab bas', sleepVerdict(th.sleepConf - 0.05)]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('Nandi chalo ab bas'))
  await s.advanceUntilIdle()
  assert.ok(calls.length === 0 && !m.c.asleep && m.voice.clips.length === 0)
  assert.ok(noticed(m.c, 'so jao'))
}))

test('a_sleep_verdict_for_someone_else_is_never_asked', () => runTest(async (s) => {
  const m = make(s, new Clock(), verdictMap([['Nandi, beta ko bolo so jaye', v('person', 'sleep', 0.95)]]))
  const calls = sleepy(m.c)
  await m.c.handle(l('Nandi, beta ko bolo so jaye'))
  await s.advanceUntilIdle()
  assert.ok(calls.length === 0 && m.voice.clips.length === 0)
}))

test('a_command_that_ends_with_so_jao_goes_to_the_brain_then_nandi_sleeps', () => runTest(async (s) => {
  const clock = new Clock()
  const say = 'Okay sir, lights off कर रहा हूँ।'
  const m = make(s, clock, verdictMap([['Nandi lights off karo aur tum bhi so jao',
    new Verdict('nandi', 'quick_command', 0.93, say, 'Turn off the lights', 'hi', 0, {}, true)]]))
  const b = brainMode(s, m, clock)
  const calls = sleepy(m.c)
  await m.c.handle(l('Nandi lights off karo aur tum bhi so jao'))
  await s.advanceUntilIdle()
  assert.deepEqual(b.tl.tasks.map(x => x.text), ['Turn off the lights'])
  assert.equal(b.tl.tasks[0].status, 'waiting')
  assert.deepEqual(calls, ['then'])
  assert.ok(m.c.asleep)
  assert.deepEqual(m.voice.said, [say])                           // the "Okay sir" was not cut
  assert.equal(m.voice.stopped, 0)
}))

test('a_command_with_a_guessed_sleep_is_asked_after_the_command', () => runTest(async (s) => {
  const clock = new Clock()
  const m = make(s, clock, verdictMap([['Nandi fan band karo aur phir aaram se rest kar lena',
    new Verdict('nandi', 'quick_command', 0.9, 'Okay sir.', 'Turn off the fan', 'hi', 0, {}, true)]]))
  const b = brainMode(s, m, clock)
  const calls = sleepy(m.c)
  await m.c.handle(l('Nandi fan band karo aur phir aaram se rest kar lena'))
  await s.advanceUntilIdle()
  assert.equal(b.tl.tasks.length, 1)
  assert.equal(calls.length, 0)
  assert.deepEqual(m.voice.clips, ['sleep_ask'])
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
  for (const schema of [sl.verdictSchema, sl.brainVerdictSchema]) {
    assert.ok(kinds(schema).includes('sleep'))
    assert.ok(schema.required.includes('then_sleep'))
  }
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
  assert.equal(Verdict.parse('{"to":"nandi","kind":"quick_command","then_sleep":true}').thenSleep, true)
  assert.equal(Verdict.parse('{"to":"nandi","kind":"quick_command","then_sleep":"TRUE"}').thenSleep, true)
  assert.equal(Verdict.parse('{"to":"nandi","kind":"quick_command"}').thenSleep, false)
})
