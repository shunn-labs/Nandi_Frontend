// joiner.test.js — a sentence cut in half by a pause is put together again (spec L-028).
//
//     node --test src/lib/live/joiner.test.js

import assert from 'node:assert/strict'
import test from 'node:test'
import { LineJoiner, MAX_WAIT_S, joinAudio, joinLines, joinText, unfinished } from './joiner.js'
import { LiveRules } from './rules.js'
import { HeardLine } from './types.js'
import { pack } from './test/testRig.js'

const cut = t => unfinished(t, pack.words)

test('which lines stop in the middle', () => {
  for (const t of ['Open the camera on...', 'No, मैं बोल रहा हूँ मेरे-', 'Turn on the light and', 'Turn on the light, and.', 'Close कर दो और...',
    'और।', 'एक काम करो कि...', 'Can you please, uh...', 'Send it to', 'Look at the total for the', 'Okay, then,', 'Start my…', 'photo में']) {
    assert.ok(cut(t), t)
  }
  for (const t of ['', '   ', 'Turn on the light.', 'Turn on the light', 'Who are you talking to?', 'This is the one I work with.',
    'ठीक है।', 'Is that all? And?', 'Later, later on.', 'I think so.', 'तुम सो जाओ', 'Set it to 30']) {
    assert.ok(!cut(t), t)
  }
})

test('"and after that" is not the end of a sentence, "after that" may be (spec L-033)', () => {
  for (const t of ['Okay, इसको बंद कर दो और उसके बाद।', 'इसको बंद कर दो, और फिर।', 'Turn it off and then.', 'Turn it off. And after that.',
    'Clear the screen, after then', 'पहले light, फिर उसके बाद।', 'और उसके बाद।']) {
    assert.ok(cut(t), t)
  }
  for (const t of ['ठीक है फिर।', 'Check करो तो।', 'Do it after that.', 'उसको बंद कर दो उसके बाद।', 'और उसके बाद?', 'And then?', 'I will do it then.',
    'थोड़ी देर बाद।', 'मैं देखूँगा बाद में।']) {
    assert.ok(!cut(t), t)
  }
})

test('two halves as one text', () => {
  assert.equal(joinText('Open the camera on...', 'my tab.'), 'Open the camera on my tab.')
  assert.equal(joinText('मैं बोल रहा हूँ मेरे-', 'screen को clear कर दो।'), 'मैं बोल रहा हूँ मेरे screen को clear कर दो।')
  assert.equal(joinText('Okay, then,', 'close it.'), 'Okay, then, close it.')
  assert.equal(joinText('…', 'close it.'), 'close it.')
  assert.equal(joinText('Turn on the light, and.', 'the fan.'), 'Turn on the light, and the fan.')
})

test('two recordings as one, at most 15 s', () => {
  const a = new Int16Array(16000).fill(1)
  const b = new Int16Array(8000).fill(2)
  const j = joinAudio(a, b)
  assert.deepEqual([j.length, j[15999], j[16000]], [24000, 1, 2])
  assert.equal(joinAudio(null, b), b)
  assert.equal(joinAudio(null, undefined), null)
  assert.equal(joinAudio(new Int16Array(200000), new Int16Array(200000)).length, 240000)
  assert.equal(joinAudio(new Int16Array(300000), b).length, 240000)
})

function rig({ alone = () => false } = {}) {
  const r = { t: 100, out: [], dropped: [] }
  r.j = new LineJoiner({ rules: new LiveRules(pack.words, pack.thresholds), words: pack.words, waitS: 1.6, clock: () => r.t, alone,
    noTarget: pack.brain.voiceDoor.noTargetWords, onLine: l => r.out.push(l), onDrop: l => r.dropped.push(l.text) })
  /** a line that was said from `from` to `to`, on the clock */
  r.say = (text, from, to, extra = {}) => {
    r.t = to + 0.3
    r.j.line(Object.assign(new HeardLine(text, 'en', from, to, 300, new Int16Array(16000)), extra))
    return r.out.map(l => l.text)
  }
  return r
}

