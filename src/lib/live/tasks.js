// ═══════════════════════════════════════════════════════════
//  tasks.js  –  Nandi's hands in brain mode: the task list
//
//  Port of the agent's act/brain.py (via Kotlin TaskList.kt):
//
//    a command the judge pulled out of your words
//       → task list ("waiting") → Nandi's brain over its chat socket, ONE task at a time
//       → done / partial / error / cancelled / unknown → the reporter tells you
//
//  Rules, so nothing overlaps:
//    one at a time   the next task goes to the brain only after the brain answered the last one
//    a short hold    a risky task (it sends, calls, deletes, pays, shuts down) waits hold_s, counted
//                    after its spoken ack: "ruko" or "cancel" right after a misheard command drops it
//                    before anything runs. A low-risk one (lights, volume, a question) goes at once.
//    no repeats      the same command again while the first still waits or runs is dropped
//    never retried   if the link breaks after a task was sent, the task is "unknown": it may have
//                    run. Only a task that never left (brain unreachable) is tried again, link_tries times.
//
//  Live off: tasks not sent yet are dropped; the one the brain is running finishes "quietly": its
//  result goes to the screen (an answer card) and is never spoken, now or after Live is on again.
//
//  The tasks share one signed-in connection while Live is awake (brainLink.js). Every status change
//  goes on the bus ("task", for the screen) and into the store's task records.
//
//  The voice door (spec L-013): his words about the work in hand ("stop the WhatsApp one", "yes,
//  allow") go to the brain at once over the same connection (control()), with Live's own open tasks:
//  the brain stops a running one itself, and names the waiting ones Live drops (dropById()). A task
//  the brain stopped at his word is not reported (stoppedByVoice()): Nandi already said so.
//
//  The one deliberate difference from Kotlin: norm() (the duplicate check) follows the Python
//  `re.sub(r"[\W_]+", " ", …)`, which keeps every letter and digit of any script (and, like
//  Python, drops combining vowel signs); the JVM's `[\W_]+` is ASCII-only and turns any Hindi
//  command into "", so two different Hindi commands looked like duplicates there.
// ═══════════════════════════════════════════════════════════

import { cpTake, fmt0, isBlank, pyStrip } from './pyfmt.js'
import { errMessage, isCancel } from './scheduler.js'
import { Queue } from './queue.js'
import { liveData } from './types.js'

/** The brain could not be reached before the task was sent (safe to try again). */
export class LinkDown extends Error {
  constructor(message) {
    super(message)
    this.name = 'LinkDown'
  }
}

/** The brain refused the sign-in: the page has to sign in again. */
export class LinkRefused extends LinkDown {
  constructor(message) {
    super(message)
    this.name = 'LinkRefused'
  }
}

/** The connection broke after the task was sent: it may have run. */
export class LinkLost extends Error {
  constructor(message) {
    super(message)
    this.name = 'LinkLost'
  }
}

/** The brain's final answer frame for one task (api/chat.py's "response"). */
export class BrainAnswer {
  constructor(status, speech, response, errors) {
    this.status = status
    this.speech = speech
    this.response = response
    this.errors = errors
  }
}

export const OPEN = new Set(['waiting', 'running', 'needs_you'])
export const RUNNING = new Set(['running', 'needs_you'])
export const FINISHED = new Set(['done', 'partial', 'error', 'cancelled', 'unknown'])
/** How much of the brain's screen answer the screen gets. */
export const SHOWN_CHARS = 600
/** Finished tasks kept in memory for the screen. */
export const KEEP_TASKS = 50

const NON_WORD = /[^\p{L}\p{N}]+/gu

/** The agent's _norm: lower case, runs of punctuation, "_" and spaces as one space (Python's Unicode \W). */
export function norm(text) {
  return text.toLowerCase().replace(NON_WORD, ' ').trim()
}

export class LiveTask {
  constructor(id, text, words, lang, lineId = '') {
    this.id = id
    /** The instruction the judge wrote: English, self-contained. */
    this.text = text
    /** What you actually said. */
    this.words = words
    /** en | hi | mixed */
    this.lang = lang
    this.lineId = lineId
    /** waiting | running | needs_you | done | partial | error | cancelled | unknown */
    this.status = 'waiting'
    this.created = 0
    /** Infinity while the "Okay sir" is still being spoken. */
    this.readyAt = 0
    this.ended = 0
    /** The brain's latest progress line. */
    this.step = ''
    /** The brain's spoken line (one or two sentences). */
    this.answer = ''
    /** The start of what the brain would show on a screen. */
    this.shown = ''
    this.error = ''
    this.tries = 0
    this.told = false
    /** Its report was talked over once and is told again. */
    this.retold = false
    /** Live was turned off while the brain ran it: the result is shown, never spoken. */
    this.quiet = false
    /** Clock times for the speed marks: the end of the line it came from, when it was sent. */
    this.heardAt = 0
    this.sentAt = 0
    /**
     * spec L-020: Chetana's pick of a listed quick action, { tool, device, args, confidence }, or null. It rides in the
     * query frame as `quick`; the brain runs it by rule when its own checks pass, else the command goes its normal way.
     */
    this.quick = null
  }

