// The agent's tests/test_scribe.py, via Kotlin LiveEarsTest.kt: the wire format, and one connection per
// stretch of speech.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveEars, ScribeProtocol, readable } from './ears.js'
import { LiveGate, LiveGateOut } from './gate.js'
import { LiveLevel } from './level.js'
import { LiveMeter } from './meter.js'
import { LiveStore } from './store.js'
import { LiveTestRun, TestLine } from './testRun.js'
import { Verdict, liveData } from './types.js'
import { FakeJudge, MemoryStorage, pack, runTest } from './test/testRig.js'

const frame = new Int16Array(160).fill(1)

class FakeSession {
  constructor(multilang, onMessage, failOpen) {
    this.multilang = multilang
    this.onMessage = onMessage
    this.failOpen = failOpen
    this.sent = []
    this.commits = 0
    this.isClosed = false
    this.connectMs = 120
  }

  async open() { if (this.failOpen) throw new Error('server rejected WebSocket connection: HTTP 400') }
  async send(bytes) { this.sent.push(bytes) }
  async commit() { this.commits++ }
  async close() { this.isClosed = true }
}

const fast = t => ({ ...t, lingerS: 0.05, finalWaitS: 0.2 })

/** 10 ms of a 300 Hz tone at `db` dBFS. */
const tone = db => Int16Array.from({ length: 160 }, (_, i) => Math.round(32768 * 10 ** (db / 20) * Math.SQRT2 * Math.sin(2 * Math.PI * 300 * i / 16000)))

function rig(s, { failFirst = false, keepAudio = false, keepRaw = false } = {}) {
  const sessions = []
  const lines = []
  const partials = []
  const notices = []
  const meter = new LiveMeter({ prices: pack.prices })
  const ears = new LiveEars({
    meter, timing: fast(pack.timing), signal: s.backgroundSignal, onError: s.onError, scheduler: s.sched,
    onPartial: (x) => { partials.push(x) }, onLine: (x) => { lines.push(x) }, onNotice: (x) => { notices.push(x) },
    clock: s.clock, keepAudio, keepRaw,
    sessionFactory: (multilang, onMessage, withWords) => {
      const f = new FakeSession(multilang, onMessage, failFirst && sessions.length === 0)
      f.withWords = withWords
      sessions.push(f)
      return f
    },
  })
  ears.start()
  return { ears, sessions, lines, partials, notices, meter }
}

function out({ start = false, frames = 1, end = false } = {}) {
  const o = new LiveGateOut()
  o.start = start
  for (let i = 0; i < frames; i++) o.frames.push(frame)
  o.end = end
  return o
}

function query(url) {
  const q = {}
  for (const part of new URL(url).search.slice(1).split('&')) {
    const [k, v] = part.split('=').map(x => decodeURIComponent(x.replace(/\+/g, ' ')))
    ;(q[k] ||= []).push(v)
  }
  return q
}

test('url_has_the_settings', () => {
  const q = query(ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms))
  assert.deepEqual(q.model_id, ['scribe_v3_live'])
  assert.deepEqual(q.audio_format, ['pcm_16000'])
  assert.deepEqual(q.commit_strategy, ['manual'])
  assert.deepEqual(q.keyterms, ['Nandi'])
  assert.deepEqual(q.multilang_mode, ['true'])
  assert.ok(!ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms, false).includes('multilang_mode'))
})

test('url_names_his_languages_and_asks_for_word_times', () => {           // spec L-028
  const q = query(ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms, true, 16000, { languages: ['hi', 'en', 'bn'], times: true }))
  assert.deepEqual(q.language_code, ['hi'])
  assert.deepEqual(q.secondary_languages, ['en', 'bn'])
  assert.deepEqual(q.include_timestamps, ['true'])
  assert.deepEqual(q.multilang_mode, ['true'])
  const old = ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms)
  assert.ok(!/language_code|secondary_languages|include_timestamps/.test(old), 'without them: any language, as before')
})

