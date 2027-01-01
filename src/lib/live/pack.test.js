// The conversation pack: its stamp is right for its content and matches spec.lock.json, every section
// the core needs is there, and a broken pack fails at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePack } from './pack.js'
import { LiveRules } from './rules.js'
import { pack, packText } from './test/testRig.js'
import { stamp, storedStamp, restamped } from './test/packStamp.js'

/** The prompt's examples with the brain connected, read as the judge's answers they are. */
const brainExamples = system => system.split('\n').filter(l => l.startsWith('{"to":') && l.includes('"action":')).map(l => JSON.parse(l))

const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'pack', 'spec.lock.json'), 'utf8'))

test('the_stamp_is_right_for_the_content_and_the_lock', () => {
  const want = stamp(packText)
  assert.equal(storedStamp(packText), want, 'pack edited without re-stamping: run node scripts/live-pack-stamp.mjs')
  assert.equal(pack.hash, want)
  assert.equal(lock.pack_stamp, want, 'spec.lock.json names another stamp: run node scripts/live-pack-stamp.mjs')
  assert.ok(lock.changes.includes('L-000'))
})

test('the_stamp_rule_sees_any_change_and_only_rewrites_the_stamp', () => {
  const edited = packText.replace(/"pack_version": \d+/, '"pack_version": 99')
  assert.notEqual(stamp(edited), stamp(packText))
  const fixed = restamped(edited)
  assert.equal(storedStamp(fixed), stamp(edited))
  assert.equal(fixed.replace(/"hash": "[0-9a-f]{12}"/, ''), edited.replace(/"hash": "[0-9a-f]{12}"/, ''))
  assert.equal(stamp(packText.replace(/"hash": "[0-9a-f]{12}"/, '"hash": "ffffffffffff"')), stamp(packText))
})

test('every_section_the_core_needs_is_there', () => {
  for (const k of ['models', 'prices', 'timing', 'thresholds', 'words', 'clips', 'judge', 'brain']) assert.ok(pack[k], k)
  assert.deepEqual([pack.micRate, pack.voiceRate, pack.frameMs], [16000, 24000, 10])
  assert.ok(pack.words.fillers instanceof Set && pack.words.fillers.size > 0)
  assert.ok(pack.brain.timing.linkTries >= 1 && pack.brain.timing.taskTimeoutS > 0)
  assert.ok(pack.brain.needsYou.en.includes('{title}') && pack.brain.needsYou.hi.includes('{title}'))
  for (const key of ['presence', 'ok', 'go_on', 'dictation_start', 'cancelled', 'done', 'sorry', 'busy_on', 'busy_off',
    'removed', 'saved', 'discarded', 'my_mistake', 'end_ask', 'job_started']) assert.ok(pack.clips[key].length >= 1, `clip ${key}`)
  assert.ok(pack.judge.system && pack.judge.long.system && pack.brain.reportSystem)
  assert.equal(pack.judge.long.schema.type, 'object')
  assert.equal(pack.brain.reportSchema.type, 'object')
})

test('pack_v3_carries_the_sleep_section', () => {
  assert.ok(pack.version >= 3)
  assert.ok(pack.sleep, 'sleep section')
  for (const k of ['addendum', 'system', 'brainSystem']) assert.ok(pack.sleep[k].length > 0, k)
  assert.equal(pack.sleep.verdictSchema.type, 'object')
  assert.equal(pack.sleep.brainVerdictSchema.type, 'object')
  assert.ok(pack.timing.wakePrerollMs > 0 && pack.timing.wakeOutcomeS > 0)
  assert.ok(pack.thresholds.sleepConf > 0.5)
  assert.ok(pack.words.sleepPhrases.length > 20 && pack.words.sleepFillers.length > 0)
  assert.ok(pack.clips.sleep.length >= 1)
  assert.ok(!pack.clips.sleep.some(l => /clap|ताली/i.test(l)), 'the goodnight line has no clap (no clap on the web)')
})

test('a_broken_pack_fails_at_once', () => {
  const raw = () => JSON.parse(packText)
  const noHang = raw()
  delete noHang.timing.hang_ms
  assert.throws(() => parsePack(noHang), /conversation pack: missing timing.hang_ms/)
  const noBrain = raw()
  delete noBrain.brain
  assert.throws(() => parsePack(noBrain), /missing brain/)
  const nullNumber = raw()
  nullNumber.thresholds.idle_conf = null
  assert.throws(() => parsePack(nullNumber), /thresholds.idle_conf is not a number/)
  const brokenSleep = raw()
  delete brokenSleep.sleep.brain_system
  assert.throws(() => parsePack(brokenSleep), /missing sleep.brain_system/)
  const emptyClip = raw()
  emptyClip.clips.ok = []
  assert.throws(() => parsePack(emptyClip), /clips.ok has no lines/)
  assert.throws(() => parsePack('not json'))
  assert.equal(parsePack(packText).hash, pack.hash)               // text or object, the same pack
})

