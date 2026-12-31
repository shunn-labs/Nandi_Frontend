// The agent's tests/test_brain_link.py, via Kotlin TaskListTest.kt: the task list against a fake brain
// link: order, one at a time (an older pack) or up to max_running at once (spec L-021), cancel, lost links,
// sign-in refused, never sending a task twice. (The wire itself, /ws/chat, is brainLink.js and is tested in
// brainLink.test.js.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveBus } from './bus.js'
import { parsePack } from './pack.js'
import { deferred, guard } from './scheduler.js'
import { LiveStore } from './store.js'
import { BrainAnswer, LinkDown, LinkLost, LinkRefused, TaskList, norm } from './tasks.js'
import { MemoryStorage, pack, packText, runTest } from './test/testRig.js'

const bt = pack.brain.timing
const hold = pack.timing.holdS
const TOKEN = 'token-for-tests-only'

/**
 * Signs in with a token, runs a query, reports a progress line, answers with a response; a cancel
 * stops the running turn (answered "cancelled"), as the real brain does.
 */
class FakeBrain {
  constructor() {
    this.queries = []                     // [request_id, query]
    this.cancels = []
    this.running = 0
    this.maxRunning = 0
    /** Set it to keep turns running until it completes ("ok", or "cancelled" by a cancel). */
    this.gate = null
    /** hold: every turn waits for its own release(id, status) (spec L-021: several at once); a cancel releases it "cancelled". */
    this.hold = false
    this.holds = new Map()                // request id → deferred
    this.dropNext = false                 // the socket closes in the middle of the next turn
    this.token = TOKEN                    // the link's token, as the brain sees it
    this.reachable = true
    this.reply = task => new BrainAnswer('ok', `Done: ${task.query().slice(0, 30)}`, 'screen text', [])
  }

  open() {
    if (!this.reachable) throw new LinkDown('brain unreachable (ConnectException)')
    if (this.token !== TOKEN) throw new LinkRefused('the brain refused the sign-in (sign in again in the app)')
  }

  async run(task, onProgress, signal) {
    this.open()
    this.queries.push([task.id, task.query()])
    this.running++
    this.maxRunning = Math.max(this.maxRunning, this.running)
    try {
      onProgress('Working on it')
      if (this.dropNext) {
        this.dropNext = false
        throw new LinkLost('the link closed while the brain worked')
      }
      const g = this.gate
      if (g != null && (await guard(g.promise, signal)) === 'cancelled') return new BrainAnswer('cancelled', '', '', [])
      if (this.hold) {
        const h = deferred()
        this.holds.set(task.id, h)
        const status = await guard(h.promise, signal)
        if (status !== 'ok') return new BrainAnswer(status, '', '', status === 'error' ? ['it broke'] : [])
      }
      return this.reply(task)
    } finally {
      this.running--
      this.holds.delete(task.id)
    }
  }

  /** The brain finishes the held turn `id` with `status`. */
  release(id, status = 'ok') {
    const h = this.holds.get(id)
    assert.ok(h, `${id} is held by the brain`)
    h.complete(status)
  }

  async cancel(task) {
    this.cancels.push(task.id)
    if (this.gate) this.gate.complete('cancelled')
    const h = this.holds.get(task.id)
    if (h) h.complete('cancelled')
  }

  async check() {
    try {
      this.open()
      return [true, 'ok']
    } catch (e) {
      if (e instanceof LinkDown) return [false, e.message || '']
      throw e
    }
  }
}

/** maxRunning: the pack's (4 since v18); 1 = the older packs' one at a time (spec L-021). */
function rig(s, timeoutS = bt.taskTimeoutS, { maxRunning = bt.maxRunning, timing = { ...bt, maxRunning } } = {}) {
  const bus = new LiveBus()
  const store = new LiveStore({ storage: new MemoryStorage() })
  const finished = []
  const notices = []
  // the test scheduler's virtual time: holds and retries advance with advanceTimeBy / advanceUntilIdle
  const tl = new TaskList({ bus, store, timing, defaultHoldS: hold, onFinished: (t) => { finished.push(t) },
    onNotice: (n) => { notices.push(n) }, clock: s.clock, scheduler: s.sched, timeoutS, onError: s.onError })
  const r = {
    bus, store, finished, notices, tl, worker: null,
    start() { r.worker = s.launch(sig => tl.run(sig)) },
    stop() { if (r.worker) r.worker.cancel() },
  }
  return r
}

test('tasks_go_one_at_a_time_in_the_order_given', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const r = rig(s, undefined, { maxRunning: 1 })                   // an older pack: one at a time (spec L-021 keeps it so)
  r.tl.setLink(brain)
  r.start()
  for (const text of ['turn off the lights', 'what time is it', 'add a task: buy milk']) r.tl.add(text, text, 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.deepEqual(brain.queries.map(q => q[1]), ['turn off the lights', 'what time is it', 'add a task: buy milk'])
  assert.equal(brain.maxRunning, 1)                               // never two on Nandi's tools at once
  assert.deepEqual(r.finished.map(t => t.status), ['done', 'done', 'done'])
  assert.equal(r.finished[0].answer, 'Done: turn off the lights')  // the brain's own spoken line
  assert.equal(r.finished[0].shown, 'screen text')
  assert.equal(r.finished[0].step, 'Working on it')
  assert.equal(r.tl.linkState, 'ok')
  r.stop()
}))

