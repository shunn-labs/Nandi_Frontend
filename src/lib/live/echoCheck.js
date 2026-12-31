// ═══════════════════════════════════════════════════════════
//  echoCheck.js  –  how much of Nandi's own voice the microphone still hears
//
//  Port of the agent's echocheck.py (via Kotlin LiveEchoCheck.kt).
//
//  Nandi says its 3 longest saved quick lines while everything listens as
//  usual (speech gate, transcriber, conductor). Then it reports, to compare
//  devices and echo cancellers:
//    - how loud the mic was while Nandi spoke, over the room level just before
//      (a few dB: the echo canceller removes its voice; +20 dB or more: little or none);
//    - how often the gate thought someone started talking during its own voice;
//    - how often its voice came back as text (dropped as "Nandi's own voice");
//    - whether it stopped itself (a line ended early). This must stay 0;
//    - the seconds sent to the transcriber meanwhile: what the echo costs.
//  The lines are saved audio, so a check costs only those transcriber seconds.
//
//  One check at a time. The page passes every mic frame's level and the gate's
//  talking signal to onFrame(); run() plays the lines and returns the result.
//  Results are kept as JSON lines under nandi.live.echo-checks in the injected
//  storage (the agent's echo-checks.jsonl), when one is given.
// ═══════════════════════════════════════════════════════════

import { fmt0, pyFixed, pyRound, roundHalfEven } from './pyfmt.js'
import { liveData } from './types.js'

/** The check could not start (Kotlin's IllegalStateException, Python's ValueError). */
export class IllegalStateError extends Error {
  constructor(message) {
    super(message)
    this.name = 'IllegalStateError'
  }
}

/** One echo check's numbers (agent: echocheck.EchoResult). */
export class LiveEchoResult {
  constructor({ lines, overRoomDb, talkEvents, echoLines, stoppedItself, sentS, roomDb, voiceDb }) {
    this.lines = lines
    /** Median over lines: the loud part of the mic while Nandi spoke, minus the room. */
    this.overRoomDb = overRoomDb
    /** "Someone started talking" from the gate while Nandi spoke. */
    this.talkEvents = talkEvents
    /** Its voice came back as text (dropped as "Nandi's own voice"). */
    this.echoLines = echoLines
    /** Lines that ended early. Must stay 0. */
    this.stoppedItself = stoppedItself
    /** Seconds sent to the transcriber during the check: what the echo costs. */
    this.sentS = sentS
    /** The room before the lines (the gate's noise floor), dBFS. */
    this.roomDb = roomDb
    /** The loud part of the mic while Nandi spoke, dBFS. */
    this.voiceDb = voiceDb
  }

  text() {
    // Python's f"{x:+.0f}": always a sign ("-0" stays "-0", which Kotlin's BigDecimal prints as "+0")
    const s = this.overRoomDb == null ? null : fmt0(this.overRoomDb)
    const over = s == null ? '–' : s.startsWith('-') ? `${s} dB` : `+${s} dB`
    return `Echo check (${this.lines} lines): its voice came back ${over} over the room · seemed to hear someone ${this.talkEvents}× · ` +
      `heard itself as text ${this.echoLines}× · stopped itself ${this.stoppedItself}× · ${pyFixed(this.sentS, 1)} s sent`
  }

  data() {
    return {
      lines: this.lines, over_room_db: this.overRoomDb, talk_events: this.talkEvents, echo_lines: this.echoLines,
      stopped_itself: this.stoppedItself, sent_s: this.sentS, room_db: this.roomDb, voice_db: this.voiceDb,
    }
  }
}

const pad = n => String(n).padStart(2, '0')

