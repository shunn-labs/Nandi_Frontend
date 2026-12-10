// ═══════════════════════════════════════════════════════════
//  testRun.js  –  "Run test lines": recorded lines through Scribe and the judge
//
//  Port of Kotlin LiveTestRun.kt (the Pi's `nandi live test`, the PC's
//  `bin/live test-lines`). Each line is judged on its own as if Nandi were
//  idle; nothing is spoken, so it costs no voice credits. The score shows how
//  the agent classifies; the timings show what this device and network add.
//
//  The transcriber session comes from the same injected factory as the ears
//  (README.md); audio goes in 100 ms chunks at `pace` × real time, timed by the
//  scheduler (the page keeps pumping it, or a test drives virtual time).
// ═══════════════════════════════════════════════════════════

import { pyFixed, pyStrip, roundHalfEven, ktDouble } from './pyfmt.js'
import { LiveBus } from './bus.js'
import { Conductor } from './conductor.js'
import { pcmBytes } from './ears.js'
import { childController, deferred, errMessage, guard, isCancel } from './scheduler.js'
import { HeardLine, str } from './types.js'

export class TestLine {
  /** pcm: Int16Array at 16 kHz; label: nandi | person | phone | … */
  constructor(name, label, pcm) {
    this.name = name
    this.label = label
    this.pcm = pcm
  }
}

export class TestRow {
  constructor(name, expected, decided, what, conf, heard, sttMs, llmMs, ok) {
    this.name = name
    this.expected = expected
    this.decided = decided
    this.what = what
    /** null when the line was not judged. */
    this.conf = conf
    this.heard = heard
    this.sttMs = sttMs
    this.llmMs = llmMs
    this.ok = ok
  }
}

export class TestResult {
  constructor(right, total, medianSttMs, medianLlmMs, medianConnectMs, costUsd, rows) {
    this.right = right
    this.total = total
    this.medianSttMs = medianSttMs
    this.medianLlmMs = medianLlmMs
    this.medianConnectMs = medianConnectMs
    this.costUsd = costUsd
    this.rows = rows
  }

  /** Kotlin's Math.round(1000.0 * right / total) / 10.0 (there is no Python counterpart). */
  get pct() {
    return this.total > 0 ? Math.round(1000 * this.right / this.total) / 10 : null
  }

  report() {
    const rows = this.rows.map(r =>
      `${r.ok ? '✓' : '✗'} ${r.name}  expected ${r.expected.padEnd(6)} → ${r.decided.padEnd(7)} ` +
      `${r.what.padEnd(14)} conf ${(r.conf == null ? 'None' : ktDouble(r.conf)).padEnd(4)}  heard: ${r.heard}`).join('\n')
    return rows + `\n\nright ${this.right}/${this.total} · median text ${this.medianSttMs} ms · median judge ${this.medianLlmMs} ms · ` +
      `connect ${this.medianConnectMs} ms · $${pyFixed(this.costUsd, 4)}\n`
  }
}

/** Nothing is spoken. */
const Silent = {
  speaking: false,
  overlaps: () => false,
  textsBetween: () => [],
  lastText: () => '',
  stop: () => {},
  say: async () => true,
  clip: async () => true,
}

/** Nothing runs. */
const NoAction = {
  run: async () => true,
  cancel: () => false,
}

/** Sends audio like Live does (100 ms chunks, at `pace` × real time), commits, waits for the text. */
async function transcribe(pcm, factory, meter, pace, clock, scheduler, signal) {
  const got = deferred()
  const s = factory(true, (msg) => {
    if (str(msg, 'message_type') === 'committed_transcript_with_timestamps') got.complete(msg)
  })
  await guard(s.open(signal), signal)
  meter.sttConnected(s.connectMs)
  const chunk = 1600                                            // 100 ms of 16 kHz samples
  try {
    for (let i = 0; i < pcm.length; i += chunk) {
      const bytes = pcmBytes(pcm.subarray(i, Math.min(pcm.length, i + chunk)))
      await s.send(bytes)
      meter.sttSent(bytes.length)
      await scheduler.sleep(Math.trunc(100 / pace) / 1000, signal)
    }
    const t0 = clock()
    await s.commit()
    const msg = await scheduler.timeout(got.promise, 8, signal)
    const ms = (clock() - t0) * 1000
    meter.sttFinal(ms)
    return { text: msg ? pyStrip(str(msg, 'text')) : '', lang: msg ? str(msg, 'language_code') : '', ms }
  } finally {
    await s.close()
  }
}

export const LiveTestRun = {
  /**
   * lines: TestLine[]; judge: the Live judge; factory: the transcriber session factory.
   * Resolves with a TestResult; progress(row) after each line.
   */
  async run(lines, pack, judge, meter, store, factory,
    { pace = 2.0, clock, progress = () => {}, scheduler, signal, wallMs = () => Date.now() } = {}) {
    const bus = new LiveBus({ wallMs })
    const rows = []
    for (const line of lines) {
      let r
      try {
        r = await transcribe(line.pcm, factory, meter, pace, clock, scheduler, signal)
      } catch (e) {
        if (isCancel(e)) throw e
        r = { text: '', lang: '', ms: 0 }
        bus.emit('notice', { text: `Transcriber problem: ${errMessage(e)}` })
      }
      // a fresh conductor per line, idle, with nothing to say and nothing to run; its replies are
      // cancelled as soon as the line is decided (Kotlin: a child scope, cancelled after handle)
      const scope = childController(signal)
      const c = new Conductor({
        voice: Silent, judge, executor: NoAction, store, bus, meter, pack, scheduler,
        clock, sleep: async () => {}, signal: scope.signal, onError: () => {}, wallMs,
      })
      const now = clock()
      const before = bus.history.length
      try {
        await c.handle(new HeardLine(r.text || '(nothing heard)', r.lang, now, now, r.ms), signal)
      } finally {
        scope.controller.abort()
        scope.dispose()
      }
      const ev = bus.history.slice(before).find(e => e.kind === 'line')
      const decided = ev ? str(ev, 'to') : '?'
      const row = new TestRow(line.name, line.label, decided, ev ? str(ev, 'what') : '',
        ev && typeof ev.conf === 'number' ? ev.conf : null, r.text, roundHalfEven(r.ms),
        ev && typeof ev.llm_ms === 'number' ? Math.trunc(ev.llm_ms) : null,
        (line.label === 'nandi') === (decided === 'nandi'))
      rows.push(row)
      progress(row)
    }
    const snap = meter.snapshot()
    return new TestResult(rows.filter(x => x.ok).length, rows.length, snap.medianSttMs, snap.medianLlmMs, snap.medianConnectMs,
      snap.cost.total, rows)
  },
}