test('pack_v4_carries_hold_by_risk_and_the_link_ping', () => {
  assert.ok(pack.version >= 4)
  assert.equal(pack.timing.holdLowS, 0)
  assert.ok(pack.timing.holdS > pack.timing.holdLowS)
  const bt = pack.brain.timing
  assert.ok(bt.linkPingS > 0 && bt.linkPongS > 0 && bt.linkFreshS > 0 && bt.linkCheckS > 0)
  assert.ok(bt.linkFreshS < bt.linkPingS, 'a task after a quiet spell is checked before the regular ping would catch it')
  for (const w of ['call', 'send', 'message', 'delete', 'pay', 'shut down']) assert.ok(pack.words.risky.includes(w), w)
  // L-018: naming the phone or WhatsApp is not risky by itself ("open WhatsApp on my phone" goes at once)
  for (const w of ['phone', 'whatsapp']) assert.ok(!pack.words.risky.includes(w), `${w} is not a risky word`)
  for (const schema of [pack.brain.verdictSchema, pack.sleep.brainVerdictSchema]) {
    assert.deepEqual(schema.properties.risk.enum, ['low', 'high'])
    assert.ok(schema.required.includes('risk'))
  }
  for (const schema of [pack.judge.verdictSchema, pack.sleep.verdictSchema]) assert.ok(!('risk' in schema.properties))
  for (const system of [pack.brain.system, pack.sleep.brainSystem]) {
    assert.ok(system.includes('- risk: "high" when a mistake would be costly'))
    assert.ok(system.includes('"risk":"high"') && system.includes('"risk":"low"'))
  }
  // an older pack without the v4 fields still loads: no low-risk shortcut, the ping at its default, no word list
  const old = JSON.parse(packText)
  delete old.timing.hold_low_s
  delete old.brain.timing.link_ping_s
  delete old.brain.timing.link_pong_s
  delete old.brain.timing.link_fresh_s
  delete old.brain.timing.link_check_s
  delete old.words.risky
  const p = parsePack(old)
  assert.equal(p.timing.holdLowS, 0)
  assert.equal(p.brain.timing.linkPingS, 20)
  assert.equal(p.brain.timing.linkPongS, 10)
  assert.deepEqual([p.brain.timing.linkFreshS, p.brain.timing.linkCheckS], [5, 1.5])
  assert.deepEqual(p.words.risky, [])
})

test('pack_v7_a_command_naming_where_is_not_dictation', () => {
  for (const [name, system] of Object.entries({ judge: pack.judge.system, brain: pack.brain.system, sleep: pack.sleep.system,
    sleepBrain: pack.sleep.brainSystem })) {
    assert.ok(system.includes('is a quick_command, not a long_plan, however long it is'), `${name}: the v7 rule`)
    assert.ok(system.includes('add RTK and GNSS study to my pending task sheet'), `${name}: its example`)
  }
})

test('pack_v5_one_personality_in_every_prompt_and_no_sir', () => {
  assert.ok(pack.version >= 5)
  const persona = pack.persona.text
  assert.ok(persona.startsWith("Nandi's voice: you talk with him like a close friend"))
  assert.equal(pack.persona.voiceTags, true)
  assert.equal(pack.persona.recentChatLines, 6)
  for (const [name, system] of Object.entries({ judge: pack.judge.system, brain: pack.brain.system, sleep: pack.sleep.system,
    sleepBrain: pack.sleep.brainSystem, report: pack.brain.reportSystem })) {
    assert.ok(system.includes(persona), `${name} carries the persona word for word`)
    assert.ok(!/Jarvis/.test(system), `${name}: no Jarvis`)
    assert.ok(!/sir\b/i.test(system.split(persona).join('')), `${name}: no "sir" outside the persona's own rule`)
    assert.ok(!system.includes('There is no wake word'), name)
  }
  assert.ok(!pack.sleep.addendum.includes('clap'))
  for (const t of Object.values(pack.brain.needsYou)) assert.ok(!/sir\b/i.test(t))
})

test('pack_v5_quick_lines_have_6_to_12_versions_and_never_say_the_wake_word', () => {
  for (const [key, lines] of Object.entries(pack.clips)) {
    assert.ok(lines.length >= 6 && lines.length <= 12, `${key}: ${lines.length} versions`)
    assert.equal(new Set(lines).size, lines.length, `${key}: all different`)
    for (const l of lines) {
      assert.ok(key === 'sleep' || !/sir\b/i.test(l), `${l}: only a goodbye may say it (his words, spec L-029)`)
      assert.ok(!/nandi|नंदी/i.test(l), `${l}: Nandi's own voice must never say its wake word`)
      assert.ok(!/clap|ताली/i.test(l), l)
    }
  }
  assert.ok(pack.timing.ackBurstS > 0 && pack.thresholds.ackRepeatLines >= 1)
  const old = JSON.parse(packText)
  delete old.persona
  delete old.timing.ack_burst_s
  delete old.thresholds.ack_repeat_lines
  const p = parsePack(old)
  assert.deepEqual(p.persona, { text: '', voiceTags: false, recentChatLines: 0 })
  assert.equal(p.timing.ackBurstS, 0)
  assert.equal(p.thresholds.ackRepeatLines, 0)
})

test('pack_v6_the_brainless_rule_only_applies_without_the_brain', () => {
  // L-009: no "test build" wording, and no sentence overriding an earlier rule; the live-data rule names its condition.
  for (const system of [pack.judge.system, pack.brain.system, pack.sleep.system, pack.sleep.brainSystem]) {
    assert.ok(!system.includes('test build'))
    assert.ok(!system.includes('This replaces the rule above'))
    assert.ok(system.includes('and the context does not show "brain: connected"'))
  }
})

