// Spec L-028 in the whole engine, on fakes: the automatic volume sits before the speech detector, the gate and the
// transcriber; the recording that is kept is the sound as the mic gave it; "hey Nandi" sets the volume of the first
// sentence; and a line that may not be his takes that word to the brain. engineRig's own speech is loud (-15 dBFS);
// here the voice is quiet, as from a chair or from across the room.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveGate } from '../gate.js'
import { pcmFromBytes } from '../ears.js'
import { LINE, engineRig } from './test/engineRig.js'
import { fakeVad, pack, settle } from './test/fakes.js'

/** 10 ms of a 220 Hz tone whose level is `db` dBFS. */
function tone(db) {
  const amp = Math.SQRT2 * 32768 * 10 ** (db / 20)
  return Int16Array.from({ length: 160 }, (_, i) => Math.round(amp * Math.sin(2 * Math.PI * 220 * i / 16000)))
}
const room = () => Int16Array.from({ length: 160 }, (_, i) => ((i * 7) % 11) - 5)

async function hear(r, seconds, make) {
  for (let i = 0; i < Math.round(seconds * 10); i++) {
    r.t += 0.1
    r.mic.onFrames(Array.from({ length: 10 }, make))
    await settle()
  }
}

/** One line at this level, and the quiet after it. */
async function say(r, text, db, speechS = 1.5) {
  r.net.transcripts.push(text)
  await hear(r, 0.3, room)
  await hear(r, speechS, () => tone(db))
  await hear(r, 1.5, room)
}

/** The sound that went to the transcriber, as 10 ms frames. */
function transcribed(r) {
  const out = []
  for (const s of r.net.scribeSockets) {
    for (const m of s.sent.filter(x => x.audio_base_64)) {
      const pcm = pcmFromBytes(Uint8Array.from(Buffer.from(m.audio_base_64, 'base64')))
      for (let i = 0; i + 160 <= pcm.length; i += 160) out.push(pcm.slice(i, i + 160))
    }
  }
  return out
}
const loudest = frames => Math.max(...frames.map(f => LiveGate.levelDb(f)))
/** The level of the last second of speech in these frames. */
const settled = (frames) => {
  const loud = frames.map(f => LiveGate.levelDb(f)).filter(db => db > -45)
  return loud.slice(-100).reduce((a, b) => a + b, 0) / Math.min(100, loud.length)
}

test('a quiet voice reaches the transcriber at the usual level; the recording is the sound as the mic gave it', async () => {
  const r = engineRig()
  const kept = []
  const checked = []
  r.deps.voiceGate = { check: async (line) => { checked.push(line); return { verdict: 'owner', score: 0.7 } } }
  r.deps.keepClip = async (id, line) => { kept.push({ id, line }) }
  await r.engine.start()
  await say(r, LINE, -46)
  await r.feed(5)
  assert.equal(r.state.tasks[0].status, 'done', 'heard, judged and done')

  const heard = settled(transcribed(r))
  assert.ok(Math.abs(heard - pack.level.targetDb) < 2, `the transcriber got ${heard.toFixed(1)} dBFS`)
  const [line] = checked
  assert.ok(Math.abs(settled([line.audio.slice(-160 * 150, -160 * 90)]) - pack.level.targetDb) < 3, 'so did the voice check')
  assert.equal(kept.length, 1)
  assert.equal(kept[0].line, line)
  assert.equal(kept[0].id, r.of('line').at(-1).id, 'under the id of its record in the log')
  assert.equal(line.raw.length, line.audio.length, 'the same stretch')
  const raws = Array.from({ length: line.raw.length / 160 }, (_, i) => line.raw.slice(i * 160, i * 160 + 160))
  assert.ok(Math.abs(loudest(raws) + 46) < 0.5, `the recording stays at ${loudest(raws).toFixed(1)} dBFS`)

  const rec = r.of('line').at(-1)
  assert.ok(Math.abs(rec.db + 46) < 1.5, `the log says how loud he was: ${rec.db}`)
  assert.ok(rec.gain > 17 && rec.gain < 23, `and what was added: ${rec.gain}`)
  assert.deepEqual(r.errors, [])
})