test('how_sure_the_transcriber_was', () => {
  assert.deepEqual(readable(undefined), { sure: null, unclear: null })
  assert.deepEqual(readable([{ type: 'spacing', text: ' ' }]), { sure: null, unclear: null })
  const r = readable([{ type: 'word', text: 'open', logprob: -0.1 }, { type: 'spacing', text: ' ', logprob: -9 },
    { type: 'word', text: 'Brinki', logprob: -1.9 }])
  assert.equal(Math.round(r.sure * 100) / 100, -1)
  assert.deepEqual(r.unclear, ['Brinki'])
})

test('a_line_says_how_it_was_heard_and_keeps_the_raw_sound_only_when_asked', () => runTest(async (s) => {
  for (const keepRaw of [true, false]) {
    const r = rig(s, { keepAudio: true, keepRaw })
    const level = new LiveLevel({ startDb: -46 })                 // a distant voice: +20 dB
    const o = out({ start: true })
    o.frames = Array.from({ length: 50 }, () => level.apply(tone(-46)))
    r.ears.feed(o)
    r.ears.feed(out({ end: true }))
    await s.runCurrent()
    r.sessions.at(-1).onMessage(liveData({ message_type: 'committed_transcript_with_timestamps', text: 'lights off', language_code: 'en',
      words: [{ type: 'word', text: 'lights', logprob: -0.2 }, { type: 'word', text: 'off', logprob: -0.4 }] }))
    await s.runCurrent()
    const l = r.lines.at(-1)
    assert.ok(Math.abs(l.db - -46) < 1, `as the mic gave it: ${l.db}`)
    assert.ok(Math.abs(l.gainDb - 20) < 0.5, `what was added: ${l.gainDb}`)
    assert.ok(Math.abs(l.sure - -0.3) < 1e-9)
    assert.deepEqual(l.unclear, [])
    assert.ok(LiveGate.levelDb(l.audio) > -28, 'the voice check gets the levelled sound')
    if (keepRaw) assert.deepEqual([l.raw.length, l.raw[40]], [l.audio.length, tone(-46)[40]])
    else assert.equal(l.raw, null)
    await r.ears.stop()
  }
}))

test('chunk_message', () => {
  const m = JSON.parse(ScribeProtocol.chunkMessage(Uint8Array.of(0, 1)))
  assert.equal(m.message_type, 'input_audio_chunk')
  assert.equal(m.commit, false)
  assert.deepEqual([...Buffer.from(m.audio_base_64, 'base64')], [0, 1])
  const c = JSON.parse(ScribeProtocol.chunkMessage(new Uint8Array(0), true))
  assert.equal(c.commit, true)
  assert.equal(c.audio_base_64, '')
  assert.ok(!('previous_text' in m) && !('previous_text' in c))
  assert.equal(JSON.parse(ScribeProtocol.chunkMessage(Uint8Array.of(0, 1), false, 16000, 'Nandi, मेरा Dak खोलो।')).previous_text, 'Nandi, मेरा Dak खोलो।')   // spec L-031
})

test('one_connection_per_stretch_and_lines_come_back', () => runTest(async (s) => {
  const r = rig(s)
  r.ears.feed(out({ start: true, frames: 60 }))                   // 600 ms pre-roll
  for (let i = 0; i < 25; i++) r.ears.feed(out())
  r.ears.feed(out({ end: true }))
  await s.runCurrent()
  const ses = r.sessions[0]
  assert.equal(ses.commits, 1)
  assert.equal(ses.sent.reduce((n, b) => n + b.length, 0), 86 * 320)
  assert.ok(Math.abs(r.meter.count('stt_sent_s') - 0.86) <= 0.01)
  ses.onMessage(liveData({ message_type: 'partial_transcript', text: 'lights' }))
  ses.onMessage(liveData({ message_type: 'committed_transcript', text: 'lights off' }))     // ignored (duplicate)
  ses.onMessage(liveData({ message_type: 'committed_transcript_with_timestamps', text: 'lights off', language_code: 'en' }))
  await s.runCurrent()
  assert.deepEqual(r.partials, ['lights'])
  assert.deepEqual(r.lines.map(x => x.text), ['lights off'])
  assert.equal(r.lines[0].lang, 'en')
  await s.advanceTimeBy(0.15)
  await s.runCurrent()
  assert.ok(ses.isClosed)                                         // closed after the linger
  await r.ears.stop()
}))

