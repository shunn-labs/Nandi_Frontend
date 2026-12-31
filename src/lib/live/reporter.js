// ═══════════════════════════════════════════════════════════
//  reporter.js  –  one voice for results (brain mode)
//
//  Port of the agent's mouth/report.py (via Kotlin Reporter.kt).
//
//  Finished tasks gather in one box. Nandi tells them in ONE report, at your next pause:
//    - you have been quiet report_quiet_s (it never starts while you talk), Nandi is not already
//      speaking or still judging a line you just said, and it is not long listening or busy mode;
//    - the newest result is at least report_batch_s old, so results that finish together are
//      told together (only while another task still waits or runs: with nothing else open, no
//      other result can come, so it is told without that wait: spec L-004);
//    - results that worked wait while another of his tasks is still open, up to report_hold_open_s
//      after the first of them finished, so a second task given meanwhile is told with them
//      (a failure or an Allow card never waits for that);
//    - after a report has waited report_patience_s (a TV that never stops), a
//      report_short_gap_s pause is enough.
//
//  One command after another (spec L-023): two within burst_s are a burst, and their results wait
//  for the longer pause report_burst_quiet_s. The words take a second or two to be written and
//  voiced, and he may go on talking meanwhile, so the pause is checked again just before the first
//  sound (quietNow): if it is over, nothing is said, and the same words wait for the next pause.
//
//  What it says:
//    one result with a short spoken line from the brain (at most report_verbatim_max_words)
//                                               → that line, exactly as the brain said it
//    several commands that simply worked ("Done.") → one line for all, without a Haiku call
//    a longer line, a mix, or a failure         → one Haiku call writes a single short report
//    "status?"                                  → told at once: what finished, runs and waits
//
//  Talked over (spec L-023): a plain result is not told again (the screen has it); an answer he
//  asked for or a failure is told once more, shorter, a few seconds later at the earliest and
//  together with what he has asked since; never a third time. "ruko": dropped (they stay on the
//  screen and in the task records). Live off: everything not told yet is dropped (clear()), and a
//  report cut off by Off is not told again: nothing from before is spoken after Live is on again
//  (spec L-001).
//
//  The voice and the judge belong to the Live session (the keys), so they are looked up each
//  time (voice(), judge() may return null); the reporter outlives a session, like the task list.
// ═══════════════════════════════════════════════════════════

import { pyStrip } from './pyfmt.js'
import { launch } from './scheduler.js'
import { RUNNING, norm } from './tasks.js'
import { liveData } from './types.js'

/** Nandi's speed when talking, to know how much of a line he heard. */
const WORDS_PER_S = 2.6
/** Heard this much of a line: he has it. */
const MOSTLY = 0.7
/** Held back this often after report_patience_s: said at the next short gap all the same (a TV that never stops). */
const MAX_HELD = 3
/** A burst is over when he has given no command for this long. */
const BURST_OVER_S = 30

export class Reporter {
  constructor({ voice, judge, tasks, timing, needsYouText, clock, signal, onError, onTold = () => {}, ownerName = () => '',
    verbatimMaxWords = Number.MAX_SAFE_INTEGER, plainMaxWords = 0, againMaxWords = Number.MAX_SAFE_INTEGER, manyLines = {},
    quietNow = () => true }) {
    /** One result whose brain line has at most this many words is said as the brain said it. */
    this.verbatimMaxWords = verbatimMaxWords
    /** A command that worked, with an answer of at most this many words, is a plain result (0 = none is). */
    this.plainMaxWords = plainMaxWords
    /** The same limit as verbatimMaxWords for a line told a second time. */
    this.againMaxWords = againMaxWords
    /** { two: { en, hi }, many: { en, hi } }: one line for several plain results. */
    this.manyLines = manyLines
    /** () → he is still quiet and nothing he said is being decided: asked just before a report's first sound. */
    this.quietNow = quietNow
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
    /** Results that wait for the end of a call in which he woke her (spec L-034). */
    this.aside = []
    /** Only while Live listens (or sleeps, on a device that can). */
    this.enabled = false
    /** Asleep: no Haiku, the brain's own words only. */
    this.asleep = false
    this.since = 0                               // when the box last went from empty to not empty
    this.lastAdd = 0
    this.job = null
    this.hushed = false
    /** When what he talked over may be told again. */
    this.againAt = 0
    /** Words written but not said, as he went on talking: { ids, notes, text } (null = none). */
    this.kept = null
    /** How often the report was held back just before its first sound. */
    this.held = 0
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
    const dropped = [...this.aside.splice(0), ...this.box]
    this.box.length = 0
    this.notes.length = 0
    this.kept = null
    this.held = 0
    this.tasks.markTold(dropped, 'live off')
  }