test('he goes on: one line, with the times, the sound and the doubts of both', () => {
  const r = rig()
  assert.deepEqual(r.say('Open the camera on...', 100, 102, { raw: new Int16Array(16000), sure: -0.2, db: -40, gainDb: 14, unclear: [] }), [])
  assert.ok(r.j.waiting)
  assert.equal(r.j.partial('my'), 'Open the camera on my')
  r.say('my tab.', 103, 104, { raw: new Int16Array(16000), sure: -0.9, db: -42, gainDb: 16, unclear: ['tab'] })
  assert.ok(!r.j.waiting)
  const [l] = r.out
  assert.deepEqual([l.text, l.started, l.ended, l.pieces, l.sure, l.unclear, l.db], ['Open the camera on my tab.', 100, 104, 2, -0.9, ['tab'], -42])
  assert.deepEqual([l.audio.length, l.raw.length], [32000, 32000])
})

test('what comes "after that" is one line with what was before (spec L-033)', () => {
  const r = rig()
  assert.deepEqual(r.say('Okay, इसको बंद कर दो और उसके बाद।', 100, 102, { lang: 'hi' }), [])
  assert.deepEqual(r.say('तुम सो सकते हो।', 103, 104, { lang: 'hi' }), ['Okay, इसको बंद कर दो और उसके बाद तुम सो सकते हो।'])
})

test('three pieces, and a mixed language', () => {
  const r = rig()
  r.say('Turn on the light and', 100, 101)
  r.say('uh...', 102, 102.5)
  r.say('पंखा भी।', 103, 104, { lang: 'hi' })
  assert.deepEqual(r.out.map(l => [l.text, l.pieces, l.lang]), [['Turn on the light and uh पंखा भी।', 3, 'hi']])
})

test('nobody goes on: it goes through after 1.6 s of quiet, not while he talks', () => {
  const r = rig()
  r.say('Turn on the light and', 100, 102)
  r.j.tick(103, false, 101.5)
  r.j.tick(103.5, true, 101.5)                          // he starts again
  r.j.tick(106, true, 101.5)
  assert.equal(r.out.length, 0)
  r.j.tick(107.5, false, 106.2)                         // that was a cough: his last sound was at 106.2
  assert.equal(r.out.length, 0)
  r.j.tick(107.9, false, 106.2)
  assert.deepEqual(r.out.map(l => l.text), ['Turn on the light and'])
  r.say('Turn on the light and', 110, 112)
  r.j.tick(112.3 + MAX_WAIT_S, true, 112)               // a TV that never stops does not hold it for ever
  assert.equal(r.out.length, 2)
})

test('a later line, or one that opens with her name, is a sentence of its own', () => {
  const r = rig()
  r.say('Clear the screen and', 100, 102)
  assert.deepEqual(r.say('Nandi, you can sleep now.', 102.8, 104), ['Clear the screen and', 'Nandi, you can sleep now.'])
  r.out.length = 0
  r.say('Clear the screen and', 110, 112)
  assert.deepEqual(r.say('What is that?', 114, 115), ['Clear the screen and', 'What is that?'])
})

test('a bare stop gives the half up; a stop that names something belongs to the sentence', () => {
  const r = rig()
  r.say('Open the camera and', 100, 102)
  assert.equal(r.j.partial('ruko'), 'ruko', 'the stop word must act at once')
  assert.deepEqual(r.say('No, stop.', 103, 103.5), ['No, stop.'])
  assert.deepEqual(r.dropped, ['Open the camera and'])
  r.out.length = 0
  r.say('Go to the lab camera and', 110, 112)
  assert.deepEqual(r.say('stop the recording.', 112.9, 114), ['Go to the lab camera and stop the recording.'])
})

test('one word alone never waits, unless it is one that joins; nor does what the conductor says', () => {
  const r = rig({ alone: l => l.text.startsWith('Sleep') })
  assert.deepEqual(r.say('Okay,', 100, 101), ['Okay,'])
  assert.deepEqual(r.say('Hmm...', 102, 103), ['Okay,', 'Hmm...'])
  assert.deepEqual(r.say('Sleep now...', 104, 105), ['Okay,', 'Hmm...', 'Sleep now...'])
  r.say('और।', 106, 107)
  assert.ok(r.j.waiting)
  r.j.drop()
  assert.ok(!r.j.waiting)
  assert.equal(r.out.length, 3)
})

test('somebody reading aloud: a joined line has an end', () => {
  const r = rig()
  let t = 100
  for (let i = 0; i < 12; i++) {
    r.say('one two three four five six seven,', t, t + 2)
    t += 2.5
  }
  assert.ok(r.out.length >= 1)
  for (const l of r.out) assert.ok(l.text.split(' ').length <= 60)
  assert.equal(joinLines(new HeardLine('a', 'bn', 0, 1, 1), new HeardLine('b', 'en', 1, 2, 1)).lang, 'en')
})