test('pack_v8_voice_id_timings_and_the_refusal_lines', () => {
  assert.deepEqual(pack.voiceId, { followS: 20, refuseEveryS: 60, minSpeechS: 1.0, unsureMin: 0.3, unsureConf: 0.7, shortHis: 0.5, shortNot: 0.12 })
  const lines = pack.clips.not_owner
  assert.ok(lines.length >= 6 && lines.length <= 12, 'the refusal has 6 to 12 versions')
  assert.ok(lines.some(t => /[\u0900-\u097F]/.test(t)) && lines.some(t => /^[\x20-\x7E]+$/.test(t)), 'English and Hindi')
  for (const t of lines) {
    assert.ok(!/nandi|नंदी/i.test(t), `never says the wake word: ${t}`)
    assert.ok(/owner|मालिक/i.test(t), `says it is about the owner: ${t}`)
  }
  const old = JSON.parse(packText)
  delete old.voice_id
  assert.equal(parsePack(old).voiceId, null, 'a pack before v8 has no voice ID section')
  old.voice_id = { follow_s: 20 }
  assert.throws(() => parsePack(old), /voice_id\.refuse_every_s/)
})

test('pack_v24_hearing_him_from_farther_away', () => {                     // spec L-028
  assert.ok(pack.version >= 24)
  assert.deepEqual(pack.models.sttLanguages, ['hi', 'en', 'bn'])
  assert.deepEqual(pack.level, { targetDb: -26, maxGainDb: 30, startDb: -38 })
  assert.deepEqual([pack.timing.joinWaitS, pack.timing.closerEveryS, pack.thresholds.heardMin], [1.6, 20, -1.1])
  assert.ok(pack.words.unfinishedLast.has('and') && pack.words.unfinishedLast.has('और') && pack.words.unfinishedOpen.has('to'))
  assert.ok(![...pack.words.unfinishedLast].some(w => pack.words.unfinishedOpen.has(w)), 'a word is in one list')
  assert.ok(pack.clips.closer.length >= 6 && pack.clips.closer.some(t => /[\u0900-\u097F]/.test(t)))
  for (const t of pack.clips.closer) assert.ok(!/nandi|नंदी/i.test(t), `never says the wake word: ${t}`)
  for (const [system, schema] of [[pack.brain.system, pack.brain.verdictSchema], [pack.sleep.brainSystem, pack.sleep.brainVerdictSchema]]) {
    assert.ok(system.includes('- harmless: true only when everything in "command" is one of these'))
    assert.deepEqual(schema.properties.harmless, { type: 'boolean' })
    assert.ok(schema.required.indexOf('harmless') === schema.required.indexOf('risk') + 1)
    // every example with a risk has it, and what is risky is never harmless
    const examples = system.split('\n').filter(l => l.startsWith('{"to":')).map(l => JSON.parse(l)).filter(o => 'risk' in o)
    assert.ok(examples.length >= 15)
    for (const o of examples) {
      assert.equal(typeof o.harmless, 'boolean')
      assert.ok(!(o.harmless && o.risk === 'high'))
    }
  }
  assert.ok(!('harmless' in pack.judge.verdictSchema.properties), 'only the brain does things')

  const old = JSON.parse(packText)
  delete old.models.stt_languages; delete old.audio.level; delete old.timing.join_wait_s; delete old.timing.closer_every_s
  delete old.thresholds.heard_min; delete old.words.unfinished_last; delete old.words.unfinished_open
  delete old.voice_id.unsure_min; delete old.voice_id.unsure_conf; delete old.clips.closer
  const p = parsePack(old)                                                 // a pack before v24: everything as it was
  assert.deepEqual([p.models.sttLanguages, p.level, p.timing.joinWaitS, p.thresholds.heardMin, p.voiceId.unsureMin], [[], null, 0, -Infinity, null])
  const broken = JSON.parse(packText)
  delete broken.clips.closer
  assert.throws(() => parsePack(broken), /clips\.closer/)
})

test('pack_v12_quicker_turns', () => {
  assert.ok(pack.version >= 12)
  assert.equal(pack.timing.mergeS, 2.0)                           // spec L-015: a command waits for the piece he is still saying
  assert.equal(pack.timing.mergeWaitS, 1.5)
  assert.ok(pack.brain.system.includes('may join two pieces he said with a short pause'), 'the judge knows a line may be two pieces')
  assert.ok(pack.sleep.brainSystem.includes('may join two pieces he said with a short pause'))
  assert.ok(!pack.judge.system.includes('may join two pieces'), 'only brain mode joins lines')
  assert.ok(pack.brain.reportSystem.includes('may be just "Done."'), 'a report may be one word')
  const older = parsePack(packText.replace('"merge_s": 2.0,', '').replace('"merge_wait_s": 1.5,', ''))
  assert.deepEqual([older.timing.mergeS, older.timing.mergeWaitS], [0, 0], 'an older pack: off')
})

test('pack_v9_reports_are_short_batched_and_skip_what_is_still_open', () => {
  assert.ok(pack.version >= 9)
  assert.equal(pack.brain.reportVerbatimMaxWords, 12)             // 15 in v9; 12 since v16 (spec L-019: the brain's own line stays short)
  assert.equal(pack.brain.timing.reportHoldOpenS, 20)
  assert.equal(pack.brain.timing.reportQuietS, 2.5)
  const r = pack.brain.reportSystem
  assert.ok(r.includes('At most 12 words'), 'a word limit for the whole report (20 in v9, 12 since v12)')
  assert.ok(r.includes('Tasks still running or waiting: do not mention them'), 'no leftover line unless asked')
  assert.ok(r.includes('"asked_for_status" is true'), 'status still tells what runs and waits')
  assert.ok(r.includes('Never hide a failure'))
})

