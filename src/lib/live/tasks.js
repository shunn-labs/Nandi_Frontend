// ═══════════════════════════════════════════════════════════
//  tasks.js  –  Nandi's hands in brain mode: the task list
//
//  Port of the agent's act/brain.py (via Kotlin TaskList.kt):
//
//    a command the judge pulled out of your words
//       → task list ("waiting") → Nandi's brain over its chat socket, up to max_running at once
//       → done / partial / error / cancelled / unknown → the reporter tells you
//
//  Rules, so nothing overlaps:
//    a few at a time the brain gets at most brain.timing.max_running tasks at the same time (spec L-021:
//                    4; an older pack: 1, one after another as before), in the order given; a free slot
//                    takes the next task whose hold is over, so a held one does not block the others
//    a short hold    a risky task (it sends, calls, deletes, pays, shuts down) waits hold_s, counted
//                    after its spoken ack: "ruko" or "cancel" right after a misheard command drops it
//                    before anything runs. A low-risk one (lights, volume, a question) goes at once.
//    no repeats      the same command again while the first still waits or runs is dropped
//    in his order    of several commands in one line (spec L-029) one may wait for the one before it ("… and
//                    after that"); if that one fails, the next is not done, and he is told
//    never retried   if the link breaks after a task was sent, the task is "unknown": it may have
//                    run. Only a task that never left (brain unreachable) is tried again, link_tries times.
//
//  Live off: tasks not sent yet are dropped; the ones the brain is running finish "quietly": their
//  results go to the screen (an answer card) and are never spoken, now or after Live is on again.
//
//  The tasks share one signed-in connection while Live is awake (brainLink.js), which sorts the
//  brain's frames to the task they belong to by request id. Every status change goes on the bus
//  ("task", for the screen) and into the store's task records. A card the screen shows names the
//  task it waits on by the same id (needsYou(title, taskId)), so the right one is marked "needs you".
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
import { errMessage, isCancel, launch } from './scheduler.js'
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
  constructor(status, speech, response, errors, pc = '', screen = '', then = '') {
    this.status = status
    this.speech = speech
    this.response = response
    this.errors = errors
    /** spec L-024: what became of a PC agent sentence: done | no | answer | ignored | nandi; '' = not one. */
    this.pc = pc
    /** spec L-025: it was about the cards on his screen, and is done there: ok | no (speech says why); '' = it was not. */
    this.screen = screen
    /** spec L-029: what a PC agent sentence also asked of Nandi herself: sleep | off (the mode ends); '' = nothing. */
    this.then = then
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
    /**
     * spec L-021: how hard the brain should work on it, from the judge's verdict: "quick" | "auto" | "deep" | '' (not
     * said = auto). It rides in the query frame as `effort`.
     */
    this.effort = ''
    /**
     * spec L-028: { verdict: 'unsure', score, via } when it is not sure that he said it; it rides in the query frame as
     * `speaker`, and the brain lets only harmless tools through. Null: his voice (or no voice ID here).
     */
    this.speaker = null
    /** spec L-023: the judge's kind of his line (quick_command, question, …); '' = not from a judged line. */
    this.kind = ''
    /**
     * spec L-029: this is one part of a longer line, which asked for other things too: those words, for the query
     * frame's `part_of` (the brain does only this part); '' = the line was this one command.
     */
    this.partOf = ''
    /** spec L-029: the task of the same line that must be done before this one starts; null = none. */
    this.after = null
    /** spec L-029: the brain's `then` of a PC agent sentence (BrainAnswer.then). */
    this.then = ''
    /**
     * spec L-024: said in the PC agent mode, so his words as heard, with no judge before. The screen gets it only
     * once it is `seen`: the brain said it was for the PC or for Nandi, or a card waits for him. outcome: what the
     * brain said became of it.
     */
    this.pc = false
    this.seen = false
    this.outcome = ''
    /** spec L-025: ok | no once the brain did it on the screen as a command about the cards: no report, no answer card. */
    this.screen = ''
  }

  get finished() {
    return FINISHED.has(this.status)
  }

  /** What the brain gets: the clear instruction, plus your own words (names, spellings) when they are about this alone. */
  query() {
    return this.partOf || !this.words || norm(this.words) === norm(this.text) ? this.text : `${this.text}\n\n(His exact words: "${this.words}")`
  }

  /** The task as the screen and the records see it (the door's Task.public()). */
  public() {
    return liveData({ id: this.id, text: this.text, words: this.words, status: this.status, step: this.step,
      answer: this.answer, shown: this.shown, error: this.error, told: this.told, screen: this.screen || null })
  }
}

