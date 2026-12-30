// Kotlin LiveRulesTest.kt: the pack, and the rules against every answer the agent's Python gave
// (test/rule-cases.json, one subtest per case).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pyRound } from './pyfmt.js'
import { LiveRules, Similarity } from './rules.js'
import { JudgeContext, Tidy, Verdict, judgeRequest } from './types.js'
import { parsePack } from './pack.js'
import { cases, pack, packText } from './test/testRig.js'

const rules = new LiveRules(pack.words, pack.thresholds)

test('pack_reads_the_agents_numbers', () => {
  assert.equal(pack.version, 28)                                  // 3: sleep (2026-12-11); 4: risk + link ping; 5: persona + line versions; 6: brain-less rule reworded; 7: a command naming where is not dictation (2026-12-14); 8: voice ID (2026-12-16); 9: short, batched reports (2026-12-17); 10: the voice door (2026-12-18); 11: dictation ends when he says so (2026-12-18); 12: quicker turns (2026-12-19); 13: Dak offers (2026-12-20); 14: cards asked aloud (2026-12-23); 15: three roads, day 1 — the phone and WhatsApp are not risky words by themselves, a task's own speed marks (2026-12-26); 16: early judge on stable partial words, short acks, clips.job_started, verbatim 12 (2026-12-26); 17: Chetana picks the quick action — `action` in both brain verdicts, the brain's QUICK ACTIONS list in the judge's context (2026-12-26); 18: four tasks at once — `effort` in both brain verdicts, brain.timing.max_running (2026-12-26); 19: a quick action only for his whole line — `covers` in both brain verdicts (2026-12-26); 20: bursts, short acks, the long road by the work (2026-12-26); 21: the PC agent mode (2026-12-27); 22: the cards on his screen (2026-12-29); 23: dictated plans are written in English (2026-12-29); 24: hearing him from farther away — volume, languages, cut sentences, the unsure voice, `harmless` in both brain verdicts (2026-12-30); 25: several things in one line, sleep without asking, five quiet minutes (2026-12-30); 26: more ways to answer a Dak offer, now that it says what came (2026-12-30); 27: whom a line was for, by rule — words.whom instead of two phrase lists (2026-12-30); 28: the line he means — words.back, judge.find_* (2026-12-31)
  assert.equal(pack.hash.length, 12)
  assert.equal(pack.models.stt, 'scribe_v3_live')
  assert.equal(pack.models.judge, 'claude-haiku-5-5')
  assert.equal(pack.timing.hangMs, 700)
  assert.equal(pack.thresholds.idleConf, 0.75)
  assert.ok(pack.words.name.has('nandi') && pack.words.name.has('नंदी'))
  assert.ok(pack.clips.presence.length >= 2)
  assert.equal(pack.judge.verdictSchema.type, 'object')
  assert.ok(pack.judge.system.length > 1000)
  // pack v3: a device that can sleep
  assert.equal(pack.timing.wakePrerollMs, 2000)
  assert.equal(pack.thresholds.sleepConf, 0.85)
  assert.ok(pack.words.sleepPhrases.includes('so jao') && pack.words.sleepPhrases.includes('bye bye'))
  assert.ok(pack.words.sleepFillers.includes('ek kaam karo'))
  assert.equal(pack.clips.sleep[0], 'Okay sir.')
  const s = pack.sleep
  assert.ok(s.system.length > pack.judge.system.length && s.brainSystem.length > pack.brain.system.length)
  assert.equal(s.verdictSchema.type, 'object')
})

test('the_voice_door_takes_only_a_stop_that_names_something', () => {
  // spec L-013: "stop the WhatsApp one" goes to the brain's voice door; "ruko", "stop it" stay Live's own stop
  const noTarget = pack.brain.voiceDoor.noTargetWords
  assert.ok(cases.stop_target.length >= 15)
  for (const c of cases.stop_target) {
    assert.equal(rules.isStop(c.text), c.is_stop, `is_stop: ${c.text}`)
    assert.deepEqual(rules.stopTarget(c.text, noTarget), c.target, `stop_target: ${c.text}`)
  }
})

test('an_older_pack_without_the_sleep_section_still_loads', () => {
  const root = JSON.parse(packText)
  const v2 = {}
  for (const [k, v] of Object.entries(root)) {
    if (k === 'sleep' || k === 'clap') continue
    v2[k] = ['timing', 'thresholds', 'words'].includes(k)
      ? Object.fromEntries(Object.entries(v).filter(([key]) => !key.startsWith('sleep') && !key.startsWith('wake') && key !== 'own_voice_tail_s'))
      : v
  }
  const p = parsePack(JSON.stringify(v2))
  assert.equal(p.sleep, null)
  assert.equal(p.timing.wakePrerollMs, 2000)
  assert.equal(p.words.sleepPhrases.length, 0)
  assert.equal(new LiveRules(p.words, p.thresholds).isSleep('Nandi so jao'), false)
})