test('next_stretch_within_linger_reuses_connection', () => runTest(async (s) => {
  const r = rig(s)
  r.ears.feed(out({ start: true, frames: 10 }))
  r.ears.feed(out({ end: true }))
  await s.runCurrent()
  r.ears.feed(out({ start: true, frames: 10 }))
  r.ears.feed(out({ end: true }))
  await s.runCurrent()
  assert.equal(r.sessions.length, 1)
  assert.equal(r.sessions[0].commits, 2)
  await r.ears.stop()
}))

test('refused_multilingual_falls_back', () => runTest(async (s) => {
  const r = rig(s, { failFirst: true })
  r.ears.feed(out({ start: true, frames: 10 }))
  await s.runCurrent()
  assert.equal(r.sessions.length, 2)
  assert.ok(r.sessions[0].multilang && !r.sessions[1].multilang)
  assert.ok(r.notices.some(n => n.includes('refused the languages')))
  await r.ears.stop()
}))

test('errors_become_notices', () => runTest(async (s) => {
  const r = rig(s)
  r.ears.feed(out({ start: true, frames: 10 }))
  await s.runCurrent()
  r.sessions[0].onMessage(liveData({ message_type: 'quota_exceeded', error: 'out of credits' }))
  await s.runCurrent()
  assert.ok(r.notices.length > 0 && r.notices[0].includes('quota_exceeded'))
  await r.ears.stop()
}))

test('a_refused_word_list_is_left_out_from_the_next_line_on', () => runTest(async (s) => {        // spec L-031
  const r = rig(s)
  const speak = async (message) => {
    r.ears.feed(out({ start: true, frames: 10 }))
    await s.runCurrent()
    r.sessions.at(-1).onMessage(liveData(message))
    r.sessions.at(-1).isClosed = true                              // the transcriber closes after an error
    r.ears.feed(out({ end: true }))
    await s.advanceUntilIdle()
  }
  await speak({ message_type: 'quota_exceeded', error: 'out of credits' })
  assert.equal(r.ears.withWords, true, 'only a refused request is about the words')
  await speak({ message_type: 'invalid_request', error: 'Too many keyterms.' })
  await speak({ message_type: 'invalid_request', error: 'something else' })
  r.ears.feed(out({ start: true, frames: 10 }))
  await s.runCurrent()
  assert.deepEqual([r.sessions[0].withWords, r.sessions.at(-1).withWords], [true, false])
  assert.equal(r.notices.filter(n => n === 'The next lines go without the word list').length, 1, 'told once')
  await r.ears.stop()
}))

test('test_lines_score_against_their_labels', () => runTest(async (s) => {
  const heard = new Map([[1600, 'Nandi, lights off kar do'], [3200, 'Rahul kal das baje aa jana']])
  const factory = (multilang, onMessage) => {
    let bytes = 0
    return {
      connectMs: 300,
      isClosed: false,
      async open() {},
      async send(b) { bytes += b.length },
      async commit() {
        onMessage(liveData({ message_type: 'committed_transcript_with_timestamps', text: heard.get(bytes / 2), language_code: 'en' }))
      },
      async close() {},
    }
  }
  const judge = new FakeJudge(x => (x.startsWith('Nandi')
    ? new Verdict('nandi', 'quick_command', 0.95, 'Okay sir.', 'lights off', 'en', 900)
    : new Verdict('nandi', 'question', 0.8, '', '', 'en', 800)))          // wrong on purpose
  const res = await s.drive(LiveTestRun.run([new TestLine('01_nandi', 'nandi', new Int16Array(1600)),
    new TestLine('16_person', 'person', new Int16Array(3200))], pack, judge, new LiveMeter({ prices: pack.prices }),
  new LiveStore({ storage: new MemoryStorage() }), factory, { clock: s.clock, scheduler: s.sched }))
  assert.equal(res.total, 2)
  assert.equal(res.right, 1)
  assert.ok(res.rows[0].ok && !res.rows[1].ok)
  assert.equal(res.rows[0].what, 'quick_command')
  assert.ok(res.report().includes('right 1/2'))
}))