test('from across the room: heard with the automatic volume, lost without it', async () => {
  const far = -54                                         // under the gate's own limit of -50 dBFS
  /** The real speech detector knows speech this quiet; the rig's needs a loud frame. */
  const keen = async () => {
    const v = fakeVad()
    const { process } = v
    v.process = f => process.call(v, f.map(x => Math.max(-32768, Math.min(32767, x * 20))))
    return v
  }
  const r = engineRig()
  r.deps.loadVad = keen
  await r.engine.start()
  await say(r, LINE, far)
  await r.feed(2)
  assert.equal(r.of('line').at(-1)?.text, LINE)

  const off = engineRig()
  off.deps.level = false                                  // the server's switch LIVE_LEVEL=off
  off.deps.loadVad = keen
  await off.engine.start()
  await say(off, LINE, far)
  await off.feed(2)
  assert.equal(off.net.scribeSockets.length, 0, 'the speech gate never opened')
  assert.deepEqual(off.of('line'), [])
})

test('switched off: the transcriber gets the mic\'s own sound, and the log says nothing of a volume', async () => {
  const r = engineRig()
  r.deps.level = false
  await r.engine.start()
  await say(r, LINE, -20)
  await r.feed(2)
  assert.ok(Math.abs(loudest(transcribed(r)) + 20) < 0.5)
  assert.ok(!('gain' in r.of('line').at(-1)))
})

test('nobody asks for recordings: none are kept', async () => {
  const r = engineRig()
  const lines = []
  r.deps.voiceGate = { check: async (line) => { lines.push(line); return { verdict: 'owner', score: 0.7 } } }
  await r.engine.start()
  await say(r, LINE, -30)
  await r.feed(2)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].raw ?? null, null)
})

test('"hey Nandi" sets the volume: the first words after it are already at the usual level', async () => {
  const run = async (level) => {
    const r = engineRig({ sleeps: true })
    if (!level) r.deps.level = false
    await r.engine.start()
    await hear(r, 2, room)
    r.wakes.at(-1).armed = true
    await hear(r, 0.6, () => tone(-27))                    // the wake word at arm's length: 11 dB over the first guess
    await hear(r, 0.1, room)
    assert.equal(r.state.asleep, false)
    return r
  }
  const r = await run(true)
  await say(r, LINE, -27, 0.4)
  await r.feed(2)
  const first = transcribed(r).map(f => LiveGate.levelDb(f)).filter(db => db > -45)
  assert.ok(Math.abs(first[0] - pack.level.targetDb) < 1.5, `the first loud frame sent was ${first[0].toFixed(1)} dBFS`)
  assert.ok(Math.max(...first) < pack.level.targetDb + 1.5, 'never far too loud on the way')
  assert.deepEqual(r.errors, [])
})

test('not sure it is his voice: the brain is told, and only harmless things go', async () => {
  const LIGHT = 'Nandi, switch on the bedroom light.'
  const SEND = 'Nandi, message Rahul that I am late.'
  const r = engineRig()
  r.net.brainFeatures = ['speech', 'unsure_voice']
  r.deps.voiceGate = { check: async () => ({ verdict: 'short', score: 0.31 }) }
  r.verdicts.set(LIGHT, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Switch on the bedroom light', lang: 'en',
    risk: 'low', harmless: true, action: null, effort: 'auto' })
  r.verdicts.set(SEND, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Message Rahul that I am late', lang: 'en',
    risk: 'high', harmless: false, action: null, effort: 'auto' })
  await r.engine.start()
  await say(r, LIGHT, -30)
  await r.feed(5)
  const queries = () => r.net.brainSockets.flatMap(s => s.sent).filter(m => m.query)
  assert.equal(queries().length, 1)
  assert.deepEqual(queries()[0].speaker.verdict, 'unsure')
  assert.equal(queries()[0].speaker.score, 0.31)

  await say(r, SEND, -30)
  await r.feed(5)
  assert.equal(queries().length, 1, 'nothing was sent to the brain')
  assert.ok(pack.clips.closer.includes(r.of('said').at(-1).text), 'he is asked to say it again, closer')
  assert.match(r.of('line').at(-1).what, /not sure enough/)
  assert.deepEqual(r.errors, [])
})

test('his voice, surely: the query carries no word about the voice', async () => {
  const r = engineRig()
  r.deps.voiceGate = { check: async () => ({ verdict: 'owner', score: 0.7 }) }
  await r.engine.start()
  await say(r, LINE, -30)
  await r.feed(5)
  const [q] = r.net.brainSockets.flatMap(s => s.sent).filter(m => m.query)
  assert.ok(!('speaker' in q))
})