test('every_rule_answers_like_the_python', async (t) => {
  const lines = cases.lines
  assert.ok(lines.length >= 80)
  for (const c of lines) {
    await t.test(c.text, () => {
      const text = c.text
      assert.equal(LiveRules.norm(text), c.norm, `norm: ${text}`)
      assert.equal(rules.wordCount(text), c.word_count, `word_count: ${text}`)
      assert.deepEqual(rules.withoutName(text), c.without_name, `without_name: ${text}`)
      assert.equal(rules.hasName(text), c.has_name, `has_name: ${text}`)
      assert.equal(rules.isFiller(text), c.is_filler, `is_filler: ${text}`)
      assert.equal(rules.isStop(text), c.is_stop, `is_stop: ${text}`)
      assert.equal(rules.isPresence(text), c.is_presence, `is_presence: ${text}`)
      assert.equal(rules.isDictationEnd(text), c.is_dictation_end, `is_dictation_end: ${text}`)
      assert.equal(rules.isRemoveLast(text), c.is_remove_last, `is_remove_last: ${text}`)
      assert.equal(rules.isCancelPlan(text), c.is_cancel_plan, `is_cancel_plan: ${text}`)
      assert.equal(rules.isBusyOn(text), c.is_busy_on, `is_busy_on: ${text}`)
      assert.equal(rules.isBusyOff(text), c.is_busy_off, `is_busy_off: ${text}`)
      assert.equal(rules.isNotForYou(text), c.is_not_for_you, `is_not_for_you: ${text}`)
      assert.equal(rules.isWasForYou(text), c.is_was_for_you, `is_was_for_you: ${text}`)
      assert.equal(rules.yesNo(text), c.yes_no, `yes_no: ${text}`)
      assert.equal(rules.isSleep(text), c.is_sleep, `is_sleep: ${text}`)
      assert.equal(rules.endsWithSleep(text), c.ends_with_sleep, `ends_with_sleep: ${text}`)
    })
  }
  assert.ok(lines.filter(c => c.is_sleep).length >= 15)
})

test('dictation_ends_when_he_says_so', async (t) => {               // spec L-014 (pack v11)
  assert.ok(cases.dictation_end.length >= 15)
  assert.equal(pack.thresholds.dictationEndMaxWords, 12)
  for (const c of cases.dictation_end) {
    await t.test(c.text, () => {
      assert.equal(rules.isDictationEnd(c.text), c.end, `end: ${c.text}`)
      assert.equal(rules.dictationEndAsk(c.text), c.ask, `ask: ${c.text}`)
      assert.equal(rules.isMore(c.text), c.more, `more: ${c.text}`)
    })
  }
  // the four closings of his 2026-12-18 test that the 5-word rule missed or took
  assert.equal(rules.isDictationEnd('No, that\'s it. इतना ही बोलना था।'), true)
  assert.equal(rules.isDictationEnd('Yeah, that\'s it complete. Please note that.'), true)
  assert.equal(rules.isDictationEnd('Nandi? Are you note that point?'), false)
  assert.equal(rules.isDictationEnd('யா, தட்ஸ் இட். நாட் மோர் தான் தட்.'), false)   // English in Tamil letters: no list can match it
  // an older pack without the closers keeps the short-line rule
  const old = parsePack({ ...JSON.parse(packText), words: Object.fromEntries(Object.entries(JSON.parse(packText).words).filter(([k]) => k !== 'dictation_end_tail' && k !== 'more')) })
  const oldRules = new LiveRules(old.words, old.thresholds)
  assert.equal(oldRules.isDictationEnd('bas'), true)
  assert.equal(oldRules.isMore('more'), false)
})

test('echo_scores_match_rapidfuzz', async (t) => {
  for (const c of cases.echo) {
    await t.test(c.heard, () => {
      const score = rules.echoScore(c.heard, c.spoken)
      assert.equal(pyRound(score, 3), c.score, `score: ${c.heard}`)
      assert.equal(rules.isEcho(c.heard, c.spoken), c.is_echo, `is_echo: ${c.heard}`)
    })
  }
})