  get finished() {
    return FINISHED.has(this.status)
  }

  /** What the brain gets: the clear instruction, plus your own words (names, spellings). */
  query() {
    return !this.words || norm(this.words) === norm(this.text) ? this.text : `${this.text}\n\n(His exact words: "${this.words}")`
  }

  /** The task as the screen and the records see it (the door's Task.public()). */
  public() {
    return liveData({ id: this.id, text: this.text, words: this.words, status: this.status, step: this.step,
      answer: this.answer, shown: this.shown, error: this.error, told: this.told })
  }
}

/**
 * The queue. add() puts a task in; run() is the one worker that hands them to the brain.
 * The link (brainLink.js) is { run(task, onProgress, signal) → BrainAnswer, cancel(task), check() → [ok, why] }.
 */
export class TaskList {
  constructor({ bus, store, timing, defaultHoldS, onFinished = () => {}, onNotice = () => {}, clock, scheduler,
    timeoutS = timing.taskTimeoutS, wallMs = () => Date.now(), onEnded = () => {} }) {
    this.bus = bus
    this.store = store
    this.timing = timing
    /** The pack's hold_s: the pause between "Okay sir" and sending. */
    this.defaultHoldS = defaultHoldS
    this.onFinished = onFinished
    /** Every task that ended, told or not (the speed marks). */
    this.onEnded = onEnded
    this.onNotice = onNotice
    this.clock = clock
    this.scheduler = scheduler
    this.timeoutS = timeoutS
    this.wallMs = wallMs
    this.link = null
    /** none | ok | down | refused */
    this.linkState = 'none'
    this.tasks = []
    this.current = null
    this.wake = new Queue({ conflated: true })
    this.ids = 0
    /** Cancels you asked for: nothing to report back. */
    this.stoppedByYou = new Set()
  }

  // ── the link ────────────────────────────────────────────────────────
  setLink(link) {
    this.link = link
    this.setLinkState(link == null ? 'none' : 'ok')
    this.wake.send(true)
  }

  async checkLink() {
    const l = this.link
    if (!l) return false
    const [ok, why] = await l.check()
    if (ok) this.setLinkState('ok')
    else this.setLinkState(why.includes('refused') ? 'refused' : 'down', why)
    return ok
  }

  /** The brain's voice door can be used (spec L-013): a link to a brain that has it, and not signed out. */
  get canControl() {
    const l = this.link
    return l != null && this.linkState !== 'refused' && l.canControl === true
  }

  /**
   * His words to the brain's voice door: its parsed answer, or null (no door, no answer in time). card: the id of
   * the card he was just asked about ('' = none: spec L-017).
   */
  async control(words, lang, speaker, signal, card = '') {
    const l = this.link
    if (l == null || typeof l.control !== 'function') return null
    return l.control({ words, lang, speaker, tasks: this.doorTasks(), card }, signal)
  }

  /** Live's own open tasks, as the voice door gets them (the waiting ones are not at the brain yet). */
  doorTasks() {
    return this.openTasks().map(t => ({ id: t.id, text: t.text, status: t.status }))
  }

  setLinkState(state, why = '') {
    if (state !== this.linkState) {
      this.linkState = state
      this.bus.emit('link', { state, why })
    }
  }

  // ── what the conductor uses ─────────────────────────────────────────
  /** A new command. Null when it repeats one that is still waiting or running. quick: the judge's quick-action pick (spec L-020). */
  add(text, words, lang, { lineId = '', holdS = this.defaultHoldS, heardAt = 0, quick = null } = {}) {
    const now = this.clock()
    const key = norm(text)
    for (const t of this.tasks) {
      if (OPEN.has(t.status) && norm(t.text) === key && now - t.created < this.timing.duplicateS) {
        this.onNotice(`Already on it: ${t.text}`)
        return null
      }
    }
    const t = new LiveTask(`live-${Math.floor(this.wallMs() / 1000)}-${++this.ids}`, pyStrip(text), pyStrip(words), lang, lineId)
    t.created = now
    t.readyAt = now + holdS
    t.heardAt = heardAt
    t.quick = quick
    this.tasks.push(t)
    this.trim()
    this.changed(t)
    this.wake.send(true)
    return t
  }

  /** The "Okay sir" for this task has been spoken: its hold starts now. */
  release(task, holdS = this.defaultHoldS) {
    if (task.status === 'waiting') {
      task.readyAt = this.clock() + holdS
      this.wake.send(true)
    }
  }

