// ═══════════════════════════════════════════════════════════
//  reporter.js  –  one voice for results (brain mode)
//
//  Port of the agent's mouth/report.py (via Kotlin Reporter.kt).
//
//  Finished tasks gather in one box. Nandi tells them in ONE report, at your next pause:
//    - you have been quiet report_quiet_s (it never starts while you talk), Nandi is not already
//      speaking or still judging a line you just said, and it is not dictation or busy mode;
//    - the newest result is at least report_batch_s old, so results that finish together are
//      told together (only while another task still waits or runs: with nothing else open, no
//      other result can come, so it is told without that wait: spec L-004);
//    - results that worked wait while another of his tasks is still open, up to report_hold_open_s
//      after the first of them finished, so a second task given meanwhile is told with them
//      (a failure or an Allow card never waits for that);
//    - after a report has waited report_patience_s (a TV that never stops), a
//      report_short_gap_s pause is enough.
//
//  What it says:
//    one result with a short spoken line from the brain (at most report_verbatim_max_words)
//                                               → that line, exactly as the brain said it
//    a longer line, several results, or a failure → one Haiku call writes a single short report
//    "status?"                                  → told at once: what finished, runs and waits
//
//  Talked over: the same results are told once more at your next pause. "ruko": dropped (they
//  stay on the screen and in the task records). Live off: everything not told yet is dropped
//  (clear()), and a report cut off by Off is not told again: nothing from before is spoken after
//  Live is on again (spec L-001).
//
//  The voice and the judge belong to the Live session (the keys), so they are looked up each
//  time (voice(), judge() may return null); the reporter outlives a session, like the task list.
// ═══════════════════════════════════════════════════════════

import { pyStrip } from './pyfmt.js'
import { launch } from './scheduler.js'
import { RUNNING } from './tasks.js'
import { liveData } from './types.js'

export class Reporter {
  constructor({ voice, judge, tasks, timing, needsYouText, clock, signal, onError, onTold = () => {}, ownerName = () => '',
    verbatimMaxWords = Number.MAX_SAFE_INTEGER }) {
    /** One result whose brain line has at most this many words is said as the brain said it. */
    this.verbatimMaxWords = verbatimMaxWords
    /** () → what Nandi calls the owner ('' = not set): the report may use it now and then. */
    this.ownerName = ownerName
    this.voice = voice
    this.judge = judge
    this.tasks = tasks
    this.timing = timing
    this.needsYouText = needsYouText
    this.clock = clock
    this.signal = signal
    this.onError = onError
    /** (tasks) when a report about them starts (the speed marks). */
    this.onTold = onTold
    /** Finished tasks not told yet. */
    this.box = []
    /** One-off lines, e.g. an Allow card is waiting. */
    this.notes = []
    /** Only while Live listens (or sleeps, on a device that can). */
    this.enabled = false
    /** Asleep: no Haiku, the brain's own words only. */
    this.asleep = false
    this.since = 0                               // when the box last went from empty to not empty
    this.lastAdd = 0
    this.job = null
    this.hushed = false
  }

  get busy() {
    return this.job != null && this.job.isActive
  }

  // ── inputs ──────────────────────────────────────────────────────────
  add(task) {
    const now = this.clock()
    if (!this.box.length && !this.notes.length) this.since = now
    this.box.push(task)
    this.lastAdd = now
  }

  needsYou(title, lang) {
    if (!this.box.length && !this.notes.length) this.since = this.clock()
    const text = this.needsYouText[Reporter.langKey(lang)] ?? this.needsYouText.en
    this.notes.push(text.split('{title}').join(title || '…'))
  }

  /** Live off: nothing waiting is told, now or later (it stays on the screen and in the records). */
  clear() {
    const dropped = [...this.box]
    this.box.length = 0
    this.notes.length = 0
    this.tasks.markTold(dropped, 'live off')
  }

  /** Tasks the brain stopped at his word (the voice door said so): not told again. */
  drop(tasks) {
    for (const t of tasks) if (this.box.includes(t)) this.box.splice(this.box.indexOf(t), 1)
    const untold = tasks.filter(t => !t.told)
    if (untold.length) this.tasks.markTold(untold, 'voice door')
  }

  /** He answered a card by voice: "I need your OK on the screen" is not said after that. */
  dropNeedsYou() {
    this.notes.length = 0
  }

  /** "ruko" while a report plays: what it was telling counts as told (screen only). */
  hush() {
    this.hushed = true
  }

  // ── when ────────────────────────────────────────────────────────────
  due(now, userTalking, lastUserEnd, hold) {
    if (!this.enabled || (!this.box.length && !this.notes.length)) return false
    const v = this.voice()
    if (v == null) return false
    if (this.busy || v.speaking || userTalking || hold) return false
    if (this.box.length && !this.notes.length && now - this.lastAdd < this.timing.reportBatchS && this.tasks.hasOpen()) return false
    if (!this.notes.length && this.box.every(Reporter.calm) && this.tasks.hasOpen() && now - this.since < (this.timing.reportHoldOpenS ?? 0)) return false
    const waited = now - this.since
    const need = waited >= this.timing.reportPatienceS ? this.timing.reportShortGapS : this.timing.reportQuietS
    return now - lastUserEnd >= need
  }

