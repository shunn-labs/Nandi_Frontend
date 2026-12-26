// The agent's tests/test_brain_link.py, via Kotlin TaskListTest.kt: the task list against a fake brain
// link: order, one at a time, cancel, lost links, sign-in refused, never sending a task twice. (The wire
// itself, /ws/chat, is brainLink.js and is tested in brainLink.test.js.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveBus } from './bus.js'
import { deferred, guard } from './scheduler.js'
import { LiveStore } from './store.js'
import { BrainAnswer, LinkDown, LinkLost, LinkRefused, TaskList, norm } from './tasks.js'
import { MemoryStorage, pack, runTest } from './test/testRig.js'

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
      return this.reply(task)
    } finally {
      this.running--
    }
  }

  async cancel(task) {
    this.cancels.push(task.id)
    if (this.gate) this.gate.complete('cancelled')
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

function rig(s, timeoutS = bt.taskTimeoutS) {
  const bus = new LiveBus()
  const store = new LiveStore({ storage: new MemoryStorage() })
  const finished = []
  const notices = []
  // the test scheduler's virtual time: holds and retries advance with advanceTimeBy / advanceUntilIdle
  const tl = new TaskList({ bus, store, timing: bt, defaultHoldS: hold, onFinished: (t) => { finished.push(t) },
    onNotice: (n) => { notices.push(n) }, clock: s.clock, scheduler: s.sched, timeoutS })
  const r = {
    bus, store, finished, notices, tl, worker: null,
    start() { r.worker = s.launch(sig => tl.run(sig)) },
    stop() { if (r.worker) r.worker.cancel() },
  }
  return r
}

test('tasks_go_one_at_a_time_in_the_order_given', () => runTest(async (s) => {
  const brain = new FakeBrain()
  const r = rig(s)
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
  const r = rig(s)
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
  const r = rig(s)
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
  const r = rig(s)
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