test('pack_v13_dak_offers', () => {
  assert.ok(pack.version >= 13)
  const d = pack.brain.dak                                         // spec L-016: the brain's offers of his Dak
  assert.deepEqual([d.answerS, d.waitS, d.answerMaxWords], [10, 60, 8])
  assert.ok(d.yes.includes('go ahead') && d.show.includes('dikhao') && d.beside.has('me'), 'spec L-032: yes, show it, and the words beside')
  assert.ok(d.later.includes('later') && d.later.includes('baad mein'))
  assert.equal(d.more.en, 'And {n} more in your Dak.')
  assert.ok(pack.clips.dak_later.some(t => /[\u0900-\u097F]/.test(t)) && pack.clips.dak_later.some(t => /^[\x20-\x7E]+$/.test(t)), 'English and Hindi')
  const old = JSON.parse(packText)
  delete old.brain.dak.show
  delete old.brain.dak.beside
  assert.deepEqual([parsePack(old).brain.dak.show, parsePack(old).brain.dak.beside.size], [[], 0], 'pack v25: the yes words alone')
  delete old.brain.dak
  assert.equal(parsePack(old).brain.dak, null, 'an older pack: no offers')
  const broken = JSON.parse(packText)
  delete broken.brain.dak.more.en
  assert.throws(() => parsePack(broken), /brain\.dak\.more\.en/)
  const noClip = JSON.parse(packText)
  assert.ok(pack.brain.dak.no.length > 0 && pack.brain.dak.no.includes('leave it') && !pack.brain.dak.no.includes('not now'), 'spec L-041 (pack v30)')
  assert.ok(pack.clips.dak_no.some(t => /[\u0900-\u097F]/.test(t)) && pack.clips.dak_no.some(t => /^[\x20-\x7E]+$/.test(t)), 'English and Hindi')
  delete noClip.clips.dak_later
  assert.throws(() => parsePack(noClip), /clips\.dak_later/)
})

test('pack_v16_early_judge_short_acks_and_job_started', () => {
  assert.ok(pack.version >= 16)
  assert.equal(pack.timing.earlyJudgeMs, 300)                     // spec L-019: the judge starts on a partial unchanged this long
  assert.equal(parsePack(packText.replace('"early_judge_ms": 300,', '')).timing.earlyJudgeMs, 0, 'an older pack: only on the final line')
  const job = pack.clips.job_started                              // the long road's line, reserved for the ports (nothing plays it yet)
  assert.ok(job.length >= 6 && job.length <= 12)
  assert.ok(job.some(t => /[\u0900-\u097F]/.test(t)) && job.some(t => /^[\x20-\x7E]+$/.test(t)), 'English and Hindi')
  for (const t of job) assert.ok(/screen|स्क्रीन/i.test(t), `names the screen: ${t}`)
  for (const [name, system] of Object.entries({ judge: pack.judge.system, brain: pack.brain.system, sleep: pack.sleep.system,
    sleepBrain: pack.sleep.brainSystem })) {
    assert.ok(system.includes('"say" is "" or 1 to 3 words'), `${name}: the short ack rule`)
    assert.ok(system.includes('never the content of the command and never his words read back'), `${name}: no read-back`)
    assert.ok(system.includes('name the target in at most 4 words'), `${name}: a risky one names its target`)
    assert.ok(!system.includes('a tiny acknowledgement of 0 to 4 words'), `${name}: the old rule is gone`)
    assert.ok(!system.includes('Good night!'), `${name}: the example ack is short`)
  }
  assert.equal(pack.brain.reportVerbatimMaxWords, 12)
})