  openTasks() {
    return this.tasks.filter(t => OPEN.has(t.status))
  }

  hasOpen() {
    return this.tasks.some(t => OPEN.has(t.status))
  }

  /** A task was just given and has not gone to the brain yet. */
  hasHeld() {
    const now = this.clock()
    return this.tasks.some(t => t.status === 'waiting' && t.readyAt > now)
  }

  /** For the judge's context, e.g. 'running: "turn off the lights"; 2 waiting'. */
  summary() {
    const parts = []
    for (const t of this.tasks) if (RUNNING.has(t.status)) parts.push(`running: "${cpTake(t.text, 60)}"`)
    const waiting = this.tasks.filter(t => t.status === 'waiting').length
    if (waiting > 0) parts.push(`${waiting} waiting`)
    const untold = this.tasks.filter(t => t.finished && !t.told).length
    if (untold > 0) parts.push(`${untold} finished, not told yet`)
    return parts.join('; ') || 'none'
  }

  /** Drops the tasks still in their hold (nothing of them has run). */
  cancelHeld() {
    const now = this.clock()
    let n = 0
    for (const t of this.tasks) {
      if (t.status === 'waiting' && t.readyAt > now) {
        this.finish(t, 'cancelled', { error: 'stopped before it started', notify: false })
        n++
      }
    }
    return n
  }

  /** Stops the running task and drops every waiting one. Returns how many. */
  async cancelAll() {
    let n = 0
    for (const t of this.tasks) {
      if (t.status === 'waiting') {
        this.finish(t, 'cancelled', { error: 'stopped before it started', notify: false })
        n++
      }
    }
    const cur = this.current
    const l = this.link
    if (cur != null && RUNNING.has(cur.status) && l != null) {
      this.stoppedByYou.add(cur.id)
      await l.cancel(cur)
      n++
    }
    return n
  }

  /** Waiting tasks the voice door matched to "stop the … one": dropped (nothing of them ran). Returns how many. */
  dropById(ids) {
    const want = new Set(ids)
    let n = 0
    for (const t of this.tasks) {
      if (t.status === 'waiting' && want.has(t.id)) {
        this.finish(t, 'cancelled', { error: 'stopped by you', notify: false })
        n++
      }
    }
    return n
  }

  /**
   * The brain stopped these tasks at his word (the voice door): nothing to report about them. A task
   * still running finishes quietly when its "cancelled" answer comes; one whose answer came first is
   * returned, for the reporter to drop (it is not told yet).
   */
  stoppedByVoice(ids) {
    const out = []
    for (const id of ids) {
      const t = this.tasks.find(x => x.id === id)
      if (t == null) continue
      if (RUNNING.has(t.status)) this.stoppedByYou.add(id)
      else if (t.status === 'cancelled' && !t.told) out.push(t)
    }
    return out
  }

  /**
   * Live off: every task not sent yet is dropped (nothing of it ran), and the one the brain is
   * running finishes quietly (shown, never spoken). Returns how many were dropped.
   */
  dropUnsent() {
    let n = 0
    for (const t of this.tasks) {
      if (t.status === 'waiting') {
        this.finish(t, 'cancelled', { error: 'Live was turned off before it started', notify: false })
        n++
      }
    }
    const cur = this.current
    if (cur != null && RUNNING.has(cur.status)) cur.quiet = true
    return n
  }

  /** The screen shows an Allow/Deny card: the running task waits for you. */
  needsYou(title) {
    const cur = this.current
    if (cur != null && cur.status === 'running') {
      cur.status = 'needs_you'
      cur.step = cpTake(title || cur.step, 200)
      this.changed(cur)
      return cur
    }
    return null
  }

  /** The card was answered (or closed): the task runs on. */
  answered() {
    const cur = this.current
    if (cur != null && cur.status === 'needs_you') {
      cur.status = 'running'
      this.changed(cur)
    }
  }

  // ── the worker ──────────────────────────────────────────────────────
  /** The one worker: runs until `signal` aborts (then rejects with CancelledError). */
  async run(signal) {
    for (;;) {
      const task = this.tasks.find(t => t.status === 'waiting')
      if (task == null || this.link == null || this.linkState === 'refused') {
        await this.wake.receive(signal)
        continue
      }
      const wait = task.readyAt - this.clock()
      if (wait > 0) {                          // still in its hold: wait it out, or a change (release, cancel, add)
        if (Number.isFinite(wait)) {
          await this.scheduler.timeout(sig => this.wake.receive(sig), Math.max(1, Math.trunc(wait * 1000)) / 1000, signal)
        } else {
          await this.wake.receive(signal)
        }
        continue
      }
      await this.doTask(task, signal)
    }
  }