test('a PC agent sentence (spec L-024): on the screen only once the brain said it was for the PC, and never reported', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const answers = {
    'next tab': new BrainAnswer('ok', '', 'Switched to the next tab.', [], 'done'),
    'delete it': new BrainAnswer('ok', '', 'You said no.', [], 'no'),
    'what is open': new BrainAnswer('ok', 'Two windows.', '- Brave\n- Files', [], 'answer'),
    'mummy is coming': new BrainAnswer('ok', '', '', [], 'ignored'),
    'send it to Rahul': new BrainAnswer('ok', 'Sent to Rahul.', 'Sent to Rahul.', [], 'nandi'),
    'open the page': new BrainAnswer('error', '', '', ['it broke'], 'nandi'),
    'fan on': new BrainAnswer('ok', 'Done.', 'Done.', []),
  }
  brain.run = async (task, onProgress) => {
    brain.queries.push([task.query(), task.pc])
    onProgress('', 'doing', `Line: ${task.words}`)
    if (task.words === 'send it to Rahul') onProgress('', 'nandi')
    onProgress('', task.words === 'send it to Rahul' ? 'doing' : '', 'too late')          // handed over: no line any more
    return answers[task.words]
  }
  const r = rig(s)
  const seen = []
  const cards = []
  r.bus.subscribe((e) => { if (e.kind === 'answer') cards.push(e.text) })
  const doing = []
  r.tl.onPc = (t, outcome, line) => { if (outcome === 'doing') doing.push(line); else seen.push([t.words, outcome, t.status]) }
  r.tl.setLink(brain)
  r.start()
  const hear = async (text) => { r.tl.add(text, text, 'en', { holdS: 0, pc: true }); await s.advanceUntilIdle() }
  await hear('next tab')
  await hear('next tab')
  await hear('delete it')
  await hear('what is open')
  await hear('mummy is coming')
  await hear('send it to Rahul')
  await hear('open the page')
  assert.deepEqual(brain.queries.slice(0, 2), [['next tab', true], ['next tab', true]], 'the same words again: a second command')
  assert.deepEqual(seen, [
    ['next tab', 'done', 'done'], ['next tab', 'done', 'done'], ['delete it', 'no', 'done'], ['what is open', 'answer', 'done'],
    ['mummy is coming', 'ignored', 'cancelled'], ['send it to Rahul', 'handed', 'running'], ['send it to Rahul', 'nandi', 'done'],
    ['open the page', 'nandi', 'error'],
  ])
  assert.deepEqual(doing, ['next tab', 'next tab', 'delete it', 'what is open', 'mummy is coming', 'send it to Rahul', 'open the page'].map(w => `Line: ${w}`),
    'what the brain understood, before it acts (spec L-027)')
  await (async () => { r.tl.add('fan on', 'fan on', 'en', { holdS: 0 }); await s.advanceUntilIdle() })()
  assert.equal(doing.length, 7, 'never for an ordinary task')
  assert.deepEqual(r.finished.slice(0, 2).map(t => t.words), ['send it to Rahul', 'open the page'], 'only what Nandi did herself is reported')
  assert.ok(r.tl.tasks.every(t => t.words !== 'mummy is coming'))
  const shown = r.bus.history.filter(e => e.kind === 'task')
  assert.ok(shown.every(e => e.words !== 'mummy is coming'))
  assert.deepEqual(shown.filter(e => e.words === 'delete it').map(e => e.status), ['done'], 'not while the brain still decides')
  assert.deepEqual(cards, ['- Brave\n- Files'], 'a list for the screen; none for a plain "done"')
  r.stop()
}))

test('a command the brain found to be about the cards (spec L-025): done on the screen, never reported, no answer card', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const answers = {
    'make the sheet bigger': new BrainAnswer('ok', '', 'Done.', [], '', 'ok'),
    'close card 9': new BrainAnswer('ok', 'There is no card 9.', 'There is no card 9.', [], '', 'no'),
    'close the second card': new BrainAnswer('ok', '', 'Done.', [], '', 'ok'),
    'close card 8': new BrainAnswer('ok', 'There is no card 8.', 'There is no card 8.', [], '', 'no'),
  }
  brain.run = async task => answers[task.words]
  const r = rig(s)
  const done = []
  const pc = []
  const cards = []
  r.bus.subscribe((e) => { if (e.kind === 'answer') cards.push(e.text) })
  r.tl.onScreen = (t) => { done.push([t.words, t.answer, t.screen]) }
  r.tl.onPc = (t, outcome) => { pc.push([t.words, outcome]) }
  r.tl.setLink(brain)
  r.start()
  const hear = async (text, more = {}) => { r.tl.add(text, text, 'en', { holdS: 0, ...more }); await s.advanceUntilIdle() }
  await hear('make the sheet bigger')
  await hear('close card 9')
  assert.deepEqual(done, [['make the sheet bigger', '', 'ok'], ['close card 9', 'There is no card 9.', 'no']])
  assert.deepEqual(r.finished, [], 'no report')
  assert.deepEqual(cards, [], 'and no answer card with "Done."')
  assert.ok(r.tl.tasks.every(t => t.told && t.status === 'done' && t.shown === ''))
  assert.equal(r.bus.history.filter(e => e.kind === 'task').at(-1).screen, 'no', 'the page hears it: its box stays shut')
  // in the PC agent mode the mode's own way of answering
  await hear('close the second card', { pc: true })
  await hear('close card 8', { pc: true })
  assert.deepEqual(pc, [['close the second card', 'done'], ['close card 8', 'answer']])
  assert.equal(done.length, 2)
  r.stop()
}))