  /** What waits to be told, for the device where he is talking with her now (spec L-040): this one no longer tells it. */
  take() {
    this.kept = null
    this.held = 0
    return this.box.splice(0)
  }

  /** Tasks the brain stopped at his word (the voice door said so): not told again. */
  drop(tasks) {
    for (const t of tasks) if (this.box.includes(t)) this.box.splice(this.box.indexOf(t), 1)
    const untold = tasks.filter(t => !t.told)
    if (untold.length) this.tasks.markTold(untold, 'voice door')
  }

  /**
   * spec L-029: Nandi sleeps as soon as these are done, and says goodbye then: what simply worked needs no words of its
   * own (the screen has it). → is something of them still to be told?
   */
  settle(tasks) {
    this.dropPlain('then sleep', t => tasks.includes(t))
    return this.busy || this.box.some(t => tasks.includes(t))
  }

  /** He woke her in the middle of a call (spec L-034): she answers him, and what waited till now waits for its end. */
  setAside() {
    this.aside.push(...this.box.splice(0))
    this.notes.length = 0
    this.kept = null
  }

  /** The call is over: what waited is told now, except what simply worked. */
  afterCall() {
    if (this.aside.length && !this.box.length) this.since = this.clock()
    this.box.unshift(...this.aside.splice(0))
    this.dropPlain('on a call')
  }

  /** What simply worked is not told any more (the screen has it): of the results that wait, those that pass. */
  dropPlain(why, pass = () => true) {
    const plain = this.box.filter(t => pass(t) && t.status === 'done' && this.isPlain(t))
    for (const t of plain) this.box.splice(this.box.indexOf(t), 1)
    if (plain.length) this.tasks.markTold(plain, why)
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
    if (v == null || v.still) return false                 // spec L-034: he is on a call, everything waits
    if (this.busy || v.speaking || userTalking || hold) return false
    if (this.box.length && !this.notes.length && now - this.lastAdd < this.timing.reportBatchS && this.tasks.hasOpen()) return false
    if (!this.notes.length && this.box.every(t => t.retold) && now < this.againAt) return false
    if (!this.notes.length && this.box.every(t => t.retold || Reporter.calm(t)) && this.tasks.hasOpen() && now - this.since < (this.timing.reportHoldOpenS ?? 0)) return false
    const quiet = this.burst(now) ? Math.max(this.timing.reportBurstQuietS ?? 0, this.timing.reportQuietS) : this.timing.reportQuietS
    return now - lastUserEnd >= (this.waitedLong(now, this.since) ? this.timing.reportShortGapS : quiet)
  }

  /** report_patience_s of waiting: from the first result, or in a burst from his last command (that is him, not a TV). */
  waitedLong(now, since) {
    const all = this.tasks.tasks
    const from = this.burst(now) ? Math.max(since, all[all.length - 1].created) : since
    return now - from >= this.timing.reportPatienceS
  }

