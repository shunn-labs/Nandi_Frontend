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

test('on a call nothing is said, not even a line that already waited for its turn; after it she talks again (spec L-034)', async () => {
  let done
  const heard = []
  const speaker = { async play(chunks) { for await (const c of chunks) heard.push(c.length); return new Promise((ok) => { done = ok }) }, stop() { done(false) } }
  const v = new LiveVoice({ speaker, tts: { async* stream() { yield new Int16Array(10) } }, clips: null, meter: { clipPlayed() {} }, echoTailS: 0.6, clock: () => 0 })
  const first = v.say('The report is ready.')
  const second = v.say('And one more thing.')
  await new Promise(ok => setImmediate(ok))
  assert.equal(v.speaking, true)
  v.setStill(true)
  assert.deepEqual([await first, await second], [false, false])
  assert.deepEqual([await v.say('Hello?'), await v.playPcm('Bye.', new Int16Array(5)), await v.sound(new Int16Array(5))], [null, null, false])
  assert.deepEqual(heard, [10], 'one line began, nothing after it')
  v.setStill(false)
  const after = v.say('Here I am.')
  await new Promise(ok => setImmediate(ok))
  done(true)
  assert.equal(await after, true)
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

// ── spec L-023: a pause is checked again at the first sound, and a stop also ends what waits behind it ──
function turnRig() {
  const shown = []
  const played = []
  let t = 0
  const gates = []
  const opened = []
  const closed = []
  const tts = { voiceId: 'V', model: 'M', async* stream(text) {
    opened.push(text)
    try { yield new Int16Array(10); yield new Int16Array(10) } finally { closed.push(text) }
  } }
  // plays the first chunk, then waits until the test ends the line (true) or stop() does (false)
  const speaker = {
    async play(chunks) {
      const it = chunks[Symbol.asyncIterator]()
      await it.next()
      played.push(1)
      const ok = await new Promise((resolve) => { gates.push(resolve) })
      await it.return()
      return ok
    },
    stop() { const g = gates.pop(); if (g) g(false) },
  }
  const v = new LiveVoice({ speaker, tts, clips: null, meter: { clipPlayed() {} }, echoTailS: 0.6, clock: () => t, tags: false })
  v.onSaid = (text) => shown.push(text)
  const settle = () => new Promise((r) => { setTimeout(r, 0) })
  return { v, shown, played, opened, closed, gates, settle, later: (s) => { t += s } }
}

test('hold: nothing is said or shown when the pause is over by its first sound; null, not false', async () => {
  const R = turnRig()
  const info = {}
  let started = 0
  assert.equal(await R.v.say('Volume 40.', undefined, { hold: () => true, info, onStart: () => { started++ } }), null)
  await R.settle()
  assert.deepEqual([R.shown, R.played, started, info.heardS, R.v.speaking], [[], [], 0, 0, false])
  assert.deepEqual([R.opened, R.closed], [['Volume 40.'], ['Volume 40.']], 'the voice was opened (its first sound was ready) and closed')
})

test('a line that starts tells when, and how long it was heard before a stop', async () => {
  const R = turnRig()
  const info = {}
  let started = 0
  const p = R.v.say('It is 26 degrees outside right now.', undefined, { hold: () => false, info, onStart: () => { started++ } })
  await R.settle()
  assert.deepEqual([R.shown, started], [['It is 26 degrees outside right now.'], 1])
  R.later(1.2)
  R.v.stop()
  assert.equal(await p, false)
  assert.ok(Math.abs(info.heardS - 1.2) < 1e-9)
})

test('a stop also ends the lines that wait behind the one it cuts; a line given after it is said', async () => {
  const R = turnRig()
  const first = R.v.say('One.')
  const waits = R.v.say('Two.')
  await R.settle()
  R.v.stop()
  assert.deepEqual([await first, await waits], [false, false])
  const after = R.v.say('Three.')
  await R.settle()
  R.gates.pop()(true)
  assert.equal(await after, true)
  assert.deepEqual(R.shown, ['One.', 'Three.'], '"Two." never came')
})

test('a voice that does not work is a failure, not a cut', async () => {
  const shown = []
  const tts2 = { voiceId: 'V', model: 'M', async* stream() { throw new Error('no voice') } }
  const v = new LiveVoice({ speaker: { async play() { return true }, stop() {} }, tts: tts2, clips: null, meter: { clipPlayed() {} },
    echoTailS: 0.6, clock: () => 0, tags: false })
  v.onSaid = (text, how) => shown.push(how)
  const info = {}
  assert.equal(await v.say('Hello.', undefined, { hold: () => false, info }), false)
  assert.deepEqual([info.failed, shown], [true, ['error']])
})