/** Python's datetime.isoformat(timespec="seconds") in local time. */
function isoLocal(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export class LiveEchoCheck {
  static LINES = 3
  /** Between the lines. */
  static GAP_S = 0.8
  /** After the last line, so late transcripts of its echo still count. */
  static SETTLE_S = 3.0

  /**
   * voice  { speaking, playPcm(text, pcm, signal) → Promise<boolean> } (LiveVoice)
   * room   () → the room level now (the gate's noise floor), dBFS
   * lines  (n) → the n longest saved quick lines, longest first: [text, Int16Array]
   * sleep  (seconds, signal) → Promise (the scheduler's sleep)
   */
  constructor({ voice, room, meter, lines, storage = null, sleep, wallMs = () => Date.now(), key = 'nandi.live.echo-checks' }) {
    this.voice = voice
    this.room = room
    this.meter = meter
    this.lines = lines
    this.storage = storage
    this.sleep = sleep
    this.wallMs = wallMs
    this.key = key
    this.running = false
    this.last = null
    this.levels = []
    this.talk = 0
  }

  onFrame(levelDb, talking) {
    if (!this.running || !this.voice.speaking) return
    this.levels.push(levelDb)
    if (talking === true) this.talk++
  }

  /** Plays the lines and measures. Rejects with IllegalStateError when the saved lines aren't made yet. */
  async run(signal) {
    const picks = this.lines(LiveEchoCheck.LINES)
    if (!picks.length) throw new IllegalStateError("the saved quick lines aren't made yet (they are made when Live starts)")
    this.running = true
    this.talk = 0
    const echo0 = this.meter.count('echo_dropped')
    const sent0 = this.meter.count('stt_sent_s')
    const over = []
    const rooms = []
    const voices = []
    let stopped = 0
    try {
      for (let i = 0; i < picks.length; i++) {
        const [text, pcm] = picks[i]
        if (i > 0) await this.sleep(LiveEchoCheck.GAP_S, signal)
        const r = this.room()
        this.levels = []
        if (!(await this.voice.playPcm(text, pcm, signal))) stopped++
        if (this.levels.length) {
          const loud = p90(this.levels)
          rooms.push(r)
          voices.push(loud)
          over.push(loud - r)
        }
      }
      await this.sleep(LiveEchoCheck.SETTLE_S, signal)
    } finally {
      this.running = false
    }
    const res = new LiveEchoResult({
      lines: picks.length, overRoomDb: median1(over), talkEvents: this.talk,
      echoLines: roundHalfEven(this.meter.count('echo_dropped') - echo0), stoppedItself: stopped,
      sentS: pyRound(this.meter.count('stt_sent_s') - sent0, 1), roomDb: median1(rooms), voiceDb: median1(voices),
    })
    this.last = res
    this.save(res)
    return res
  }

  save(r) {
    if (!this.storage) return
    try {
      const line = JSON.stringify(liveData({ time: isoLocal(this.wallMs()), ...r.data() }))
      const before = this.storage.getItem(this.key) || ''
      this.storage.setItem(this.key, before + line + '\n')
    } catch {
      // a full storage loses the record, never the result
    }
  }

  /** The saved results, oldest first. */
  saved() {
    if (!this.storage) return []
    const raw = this.storage.getItem(this.key) || ''
    const out = []
    for (const l of raw.split('\n')) {
      if (!l.trim()) continue
      try { out.push(JSON.parse(l)) } catch { /* a damaged line is skipped */ }
    }
    return out
  }

  /** Why a check can't start now ("" when it can). */
  static blocked({ running, muted, conductor }) {
    if (running) return 'a check is already running'
    if (muted) return 'Live is muted'
    if (conductor.speaking) return 'Nandi is speaking; try again in a moment'
    if (conductor.commandActive) return 'a command is running; cancel it first'
    if (conductor.mode === 'dictation') return 'long listening is on; end it first'
    if (conductor.mode === 'busy') return 'busy mode is on; end it first'
    return ''
  }
}

function p90(xs) {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.trunc(0.9 * s.length))]
}

/** round(statistics.median(xs), 1), or null. */
function median1(xs) {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  const v = s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2
  return pyRound(v, 1)
}