  tick(userTalking, lastUserEnd, hold) {
    if (this.due(this.clock(), userTalking, lastUserEnd, hold)) {
      this.job = launch(sig => this.tell(sig), { signal: this.signal, onError: this.onError })
    }
  }

  /** Waits for the report that is playing, if any. */
  async join() {
    if (this.job) await this.job.join()
  }

  // ── speaking ────────────────────────────────────────────────────────
  async tell(signal) {
    const batch = [...this.box]
    this.box.length = 0
    const lines = [...this.notes]
    this.notes.length = 0
    this.hushed = false
    const lang = batch.length ? batch[batch.length - 1].lang : 'mixed'
    const early = this.voice()
    if (early && typeof early.warm === 'function') early.warm()             // spec L-015: the voice's connection, now
    let text = lines.join(' ')
    if (batch.length) text = pyStrip(`${text} ${await this.compose(batch, lang, false, signal)}`)
    if (!this.enabled) {                                  // Live went off while the report was written
      this.tasks.markTold(batch, 'live off')
      return
    }
    const v = this.voice()
    this.onTold(batch)
    const finished = v ? await v.say(text, signal) : false
    if (finished || this.hushed || !this.enabled) {       // cut off by Off: not told again either
      this.tasks.markTold(batch, finished ? 'report' : this.hushed ? 'hushed' : 'live off')
      return
    }
    const again = batch.filter(t => !t.retold)            // talked over: once more, later
    for (const t of again) t.retold = true
    this.tasks.markTold(batch.filter(t => !again.includes(t)), 'talked over twice')
    if (again.length) {
      this.box.unshift(...again)
      this.since = this.clock()
      this.lastAdd = this.since
    }
  }

  /** You asked "status?": told at once, finished-and-untold included. */
  async statusNow(lang, signal) {
    const batch = [...this.box]
    this.box.length = 0
    const text = await this.compose(batch, lang, true, signal)
    const v = this.voice()
    if (v) await v.say(text, signal)
    this.tasks.markTold(batch, 'status')
  }

  async compose(batch, lang, asked, signal) {
    if (!asked && batch.length === 1 && (batch[0].status === 'done' || batch[0].status === 'partial') && batch[0].answer &&
        Reporter.words(batch[0].answer) <= this.verbatimMaxWords) {
      return batch[0].answer                             // the brain's own words, short enough
    }
    if (this.asleep) return Reporter.plain(batch, lang)
    const running = this.tasks.tasks.filter(t => RUNNING.has(t.status)).map(t => t.text)
    const waiting = this.tasks.tasks.filter(t => t.status === 'waiting').map(t => t.text)
    const name = String(this.ownerName() || '').trim()
    const facts = liveData({
      lang,
      ...(name ? { his_name: name.slice(0, 40) } : {}),
      asked_for_status: asked,
      finished: batch.map(t => liveData({ asked: t.text, result: t.status, brain_said: t.answer, error: t.error })),
      running,
      waiting,
    })
    const j = this.judge()
    const said = j ? await j.report(facts, signal) : null
    return said || Reporter.fallback(batch, lang, asked, running.length + waiting.length)    // Python's `said or …`
  }

  /** A result that can wait for the others: it worked (or he cancelled it); a failure never waits. */
  static calm(t) {
    return t.status === 'done' || t.status === 'partial' || t.status === 'cancelled'
  }

  static words(text) {
    return String(text ?? '').trim().split(/\s+/).filter(Boolean).length
  }

  static langKey(lang) {
    return lang === 'en' ? 'en' : 'hi'
  }

  /** Asleep: the brain's own words for each result, and a plain line for the rest (no Haiku). */
  static plain(batch, lang) {
    const own = t => (t.status === 'done' || t.status === 'partial') && (t.answer ?? '').trim() !== ''
    const said = batch.filter(own).map(t => t.answer.trim())
    const rest = batch.filter(t => !own(t))
    return [...said, ...(rest.length ? [Reporter.fallback(rest, lang, false, 0)] : [])].join(' ')
  }

  /** When the Haiku call fails: a plain line that still never hides a failure. */
  static fallback(finished, lang, asked, openCount) {
    const ok = finished.filter(t => t.status === 'done' || t.status === 'partial').length
    const bad = finished.length - ok
    if (lang === 'en') {
      const parts = [
        ok > 0 ? `${ok} done` : null,
        bad > 0 ? `${bad} did not work, see the screen` : null,
        openCount > 0 ? `${openCount} still open` : null,
      ].filter(x => x != null)
      const s = parts.join(', ') || 'nothing is running'
      return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`
    }
    const parts = [
      ok > 0 ? `${ok} काम हो गए` : null,
      bad > 0 ? `${bad} में problem आया, screen देखो` : null,
      openCount > 0 ? `${openCount} अभी बाकी हैं` : null,
    ].filter(x => x != null)
    const body = parts.join(', ') || (asked ? 'अभी कोई काम नहीं चल रहा' : 'सब हो गया')
    return `${body}।`
  }
}
