// The conversation pack: the copy is the agent's (its hash is the one SOURCE.md names), every section
// the core needs is there, and a broken pack fails at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePack } from './pack.js'
import { pack, packText, sourceText } from './test/testRig.js'

test('the_hash_is_the_one_source_md_names', () => {
  const m = /pack hash ([0-9a-f]{12})/.exec(sourceText)
  assert.ok(m, 'SOURCE.md names a pack hash')
  assert.equal(pack.hash, m[1])                                   // compared as text, never recomputed
  assert.equal(JSON.parse(packText).hash, m[1])
})

test('every_section_the_core_needs_is_there', () => {
  for (const k of ['models', 'prices', 'timing', 'thresholds', 'words', 'clips', 'judge', 'brain']) assert.ok(pack[k], k)
  assert.deepEqual([pack.micRate, pack.voiceRate, pack.frameMs], [16000, 24000, 10])
  assert.ok(pack.words.fillers instanceof Set && pack.words.fillers.size > 0)
  assert.ok(pack.brain.timing.linkTries >= 1 && pack.brain.timing.taskTimeoutS > 0)
  assert.ok(pack.brain.needsYou.en.includes('{title}') && pack.brain.needsYou.hi.includes('{title}'))
  for (const key of ['presence', 'ok', 'go_on', 'dictation_start', 'cancelled', 'done', 'sorry', 'busy_on', 'busy_off',
    'removed', 'saved', 'discarded', 'my_mistake']) assert.ok(pack.clips[key].length >= 1, `clip ${key}`)
  assert.ok(pack.judge.system && pack.judge.tidySystem && pack.brain.reportSystem)
  assert.equal(pack.judge.tidySchema.type, 'object')
  assert.equal(pack.brain.reportSchema.type, 'object')
})

test('pack_v3_carries_the_sleep_section', () => {
  assert.equal(pack.version, 3)
  assert.ok(pack.sleep, 'sleep section')
  for (const k of ['addendum', 'system', 'brainSystem']) assert.ok(pack.sleep[k].length > 0, k)
  assert.equal(pack.sleep.verdictSchema.type, 'object')
  assert.equal(pack.sleep.brainVerdictSchema.type, 'object')
  assert.ok(pack.timing.wakePrerollMs > 0 && pack.timing.sleepConfirmS > 0 && pack.timing.wakeOutcomeS > 0)
  assert.ok(pack.thresholds.sleepConf > 0.5 && pack.thresholds.sleepAnswerMaxWords >= 1)
  assert.ok(pack.words.sleepPhrases.length > 20 && pack.words.sleepFillers.length > 0)
  for (const key of ['sleep', 'sleep_ask']) assert.ok(pack.clips[key].length >= 1, `clip ${key}`)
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