test('pack_v17_chetana_picks_the_quick_action', () => {
  assert.ok(pack.version >= 17)
  // spec L-020: `action` in BOTH brain verdict schemas (the web and Chetana judge with the sleep one), required, null or a closed
  // object; args as name/value text pairs (structured outputs: every object closed, no free-form object, no `nullable`)
  for (const [name, schema] of Object.entries({ brain: pack.brain.verdictSchema, sleepBrain: pack.sleep.brainVerdictSchema })) {
    const a = schema.properties.action
    assert.ok(a, `${name}: action`)
    assert.ok(schema.required.includes('action'), `${name}: required`)
    assert.deepEqual(a.anyOf.map(x => x.type), ['null', 'object'], name)
    const o = a.anyOf[1]
    assert.equal(o.additionalProperties, false, name)
    assert.deepEqual(o.required, ['tool', 'device', 'args'], name)
    assert.equal(o.properties.tool.type, 'string')
    assert.deepEqual(o.properties.device.enum, ['pc', 'phone', 'tab', 'home', 'screen'], name)
    assert.equal(o.properties.args.type, 'array')
    const pair = o.properties.args.items
    assert.equal(pair.additionalProperties, false, name)
    assert.deepEqual(pair.required, ['name', 'value'], name)
    assert.deepEqual([pair.properties.name.type, pair.properties.value.type], ['string', 'string'], `${name}: text pairs`)
    assert.ok(!JSON.stringify(schema).includes('nullable'), `${name}: no nullable (a 400)`)
    assert.ok(schema.required.includes('risk') && schema.additionalProperties === false, `${name}: the rest as in v4`)
  }
  for (const schema of [pack.judge.verdictSchema, pack.sleep.verdictSchema]) assert.ok(!('action' in schema.properties), 'no brain: no action')
  for (const [name, system] of Object.entries({ brain: pack.brain.system, sleepBrain: pack.sleep.brainSystem })) {
    assert.ok(system.includes('7. action — the user context may hold a QUICK ACTIONS list'), `${name}: the field text`)
    assert.ok(system.includes('quick_actions'), `${name}: the examples show the context key`)
    assert.ok(system.includes('"action":{"tool":"ubuntu_control.set_volume","device":"pc","args":[{"name":"percent","value":"30"}]}'), `${name}: the filled example`)
    assert.ok(system.includes('NEW LINE: "Nandi, shut down the PC and lights off"'), `${name}: the two-part example`)
    assert.ok((system.match(/"action":null/g) || []).length >= 14, `${name}: every brain-connected example carries action`)
    assert.ok(!system.includes('QUICK ACTIONS (one per line'), `${name}: the list itself is not in the cached system text`)
  }
  for (const system of [pack.judge.system, pack.sleep.system]) assert.ok(!system.includes('7. action') && !system.includes('"action"'), 'no brain: no action field')
  // the brain's quick road keeps a copy of this list (claude_engine/quickroad.py RISKY_WORDS, "pack v15"): a change here must follow there
  assert.equal(pack.words.risky.length, 40)
  // an older pack without the field still loads (the core reads action leniently; the judge simply never fills it)
  const old = JSON.parse(packText)
  for (const schema of [old.brain.verdict_schema, old.sleep.brain_verdict_schema]) {
    delete schema.properties.action
    schema.required = schema.required.filter(k => k !== 'action')
  }
  const p = parsePack(old)
  assert.ok(!('action' in p.brain.verdictSchema.properties) && !('action' in p.sleep.brainVerdictSchema.properties))
})

test('pack_v18_four_tasks_at_once_and_the_verdicts_effort', () => {
  assert.ok(pack.version >= 18)
  // spec L-021: how many of his tasks the brain runs at once; an older pack runs one at a time, as before
  assert.equal(pack.brain.timing.maxRunning, 4)
  const old = JSON.parse(packText)
  delete old.brain.timing.max_running
  assert.equal(parsePack(old).brain.timing.maxRunning, 1, 'an older pack: one at a time')
  // `effort` in BOTH brain verdict schemas (the web and Chetana judge with the sleep one), required, one of three words
  for (const [name, schema] of Object.entries({ brain: pack.brain.verdictSchema, sleepBrain: pack.sleep.brainVerdictSchema })) {
    assert.deepEqual(schema.properties.effort.enum, ['quick', 'auto', 'deep'], name)
    assert.equal(schema.properties.effort.type, 'string', name)
    assert.ok(schema.required.includes('effort'), `${name}: required`)
    assert.ok(schema.required.includes('action') && schema.required.includes('risk') && schema.additionalProperties === false, `${name}: the rest as in v17`)
    assert.ok(!JSON.stringify(schema).includes('nullable'), `${name}: no nullable (a 400)`)
  }
  for (const schema of [pack.judge.verdictSchema, pack.sleep.verdictSchema]) assert.ok(!('effort' in schema.properties), 'no brain: no effort')
  // the rule in both brain prompts, after the action rule, with the words of the plan; every brain-connected example carries it
  for (const [name, system] of Object.entries({ brain: pack.brain.system, sleepBrain: pack.sleep.brainSystem })) {
    assert.ok(system.includes('8. effort — which road the command takes in Nandi\'s brain'), `${name}: the field text`)
    for (const w of ['jaldi', 'quickly', 'think deeply', 'achhe se socho', 'अच्छे से सोचो', 'dhyan se', 'बड़ा काम', 'When unsure, "auto"']) {
      assert.ok(system.includes(w), `${name}: ${w}`)
    }
    assert.ok(system.indexOf('7. action') < system.indexOf('8. effort') && system.indexOf('8. effort') < system.indexOf('Examples with the brain connected'), `${name}: after action, before the examples`)
    assert.ok(system.includes('NEW LINE: "Nandi jaldi se fan off kar do"') && system.includes('"action":null,"covers":"none","effort":"quick",'), `${name}: a quick example`)
    assert.ok(system.includes('achhe se socho aur solar panels') && system.includes('"action":null,"covers":"none","effort":"deep",'), `${name}: a deep example`)
    for (const e of brainExamples(system)) assert.ok(['quick', 'auto', 'deep'].includes(e.effort), `${name}: every brain-connected example carries effort`)
  }
  for (const system of [pack.judge.system, pack.sleep.system]) assert.ok(!system.includes('8. effort') && !system.includes('"effort"'), 'no brain: no effort field')
  assert.ok(pack.brain.system.startsWith(pack.judge.system.slice(0, -'Reply with the JSON object only.\n'.length)), 'the no-brain prompt is still its prefix')
  // an older pack without the field still loads (the core reads effort leniently; the judge simply never fills it)
  const older = JSON.parse(packText)
  for (const schema of [older.brain.verdict_schema, older.sleep.brain_verdict_schema]) {
    delete schema.properties.effort
    schema.required = schema.required.filter(k => k !== 'effort')
  }
  const p = parsePack(older)
  assert.ok(!('effort' in p.brain.verdictSchema.properties) && !('effort' in p.sleep.brainVerdictSchema.properties))
})

