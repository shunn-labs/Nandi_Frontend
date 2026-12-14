// The voice's text handling and the quick lines' versions (spec L-005, L-007): voice tags reach the voice
// only when the pack allows them and are never shown; a quick line is a version at random, never one of the
// last two used, remembered across visits.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveClips, LiveVoice, MemoryClipStore, stripTags } from './voice.js'
import { clipMemory } from './web/engine.js'
import { MemoryStorage, pack } from './test/testRig.js'

test('stripTags takes out voice tags and nothing else', () => {
  assert.equal(stripTags('[laughs] Haha, okay.'), 'Haha, okay.')
  assert.equal(stripTags('Long day? [sighs] Chalo, so jao.'), 'Long day? Chalo, so jao.')
  assert.equal(stripTags('ठीक है [excited] बढ़िया!'), 'ठीक है बढ़िया!')
  assert.equal(stripTags('Option [1] or [A]'), 'Option [1] or [A]')
  assert.equal(stripTags('no tags here'), 'no tags here')
  assert.equal(stripTags('[laughs]'), '')
})

function voiceRig(tags) {
  const sent = []
  const shown = []
  const tts = { voiceId: 'V', model: 'M', async* stream(text) { sent.push(text); yield new Int16Array(10) } }
  const speaker = { async play(chunks) { for await (const c of chunks) void c; return true }, stop() {} }
  const v = new LiveVoice({ speaker, tts, clips: null, meter: { clipPlayed() {} }, echoTailS: 0.6, clock: () => 0, tags })
  v.onSaid = (text, how) => shown.push([text, how])
  return { v, sent, shown }
}

test('tags on: the voice gets them; the screen and the echo memory never do', async () => {
  const { v, sent, shown } = voiceRig(true)
  await v.say('[laughs] Haha, okay.')
  assert.deepEqual(sent, ['[laughs] Haha, okay.'])
  assert.deepEqual(shown, [['Haha, okay.', 'voice']])
  assert.deepEqual(v.recentTexts(3), ['Haha, okay.'])
})

test('tags off (the pack switch): taken out before the voice; a line that is only a tag says nothing', async () => {
  const { v, sent } = voiceRig(false)
  await v.say('[laughs] Haha, okay.')
  assert.equal(await v.say('[sighs]'), true)
  assert.deepEqual(sent, ['Haha, okay.'])
})

const tts = { voiceId: 'V', model: 'M', async* stream() {} }

test('a version at random, never one of the last two used', () => {
  const clips = new LiveClips({ tts, texts: pack.clips, store: new MemoryClipStore() })
  for (const key of Object.keys(pack.clips)) {
    const seen = []
    for (let k = 0; k < 60; k++) seen.push(clips.pick(key)[0])
    for (let k = 2; k < seen.length; k++) {
      assert.notEqual(seen[k], seen[k - 1], key)
      assert.notEqual(seen[k], seen[k - 2], key)
    }
    assert.ok(new Set(seen).size >= Math.min(4, pack.clips[key].length), `${key}: the versions are used`)
  }
})

test('one version: always it; two: they take turns', () => {
  const clips = new LiveClips({ tts, texts: { one: ['A'], two: ['A', 'B'] }, store: new MemoryClipStore(), random: () => 0 })
  assert.deepEqual([0, 1, 2].map(() => clips.pick('one')[0]), ['A', 'A', 'A'])
  assert.deepEqual([0, 1, 2, 3].map(() => clips.pick('two')[0]), ['A', 'B', 'A', 'B'])
})

test('the last versions used are kept in the browser, so a reload does not repeat them', () => {
  const storage = new MemoryStorage()
  const texts = { sleep: ['a', 'b', 'c', 'd'] }
  const first = new LiveClips({ tts, texts, store: new MemoryClipStore(), random: () => 0, recent: clipMemory(storage) })
  assert.deepEqual([first.pick('sleep')[0], first.pick('sleep')[0]], ['a', 'b'])
  const after = new LiveClips({ tts, texts, store: new MemoryClipStore(), random: () => 0, recent: clipMemory(storage) })
  assert.equal(after.pick('sleep')[0], 'c', 'a and b were the last two, even after a reload')
  assert.deepEqual(JSON.parse(storage.getItem('nandi.live.clip_recent')), { sleep: [1, 2] })
  storage.setItem('nandi.live.clip_recent', 'not json')
  assert.doesNotThrow(() => after.pick('sleep'))
  assert.equal(clipMemory(null), null)
})
