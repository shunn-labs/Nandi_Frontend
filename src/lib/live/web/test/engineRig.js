// ═══════════════════════════════════════════════════════════
//  engineRig.js  –  the in-page engine on fakes (Node only, never bundled)
//
//  A LiveEngine whose page is faked: Web Locks, the mic (the test pushes
//  10 ms frames), the speech detector, the wake word, the speaker, fetch + WebSocket
//  (ElevenLabs tokens and voice, Scribe, Nandi's brain), Claude, the page
//  timers, site storage. Its messages go through the real liveReduce, as in
//  the page. Virtual time: feed() moves the clock 0.1 s per batch of ten
//  frames (the mic worklet's 100 ms batches); idle() runs the page timer
//  once per virtual second while no audio flows.
//
//  sleeps: false (the default here) is Live as it was before it could sleep
//  (always awake), which engine.test.js checks; engineSleep.test.js passes
//  true, the page's default.
// ═══════════════════════════════════════════════════════════

import { initialLive, liveReduce } from '../../../live.js'
import { LiveEngine } from '../engine.js'
import { FakeClaude, FakeLocks, FakeNet, FakeSpeaker, FakeTimers, MemoryStorage, fakeMic, fakeVad, fakeWake, frame, madeClips, message, pack, settle } from './fakes.js'

export const BRAIN_URL = 'wss://brain.example.invalid/ws/chat'
/** The brain's http base: GET /api/live/quick-actions (spec L-020). */
export const BRAIN_HTTP_URL = 'https://brain.example.invalid'
export const LINE = 'Nandi, turn off the lights.'
export const REPORT = 'Sir, the lights are off.'

export function engineRig({ brain = true, keys = true, voice = true, sleeps = false, wake = true, token = 'jwt-test', locks = null,
  onMessage = null, storage = null, httpUrl = BRAIN_HTTP_URL, idleSleepMin = null, words = true, skipped, longListening, t = 1000 } = {}) {
  const r = {}
  r.t = t
  r.clock = () => r.t
  r.net = new FakeNet()
  r.locks = locks || new FakeLocks()
  r.timers = new FakeTimers()
  r.mic = fakeMic()
  r.vads = []
  r.wakes = []
  r.speakers = []
  r.vadError = null
  r.wakeError = wake ? null : new Error('the wake word model did not load (hey_nandi.onnx: HTTP 404)')
  r.online = true
  r.token = token
  r.chat = []                                            // the chat's last lines, as the page's recentChat gives them
  r.chatAsked = []
  r.verdicts = new Map([[LINE, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: 'Okay sir.', command: 'Turn off the lights', lang: 'en' }]])
  r.claude = new FakeClaude((params) => {
    if (params.system[0].text === pack.brain.reportSystem) return message(JSON.stringify({ say: REPORT }))
    if (params.system[0].text === pack.judge.long.system) return message(JSON.stringify(r.reads(params.messages[0].content)))
    if (params.system[0].text === pack.judge.find.system) return message(JSON.stringify({ lines: r.finds(params.messages[0].content) }))
    const line = /NEW LINE: "(.*)"$/s.exec(params.messages[0].content)[1]
    return message(JSON.stringify(r.verdicts.get(line) ?? { to: 'person', kind: 'chat', confidence: 0.9, say: '', command: '', lang: 'en' }))
  })
  r.reads = () => ({ is: 'task', ending: '' })           // what a piece of something long is (spec L-038)
  r.finds = () => []                                     // which of the lines she left out he means (spec L-037)
  r.storage = storage || new MemoryStorage()
  if (keys) {
    r.storage.setItem('nandi.live.elevenlabs', 'xi-test-key')
    r.storage.setItem('nandi.live.anthropic', 'sk-ant-test-key')
  }
  r.deps = {
    locks: r.locks,
    openMic: o => r.mic.open(o),
    loadVad: async () => {
      if (r.vadError) throw r.vadError
      const v = fakeVad()
      r.vads.push(v)
      return v
    },
    loadWake: async (opts) => {
      if (r.wakeError) throw r.wakeError
      const w = fakeWake()
      w.opts = opts
      r.wakes.push(w)
      return w
    },
    createSpeaker: () => {
      const s = new FakeSpeaker({ onPlay: () => r.vadFrames() })
      r.speakers.push(s)
      return s
    },
    clips: madeClips(pack, pack.models.defaultVoice, pack.models.tts),
    random: () => 0,                                     // the quick lines: the first version not used last
    WebSocket: r.net.WebSocket,
    fetch: r.net.fetch,
    judgeClient: () => r.claude,
    setTimer: r.timers.setTimer,
    clearTimer: r.timers.clearTimer,
    setRepeat: r.timers.setRepeat,
    clearRepeat: r.timers.clearRepeat,
    online: () => r.online,
    idleSleepMin,                                        // null: the pack's number (spec L-029)
    words,                                               // false: without his word list (spec L-031)
    skipped,                                             // false: only the last line she left out, for a minute (spec L-037)
    longListening,                                       // false: a long command goes to the brain at once (spec L-038)
  }
  r.msgs = []
  r.levels = []
  r.state = initialLive()
  r.errors = []
  r.engine = new LiveEngine({
    pack, deps: r.deps, storage: r.storage, voice, sleeps,
    brain: brain ? { getToken: () => r.token, url: BRAIN_URL, httpUrl, clientId: 'web-test', deviceName: 'Test page',
      recentChat: async (n) => { r.chatAsked.push(n); return r.chat } } : null,
    onMessage: (m) => {
      if (m.kind === 'level') r.levels.push(m)          // ~8 a second while awake: kept apart from the messages tests read
      else r.msgs.push(m)
      r.state = liveReduce(r.state, m)
      if (onMessage) onMessage(m)                // the page's client (live.js), when a test gives one
    },
    clock: r.clock,
    wallMs: () => Date.UTC(2026, 11, 10, 9) + Math.round(r.t * 1000),
    onError: e => r.errors.push(e),
  })

  /** `seconds` of loud speech or a quiet room through the mic, in 100 ms batches. */
  r.feed = async (seconds, loud = false) => {
    for (let i = 0; i < Math.round(seconds * 10); i++) {
      r.t += 0.1
      if (r.mic.onFrames) r.mic.onFrames(Array.from({ length: 10 }, () => frame(loud)))
      await settle()
    }
  }
  /** `seconds` with no audio at all: the page timer runs once a second. */
  r.idle = async (seconds) => {
    for (let i = 0; i < seconds; i++) {
      r.t += 1
      r.timers.tick()
      await settle()
    }
  }
  /** One spoken line: quiet, speech, then quiet long enough for the gate to close and the transcript to come. */
  r.say = async (text, { speechS = 1.2, afterS = 1.5 } = {}) => {
    r.net.transcripts.push(text)
    await r.feed(0.3, false)
    await r.feed(speechS, true)
    await r.feed(afterS, false)
  }
  /** "hey Nandi": the wake word is armed, then a quiet moment, 0.6 s of speech and the quiet after it (where it fires). */
  r.heyNandi = async () => {
    r.wakes.at(-1).armed = true
    await r.feed(0.3, false)
    await r.feed(0.6, true)
    await r.feed(0.1, false)
  }
  /** Frames the speech detectors were given so far. */
  r.vadFrames = () => r.vads.reduce((n, v) => n + v.frames, 0)
  r.kinds = (from = 0) => r.msgs.slice(from).map(m => m.type || m.kind)
  r.of = (kind) => r.msgs.filter(m => (m.type || m.kind) === kind)
  return r
}