test('pack_v19_a_quick_pick_only_for_his_whole_line', () => {
  assert.ok(pack.version >= 19)
  // spec L-022: `covers` in BOTH brain verdict schemas, required, written right after `action` (structured outputs keep the
  // schema's order), so the judge reads his line once more with its pick in front of it
  for (const [name, schema] of Object.entries({ brain: pack.brain.verdictSchema, sleepBrain: pack.sleep.brainVerdictSchema })) {
    assert.deepEqual(schema.properties.covers, { type: 'string', enum: ['all', 'part', 'none'] }, name)
    for (const keys of [Object.keys(schema.properties), schema.required]) assert.equal(keys.indexOf('covers'), keys.indexOf('action') + 1, `${name}: right after action`)
  }
  for (const schema of [pack.judge.verdictSchema, pack.sleep.verdictSchema]) assert.ok(!('covers' in schema.properties), 'no brain: no covers')
  for (const [name, system] of Object.entries({ brain: pack.brain.system, sleepBrain: pack.sleep.brainSystem })) {
    for (const w of ['It is a shortcut for the plainest commands only. null is always safe', 'kind is quick_command (a question or a correction never has one)',
      'this command asks for exactly ONE thing and one listed action does all of it', 'every argument is something he said in this line',
      'he names no device and it is not about a light, a switch or Nandi\'s own screen', 'the line leans on something said before', 'When unsure, null.', 'covers — written after action']) {
      assert.ok(system.includes(w), `${name}: ${w}`)
    }
    assert.ok(!system.includes('Fill action only when kind is quick_command, risk is low, and exactly ONE'), `${name}: the old, looser rule is gone`)
    // every example says it, and it agrees with the example's own action
    const examples = brainExamples(system)
    assert.ok(examples.length >= 17, name)
    for (const e of examples.flatMap(e => [e, ...e.more])) assert.equal(e.covers, e.action ? 'all' : 'none', `${name}: ${e.command}`)
    assert.deepEqual([...new Set(examples.filter(e => e.action).map(e => e.action.tool))].sort(), ['android.set_setting', 'screen.close', 'ubuntu_control.set_volume'], name)
    for (const l of ['mere phone ka torch on kar do', 'PC pe YouTube kholo aur koi bhajan chala do', 'volume thoda kam karo']) assert.ok(system.includes(`NEW LINE: "${/torch/.test(l) ? 'Nandi, ' : ''}${l}"`), `${name}: ${l}`)
  }
  for (const system of [pack.judge.system, pack.sleep.system]) assert.ok(!system.includes('"covers"'), 'no brain: no covers field')
  // an older pack without the field still loads, and its picks ride as before (conductorBrain.test.js)
  const older = JSON.parse(packText)
  for (const schema of [older.brain.verdict_schema, older.sleep.brain_verdict_schema]) {
    delete schema.properties.covers
    schema.required = schema.required.filter(k => k !== 'covers')
  }
  assert.ok(!('covers' in parsePack(older).brain.verdictSchema.properties))
})

test('pack_v20_bursts_short_acks_and_the_long_road_by_the_work', () => {
  assert.ok(pack.version >= 20)
  // spec L-023: the numbers of the reporter and the ack
  assert.deepEqual([pack.thresholds.ackMaxWords, pack.thresholds.ackRiskyMaxWords], [4, 7])
  assert.deepEqual([pack.brain.reportPlainMaxWords, pack.brain.reportAgainMaxWords, pack.brain.reportVerbatimMaxWords], [6, 8, 12])
  assert.deepEqual([pack.brain.timing.burstS, pack.brain.timing.reportBurstQuietS, pack.brain.timing.reportAgainS], [8, 3.5, 4])
  assert.deepEqual(pack.brain.reportMany.two, { en: 'Both done.', hi: 'दोनों काम हो गए।' })
  assert.ok(pack.brain.reportMany.many.en.includes('{n}') && pack.brain.reportMany.many.hi.includes('{n}'))
  assert.ok(pack.brain.reportSystem.includes('"told_again"'))
  for (const [name, system] of Object.entries({ brain: pack.brain.system, sleepBrain: pack.sleep.brainSystem })) {
    // the long road is chosen by the work, not by his words alone and not by their number
    for (const w of ['or when the work itself is big', 'The number of words never decides it', 'comparing several things in depth',
      'so never make one up', 'screen for Nandi\'s own screen']) assert.ok(system.includes(w), `${name}: ${w}`)
    assert.ok(!system.includes('The size of the task never decides it'), `${name}: the old rule is gone`)
    // no example of a command breaks the ack rule it stands for
    const examples = system.split('\n').filter(l => l.startsWith('{') && l.includes('"kind":"quick_command"')).map(l => JSON.parse(l))
    for (const e of examples) {
      const n = e.say.trim().split(/\s+/).filter(Boolean).length
      assert.ok(n <= 4, `${name}: "${e.say}" has ${n} words`)
    }
  }
  // an older pack: no plain results, no bursts, acks of any length
  const old = JSON.parse(packText)
  for (const k of ['report_plain_max_words', 'report_again_max_words', 'report_many']) delete old.brain[k]
  for (const k of ['burst_s', 'report_burst_quiet_s', 'report_again_s']) delete old.brain.timing[k]
  for (const k of ['ack_max_words', 'ack_risky_max_words']) delete old.thresholds[k]
  const p = parsePack(old)
  assert.deepEqual([p.brain.reportPlainMaxWords, p.brain.reportMany, p.brain.timing.burstS, p.brain.timing.reportAgainS], [0, {}, 0, 0])
  assert.equal(p.thresholds.ackMaxWords, Number.MAX_SAFE_INTEGER)
})

