// ═══════════════════════════════════════════════════════════
//  meter.js  –  what the day cost, what the gate saved, how right and how fast
//
//  Port of the agent's meter.py (via Kotlin LiveMeter.kt). Counters are kept
//  per day; with an injected key/value `storage` (the page passes localStorage)
//  each day's counters are saved under nandi.live.meter.YYYY-MM-DD.
//  Rounding follows the Python (round(x, 1), round(median)), half-even.
// ═══════════════════════════════════════════════════════════

import { pyRound, roundHalfEven } from './pyfmt.js'
import { monotonicNow } from './scheduler.js'

export const COUNTERS = ['mic_s', 'speech_s', 'stt_sent_s', 'stt_sessions', 'stt_lines', 'llm_calls', 'tok_in',
  'tok_out', 'tok_cache_read', 'tok_cache_write', 'tts_chars', 'tts_requests', 'clips_played', 'echo_dropped',
  'skipped_free', 'judged', 'acted']

const pad = n => String(n).padStart(2, '0')

/** Today in the local time zone, as YYYY-MM-DD (Java's LocalDate.now()). */
export function localDay(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** round(statistics.median(xs)) or null. */
export function median(xs) {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const h = s.length >> 1
  const m = s.length % 2 === 1 ? s[h] : (s[h - 1] + s[h]) / 2
  return roundHalfEven(m)
}

function keep(xs, x) {
  xs.push(x)
  while (xs.length > 100) xs.shift()
}

function keepLast(xs, x) {
  xs.push(Math.max(0, x))
  while (xs.length > 20) xs.shift()
}

export class LiveMeter {
  constructor({ storage = null, prices, micRate = 16000, frameMs = 10, today = () => localDay(), prefix = 'nandi.live.' }) {
    this.storage = storage
    this.prices = prices
    this.micRate = micRate
    this.today = today
    this.prefix = prefix
    this.day = today()
    this.c = new Map(COUNTERS.map(k => [k, 0]))
    this.connectMs = []
    this.sttMs = []
    this.llmMs = []
    this.ttsMs = []
    /** Speed marks per command, in ms (spec L-004): your last word → sent; sent → result; result → spoken. */
    this.startMs = []
    this.brainMs = []
    this.speakMs = []
    // accuracy: what was decided for each line, and how you marked it (right or wrong)
    this.decidedTo = new Map()
    this.marked = new Map()
    this.cpuPct = null
    this.cpuAt = null
    this.frameBytes = Math.trunc(micRate * 2 * frameMs / 1000)
    this.load()
  }

  // ── speed of commands ───────────────────────────────────────────────
  /** One command's marks (any may be null: not sent, not spoken). */
  taskTimed({ startMs = null, brainMs = null, speakMs = null } = {}) {
    if (startMs != null) keepLast(this.startMs, startMs)
    if (brainMs != null) keepLast(this.brainMs, brainMs)
    if (speakMs != null) keepLast(this.speakMs, speakMs)
  }

  /** The medians of the last 20 commands, in ms: { start, brain, speak, n }. */
  speed() {
    return { start: median(this.startMs), brain: median(this.brainMs), speak: median(this.speakMs), n: this.startMs.length }
  }

  // ── counting ────────────────────────────────────────────────────────
  add(key, n = 1) {
    this.roll()
    this.c.set(key, (this.c.get(key) ?? 0) + n)
  }

  count(key) {
    return this.c.get(key) ?? 0
  }

  micFrame(nbytes = this.frameBytes) { this.add('mic_s', nbytes / (this.micRate * 2)) }
  speechFrame(nbytes = this.frameBytes) { this.add('speech_s', nbytes / (this.micRate * 2)) }
  sttSent(nbytes) { this.add('stt_sent_s', nbytes / (this.micRate * 2)) }

  sttConnected(ms) {
    this.add('stt_sessions')
    keep(this.connectMs, ms)
  }

  sttFinal(ms) {
    this.add('stt_lines')
    keep(this.sttMs, ms)
  }

  /** usage: { in, out, cache_read, cache_write } (tokens). */
  llm(usage, ms) {
    this.add('llm_calls')
    this.add('tok_in', usage.in ?? 0)
    this.add('tok_out', usage.out ?? 0)
    this.add('tok_cache_read', usage.cache_read ?? 0)
    this.add('tok_cache_write', usage.cache_write ?? 0)
    if (ms > 0) keep(this.llmMs, ms)
  }

  ttsChars(n) {
    this.add('tts_chars', n)
    this.add('tts_requests')
  }

  ttsFirstByte(ms) { keep(this.ttsMs, ms) }
  clipPlayed() { this.add('clips_played') }

  // ── accuracy (from your "for Nandi" / "not" marks) ──────────────────
  decided(lineId, to) {
    this.decidedTo.set(lineId, to)
    if (this.decidedTo.size > 5000) [...this.decidedTo.keys()].slice(0, 1000).forEach(k => this.decidedTo.delete(k))
  }

  /** label: nandi | not_nandi. A later mark of the same line replaces the earlier one. */
  mark(lineId, label) {
    this.marked.set(lineId, label)
  }

  /** decided, marks: Map (or plain object) line id → value. */
  restoreMarks(decided, marks) {
    for (const [k, v] of entries(decided)) this.decidedTo.set(k, v)
    for (const [k, v] of entries(marks)) this.marked.set(k, v)
  }

  /** { right, marked, pct } – pct null until something is marked. */
  accuracy() {
    let right = 0
    let n = 0
    for (const [id, label] of this.marked) {
      const to = this.decidedTo.get(id)
      if (to === undefined) continue
      n++
      if ((to === 'nandi') === (label === 'nandi')) right++
    }
    return { right, marked: n, pct: n > 0 ? pyRound(100 * right / n, 1) : null }
  }

  // ── device load ─────────────────────────────────────────────────────
  /** Call about once a second with the CPU time used so far: the CPU used, as % of one core. */
  sampleCpu(cpuSeconds, wallSeconds = monotonicNow()) {
    const prev = this.cpuAt
    if (prev != null) {
      const wall = wallSeconds - prev[0]
      if (wall > 0.2) this.cpuPct = pyRound(100 * (cpuSeconds - prev[1]) / wall, 1)
    }
    this.cpuAt = [wallSeconds, cpuSeconds]
  }

  // ── money ───────────────────────────────────────────────────────────
  costOf(c) {
    const p = this.prices
    const stt = c.get('stt_sent_s') / 3600 * p.sttPerHour
    const tts = c.get('tts_chars') / 1000 * p.ttsPer1kChars
    const llm = (c.get('tok_in') * p.haikuInPerM + c.get('tok_out') * p.haikuOutPerM +
      c.get('tok_cache_read') * p.haikuCacheReadPerM + c.get('tok_cache_write') * p.haikuCacheWritePerM) / 1e6
    return { stt, tts, llm, total: stt + tts + llm }
  }

  cost() {
    return this.costOf(this.c)
  }

  /** Everything the Live panel shows, at one moment. */
  snapshot() {
    const cc = new Map(this.c)
    const cost = this.costOf(cc)
    const micS = cc.get('mic_s')
    const micH = micS / 3600
    const ungated = micH * this.prices.sttPerHour
    return {
      day: this.day,
      counters: Object.fromEntries(cc),
      sttPaidPct: micS > 0 ? pyRound(100 * cc.get('stt_sent_s') / micS, 1) : 0,
      savedUsd: Math.max(0, ungated - cost.stt),
      cost,
      costInr: cost.total * this.prices.usdInr,
      inrPerHour: micH > 0.01 ? cost.total * this.prices.usdInr / micH : null,
      medianConnectMs: median(this.connectMs),
      medianSttMs: median(this.sttMs),
      medianLlmMs: median(this.llmMs),
      medianTtsFirstMs: median(this.ttsMs),
      accuracy: this.accuracy(),
      cpuPct: this.cpuPct,
    }
  }

  // ── persistence ─────────────────────────────────────────────────────
  key(day = this.day) {
    return `${this.prefix}meter.${day}`
  }

  load() {
    if (!this.storage) return
    try {
      const raw = this.storage.getItem(this.key())
      if (!raw) return
      const saved = JSON.parse(raw)
      for (const k of COUNTERS) this.c.set(k, typeof saved[k] === 'number' ? saved[k] : 0)
    } catch {
      // a damaged day starts from zero
    }
  }

  save() {
    if (!this.storage) return
    try {
      this.storage.setItem(this.key(), JSON.stringify(Object.fromEntries(this.c)))
    } catch {
      // counting goes on in memory
    }
  }

  roll() {
    const today = this.today()
    if (today !== this.day) {
      this.save()
      this.day = today
      for (const k of COUNTERS) this.c.set(k, 0)
      this.decidedTo.clear()
      this.marked.clear()
    }
  }
}

function entries(m) {
  if (m == null) return []
  return m instanceof Map ? m.entries() : Object.entries(m)
}