/**
 * The queue. add() puts a task in; run() is the worker that hands them to the brain, up to timing.maxRunning at once.
 * The link (brainLink.js) is { run(task, onProgress, signal) → BrainAnswer, cancel(task), check() → [ok, why] }.
 * onError: a failure inside a task's job (a bug, never a brain error: those end the task) — the page's error log.
 */
export class TaskList {
  constructor({ bus, store, timing, defaultHoldS, onFinished = () => {}, onNotice = () => {}, clock, scheduler,
    timeoutS = timing.taskTimeoutS, wallMs = () => Date.now(), onEnded = () => {}, onError = undefined, onPc = () => {},
    onScreen = () => {}, others = () => [] }) {
    this.bus = bus
    this.store = store
    this.timing = timing
    /** The pack's hold_s: the pause between "Okay sir" and sending. */
    this.defaultHoldS = defaultHoldS
    this.onFinished = onFinished
    /** Every task that ended, told or not (the speed marks). */
    this.onEnded = onEnded
    this.onNotice = onNotice
    /**
     * (task, outcome, line) for a PC agent sentence (spec L-024): "doing" with the short line of what the brain
     * understood, before its first button (spec L-027; again when a second look changed it), "handed" while it still
     * runs (Nandi's normal road took it over), then once its end: done | no | answer | ignored | nandi, or "failed"
     * (stopped, no answer, no brain).
     */
    this.onPc = onPc
    /** (task) for a command the brain found to be about the cards on his screen, and did there (spec L-025). */
    this.onScreen = onScreen
    /** () → the lists of his other devices (spec L-040): he may ask about that work here, and stop it. */
    this.others = others
    this.clock = clock
    this.scheduler = scheduler
    this.timeoutS = timeoutS
    this.wallMs = wallMs
    this.link = null
    /** none | ok | down | refused */
    this.linkState = 'none'
    this.tasks = []
    /** The tasks the brain is working on now (spec L-021), at most maxRunning; each runs in its own job. */
    this.running = new Set()
    this.maxRunning = Math.max(1, Math.trunc(timing.maxRunning || 1))
    this.jobs = new Set()
    this.onError = onError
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
   * the card he was just asked about ('' = none: spec L-017). about: the line may be about the cards on his screen
   * (spec L-025: { only, judged, talk, pc }), null = it is not.
   */
  async control(words, lang, speaker, signal, card = '', about = null) {
    const l = this.link
    if (l == null || typeof l.control !== 'function') return null
    return l.control({ words, lang, speaker, tasks: this.doorTasks(), card, ...(about ? { about } : {}) }, signal)
  }

  /** The brain does his words about the cards on his screen at the door (spec L-025), and we are not signed out. */
  get canScreen() {
    return this.canControl && this.link.canScreen === true
  }

  /** The brain checks what a voice that is not surely his may do (spec L-028), and we are not signed out. */
  get canUnsure() {
    const l = this.link
    return l != null && this.linkState !== 'refused' && l.canUnsure === true
  }

  /** The brain has the PC agent mode (spec L-024), and we are not signed out. */
  get canPc() {
    const l = this.link
    return l != null && this.linkState !== 'refused' && l.canPc === true
  }

  /** The brain may start on these words of the PC agent mode; '' = the mode was just switched on. Never an error here. */
  prepare(words) {
    const l = this.link
    if (l == null || typeof l.prepare !== 'function') return
    Promise.resolve(l.prepare(words)).catch(() => {})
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
  /**
   * A new command. Null when it repeats one that is still waiting or running. quick: the judge's quick-action pick
   * (spec L-020); effort: the judge's effort level, quick | auto | deep | '' (spec L-021); kind: what his line was
   * (spec L-023: an answer he asked for is told differently from a plain "done"). speaker (spec L-028): set when it is
   * not sure that he said it. partOf, after (spec L-029): the line it is a part of, and the task to wait for. pc (spec
   * L-024): a sentence of the PC agent mode; the same words again are a second command there ("next tab", "next tab").
   */
  add(text, words, lang, { lineId = '', holdS = this.defaultHoldS, heardAt = 0, quick = null, effort = '', kind = '', pc = false,
    speaker = null, partOf = '', dictated = false, after = null } = {}) {
    const now = this.clock()
    const key = norm(text)
    for (const t of pc ? [] : this.tasks) {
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
    t.effort = effort
    t.kind = kind
    t.pc = pc
    t.speaker = speaker
    t.partOf = pyStrip(partOf)
    t.dictated = dictated
    t.after = after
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

  /** This list, and what is still open in those of his other devices (spec L-040). */
  everywhere() {
    return [...this.others().flatMap(l => l.openTasks()), ...this.tasks]
  }

  /** A task was just given and has not gone to the brain yet. */
  hasHeld() {
    const now = this.clock()
    return this.tasks.some(t => t.status === 'waiting' && t.readyAt > now)
  }

  /** For the judge's context, e.g. 'running: "turn off the lights"; 2 waiting'. */
  summary() {
    const parts = []
    const all = this.everywhere()
    for (const t of all) if (RUNNING.has(t.status)) parts.push(`running: "${cpTake(t.text, 60)}"`)
    const waiting = all.filter(t => t.status === 'waiting').length
    if (waiting > 0) parts.push(`${waiting} waiting`)
    const untold = this.tasks.filter(t => t.finished && !t.told).length
    if (untold > 0) parts.push(`${untold} finished, not told yet`)
    return parts.join('; ') || 'none'
  }

  /** Drops the tasks still in their hold, and those waiting for the one before them (nothing of them has run). */
  cancelHeld() {
    const now = this.clock()
    let n = 0
    for (const t of this.tasks) {
      if (t.status === 'waiting' && (t.readyAt > now || t.after != null)) {
        this.finish(t, 'cancelled', { error: 'stopped before it started', notify: false })
        n++
      }
    }
    return n
  }

  /** Stops every open task, or only those `which` picks, at whichever device he gave it. Returns how many. */
  async cancelAll(which = () => true) {
    let n = await this.cancelHere(which)
    for (const l of this.others()) n += await l.cancelHere(which)
    return n
  }

  async cancelHere(which) {
    let n = 0
    for (const t of this.tasks) {
      if (t.status === 'waiting' && which(t)) {
        this.finish(t, 'cancelled', { error: 'stopped before it started', notify: false })
        n++
      }
    }
    const l = this.link
    if (l != null) {
      for (const t of [...this.running]) {
        if (!RUNNING.has(t.status) || !which(t)) continue
        this.stoppedByYou.add(t.id)
        await l.cancel(t)
        n++
      }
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
   * Live off: every task not sent yet is dropped (nothing of it ran), and the ones the brain is
   * running finish quietly (shown, never spoken). Returns how many were dropped.
   */
  dropUnsent() {
    let n = 0
    for (const t of this.tasks) {
      if (t.status === 'waiting') {
        this.finish(t, 'cancelled', { error: 'Live was turned off before it started', notify: false })
        n++
      }
    }
    for (const t of this.running) if (RUNNING.has(t.status)) t.quiet = true
    return n
  }

  /**
   * The screen shows an Allow/Deny card: the running task it belongs to waits for you. taskId (spec L-021): the card's
   * request id, which is the Live task's id (the page passes it on); given but not a running task of this list → null,
   * the card is another turn's (typed on the screen, or already over); '' (an older brain's card) → the newest running task.
   * A second card of a task already waiting for you keeps it waiting (the step takes the new title) and is that task's too.
   */
  needsYou(title, taskId = '') {
    const t = this.pick(taskId, 'running') || (taskId ? this.pick(taskId, 'needs_you') : null)
    if (t == null) return null
    t.status = 'needs_you'
    t.seen = true
    t.step = cpTake(title || t.step, 200)
    this.changed(t)
    return t
  }

  /** The card was answered (or closed): its task runs on (taskId as in needsYou; '' = the newest one waiting for you). */
  answered(taskId = '') {
    const t = this.pick(taskId, 'needs_you')
    if (t == null) return
    t.status = 'running'
    this.changed(t)
  }

  /** The task with this id when it is in `status`; without an id the newest task in `status`; null when there is none. */
  pick(taskId, status) {
    if (taskId) {
      const t = this.tasks.find(x => x.id === taskId)
      return t != null && t.status === status ? t : null
    }
    let found = null
    for (const t of this.tasks) if (t.status === status) found = t
    return found
  }

  // ── the worker ──────────────────────────────────────────────────────
  /**
   * The worker: runs until `signal` aborts (then rejects with CancelledError, and the tasks' jobs stop with it).
   * Whenever fewer than maxRunning tasks run, the next waiting tasks whose hold is over start, in the order given,
   * each in its own job (spec L-021); then it waits for a change (a task added, released or finished; the link set)
   * or, with a slot free, for the next hold to end.
   */
  async run(signal) {
    for (;;) {
      let slots = this.maxRunning - this.running.size
      let nextReady = Infinity                 // the earliest hold still to end (Infinity: none, or "Okay sir" still spoken)
      if (this.link != null && this.linkState !== 'refused') {
        const now = this.clock()
        for (const t of this.tasks) {
          if (slots <= 0) break
          if (t.status !== 'waiting' || (t.after != null && !t.after.finished)) continue
          if (t.readyAt <= now) {
            this.start(t, signal)
            slots--
          } else if (t.readyAt < nextReady) {
            nextReady = t.readyAt
          }
        }
      }
      if (slots > 0 && Number.isFinite(nextReady)) {   // a slot is free and a hold ends: wait it out, or a change (release, cancel, add)
        const wait = Math.max(1, Math.trunc((nextReady - this.clock()) * 1000)) / 1000
        await this.scheduler.timeout(sig => this.wake.receive(sig), wait, signal)
      } else {
        await this.wake.receive(signal)
      }
    }
  }

  /** A waiting task goes to the brain in its own job; its slot counts from now, before the job's first step. */
  start(task, signal) {
    this.running.add(task)
    const job = launch(sig => this.doTask(task, sig), { signal, onError: this.onError })
    this.jobs.add(job)
    job.join().then(() => { this.jobs.delete(job) })
  }

  async doTask(task, signal) {
    this.running.add(task)
    try {
      await this.doTaskOn(this.link, task, signal)
    } finally {
      this.stoppedByYou.delete(task.id)
      this.running.delete(task)
      this.wake.send(true)                     // its slot is free: the next waiting task starts
    }
  }

  async doTaskOn(l, task, signal) {
    if (!l) return
    task.tries++
    task.status = 'running'
    task.step = ''
    this.changed(task)
    const progress = (message, pc = '', line = '') => {
      if (pc === 'doing' && task.pc && !task.outcome && RUNNING.has(task.status)) this.onPc(task, 'doing', line)
      if (pc === 'nandi' && task.pc && !task.outcome && RUNNING.has(task.status)) {   // spec L-024: a normal task from here
        task.seen = true
        task.outcome = 'handed'
        this.changed(task)
        this.onPc(task, 'handed')
      }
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
      if (task.pc && frame.pc) task.outcome = frame.pc
      if (task.pc && frame.then) task.then = frame.then
      if (task.outcome === 'ignored') {        // spec L-024: not said to the PC: it leaves no trace
        this.forget(task)
        return
      }
      // the PC agent did it (or he refused its card): a sound or its own line answers, never a report
      // spec L-025: his words were about the cards, and the brain did it on the screen: likewise
      if (frame.screen === 'ok' || frame.screen === 'no') {
        task.screen = frame.screen
        if (task.pc) task.outcome = !isBlank(frame.speech ?? '') ? 'answer' : frame.screen === 'ok' ? 'done' : 'no'
      }
      const byAgent = task.outcome === 'done' || task.outcome === 'no' || task.outcome === 'answer'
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
      this.finish(task, mapped, { answer: frame.speech, shown: task.screen ? '' : cpTake(frame.response, SHOWN_CHARS), error: err,
        notify: !quiet && !offQuiet && !byAgent && !task.screen })
      if (task.screen) {                                          // no report and no answer card: a sound, or the one line
        if (!task.pc && !quiet && !offQuiet) this.onScreen(task)
        return
      }
      // What the brain wrote to be shown (a list, a table, a story) goes to the page whole, once, for
      // its Answer card. Only when there is more than the spoken line: the brain sends the same text
      // in both when it has nothing else. Not kept: the task's stored copy is the cut one. A task
      // that finished after Live went off gets its card even then: the screen is all it has.
      const shownText = String(frame.response ?? '').trim()
      const spoken = String(frame.speech ?? '').trim()
      if (!quiet && (mapped === 'done' || mapped === 'partial') && (shownText || offQuiet)
          && (offQuiet || shownText !== spoken) && !(byAgent && task.outcome !== 'answer')) {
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
    }
  }

  finish(task, status, { answer = '', shown = '', error = '', notify = true } = {}) {
    task.status = status
    task.ended = this.clock()
    task.answer = answer
    task.shown = shown
    task.error = error
    task.seen = true
    if (!notify) task.told = true              // cancelled by you: nothing to tell
    this.changed(task)
    this.onEnded(task)
    if (task.pc) this.onPc(task, ['done', 'no', 'answer', 'nandi'].includes(task.outcome) ? task.outcome : 'failed')
    if (notify) this.onFinished(task)
    if (status !== 'done' && status !== 'partial') this.dropNext(task)
  }

  /** spec L-029: what was to come after this one is not done either: he is told so, unless he stopped it himself. */
  dropNext(task) {
    for (const t of [...this.tasks]) {
      if (t.after === task && t.status === 'waiting') {
        this.finish(t, 'cancelled', { error: `not started: "${cpTake(task.text, 60)}" before it did not work`, notify: !task.told })
      }
    }
  }

  /** A sentence of the PC agent mode that was not for the PC (spec L-024): out of the list, shown and kept nowhere. */
  forget(task) {
    task.status = 'cancelled'
    task.ended = this.clock()
    task.told = true
    const i = this.tasks.indexOf(task)
    if (i >= 0) this.tasks.splice(i, 1)
    this.onPc(task, 'ignored')
  }

  markTold(told, how = 'report') {
    for (const t of told) {
      t.told = true
      this.changed(t, false)
    }
    if (told.length) this.store.task(liveData({ type: 'told', how, ids: told.map(t => t.id) }))
  }

  /** One spoken report in the records (spec L-023): how = told | held | cut, so a day of it can be counted. */
  noteReport(how, tasks, more = {}) {
    this.store.task(liveData({ type: 'report', how, ids: tasks.map(t => t.id), ...more }))
  }

  changed(task, record = true) {
    if (task.pc && !task.seen) return          // spec L-024: maybe not said to the PC at all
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