test('judge_input_renders_like_the_python', async (t) => {
  for (const c of cases.context) {
    await t.test(c.line, () => {
      const ctx = new JudgeContext({
        mode: c.mode, sinceNandiSpoke: c.since_nandi_spoke, nandiLastSaid: c.nandi_last_said,
        commandRunning: c.command_running, recent: c.recent, line: c.line,
      })
      assert.equal(ctx.render(), c.rendered)
    })
  }
})

test('partial_ratio_edges', () => {
  assert.equal(Similarity.partialRatio('abc', 'xxabcxx'), 100.0)
  assert.equal(Similarity.partialRatio('', 'abc'), 0.0)
  assert.equal(Similarity.partialRatio('', ''), 100.0)
  // longer than 64 code points (Kotlin's bit-parallel limit): the same answer
  const long = 'a'.repeat(70) + 'b'
  assert.equal(Similarity.partialRatio(long, `zz${long}`), 100.0)
})

test('verdict_and_tidy_parse', () => {
  const v = Verdict.parse('{"to":"nandi","kind":"quick_command","confidence":0.9,"say":"Okay sir.","command":"lights off","lang":"mixed"}',
    900, { in: 5 })
  assert.equal(v.to, 'nandi')
  assert.equal(v.confidence, 0.9)
  assert.equal(v.command, 'lights off')
  assert.equal(Verdict.parse('not json', 0, {}), null)
  const missing = Verdict.parse('{}', 0, {})
  assert.equal(missing.to, 'unclear')
  assert.equal(missing.kind, 'none')
  assert.equal(missing.lang, 'en')
  const t = Tidy.parse('{"title":"Tomorrow","points":["gym","review"],"say":"Sir, 2 points."}')
  assert.deepEqual(t.points, ['gym', 'review'])
})

test('verdict_action_is_read_as_the_pack_schema_sends_it', () => {
  // spec L-020: the judge's pick of a listed quick action. The pack's schema sends args as [{ name, value }] text pairs
  // (structured outputs allow no free-form object); the core carries them as an object name → text.
  const base = '"to":"nandi","kind":"quick_command","confidence":0.9,"say":"","command":"Set the PC volume to 30","lang":"en","risk":"low"'
  const v = Verdict.parse(`{${base},"action":{"tool":"ubuntu_control.set_volume","device":"pc","args":[{"name":"percent","value":"30"}]}}`)
  assert.deepEqual(v.action, { tool: 'ubuntu_control.set_volume', device: 'pc', args: { percent: '30' } })
  assert.deepEqual([v.to, v.kind, v.command, v.risk, v.confidence], ['nandi', 'quick_command', 'Set the PC volume to 30', 'low', 0.9], 'nothing else changes')
  assert.equal(Verdict.parse(`{${base},"action":null}`).action, null)
  assert.equal(Verdict.parse(`{${base}}`).action, null, 'an older pack: no field')
  assert.equal(Verdict.parse(`{${base},"action":{"device":"pc","args":[]}}`).action, null, 'no tool: no action')
  assert.equal(Verdict.parse(`{${base},"action":{"tool":"","device":"pc","args":[]}}`).action, null)
  assert.equal(Verdict.parse(`{${base},"action":"ubuntu_control.set_volume"}`).action, null, 'not an object')
  assert.equal(Verdict.parse(`{${base},"action":["ubuntu_control.set_volume"]}`).action, null)
  // args as an object (a hand-written verdict, a port): plain values as text, nested ones and nulls dropped
  assert.deepEqual(Verdict.parse(`{${base},"action":{"tool":"android.set_volume","device":"phone",`
    + '"args":{"percent":50,"stream":"media","on":true,"deep":{"a":1},"none":null}}}').action,
  { tool: 'android.set_volume', device: 'phone', args: { percent: '50', stream: 'media', on: 'true' } })
  // a pair without a name is skipped, one without a value is ""; a missing device is ""
  assert.deepEqual(Verdict.parse(`{${base},"action":{"tool":"home.intent__HassTurnOn",`
    + '"args":[{"name":"name","value":"lights"},{"value":"x"},"junk",{"name":"area"}]}}').action,
  { tool: 'home.intent__HassTurnOn', device: '', args: { name: 'lights', area: '' } })
  assert.deepEqual(Verdict.parse(`{${base},"action":{"tool":"ubuntu_control.now_playing","device":"pc"}}`).action,
    { tool: 'ubuntu_control.now_playing', device: 'pc', args: {} }, 'no args at all: an empty object')
  assert.equal(new Verdict('nandi', 'quick_command', 0.9, '', 'lights off', 'en').action, null, 'a verdict made in code has none')
})