test('pack_v21_the_pc_agent_mode', () => {
  assert.ok(pack.version >= 21)
  const pc = pack.brain.pcMode
  assert.deepEqual([pc.idleS, pc.hangMs], [180, 500])
  for (const k of ['device', 'agent', 'start', 'stop', 'small']) assert.ok(pc[k].length > 5, k)
  assert.ok(!pc.start.some(w => pc.stop.includes(w) || pc.small.includes(w)) && !pc.stop.some(w => pc.small.includes(w)), 'a word has one meaning')
  for (const k of ['pc_on', 'pc_off']) {
    assert.ok(pack.clips[k].every(t => t.includes('PC agent')), k)
    assert.ok(pack.clips[k].some(t => /[\u0900-\u097F]/.test(t)) && pack.clips[k].some(t => /^[\x20-\x7E]+$/.test(t)), 'English and Hindi')
  }
  const old = JSON.parse(packText)
  delete old.brain.pc_mode
  assert.equal(parsePack(old).brain.pcMode, null, 'an older pack: no such mode')
  const half = JSON.parse(packText)
  delete half.clips.pc_off
  assert.throws(() => parsePack(half), /pc_off/)
})

test('pack_v22_the_cards_on_his_screen', () => {
  assert.ok(pack.version >= 22)
  assert.equal(pack.screen.maxWords, 16)
  for (const k of ['act', 'carry', 'number', 'named']) assert.ok(pack.screen[k].length > 20, k)
  for (const w of ['close', 'clear', 'lock', 'next', 'bigger', 'band', 'बंद', 'हटाओ']) assert.ok(pack.screen.act.includes(w), w)
  for (const w of ['card', 'screen', 'key', 'dak', 'कार्ड']) assert.ok(pack.screen.named.includes(w), w)
  const old = JSON.parse(packText)
  delete old.screen
  assert.equal(parsePack(old).screen, null, 'an older pack: Live asks about nothing')
  const half = JSON.parse(packText)
  delete half.screen.act
  assert.throws(() => parsePack(half), /screen\.act/)
})

test('pack_v25_several_things_in_one_line_and_sleep_without_asking', () => {   // spec L-029
  assert.ok(pack.version >= 25)
  const parts = ['risk', 'harmless', 'action', 'covers', 'effort']
  for (const [name, schema, states] of [['brain', pack.brain.verdictSchema, ['pc_on', 'pc_off']],
    ['sleepBrain', pack.sleep.brainVerdictSchema, ['sleep', 'pc_on', 'pc_off']]]) {
    assert.deepEqual(Object.keys(schema.properties), ['to', 'kind', 'confidence', 'parts', 'say', 'command', 'lang', ...parts.slice(0, 3), 'covers', 'effort',
      'more', 'then'], `${name}: counted before the first command is written; what follows comes last, so one command is as fast as before`)
    assert.deepEqual(schema.required, Object.keys(schema.properties), `${name}: every field, every time`)
    for (const k of states) assert.ok(schema.properties.kind.enum.includes(k), `${name}: ${k} is a kind`)
    assert.deepEqual(schema.properties.then.items.enum, states, `${name}: what a line asks of Nandi itself`)
    const one = schema.properties.more.items
    assert.deepEqual([one.type, one.additionalProperties, one.anyOf], ['object', false, undefined], `${name}: one flat shape (a choice of two costs a quarter of a second)`)
    assert.deepEqual(one.required, ['do', 'after', 'command', ...parts], name)
    assert.deepEqual(one.properties.do.enum, ['command', 'question'], name)
    for (const k of parts) assert.deepEqual(one.properties[k], schema.properties[k], `${name}: ${k} is read the same way for every part`)
  }
  assert.ok(!pack.brain.verdictSchema.properties.kind.enum.includes('sleep'), 'a device that cannot sleep')
  assert.equal(pack.judge.maxTokens, 600, 'room for four commands')
  for (const schema of [pack.judge.verdictSchema, pack.sleep.verdictSchema]) assert.ok(!('more' in schema.properties), 'no brain: one thing at a time')

  for (const [name, system] of Object.entries({ brain: pack.brain.system, sleepBrain: pack.sleep.brainSystem })) {
    for (const w of ['9. parts, more, then', '- "pc_on" / "pc_off"', '"command" is the first part ONLY', 'Decide "to" first', 'He also gives orders to other assistants on this PC',
      'never build a command out of it']) assert.ok(system.includes(w), `${name}: ${w}`)
    assert.ok(!system.includes('One line is one command: never split it') && !system.includes('then_sleep'), `${name}: the old rules are gone`)
    const examples = brainExamples(system)
    for (const e of examples) {
      assert.equal(e.parts, (e.command ? 1 : 0) + e.more.length, `${name}: ${e.command || e.kind}: the count is right`)
      assert.ok(!/\b(his|the owner|the user)\b/i.test([e.command, ...e.more.map(m => m.command)].join(' ')), `${name}: "${e.command}" is written as he would type it`)
      assert.ok(!e.then.includes(e.kind), `${name}: nothing is said twice`)
      assert.ok(e.kind !== 'sleep' || e.parts === 0, `${name}: with work beside it, sleep stands in then`)
    }
    assert.ok(examples.some(e => e.more.some(m => m.after)) && examples.some(e => e.more.some(m => !m.after)), `${name}: one after the other, and side by side`)
    assert.ok(examples.some(e => e.then.includes('pc_on')) && examples.some(e => e.kind === 'pc_off'), `${name}: the PC agent beside a command, and alone`)
    assert.equal(examples.some(e => e.then.includes('sleep')), name === 'sleepBrain', name)
  }
  // both prompts are still put together from the same pieces
  const end = 'Reply with the JSON object only.\n'
  const sl = JSON.parse(packText).sleep
  assert.equal(pack.sleep.brainSystem, pack.brain.system.slice(0, -end.length) + sl.brain_addendum + '\n' + end)
  assert.equal(pack.sleep.system, pack.judge.system.slice(0, -end.length) + sl.addendum + '\n' + end)

  // short goodbyes, English and Hindi; no question among them, and nothing that only fits the night
  for (const t of pack.clips.sleep) {
    assert.ok(t.split(/\s+/).length <= 3, `${t}: at most three words`)
    assert.ok(!/[?？]|night|रात/i.test(t), t)
  }
  assert.ok(pack.clips.sleep.some(t => /[\u0900-\u097F]/.test(t)) && pack.clips.sleep.some(t => /^[\x20-\x7E]+$/.test(t)))
  for (const t of ['go for sleep', 'you can take rest', 'so jana', 'सो जाना']) assert.ok(pack.words.sleepPhrases.includes(t), t)
  for (const w of ['एक', 'काम', 'अ', 'uh', 'अच्छा']) assert.ok(pack.brain.pcMode.small.includes(w), `${w} beside "activate the PC agent"`)
  assert.deepEqual([pack.timing.idleSleepS, pack.timing.sleepWaitS], [300, 8])

  // an older pack: no timer, no short-line rule (spec L-030), and an answer without the new fields still reads
  const old = JSON.parse(packText)
  delete old.timing.idle_sleep_min; delete old.timing.sleep_wait_s; delete old.voice_id.short_his; delete old.voice_id.short_not
  const p = parsePack(old)
  assert.deepEqual([p.timing.idleSleepS, p.timing.sleepWaitS, p.voiceId.shortHis, p.voiceId.shortNot], [0, 8, Infinity, -Infinity])
})