test('what_the_brain_receives', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  r.tl.add('turn off all the lights and shut down the PC', 'PC band kar do aur saari lights off', 'hi', { holdS: 0 })
  r.tl.add('what time is it', 'What time is it?', 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.equal(brain.queries[0][1], 'turn off all the lights and shut down the PC\n\n(His exact words: "PC band kar do aur saari lights off")')
  assert.equal(brain.queries[1][1], 'what time is it')            // same words: sent once
  r.stop()
}))

test('the_same_command_twice_is_dropped', () => runTest(async (s) => {
  const r = rig(s)
  const first = r.tl.add('turn off the lights', 'lights off', 'en')
  assert.notEqual(first, null)
  assert.equal(r.tl.add('Turn off the lights!', 'lights off karo', 'en'), null)
  assert.deepEqual(r.notices, ['Already on it: turn off the lights'])
  await s.advanceTimeBy(bt.duplicateS + 1)                        // much later: a new request
  assert.notEqual(r.tl.add('turn off the lights', 'lights off', 'en'), null)
  assert.equal(first.status, 'waiting')
}))

test('cancel_all_stops_the_running_task_and_drops_the_waiting', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.gate = deferred()
  const r = rig(s, undefined, { maxRunning: 1 })                   // one at a time: the second still waits
  r.tl.setLink(brain)
  r.start()
  const a = r.tl.add('send a WhatsApp to Rahul', 'Rahul ko WhatsApp bhejo', 'hi', { holdS: 0 })
  const b = r.tl.add('turn off the fan', 'fan off', 'en', { holdS: 0 })
  await s.runCurrent()
  assert.equal(a.status, 'running')
  assert.equal(await r.tl.cancelAll(), 2)
  await s.advanceUntilIdle()
  assert.equal(a.status, 'cancelled')
  assert.deepEqual(brain.cancels, [a.id])
  assert.deepEqual([b.status, b.error], ['cancelled', 'stopped before it started'])
  assert.equal(a.error, 'stopped by you')
  assert.equal(r.finished.length, 0)                              // you stopped them: nothing to report
  assert.equal(brain.queries.length, 1)                           // b never reached the brain
  r.stop()
}))

test('a_held_command_can_be_dropped_before_anything_runs', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const t = r.tl.add('turn off the lights', 'lights off', 'en')  // the normal 2 s hold
  await s.runCurrent()
  assert.ok(r.tl.hasHeld())
  assert.equal(r.tl.cancelHeld(), 1)
  await s.advanceTimeBy(hold + 1)
  await s.runCurrent()
  assert.equal(t.status, 'cancelled')
  assert.equal(brain.queries.length, 0)
  r.stop()
}))

test('the_hold_starts_after_the_okay_sir', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const t = r.tl.add('turn off the lights', 'lights off', 'en')
  t.readyAt = Infinity                                            // "Okay sir" still being spoken
  await s.advanceTimeBy(hold + 5)
  await s.runCurrent()
  assert.equal(brain.queries.length, 0)
  r.tl.release(t)                                                 // spoken: the hold starts now
  await s.runCurrent()
  assert.equal(brain.queries.length, 0)
  await s.advanceTimeBy(hold + 0.1)
  await s.runCurrent()
  assert.equal(t.status, 'done')
  r.stop()
}))

test('a_refused_sign_in_waits_for_a_new_one', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.token = 'expired'
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const t = r.tl.add('what time is it', 'what time is it', 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.equal(r.tl.linkState, 'refused')
  assert.equal(t.status, 'waiting')
  assert.equal(t.tries, 0)
  assert.equal(brain.queries.length, 0)
  assert.ok(r.notices.some(n => n.includes('sign in again')))
  brain.token = TOKEN                                             // the app signed in again
  r.tl.setLink(brain)
  await s.advanceUntilIdle()
  assert.equal(t.status, 'done')
  assert.equal(brain.queries.length, 1)
  r.stop()
}))

test('check_link_says_refused_or_ok', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const r = rig(s)
  brain.token = 'expired'
  r.tl.setLink(brain)
  assert.equal(await r.tl.checkLink(), false)
  assert.equal(r.tl.linkState, 'refused')
  brain.token = TOKEN
  r.tl.setLink(brain)
  assert.equal(await r.tl.checkLink(), true)
  assert.equal(r.tl.linkState, 'ok')
}))

test('an_unreachable_brain_is_tried_three_times_then_reported', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.reachable = false
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const t = r.tl.add('what time is it', 'what time is it', 'en', { holdS: 0 })
  await s.runCurrent()
  assert.deepEqual([t.tries, t.status], [1, 'waiting'])          // first try failed: waits link_retry_s
  await s.advanceUntilIdle()                                      // the retries, 5 s apart
  assert.equal(t.status, 'error')
  assert.equal(t.tries, bt.linkTries)
  assert.ok(t.error.includes('could not reach'))
  assert.deepEqual(r.finished, [t])                               // reported, so you know
  assert.equal(r.notices.filter(n => n === "Can't reach Nandi's brain; trying again").length, 1)
  assert.equal(r.tl.linkState, 'down')
  r.stop()
}))