test('verdict_effort_is_one_of_the_pack_levels_or_nothing', () => {
  // spec L-021: the judge says how hard the brain should work, from his words; the core keeps only the pack's three levels
  const base = '"to":"nandi","kind":"quick_command","confidence":0.9,"say":"","command":"Turn off the fan","lang":"en","risk":"low","action":null'
  const v = Verdict.parse(`{${base},"effort":"quick"}`)
  assert.equal(v.effort, 'quick')
  assert.deepEqual([v.to, v.kind, v.command, v.risk, v.action, v.confidence], ['nandi', 'quick_command', 'Turn off the fan', 'low', null, 0.9], 'nothing else changes')
  assert.equal(Verdict.parse(`{${base},"effort":"auto"}`).effort, 'auto')
  assert.equal(Verdict.parse(`{${base},"effort":"deep"}`).effort, 'deep')
  assert.equal(Verdict.parse(`{${base},"effort":"QUICK"}`).effort, 'quick', 'any case')
  assert.equal(Verdict.parse(`{${base},"effort":" Deep "}`).effort, 'deep')
  assert.equal(Verdict.parse(`{${base},"effort":"medium"}`).effort, '', 'not a level: nothing (auto)')
  assert.equal(Verdict.parse(`{${base}}`).effort, '', 'an older pack: no field')
  assert.equal(Verdict.parse(`{${base},"effort":null}`).effort, '')
  assert.equal(Verdict.parse(`{${base},"effort":3}`).effort, '', 'not text')
  assert.equal(new Verdict('nandi', 'quick_command', 0.9, '', 'lights off', 'en').effort, '', 'a verdict made in code has none')
})

test('the_judge_context_carries_the_brains_quick_actions_before_recent', () => {
  // spec L-020: the list sits in the USER context (it changes; the system text is cached), after the brain line and before recent
  const text = 'QUICK ACTIONS (one per line: domain.tool on devices — label; args):\n- ubuntu_control.set_volume on pc — set the PC volume; args: percent int 0-100 (required)'
  const ctx = new JudgeContext({ mode: 'idle', line: 'PC ka volume 30', tasks: 'none', quickActions: text })
  assert.equal(ctx.render(), `mode: idle\nnandi_last_spoke: never\ncommand_running: no\nbrain: connected\ntasks: none\nquick_actions:\n${text}\nrecent:\n(nothing)\nNEW LINE: "PC ka volume 30"`)
  const withEarlier = new JudgeContext({ mode: 'idle', line: 'x', tasks: 'none', earlier: ['owner: hi'], quickActions: text })
  assert.ok(withEarlier.render().includes(`earlier_in_chat (before this conversation, oldest first):\nowner: hi\nquick_actions:\n${text}\nrecent:`))
  for (const none of ['', '  \n', null, undefined]) {
    assert.equal(new JudgeContext({ mode: 'idle', line: 'hello', quickActions: none }).render(),
      'mode: idle\nnandi_last_spoke: never\ncommand_running: no\nrecent:\n(nothing)\nNEW LINE: "hello"', `none known (${JSON.stringify(none)}): unchanged`)
  }
  const long = new JudgeContext({ mode: 'idle', line: 'x', quickActions: 'a'.repeat(7000) }).render()
  assert.ok(long.includes(`quick_actions:\n${'a'.repeat(6000)}\nrecent:`), 'cut at 6000 code points')
})

test('the_judge_reads_the_line_with_its_known_mishearings_put_right', () => {
  // spec L-031: his words as heard stay in `line` (the brain prepares his memory for those)
  const ctx = new JudgeContext({ mode: 'idle', line: 'Open Brinki.', read: 'Open Bhringi.' })
  assert.equal(ctx.render(), 'mode: idle\nnandi_last_spoke: never\ncommand_running: no\nrecent:\n(nothing)\nNEW LINE: "Open Bhringi."')
  assert.equal(judgeRequest(pack, ctx).line, 'Open Brinki.')
  for (const none of ['', null, undefined]) assert.ok(new JudgeContext({ mode: 'idle', line: 'x', read: none }).render().endsWith('NEW LINE: "x"'))
})

