// The agent's tests/test_echocheck.py, via Kotlin LiveEchoCheckTest.kt: Nandi plays saved lines and
// measures how much of its own voice comes back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IllegalStateError, LiveEchoCheck } from './echoCheck.js'
import { LiveMeter } from './meter.js'
import { LiveClips, MemoryClipStore, textHashHex } from './voice.js'
import { LiveMode } from './conductor.js'
import { MemoryStorage, makeConductor, pack, runTest } from './test/testRig.js'

/**
 * Plays a line by feeding the check what the mic would hear: frames at `level` dB, the gate's talking
 * signal `talk` times, and `echo` transcripts dropped as Nandi's own voice.
 */
class EchoVoice {
  constructor(meter, { level = -35, talk = 2, echo = 1, stopOn = new Set() } = {}) {
    this.meter = meter
    this.level = level
    this.talk = talk
    this.echo = echo
    this.stopOn = stopOn
    this.speaking = false
    this.check = null
    this.played = []
  }

  async playPcm(text) {
    this.played.push(text)
    this.speaking = true
    for (let i = 0; i < 100; i++) this.check.onFrame(i % 2 === 1 ? this.level : this.level - 20, i < this.talk)   // 1 s of 10 ms frames
    this.meter.add('echo_dropped', this.echo)
    this.meter.add('stt_sent_s', 1.5)
    this.speaking = false
    this.check.onFrame(-20, true)                                 // after the line: not counted
    return !this.stopOn.has(text)
  }
}

const lineList = n => Array.from({ length: n }, (_, i) => [`line ${i}`, new Int16Array(10)])

function make({ storage = null, level = -35, talk = 2, echo = 1, stopOn = new Set(), picks = n => lineList(n) } = {}) {
  const meter = new LiveMeter({ prices: pack.prices })
  const voice = new EchoVoice(meter, { level, talk, echo, stopOn })
  const check = new LiveEchoCheck({ voice, room: () => -60, meter, lines: picks, storage,
    sleep: async () => { await Promise.resolve() }, wallMs: () => 0 })
  voice.check = check
  return [check, voice]
}

test('strong_echo_is_measured', () => runTest(async () => {
  const storage = new MemoryStorage()
  const [check, voice] = make({ storage, level: -35, talk: 2, echo: 1 })
  const r = await check.run()
  assert.deepEqual(voice.played, ['line 0', 'line 1', 'line 2'])
  assert.equal(r.lines, 3)
  assert.equal(r.overRoomDb, 25.0)                                // loud part -35 dBFS over a -60 dBFS room
  assert.equal(r.talkEvents, 6)                                   // 2 per line, only while Nandi spoke
  assert.equal(r.echoLines, 3)
  assert.equal(r.sentS, 4.5)
  assert.equal(r.stoppedItself, 0)
  assert.ok(r.text().includes('+25 dB over the room') && r.text().includes('stopped itself 0×'), r.text())
  const saved = check.saved()
  assert.equal(saved[0].over_room_db, 25.0)
  assert.equal(saved[0].talk_events, 6)
  assert.equal(check.running, false)
  assert.equal(check.last, r)
}))

test('good_echo_canceller_and_a_self_stop', () => runTest(async () => {
  const [check] = make({ level: -57, talk: 0, echo: 0, stopOn: new Set(['line 1']) })
  const r = await check.run()
  assert.equal(r.overRoomDb, 3.0)
  assert.equal(r.talkEvents, 0)
  assert.equal(r.echoLines, 0)
  assert.equal(r.stoppedItself, 1)
}))

test('no_clips_yet', () => runTest(async () => {
  const [check] = make({ picks: () => [] })
  await assert.rejects(check.run(), (e) => {
    assert.ok(e instanceof IllegalStateError)
    assert.ok(e.message.includes("aren't made yet"), e.message)
    return true
  })
  assert.equal(check.running, false)
}))

test('frames_outside_a_check_are_ignored', () => {
  const [check, voice] = make()
  voice.speaking = true
  check.onFrame(-10, true)
  assert.equal(check.levels.length, 0)
  assert.equal(check.talk, 0)
})

test('blocked_says_why', () => runTest(async (s) => {
  const m = makeConductor(s)
  const c = m.c
  assert.equal(LiveEchoCheck.blocked({ running: false, muted: false, conductor: c }), '')
  assert.ok(LiveEchoCheck.blocked({ running: true, muted: false, conductor: c }).includes('already'))
  assert.ok(LiveEchoCheck.blocked({ running: false, muted: true, conductor: c }).includes('muted'))
  m.voice.speaking = true
  assert.ok(LiveEchoCheck.blocked({ running: false, muted: false, conductor: c }).includes('speaking'))
  m.voice.speaking = false
  c.mode = LiveMode.DICTATION
  assert.ok(LiveEchoCheck.blocked({ running: false, muted: false, conductor: c }).includes('dictation'))
}))

test('clips_longest_picks_the_longest_made', () => {
  const tts = { voiceId: 'V', model: 'M', async* stream() {} }
  const store = new MemoryClipStore()
  const clips = new LiveClips({ tts, texts: pack.clips, store })
  for (const [key, i, bytes] of [['ok', 0, 100], ['go_on', 1, 900], ['busy_on', 0, 500], ['done', 0, 300]]) {
    store.set(clips.path(key, i), new Int16Array(bytes / 2))
  }
  const picked = clips.longest(LiveEchoCheck.LINES)
  assert.deepEqual(picked.map(p => p[0]), ["Go on sir, I'm noting it.", 'ठीक है sir, मैं चुप रहूँगा।', 'Done, sir.'])
  assert.equal(picked[0][1].length, 450)                          // 900 bytes of PCM16
})

test('saved_clips_are_named_by_their_wording_and_old_ones_go', () => runTest(async () => {
  // phone a1100b0 (LiveClips): <key>_<n>_<Java hashCode of the text, hex>.pcm, so a line changed in the
  // pack is made again; once anything is made, files of this voice and model that no line names are dropped
  const tts = { voiceId: 'V', model: 'M', async* stream() { yield new Int16Array(10) } }
  const store = new MemoryClipStore()
  const texts = { ok: ['Okay sir.'], sleep: ['Okay sir, मैं सो रहा हूँ। ज़रूरत हो तो मेरा नाम लीजिए।'] }
  const clips = new LiveClips({ tts, texts, store })
  assert.equal(clips.path('sleep', 0), 'V/M/sleep_0_4d71d7a.pcm')   // the same name the phone gives (checked with Java)
  assert.equal(textHashHex('polygenelubricants'), '80000000')        // a negative hash, as Integer.toHexString shows it
  store.set('V/M/sleep_0.pcm', new Int16Array(5))                    // the old name, before the hash
  store.set('V/M/sleep_0_1234abcd.pcm', new Int16Array(5))           // the Pi's goodnight line, with the clap
  store.set('W/M/ok_0.pcm', new Int16Array(5))                       // another voice keeps its own set
  assert.equal(await clips.ensure(), 2)
  assert.deepEqual(store.keys().sort(), ['V/M/ok_0_' + textHashHex('Okay sir.') + '.pcm', 'V/M/sleep_0_4d71d7a.pcm', 'W/M/ok_0.pcm'])
  assert.equal(await clips.ensure(), 0)                              // all made: nothing made, nothing dropped
  assert.equal(store.keys().length, 3)
}))