test('a_link_lost_mid_task_is_unknown_and_never_sent_again', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.dropNext = true
  const r = rig(s, undefined, { maxRunning: 1 })
  r.tl.setLink(brain)
  r.start()
  const a = r.tl.add('send a WhatsApp to Rahul', 'Rahul ko WhatsApp bhejo', 'hi', { holdS: 0 })
  const b = r.tl.add('what time is it', 'what time is it', 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.equal(a.status, 'unknown')
  assert.ok(a.error.includes('may have run'))
  assert.equal(brain.queries.filter(q => q[0] === a.id).length, 1)   // could have sent a message twice
  assert.equal(b.status, 'done')
  assert.deepEqual(r.finished, [a, b])
  r.stop()
}))

test('no_answer_in_time_is_unknown', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.gate = deferred()                                         // never answers
  const r = rig(s, 0.2)
  r.tl.setLink(brain)
  r.start()
  const t = r.tl.add('make a 10 page report', '10 page report banao', 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.equal(t.status, 'unknown')
  assert.ok(t.error.includes('no answer'))
  r.stop()
}))

test('brain_errors_partials_and_duplicates', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const answers = [
    new BrainAnswer('error', '', '', ['Camera offline']),
    new BrainAnswer('partial', 'I turned off two of three lights.', '2/3', []),
    new BrainAnswer('duplicate', '', '', []),
  ]
  brain.reply = () => answers.shift()
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const a = r.tl.add('take a photo with the kitchen camera', 'kitchen photo', 'en', { holdS: 0 })
  const b = r.tl.add('turn off the lights', 'lights off', 'en', { holdS: 0 })
  const c = r.tl.add('what time is it', 'time?', 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.deepEqual([a.status, a.error], ['error', 'Camera offline'])
  assert.deepEqual([b.status, b.answer], ['partial', 'I turned off two of three lights.'])
  assert.equal(c.status, 'cancelled')
  assert.ok(c.error.includes('another of your devices'))
  assert.deepEqual(r.finished, [a, b])                            // a duplicate is never reported
  r.stop()
}))

test('the_text_to_show_goes_to_the_page_whole_once_and_only_when_there_is_more_than_the_spoken_line', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const folders = Array.from({ length: 40 }, (_, i) => `- Folder number ${i + 1}`).join('\n')   // well past 600 characters
  const answers = [
    new BrainAnswer('ok', 'Your folders are on the screen.', folders, []),
    new BrainAnswer('ok', 'The bulb is off.', 'The bulb is off.', []),          // nothing more than what is said
    new BrainAnswer('partial', 'I found two of three.', '- one\n- two', []),
    new BrainAnswer('error', '', 'half a list', ['Drive offline']),
    new BrainAnswer('duplicate', '', 'a list', []),
  ]
  brain.reply = () => answers.shift()
  const r = rig(s)
  const shown = []
  r.bus.subscribe(ev => { if (ev.kind === 'answer') shown.push(ev) })
  r.tl.setLink(brain)
  r.start()
  const a = r.tl.add('show my drive folders', 'drive folders dikhao', 'hi', { holdS: 0 })
  r.tl.add('turn off the bulb', 'bulb off', 'en', { holdS: 0 })
  const c = r.tl.add('find the three bills', 'bills', 'en', { holdS: 0 })
  r.tl.add('take a photo', 'photo', 'en', { holdS: 0 })
  r.tl.add('what time is it', 'time?', 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.deepEqual(shown.map(e => [e.id, e.text, e.asked]), [
    [a.id, folders, 'show my drive folders'],
    [c.id, '- one\n- two', 'find the three bills'],
  ])
  assert.ok(a.shown.length <= 600 && folders.startsWith(a.shown), "the task's own (stored) copy stays cut")
  assert.ok(!r.bus.history.some(e => e.kind === 'answer'), 'not kept for pages that join later')
  r.stop()
}))

test('an_allow_card_makes_the_task_wait_for_you', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.gate = deferred()
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const t = r.tl.add('open YouTube on the PC', 'PC pe YouTube kholo', 'hi', { holdS: 0 })
  await s.runCurrent()
  assert.equal(t.status, 'running')
  assert.equal(r.tl.needsYou('Allow Nandi to control the PC?'), t)
  assert.deepEqual([t.status, t.step], ['needs_you', 'Allow Nandi to control the PC?'])
  assert.equal(r.tl.summary(), 'running: "open YouTube on the PC"')
  r.tl.answered()
  assert.equal(t.status, 'running')
  brain.gate.complete('ok')
  await s.advanceUntilIdle()
  assert.equal(t.status, 'done')
  r.stop()
}))

test('summary_for_the_judge', () => runTest(async (s) => {
  const r = rig(s)
  assert.equal(r.tl.summary(), 'none')
  const a = r.tl.add('turn off the lights', 'lights off', 'en')
  r.tl.add('what time is it', 'time?', 'en')
  a.status = 'running'
  assert.equal(r.tl.summary(), 'running: "turn off the lights"; 1 waiting')
}))