test('risky_commands_by_the_pack_word_list', () => {
  const r = new LiveRules(pack.words, pack.thresholds)
  for (const c of ['Call Papa', "Send Rahul a WhatsApp: I'm running late", 'Delete the file report.pdf', 'Shut down the PC',
    'Pay the electricity bill', 'Email the budget to Amit', 'Restart my laptop']) assert.ok(r.isRisky(c), c)
  for (const c of ['Turn off the lights', 'What will the weather be like tomorrow?', 'Set an alarm for 06:00 tomorrow',
    'Play some music', 'Open YouTube', 'Set the volume to 30',
    // L-018: the device's name alone does not hold a command; the verbs still do
    'Open WhatsApp on my phone', "What's my phone's battery", 'Torch on on my phone']) assert.ok(!r.isRisky(c), c)
  for (const c of ['Call Mummy on WhatsApp', 'Send a WhatsApp to Ravi', 'Delete the photos on my phone']) assert.ok(r.isRisky(c), c)
})

test('without_a_name_or_earlier_chat_the_context_is_unchanged', () => {
  const ctx = new JudgeContext({ mode: 'idle', line: 'hello', ownerName: '  ', earlier: [] })
  assert.equal(ctx.render(), 'mode: idle\nnandi_last_spoke: never\ncommand_running: no\nrecent:\n(nothing)\nNEW LINE: "hello"')
})

test('whom_a_line_was_for', () => {                                 // spec L-035
  const say = { nandi: ['I was talking to you.', 'नहीं, मैं तुमसे ही बात कर रहा था।', 'that was meant for you', 'अरे, वो तुम्हारे लिए ही था।', "It wasn't for anyone else, it was for you.",
    'I meant you, not him.', 'tumhe hi bola tha', 'मैं किसी और से बात नहीं कर रहा था।', 'नहीं मैं तुमसे बोल रहा था'],
  not_nandi: ["I wasn't talking to you, Nandi.", "Not you, I'm talking to Rahul.", 'Oh sorry, that was for my friend, not for you.', 'तुम नहीं, मैं फोन पर था।', 'नंदी, वो मैं किसी और को बोल रहा था।',
    'Arre, wo to main papa se bol raha tha.', 'मैं तुम्हें थोड़ी बोल रहा था।', 'No, that was for somebody else.', "Ignore that, I was talking to myself."],
  // … and what is something else: a command with it, what she did wrong, things for somebody, a question, what he told a third one
  '': ['I was talking to you, turn on the fan', 'मैं तुमसे बोल रहा था, दरवाज़ा लॉक करो।', 'Not that light, the other one.', 'वो नहीं, टीवी बंद करो', "It's not for me, send it to Rahul.", 'ये मेरे लिए नहीं है।',
    'No, no, Nandi. I am telling you to close this.', 'मैंने राहुल को बोला था', 'I told Rahul', 'Was I talking to you?', 'Can you hear me?', 'Thank you', 'I was asking you, is the geyser on?',
    'for you', 'no', 'Nandi', '', 'It was for you not for them', 'Turn on the fan, I was talking to you', 'I was saying to close this', 'Not you, to close this one'] }
  for (const [want, texts] of Object.entries(say)) for (const t of texts) assert.equal(rules.whom(t), want, t)
})

test('points_back_to_an_earlier_line', () => {                       // spec L-037
  const say = { sure: ['The previous command was for you, Nandi.', 'Nandi, do the previous command', 'पिछला command तुम्हारे लिए था', 'पिछली बात तुमसे बोली थी',
    'जो मैंने बोला वो करो', 'Nandi, that last sentence was a command', 'वो command था', 'that was a command, do it', 'what I just said was for you',
    'the last two commands were for you', 'Nandi, last wala command karo'],
  // more in it, or something else about it: somebody has to read it
  maybe: ['what was the last command?', 'cancel the last command', 'read the last line of the file', 'the previous command, the one about the lights',
    'The previous command was not for you', 'ignore the last command', 'पिछली command का क्या हुआ?', 'what I said about the camera, do that',
    'वो balcony वाली बात, वो तेरे लिए थी', 'Jo maine alarm ke baare mein bola tha, wo kar do', 'Do the thing about the printer', 'That was for you, the one about the dentist', 'ok, I asked you something earlier'],
  '': ['play the previous song', 'पिछले task का क्या हुआ?', 'send the last message again', 'turn on the light', 'do it', '', 'Nandi', 'before that open the door',
    'Okay Nandi, on my PC first open that terminal command prompt which was already open before, and then after three seconds show me the file manager and the browser'] }
  for (const [want, texts] of Object.entries(say)) for (const t of texts) assert.equal(rules.back(t), want, t)
  assert.equal(rules.whom('The previous command was for you, Nandi.'), 'nandi')
  assert.equal(rules.whom('The previous command was not for you'), 'not_nandi')
})