test('pack_v31_a_sentence_that_waits_is_one_command', () => {         // spec L-042
  assert.ok(pack.version >= 31)
  for (const w of ['when', 'once', 'after', 'as soon as', 'wait', 'if', 'in', 'at', 'chaukidar']) assert.ok(pack.words.waits.includes(w), w)
  const rules = new LiveRules(pack.words, pack.thresholds)
  for (const c of ['When the copy is finished, shut down the PC', 'In ten minutes, if the PC is still on, ask me', 'Wait until Rahul replies, then tell me',
    'Chaukidar: once the print is done, tell me', 'As soon as the build is done, play some music', 'At eleven, turn off the light']) assert.ok(rules.waits(c), c)
  for (const c of ['Turn off the light', 'Attach the file', 'Install the update', 'Iffy', 'Open WhatsApp', 'Tell me when the print is done', '']) assert.ok(!rules.waits(c), c)
  for (const [name, system] of Object.entries({ brain: pack.brain.system, sleepBrain: pack.sleep.brainSystem })) {
    for (const w of ['- A sentence that waits:', 'it would be done at once', 'never what will be done', '- Chaukidar (also चौकीदार, chowkidar)', 'and for a sentence that waits']) assert.ok(system.includes(w), `${name}: ${w}`)
    const examples = brainExamples(system)
    const waiting = examples.filter(e => rules.waits(e.command))
    assert.ok(waiting.length >= 5, `${name}: how such a line looks`)
    for (const e of waiting) assert.deepEqual([e.parts, e.more, e.action, e.covers, e.harmless], [1, [], null, 'none', false], `${name}: ${e.command}: one command, no quick action`)
    assert.ok(waiting.some(e => /[\u0900-\u097F]/.test(e.say)) && waiting.some(e => e.say === 'Okay.'), `${name}: "okay" in his language`)
    assert.ok(waiting.some(e => e.command === 'Chaukidar: what are you waiting for?' && e.kind === 'question'), `${name}: a question about his jobs goes to the brain`)
    for (const e of waiting.filter(x => x.command.includes('cancel'))) assert.equal(e.kind, 'quick_command', `${name}: giving up a waiting job is no "stop what you are doing"`)
  }
  const old = JSON.parse(packText)
  delete old.words.waits
  assert.deepEqual(parsePack(old).words.waits, [], 'an older pack: no line is joined')
})

test('pack_v32_she_says_when_no_ai_answers', () => {                   // spec L-043
  assert.ok(pack.version >= 32)
  const lines = pack.clips.no_brain
  assert.ok(lines.length >= 6 && lines.some(t => /[\u0900-\u097F]/.test(t)) && lines.some(t => /^[\x20-\x7e]+$/.test(t)))
  for (const t of lines) {
    assert.ok(t.includes('AI'), `${t}: what is down`)
    assert.ok(!/नंदी|nandi|again|फिर/i.test(t), `${t}: no name (her own voice would call her), no "say it again"`)
  }
})