test('every_status_is_in_the_daily_file', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const t = r.tl.add('what time is it', 'what time is it', 'en', { holdS: 0 })
  await s.advanceUntilIdle()
  assert.ok(t.finished)
  r.tl.markTold([t])
  const recs = r.store.taskRecords()
  assert.deepEqual(recs.filter(x => x.type === 'task').map(x => x.status), ['waiting', 'running', 'done'])
  assert.equal(recs[recs.length - 1].type, 'told')
  assert.deepEqual(recs[recs.length - 1].ids, [t.id])
  r.stop()
}))

// ── beyond the Kotlin tests: the one deliberate difference (Python's Unicode \W in the duplicate check)
test('norm_keeps_every_script_like_the_python', () => {
  assert.equal(norm('Turn off the lights!'), 'turn off the lights')
  // Python's \W keeps letters of any script and drops combining marks (the vowel signs);
  // the JVM's ASCII-only [\W_] turns the whole line into "", so every Hindi command looked the same
  assert.equal(norm('लाइट बंद करो!'), 'ल इट ब द कर')
  assert.notEqual(norm('लाइट बंद करो'), norm('पंखा बंद करो'))
  assert.equal(norm('add_a task'), 'add a task')
})

// ── spec L-001: Live off drops what was not sent; what runs finishes on the screen only ──
test('live_off_drops_waiting_tasks_and_quiets_the_running_one', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.gate = deferred()
  const r = rig(s, undefined, { maxRunning: 1 })                   // one at a time: the second still waits
  const ended = []
  r.tl.onEnded = t => { ended.push(t.id) }
  const shown = []
  r.bus.subscribe(ev => { if (ev.kind === 'answer') shown.push(ev) })
  r.tl.setLink(brain)
  r.start()
  const a = r.tl.add('make a long report', 'report', 'en', { holdS: 0 })
  const b = r.tl.add('turn off the lights', 'lights off', 'en', { holdS: 0 })
  const c = r.tl.add('send Rahul the bill', 'bill bhejo', 'en')                  // still in its hold
  await s.advanceTimeBy(0.01)
  assert.equal(a.status, 'running')
  assert.equal(r.tl.dropUnsent(), 2)
  assert.deepEqual([b.status, c.status], ['cancelled', 'cancelled'])
  assert.ok(b.told && c.told, 'nothing to tell about them')
  assert.equal(b.error, 'Live was turned off before it started')
  assert.ok(a.quiet)
  brain.gate.complete('ok')
  await s.advanceUntilIdle()
  assert.equal(a.status, 'done')
  assert.ok(a.told, 'a result that came after Live off is never spoken')
  assert.deepEqual(r.finished, [], 'the reporter is given nothing')
  assert.deepEqual(brain.queries.map(q => q[0]), [a.id], 'the dropped ones were never sent')
  assert.deepEqual(shown.map(e => [e.id, e.text]), [[a.id, 'screen text']], 'shown as a card instead')
  assert.deepEqual(ended, [b.id, c.id, a.id])
  r.stop()
}))

test('a_task_carries_its_own_hold_and_when_it_was_heard', () => runTest(async (s) => {
  const r = rig(s)
  const now = s.clock()
  const low = r.tl.add('turn on the fan', 'fan on', 'en', { holdS: 0, heardAt: now - 1 })
  const high = r.tl.add('call Papa', 'Papa ko call karo', 'hi', { heardAt: now - 1 })
  assert.equal(low.readyAt, now)
  assert.equal(high.readyAt, now + hold)
  assert.deepEqual([low.heardAt, high.heardAt], [now - 1, now - 1])
}))

// ── spec L-020: the judge's quick-action pick rides on the task ─────────
test('a_task_carries_the_judges_quick_action_pick_to_the_link', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const seen = []
  brain.reply = task => { seen.push(task.quick); return new BrainAnswer('ok', 'Done.', 'Done.', []) }
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const pick = { tool: 'ubuntu_control.set_volume', device: 'pc', args: { percent: '30' }, confidence: 0.95 }
  const a = r.tl.add('set the PC volume to 30', 'PC ka volume 30', 'hi', { holdS: 0, quick: pick })
  const b = r.tl.add('what time is it', 'time?', 'en', { holdS: 0 })
  assert.deepEqual([a.quick, b.quick], [pick, null], 'the pick, or null when the judge named none')
  assert.equal(r.tl.add('set the PC volume to 30', 'volume 30', 'hi', { holdS: 0, quick: pick }), null, 'a repeat is still a repeat')
  await s.advanceUntilIdle()
  assert.deepEqual(seen, [pick, null], 'the link gets the task with its pick (brainLink.js puts it in the query frame)')
  assert.ok(!('quick' in a.public()), 'the screen does not need it')
  r.stop()
}))

// ── spec L-021: up to max_running tasks at once ─────────────────────────
/** A rig with the brain holding every turn, `n` tasks given at once (no hold), and the worker started. */
function parallelRig(s, n, { maxRunning, texts = [] } = {}) {
  const brain = new FakeBrain()
  brain.hold = true
  const r = rig(s, undefined, maxRunning != null ? { maxRunning } : {})
  r.brain = brain
  r.tl.setLink(brain)
  r.start()
  r.given = Array.from({ length: n }, (_, i) => r.tl.add(texts[i] ?? `task number ${i + 1}`, `words ${i + 1}`, 'en', { holdS: 0 }))
  return r
}