  /** He gives one command after another: his last two came within burst_s of each other. */
  burst(now) {
    const all = this.tasks.tasks
    if (!(this.timing.burstS > 0) || all.length < 2) return false
    const last = all[all.length - 1].created
    return last - all[all.length - 2].created <= this.timing.burstS && now - last <= BURST_OVER_S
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
    const since = this.since
    const lang = batch.length ? batch[batch.length - 1].lang : 'mixed'
    const early = this.voice()
    if (early && typeof early.warm === 'function') early.warm()             // spec L-015: the voice's connection, now
    const ids = batch.map(t => t.id).join(' ')
    const notes = lines.join(' ')
    const kept = this.kept
    this.kept = null
    let text = notes
    if (kept && kept.ids === ids && kept.notes === notes) text = kept.text   // written already, only not said
    else if (batch.length) text = pyStrip(`${text} ${await this.compose(batch, lang, false, signal)}`)
    if (!this.enabled || this.hushed) {                   // Live went off, or "ruko", while the report was written
      this.held = 0
      this.tasks.markTold(batch, this.enabled ? 'hushed' : 'live off')
      return
    }
    const v = this.voice()
    const words = Reporter.words(text)
    const back = () => {                                  // he went on talking before its first sound: the next pause
      this.box.unshift(...batch)
      this.notes.unshift(...lines)
      this.since = since
      this.kept = { ids, notes, text }
      if (++this.held === 1) this.tasks.noteReport('held', batch, { words })
    }
    const patient = this.held >= MAX_HELD && this.waitedLong(this.clock(), since)
    const hold = () => !patient && !this.quietNow()
    if (hold()) return back()
    const info = {}
    const finished = v ? await v.say(text, signal, { hold, info, onStart: () => this.onTold(batch) }) : false
    const unheard = finished === null || (!finished && info.heardS === 0 && !info.failed)
    if (unheard && !this.hushed && this.enabled) return back()
    this.held = 0
    if (finished || this.hushed || !this.enabled) {       // cut off by Off: not told again either
      this.tasks.markTold(batch, finished ? 'report' : this.hushed ? 'hushed' : 'live off')
      if (finished) this.tasks.noteReport('told', batch, { words, again: batch.some(t => t.retold) })
      return
    }
    // talked over (spec L-023): what he did not hear and cannot see at a glance is told once more, later
    const mostly = info.heardS != null && info.heardS >= MOSTLY * words / WORDS_PER_S
    const plain = batch.filter(t => this.isPlain(t))
    const twice = batch.filter(t => !plain.includes(t) && t.retold)
    const again = mostly ? [] : batch.filter(t => !plain.includes(t) && !twice.includes(t))
    this.tasks.noteReport('cut', batch, { words, heard_s: info.heardS == null ? null : Math.round(info.heardS * 10) / 10, again: again.length })
    if (mostly) this.tasks.markTold(batch, 'mostly heard')
    else {
      this.tasks.markTold(plain, 'talked over: plain')
      this.tasks.markTold(twice, 'talked over twice')
    }
    if (again.length) {
      for (const t of again) t.retold = true
      this.box.unshift(...again)
      this.since = this.clock()
      this.lastAdd = this.since
      this.againAt = this.since + (this.timing.reportAgainS ?? 0)
    }
  }

  /** A command that simply worked: nothing in it he must hear (the screen shows it). An answer he asked for is not plain. */
  isPlain(t) {
    return this.plainMaxWords > 0 && (t.status === 'done' || t.status === 'cancelled') && t.kind !== 'question' &&
      Reporter.words(t.answer) <= this.plainMaxWords
  }

  /** One line for two or more plain results: the brain's own words when two short ones say something, else how many. */
  many(batch, lang) {
    if (batch.length < 2 || !this.manyLines.two || !batch.every(t => t.status === 'done' && this.isPlain(t))) return ''
    const said = [...new Map(batch.map(t => [norm(t.answer), t.answer.trim()])).values()]
    if (said.length === 1 && Reporter.words(said[0]) > 2) return said[0]             // the same command given twice
    if (batch.length === 2 && said.every(x => Reporter.words(x) > 2) &&
      Reporter.words(said.join(' ')) <= this.verbatimMaxWords) return said.map(x => (/[.!?।]$/u.test(x) ? x : `${x}.`)).join(' ')
    return this.manyLines[batch.length === 2 ? 'two' : 'many'][Reporter.langKey(lang)].split('{n}').join(String(batch.length))
  }

  /** You asked "status?": told at once, finished-and-untold included. */
  async statusNow(lang, signal) {
    const batch = [...this.box]
    this.box.length = 0
    this.kept = null
    this.held = 0
    const text = await this.compose(batch, lang, true, signal)
    const v = this.voice()
    if (v && (await v.say(text, signal)) === null) {       // his phone rings (spec L-034): they wait like the others
      this.box.unshift(...batch)
      return
    }
    this.tasks.markTold(batch, 'status')
  }

  async compose(batch, lang, asked, signal) {
    const again = !asked && batch.some(t => t.retold)
    if (!asked && batch.length === 1 && (batch[0].status === 'done' || batch[0].status === 'partial') && batch[0].answer &&
        Reporter.words(batch[0].answer) <= (again ? Math.min(this.againMaxWords, this.verbatimMaxWords) : this.verbatimMaxWords)) {
      return batch[0].answer                             // the brain's own words, short enough
    }
    if (this.asleep) return Reporter.plain(batch, lang)
    const many = asked ? '' : this.many(batch, lang)
    if (many) return many
    const work = this.tasks.everywhere()
    const running = work.filter(t => RUNNING.has(t.status)).map(t => t.text)
    const waiting = work.filter(t => t.status === 'waiting').map(t => t.text)
    const name = String(this.ownerName() || '').trim()
    const facts = liveData({
      lang,
      ...(name ? { his_name: name.slice(0, 40) } : {}),
      asked_for_status: asked,
      finished: batch.map(t => liveData({ asked: t.text, result: t.status, brain_said: t.answer, error: t.error,
        ...(again && t.retold ? { told_again: true } : {}) })),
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