  async doTask(task, signal) {
    const l = this.link
    if (!l) return
    this.current = task
    task.tries++
    task.status = 'running'
    task.step = ''
    this.changed(task)
    const progress = (message) => {
      if (message && RUNNING.has(task.status)) {
        task.step = cpTake(message, 200)
        this.changed(task, false)
      }
    }
    try {
      const frame = await this.scheduler.timeout(sig => l.run(task, progress, sig), Math.trunc(this.timeoutS * 1000) / 1000, signal)
      if (frame == null) {
        this.finish(task, 'unknown', { error: `no answer from the brain in ${fmt0(this.timeoutS / 60)} min` })
        return
      }
      this.setLinkState('ok')
      const status = frame.status || 'ok'
      let err = (frame.errors || []).find(e => !isBlank(e)) ?? ''
      const mapped = status === 'ok' ? 'done'
        : status === 'partial' || status === 'error' || status === 'cancelled' ? status
          : status === 'duplicate' ? 'cancelled' : 'done'
      // nothing to tell: you stopped it, or another of your devices already sent the same
      // words (the brain runs those once, and that device reports it)
      const quiet = status === 'duplicate' || (mapped === 'cancelled' && this.stoppedByYou.has(task.id))
      if (status === 'duplicate') err = 'another of your devices already asked for this'
      else if (quiet) err = err || 'stopped by you'
      const offQuiet = task.quiet && !quiet                     // Live went off while it ran: shown, never spoken
      this.finish(task, mapped, { answer: frame.speech, shown: cpTake(frame.response, SHOWN_CHARS), error: err,
        notify: !quiet && !offQuiet })
      // What the brain wrote to be shown (a list, a table, a story) goes to the page whole, once, for
      // its Answer card. Only when there is more than the spoken line: the brain sends the same text
      // in both when it has nothing else. Not kept: the task's stored copy is the cut one. A task
      // that finished after Live went off gets its card even then: the screen is all it has.
      const shownText = String(frame.response ?? '').trim()
      const spoken = String(frame.speech ?? '').trim()
      if (!quiet && (mapped === 'done' || mapped === 'partial') && (shownText || offQuiet)
          && (offQuiet || shownText !== spoken)) {
        this.bus.emit('answer', { id: task.id, text: shownText || spoken, asked: task.text })
      }
    } catch (e) {
      if (e instanceof LinkRefused) {
        task.status = 'waiting'                // nothing was sent; waits for a new sign-in
        task.tries--
        this.changed(task)
        this.setLinkState('refused', e.message || '')
        this.onNotice(e.message || 'the brain refused the sign-in')
      } else if (e instanceof LinkDown) {
        this.setLinkState('down', e.message || '')
        if (task.tries >= this.timing.linkTries) {
          this.finish(task, 'error', { error: `could not reach Nandi's brain (${task.tries} tries)` })
        } else {
          task.status = 'waiting'
          task.readyAt = this.clock() + this.timing.linkRetryS
          this.changed(task)
          if (task.tries === 1) this.onNotice("Can't reach Nandi's brain; trying again")
        }
      } else if (e instanceof LinkLost) {
        this.setLinkState('down', e.message || '')
        this.finish(task, 'unknown', { error: 'the link broke while the brain worked; it may have run' })
      } else if (isCancel(e)) {
        throw e
      } else {                                 // a bug here must not stop the list
        this.finish(task, 'error', { error: `${errorName(e)}: ${errMessage(e)}` })
      }
    } finally {
      this.stoppedByYou.delete(task.id)
      this.current = null
    }
  }

  finish(task, status, { answer = '', shown = '', error = '', notify = true } = {}) {
    task.status = status
    task.ended = this.clock()
    task.answer = answer
    task.shown = shown
    task.error = error
    if (!notify) task.told = true              // cancelled by you: nothing to tell
    this.changed(task)
    this.onEnded(task)
    if (notify) this.onFinished(task)
  }

  markTold(told, how = 'report') {
    for (const t of told) {
      t.told = true
      this.changed(t, false)
    }
    if (told.length) this.store.task(liveData({ type: 'told', how, ids: told.map(t => t.id) }))
  }

  changed(task, record = true) {
    this.bus.emit('task', task.public())
    if (record) this.store.task({ ...liveData({ type: 'task', line: task.lineId, lang: task.lang }), ...task.public() })
  }

  trim() {
    const done = this.tasks.filter(t => t.finished && t.told)
    while (this.tasks.length > KEEP_TASKS && done.length) {
      const t = done.shift()
      const i = this.tasks.indexOf(t)
      if (i >= 0) this.tasks.splice(i, 1)
    }
  }
}

function errorName(e) {
  return (e && e.constructor && e.constructor.name) || (e && e.name) || 'Error'
}