test('up_to_four_tasks_run_at_once_and_the_fifth_starts_when_one_ends', () => runTest(async (s) => {
  const r = parallelRig(s, 5)
  const [a, b, c, d, e] = r.given
  await s.runCurrent()
  assert.equal(r.tl.maxRunning, 4, 'the pack says four')
  assert.deepEqual(r.given.map(t => t.status), ['running', 'running', 'running', 'running', 'waiting'])
  assert.deepEqual(r.brain.queries.map(q => q[0]), [a.id, b.id, c.id, d.id], 'four went to the brain, in the order given')
  assert.equal(r.brain.running, 4)
  assert.equal(r.tl.running.size, 4)
  assert.equal(r.tl.jobs.size, 4)
  r.brain.release(b.id)                                           // one ends: the fifth takes its slot
  await s.runCurrent()
  assert.deepEqual([b.status, e.status], ['done', 'running'])
  assert.equal(r.brain.queries.at(-1)[0], e.id)
  assert.equal(r.brain.maxRunning, 4, 'never more than four on Nandi at once')
  for (const t of [a, c, d, e]) r.brain.release(t.id)
  await s.advanceUntilIdle()
  assert.deepEqual(r.given.map(t => t.status), ['done', 'done', 'done', 'done', 'done'])
  assert.deepEqual(r.finished.map(t => t.id), [b.id, a.id, c.id, d.id, e.id], 'reported as they finished')
  assert.equal(r.tl.running.size, 0)
  assert.equal(r.tl.jobs.size, 0)
  assert.equal(r.tl.linkState, 'ok')
  r.stop()
}))

test('an_older_pack_without_max_running_runs_one_at_a_time', () => runTest(async (s) => {
  const older = JSON.parse(packText)
  delete older.brain.timing.max_running
  const timing = parsePack(older).brain.timing
  assert.equal(timing.maxRunning, 1)
  const brain = new FakeBrain()
  brain.hold = true
  const r = rig(s, undefined, { timing })
  r.tl.setLink(brain)
  r.start()
  const [a, b, c] = ['lights off', 'fan on', 'what time is it'].map(t => r.tl.add(t, t, 'en', { holdS: 0 }))
  await s.runCurrent()
  assert.deepEqual([a.status, b.status, c.status], ['running', 'waiting', 'waiting'])
  brain.release(a.id)
  await s.runCurrent()
  assert.deepEqual([a.status, b.status, c.status], ['done', 'running', 'waiting'])
  brain.release(b.id)
  await s.runCurrent()
  assert.equal(c.status, 'running')
  brain.release(c.id)
  await s.advanceUntilIdle()
  assert.equal(brain.maxRunning, 1)
  assert.deepEqual(brain.queries.map(q => q[1]), ['lights off', 'fan on', 'what time is it'], 'in order, one after another')
  r.stop()
}))

test('a_task_in_its_hold_waits_while_the_others_run', () => runTest(async (s) => {
  const brain = new FakeBrain()
  brain.hold = true
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const risky = r.tl.add('call Papa', 'Papa ko call karo', 'hi')                 // the normal 2 s hold: "ruko" can still drop it
  const low = r.tl.add('turn on the fan', 'fan on', 'en', { holdS: 0 })
  await s.runCurrent()
  assert.deepEqual([risky.status, low.status], ['waiting', 'running'], 'the held one does not block the next')
  assert.ok(r.tl.hasHeld())
  await s.advanceTimeBy(hold + 0.1)
  await s.runCurrent()
  assert.deepEqual([risky.status, low.status], ['running', 'running'], 'its hold over, it joins')
  assert.deepEqual(brain.queries.map(q => q[0]), [low.id, risky.id])
  brain.release(low.id)
  brain.release(risky.id)
  await s.advanceUntilIdle()
  assert.deepEqual([risky.status, low.status], ['done', 'done'])
  r.stop()
}))

test('cancel_all_stops_every_running_task_and_drops_the_waiting', () => runTest(async (s) => {
  const r = parallelRig(s, 3)
  const [a, b, c] = r.given
  await s.runCurrent()
  const w = r.tl.add('one more', 'one more', 'en')                   // still in its hold
  assert.deepEqual([a.status, b.status, c.status, w.status], ['running', 'running', 'running', 'waiting'])
  assert.equal(await r.tl.cancelAll(), 4)
  await s.advanceUntilIdle()
  assert.deepEqual(r.brain.cancels, [a.id, b.id, c.id], 'the brain is asked to stop each running one')
  assert.deepEqual(r.given.map(t => [t.status, t.error]), [['cancelled', 'stopped by you'], ['cancelled', 'stopped by you'], ['cancelled', 'stopped by you']])
  assert.deepEqual([w.status, w.error], ['cancelled', 'stopped before it started'])
  assert.equal(r.finished.length, 0, 'you stopped them: nothing to report')
  assert.equal(r.brain.queries.length, 3, 'the held one never reached the brain')
  assert.equal(r.tl.running.size, 0)
  r.stop()
}))

test('live_off_quiets_every_running_task', () => runTest(async (s) => {
  const r = parallelRig(s, 2, { texts: ['make a long report', 'find the three bills'] })
  const [a, b] = r.given
  const shown = []
  r.bus.subscribe(ev => { if (ev.kind === 'answer') shown.push(ev.id) })
  await s.runCurrent()
  const c = r.tl.add('send Rahul the bill', 'bill bhejo', 'en')          // still in its hold
  assert.deepEqual([a.status, b.status], ['running', 'running'])
  assert.equal(r.tl.dropUnsent(), 1)
  assert.equal(c.status, 'cancelled')
  assert.ok(a.quiet && b.quiet, 'both results are shown, never spoken')
  r.brain.release(a.id)
  r.brain.release(b.id)
  await s.advanceUntilIdle()
  assert.deepEqual([a.status, b.status], ['done', 'done'])
  assert.ok(a.told && b.told)
  assert.deepEqual(r.finished, [], 'the reporter is given nothing')
  assert.deepEqual(shown, [a.id, b.id], 'shown as cards instead')
  r.stop()
}))

test('summary_names_every_running_task_for_the_judge', () => runTest(async (s) => {
  const r = parallelRig(s, 2, { texts: ['turn off the lights', 'make a report on solar panels'] })
  await s.runCurrent()
  r.tl.add('what time is it', 'time?', 'en')
  assert.equal(r.tl.summary(), 'running: "turn off the lights"; running: "make a report on solar panels"; 1 waiting')
  assert.deepEqual(r.tl.doorTasks().map(t => t.status), ['running', 'running', 'waiting'], 'the voice door sees them all')
  r.stop()
}))

test('the work he gave at another device: the judge sees it here, and "ruko" stops it (spec L-040)', () => runTest(async (s) => {
  const pc = parallelRig(s, 2, { texts: ['turn off the lights', 'make a report on solar panels'] })
  const phone = parallelRig(s, 0)
  phone.tl.others = () => [pc.tl]
  await s.runCurrent()
  assert.equal(phone.tl.summary(), 'running: "turn off the lights"; running: "make a report on solar panels"')
  assert.equal(pc.tl.summary(), 'running: "turn off the lights"; running: "make a report on solar panels"', 'and no other way round')
  assert.equal(phone.tl.hasOpen(), false, 'its own list is still its own')
  pc.brain.release(pc.given[0].id)
  await s.runCurrent()
  assert.equal(phone.tl.summary(), 'running: "make a report on solar panels"', 'what is finished there is told, not listed')
  assert.equal(await phone.tl.cancelAll(t => t.text.includes('kettle')), 0)
  assert.equal(await phone.tl.cancelAll(), 1)
  await s.advanceUntilIdle()
  assert.deepEqual(pc.brain.cancels, [pc.given[1].id], 'stopped over the link it was given on')
  assert.deepEqual([pc.given[1].status, pc.given[1].error], ['cancelled', 'stopped by you'])
  pc.stop()
  phone.stop()
}))

test('a_card_marks_the_task_it_names_else_the_newest_running_one', () => runTest(async (s) => {
  const r = parallelRig(s, 2, { texts: ['open YouTube on the PC', 'send Rahul the bill'] })
  const [a, b] = r.given
  await s.runCurrent()
  const w = r.tl.add('what time is it', 'time?', 'en')
  // the card's request id is the task's id (spec L-021): that one waits for you, the other runs on
  assert.equal(r.tl.needsYou('Allow Nandi to control the PC?', a.id), a)
  assert.deepEqual([a.status, b.status, a.step], ['needs_you', 'running', 'Allow Nandi to control the PC?'])
  r.tl.answered(b.id)                                             // not the one waiting: nothing changes
  assert.deepEqual([a.status, b.status], ['needs_you', 'running'])
  assert.equal(r.tl.needsYou('Allow the files?', a.id), a, 'a second card of the same task: still its task, still waiting')
  assert.deepEqual([a.status, a.step], ['needs_you', 'Allow the files?'])
  r.tl.answered(a.id)
  assert.deepEqual([a.status, b.status], ['running', 'running'])
  // a card of another turn (typed on the screen) or of a task not running marks nothing
  assert.equal(r.tl.needsYou('Allow?', 'typed-turn-7'), null)
  assert.equal(r.tl.needsYou('Allow?', w.id), null)
  assert.deepEqual([a.status, b.status, w.status], ['running', 'running', 'waiting'])
  // no id (an older brain): the newest running task, as before
  assert.equal(r.tl.needsYou('Send to Rahul on WhatsApp?'), b)
  assert.deepEqual([a.status, b.status], ['running', 'needs_you'])
  assert.equal(r.tl.needsYou('Another card'), a, 'the next card without an id: the newest still running')
  r.tl.answered()                                                 // no id: the newest task waiting for you (b, given last)
  assert.deepEqual([a.status, b.status], ['needs_you', 'running'])
  r.tl.answered()
  assert.deepEqual([a.status, b.status], ['running', 'running'])
  r.tl.answered()                                                 // nobody waits: nothing happens
  assert.deepEqual([a.status, b.status], ['running', 'running'])
  r.brain.release(a.id)
  r.brain.release(b.id)
  await s.advanceUntilIdle()
  r.stop()
}))

test('a_task_carries_the_judges_effort_to_the_link', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const seen = []
  brain.reply = task => { seen.push([task.id, task.effort]); return new BrainAnswer('ok', 'Done.', 'Done.', []) }
  const r = rig(s)
  r.tl.setLink(brain)
  r.start()
  const a = r.tl.add('turn off the fan', 'jaldi se fan off', 'hi', { holdS: 0, effort: 'quick' })
  const b = r.tl.add('make a report on solar panels', 'achhe se socho', 'hi', { holdS: 0, effort: 'deep' })
  const c = r.tl.add('what time is it', 'time?', 'en', { holdS: 0 })
  assert.deepEqual([a.effort, b.effort, c.effort], ['quick', 'deep', ''], 'the level, or nothing when the judge said none')
  assert.equal(r.tl.add('turn off the fan', 'fan off', 'en', { holdS: 0, effort: 'deep' }), null, 'a repeat is still a repeat')
  await s.advanceUntilIdle()
  assert.deepEqual(seen, [[a.id, 'quick'], [b.id, 'deep'], [c.id, '']], 'the link gets the task with its level (brainLink.js puts it in the query frame)')
  assert.ok(!('effort' in a.public()), 'the screen does not need it')
  r.stop()
}))

// ── spec L-029: several commands in one line ────────────────────────────
test('one_part_of_a_longer_line_goes_to_the_brain_as_itself_with_the_whole_line_beside_it', () => runTest(async (s) => {
  const r = rig(s)
  const line = 'turn on the fan and tell me the weather'
  const part = r.tl.add('Turn on the fan', line, 'en', { partOf: line })
  assert.equal(part.query(), 'Turn on the fan', 'his exact words would ask the brain for the weather too')
  assert.equal(part.partOf, line)
  assert.equal(part.words, line, 'the records keep what he said')
  const alone = r.tl.add('Turn on the light', 'light on karo', 'hi')
  assert.equal(alone.query(), 'Turn on the light\n\n(His exact words: "light on karo")')
  assert.equal(alone.partOf, '')
}))

test('a_task_waits_for_the_one_before_it_and_the_others_do_not', () => runTest(async (s) => {
  const r = parallelRig(s, 0)
  const first = r.tl.add('Open the garage camera', 'words', 'en', { holdS: 0 })
  const beside = r.tl.add('Turn on the fan', 'words', 'en', { holdS: 0 })
  const then = r.tl.add('Tell Papa the gate is open', 'words', 'en', { holdS: 0, after: first })
  await s.runCurrent()
  assert.deepEqual([first.status, beside.status, then.status], ['running', 'running', 'waiting'])
  r.brain.release(beside.id)
  await s.runCurrent()
  assert.deepEqual([beside.status, then.status], ['done', 'waiting'], 'only its own one counts')
  r.brain.release(first.id)
  await s.runCurrent()
  assert.equal(then.status, 'running')
  r.brain.release(then.id)
  await s.advanceUntilIdle()
  assert.deepEqual([first.status, beside.status, then.status], ['done', 'done', 'done'])
  r.stop()
}))

test('when_the_one_before_fails_the_next_is_not_done_and_he_is_told', () => runTest(async (s) => {
  const r = parallelRig(s, 0)
  const a = r.tl.add('Turn on the camera of my tab', 'words', 'en', { holdS: 0 })
  const b = r.tl.add('Send me a photo', 'words', 'en', { holdS: 0, after: a })
  const c = r.tl.add('Close the camera', 'words', 'en', { holdS: 0, after: b })
  await s.runCurrent()
  r.brain.release(a.id, 'error')
  await s.advanceUntilIdle()
  assert.deepEqual([a.status, b.status, c.status], ['error', 'cancelled', 'cancelled'], 'the whole chain stops')
  assert.equal(b.error, 'not started: "Turn on the camera of my tab" before it did not work')
  assert.deepEqual(r.finished.map(t => t.id).sort(), [a.id, b.id, c.id].sort(), 'none of them is dropped in silence')
  assert.deepEqual(r.brain.queries.map(q => q[0]), [a.id], 'nothing of the rest reached the brain')
  r.stop()
}))

test('ruko_drops_what_still_waits_for_the_one_before_it', () => runTest(async (s) => {
  const r = parallelRig(s, 0)
  const a = r.tl.add('Turn on the fan', 'words', 'en', { holdS: 0 })
  const b = r.tl.add('Message Rahul that I left', 'words', 'en', { holdS: 0, after: a })
  await s.runCurrent()
  assert.equal(r.tl.cancelHeld(), 1)
  assert.deepEqual([a.status, b.status], ['running', 'cancelled'])
  r.brain.release(a.id)
  await s.advanceUntilIdle()
  assert.deepEqual(r.finished.map(t => t.id), [a.id], 'he stopped it himself: it is not reported')
  r.stop()
}))

test('stopping_the_worker_stops_the_running_jobs', () => runTest(async (s) => {
  const r = parallelRig(s, 2)
  await s.runCurrent()
  assert.equal(r.brain.running, 2)
  r.stop()
  await s.runCurrent()
  assert.equal(r.brain.running, 0, 'each task\'s job ended with the worker')
  assert.equal(r.tl.running.size, 0)
  assert.equal(r.tl.jobs.size, 0)
}))
