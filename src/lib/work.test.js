// The brain's work as task cards (lib/work.js): frames → cards, folding away, the words on a card.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FOLD_FAILED_MS, FOLD_OK_MS, KEEP_DONE, LEAVE_MS, MAX_SHOWN, anyRunning, cardEnd, cardPhase, cardTone,
  duration, foldWithBox, historyCards, initialWork, markAsked, nextChangeAt, progressLine, runningCards,
  onlyCards, quieten, shownCards, stepStopping, tuckAway, waitingPrompt, workLine, workReduce,
} from './work.js'

const T = 1_700_000_000_000

const step = (id, state = 'running', extra = {}) => ({
  id, label: `home.${id}`, domain: 'home', title: `Step ${id}`, state, started_at: T, ms: null, error: '',
  can_stop: false, stopping: false, ...extra,
})

const frame = (id, seq, extra = {}) => ({
  action: 'work', request_id: id, seq, state: 'running', status: '', title: `Task ${id}`, source: 'live',
  device: 'Work PC', started_at: T, ended_at: null, can_stop: true, stopping: false, steps: [], ...extra,
})

function run(frames, now = T) {
  return frames.reduce((s, f) => workReduce(s, f, now), initialWork())
}

test('a work frame makes a card; the highest seq wins, whatever the order on the wire', () => {
  const s = run([
    frame('a', 1),
    frame('a', 3, { steps: [step('s1', 'ok', { ms: 120 })] }),
    frame('a', 2, { steps: [step('s1')] }),                     // older, late
  ])
  assert.equal(s.known, true)
  const c = s.cards.a
  assert.equal(c.seq, 3)
  assert.equal(c.title, 'Task a')
  assert.equal(c.source, 'live')
  assert.deepEqual(c.steps.map(x => [x.id, x.state, x.ms]), [['s1', 'ok', 120]])
})

test('nothing known from a brain that sends no work; frames without an id are ignored', () => {
  const s = run([{ action: 'activity', id: 'x' }, { action: 'work' }, { action: 'ui_snapshot', prompts: [] }])
  assert.equal(s.known, false)
  assert.deepEqual(s.cards, {})
})

test('a done card never goes back to running; bad values are cleaned', () => {
  let s = run([frame('a', 5, { state: 'done', status: 'ok', ended_at: T })])
  s = workReduce(s, frame('a', 9), T)
  assert.equal(s.cards.a.state, 'done')
  s = workReduce(s, frame('b', 1, { state: 'weird', source: 'nowhere', title: '', steps: [{ state: 'odd' }, step('k', 'odd')] }), T)
  assert.equal(s.cards.b.state, 'running')
  assert.equal(s.cards.b.source, 'chat')
  assert.equal(s.cards.b.title, 'Working')
  assert.deepEqual(s.cards.b.steps.map(x => [x.id, x.state]), [['k', 'unknown']])
})

test('a finished card stays up, then folds: 10 s when it went well, 15 s after a failure', () => {
  assert.equal(FOLD_OK_MS, 10000)
  assert.equal(FOLD_FAILED_MS, 15000)
  let s = run([frame('ok', 1), frame('bad', 1, { started_at: T + 1 })])
  s = workReduce(s, frame('ok', 2, { state: 'done', status: 'ok', ended_at: T }), T)
  s = workReduce(s, frame('bad', 2, { state: 'done', status: 'error', ended_at: T }), T)
  assert.equal(cardPhase(s.cards.ok, T + FOLD_OK_MS - 1), 'up')
  assert.equal(cardPhase(s.cards.ok, T + FOLD_OK_MS + 1), 'leaving')
  assert.equal(cardPhase(s.cards.ok, T + FOLD_OK_MS + LEAVE_MS + 1), 'gone')
  assert.equal(cardPhase(s.cards.bad, T + FOLD_OK_MS + LEAVE_MS + 1), 'up')
  assert.equal(cardPhase(s.cards.bad, T + FOLD_FAILED_MS + LEAVE_MS + 1), 'gone')
  assert.deepEqual(shownCards(s, T + 5000).cards.map(c => c.id), ['ok', 'bad'])   // both up; same start, so by id
  assert.deepEqual(shownCards(s, T + FOLD_OK_MS + LEAVE_MS + 1).cards.map(c => c.id), ['bad'])
  assert.equal(nextChangeAt(s, T), T + FOLD_OK_MS)
  assert.equal(nextChangeAt(s, T + FOLD_OK_MS), T + FOLD_OK_MS + LEAVE_MS)
  assert.equal(nextChangeAt(s, T + FOLD_FAILED_MS + LEAVE_MS), 0)
  assert.deepEqual(historyCards(s).map(c => c.id).sort(), ['bad', 'ok'])
})

test('a step keeps its call (the tool and its arguments) and one line of its result', () => {
  const s = run([frame('a', 1, { steps: [
    step('s1', 'ok', { ms: 80, call: 'home.intent__HassTurnOff({"name": "lights"})', result: 'Lights are off.' }),
    step('s2', 'failed', { ms: 1200, call: 'whatsapp.MessageSendText()', error: 'session closed', result: '[whatsapp failed: session closed]' }),
    step('s3'),
  ] })])
  const [s1, s2, s3] = s.cards.a.steps
  assert.equal(s1.call, 'home.intent__HassTurnOff({"name": "lights"})')
  assert.equal(s1.result, 'Lights are off.')
  assert.equal(s2.call, 'whatsapp.MessageSendText()')
  assert.equal(s2.result, '[whatsapp failed: session closed]')
  assert.equal(s3.call, '')                                   // an older brain sends neither
  assert.equal(s3.result, '')
  const long = run([frame('b', 1, { steps: [step('x', 'ok', { call: 'q('.padEnd(500, 'a') + ')', result: 'r'.repeat(500) })] })])
  assert.ok(long.cards.b.steps[0].call.length <= 200 && long.cards.b.steps[0].result.length <= 200)
})

test('the cards still running, newest first', () => {
  let s = run([frame('a', 1), frame('b', 1, { started_at: T + 5 }), frame('c', 1, { started_at: T + 9 })])
  s = workReduce(s, frame('b', 2, { state: 'done', status: 'ok', ended_at: T + 100 }), T + 100)
  assert.deepEqual(runningCards(s).map(c => c.id), ['c', 'a'])
  assert.equal(anyRunning(s), true)
})

test('a card that ended before this screen heard of it does not pop up again', () => {
  const s = run([frame('old', 4, { state: 'done', status: 'ok', ended_at: T - 60_000 })], T)
  assert.equal(cardPhase(s.cards.old, T), 'gone')
  assert.deepEqual(historyCards(s).map(c => c.id), ['old'])
})

test('at most three cards, newest first; the rest are pills', () => {
  const frames = ['a', 'b', 'c', 'd', 'e'].map((id, i) => frame(id, 1, { started_at: T + i }))
  const { cards, more } = shownCards(run(frames), T)
  assert.equal(cards.length, MAX_SHOWN)
  assert.deepEqual(cards.map(c => c.id), ['e', 'd', 'c'])
  assert.deepEqual(more.map(c => c.id), ['b', 'a'])
})

test('the snapshot: listed cards are kept; one running here that it does not list ended meanwhile', () => {
  let s = run([frame('gone-away', 1, { steps: [step('s1')] })])
  s = workReduce(s, { action: 'ui_snapshot', prompts: [], work: [frame('now', 2)] }, T + 1000)
  assert.equal(s.cards.now.state, 'running')
  const old = s.cards['gone-away']
  assert.equal(old.state, 'done')
  assert.equal(old.status, 'unknown')
  assert.equal(old.steps[0].state, 'unknown')
  assert.equal(cardTone(old), 'unknown')
})

test('only the last 30 finished cards are kept', () => {
  const frames = []
  for (let i = 0; i < KEEP_DONE + 5; i++) {
    frames.push(frame(`t${i}`, 1, { started_at: T + i, state: 'done', status: 'ok', ended_at: T + i }))
  }
  const s = frames.reduce((st, f, i) => workReduce(st, f, T + i), initialWork())
  assert.equal(Object.keys(s.cards).length, KEEP_DONE)
  assert.ok(!s.cards.t0 && s.cards[`t${KEEP_DONE + 4}`])
})

test('Stop pressed here shows at once and clears when the brain takes it over, or refuses', () => {
  let s = run([frame('a', 1, { steps: [step('s1', 'running', { can_stop: true })] })])
  s = markAsked(s, 'a', 's1')
  assert.equal(cardTone(s.cards.a), 'stopping')
  assert.equal(stepStopping(s.cards.a, s.cards.a.steps[0]), true)
  // the brain confirms: the step says stopping; then the frame carries it, not the local mark
  s = workReduce(s, frame('a', 2, { steps: [step('s1', 'running', { can_stop: true, stopping: true })] }), T)
  assert.equal(s.cards.a.asked, null)
  assert.equal(stepStopping(s.cards.a, s.cards.a.steps[0]), true)

  let r = run([frame('b', 1)])
  r = markAsked(r, 'b')
  r = workReduce(r, { action: 'work_stop_ack', request_id: 'b', step_id: null, stopped: false }, T)
  assert.equal(r.cards.b.asked, null)
  assert.equal(cardTone(r.cards.b), 'running')
  assert.equal(markAsked(r, 'nope'), r)
})

test('tones and the line under a finished card', () => {
  const done = (status, steps) => run([frame('x', 1, { state: 'done', status, steps, started_at: T, ended_at: T + 2400 })]).cards.x
  assert.equal(cardTone(done('ok', [step('1', 'ok')])), 'ok')
  assert.equal(cardEnd(done('ok', [step('1', 'ok')])), 'Done · 1 step · 2 s')
  const partial = done('ok', [step('1', 'ok'), step('2', 'failed', { error: 'session closed' })])
  assert.equal(cardTone(partial), 'partial')
  assert.equal(cardEnd(partial), 'Partly done · 1 of 2 failed · 2 s')
  assert.equal(cardTone(done('cancelled', [])), 'stopped')
  assert.equal(cardEnd(done('cancelled', [])), 'Stopped by you')
  const failed = done('error', [step('1', 'failed', { error: 'the phone is offline' })])
  assert.equal(cardTone(failed), 'failed')
  assert.equal(cardEnd(failed), 'Failed · the phone is offline')
  assert.equal(cardTone(done('', [])), 'failed')            // a done frame with no status: an error
  assert.equal(cardEnd(done('ok', [])), 'Done · 2 s')
})

test('durations read naturally', () => {
  assert.equal(duration(820), '0.8 s')
  assert.equal(duration(12_400), '12 s')
  assert.equal(duration(65_000), '1 min 5 s')
  assert.equal(duration(120_000), '2 min')
  assert.equal(duration(null), '')
  assert.equal(duration(-5), '')
})

test('the desktop card line: the newest running task and its step running now', () => {
  let s = run([
    frame('a', 1, { started_at: T, steps: [step('s1', 'ok')] }),
    frame('b', 1, { title: 'Send the report', started_at: T + 5, steps: [step('s1', 'ok'), step('s2', 'running', { title: 'Sending a WhatsApp message' })] }),
  ])
  assert.equal(workLine(s), 'Send the report · Sending a WhatsApp message')
  s = workReduce(s, frame('b', 2, { title: 'Send the report', state: 'done', status: 'ok', ended_at: T }), T)
  assert.equal(workLine(s), 'Task a · 1 done')
  assert.equal(anyRunning(s), true)
  s = workReduce(s, frame('a', 2, { state: 'done', status: 'ok', ended_at: T }), T)
  assert.equal(workLine(s), '')
  assert.equal(anyRunning(s), false)
})

test('a card knows the Allow card it waits for, and the job line of its running step', () => {
  const card = run([frame('r1', 1)]).cards.r1
  const prompts = [
    { role: 'prompt', id: 'p0', requestId: 'other', status: 'open' },
    { role: 'prompt', id: 'p1', requestId: 'r1', status: 'allowed' },
    { role: 'prompt', id: 'p2', requestId: 'r1', status: 'open' },
  ]
  assert.equal(waitingPrompt(card, prompts).id, 'p2')
  assert.equal(waitingPrompt(card, prompts.slice(0, 2)), null)
  const activities = [
    { role: 'activity', request_id: 'r1', state: 'running', lines: [{ text: 'Opening WhatsApp' }, { text: 'Plan: 1. open' }] },
    { role: 'activity', request_id: 'zz', state: 'running', lines: [{ text: 'not this one' }] },
  ]
  assert.equal(progressLine(card, activities), 'Opening WhatsApp')
  assert.equal(progressLine(card, []), '')
})

test('cards keep their places: newest first, and two started together do not swap when one changes', () => {
  let s = run([frame('a', 1, { started_at: T }), frame('b', 1, { started_at: T }), frame('c', 1, { started_at: T - 5000 })])
  const order = () => shownCards(s, T + 10).cards.map(c => c.id)
  const before = order()
  assert.equal(before[2], 'c', 'the oldest last')
  s = workReduce(s, frame('a', 7, { started_at: T, steps: [step('x', 'ok')] }), T + 5)
  s = workReduce(s, frame('b', 2, { started_at: T, steps: [step('y', 'failed')], state: 'done', status: 'error', ended_at: T + 6 }), T + 6)
  assert.deepEqual(order(), before)
})

test('the Nandi box takes the finished cards it showed along when it folds; running ones stay', () => {
  // a done at T (in the box), b still running, c ends after the box folded
  let s = run([frame('a', 1), frame('b', 1)], T)
  s = workReduce(s, frame('a', 2, { state: 'done', status: 'ok', ended_at: T }), T)
  const fold = T + 5000                                   // a box set to 5 s folds before a's own 10 s
  assert.deepEqual(shownCards(s, fold).cards.map(c => c.id).sort(), ['a', 'b'])
  s = foldWithBox(s, fold)
  assert.deepEqual(shownCards(s, fold).cards.map(c => c.id), ['b'])        // a does not pop up again
  assert.equal(cardPhase(s.cards.a, fold), 'gone')
  assert.equal(nextChangeAt(s, fold), 0)                  // no timer for a card that left with the box
  assert.deepEqual(historyCards(s).map(c => c.id), ['a'])                 // the Activity tab keeps it
  // a late frame for a keeps it with the box; b, ending after the fold, shows its own time as usual
  s = workReduce(s, frame('a', 3, { state: 'done', status: 'ok', ended_at: T }), fold + 100)
  assert.equal(cardPhase(s.cards.a, fold + 100), 'gone')
  s = workReduce(s, frame('b', 2, { state: 'done', status: 'error', ended_at: T + 6000 }), fold + 1000)
  assert.equal(cardPhase(s.cards.b, fold + 1000), 'up')
  // nothing to take: the same state back
  const same = run([frame('x', 1)], T)
  assert.equal(foldWithBox(same, fold), same)
})

test('clear the screen: every task card goes out of sight, the work goes on', () => {
  let s = run([frame('a', 1), frame('b', 1)], T)
  s = workReduce(s, frame('a', 2, { state: 'done', status: 'ok', ended_at: T }), T)
  s = tuckAway(s, T + 1000)
  assert.deepEqual(shownCards(s, T + 1000).cards, [])
  assert.equal(anyRunning(s), true)
  assert.deepEqual(runningCards(s).map(c => c.id), ['b'], 'the Activity tab still shows it')
  // neither its next step nor its end brings the card back, and no timer waits for one
  s = workReduce(s, frame('b', 2, { steps: [step('x')] }), T + 2000)
  assert.deepEqual(shownCards(s, T + 2000).cards, [])
  s = workReduce(s, frame('b', 3, { state: 'done', status: 'ok', ended_at: T + 3000 }), T + 3000)
  assert.deepEqual(shownCards(s, T + 3000).cards, [])
  assert.equal(nextChangeAt(s, T + 3000), 0)
  assert.deepEqual(historyCards(s).map(c => c.id), ['b', 'a'])
  // a new task shows as usual
  s = workReduce(s, frame('c', 1, { started_at: T + 4000 }), T + 4000)
  assert.deepEqual(shownCards(s, T + 4000).cards.map(c => c.id), ['c'])
  // one card closed by itself; nothing to put away: the same state back
  s = workReduce(s, frame('d', 1, { started_at: T + 4001 }), T + 4001)
  s = tuckAway(s, T + 5000, ['c'])
  assert.deepEqual(shownCards(s, T + 5000).cards.map(c => c.id), ['d'])
  assert.equal(tuckAway(s, T + 5000, ['c', 'nobody']), s)
})

test('a command that only did something with the cards gets no task card; one that does more does', () => {
  const step = (id, domain, call) => ({ id, label: call, domain, call, state: 'ok' })
  const frame = (seq, ...steps) => ({ action: 'work', request_id: 'r1', seq, state: 'running', title: 'Close it', started_at: T, steps })
  // The act comes first, the task's own frame after it.
  let s = quieten(initialWork(), 'r1')
  assert.equal(quieten(s, 'r1'), s)
  s = workReduce(s, frame(1, step('a', 'screen', 'close(front)')), T)
  assert.deepEqual(shownCards(s, T + 10).cards, [])
  assert.equal(nextChangeAt(s, T + 10), 0)
  s = workReduce(s, frame(2, step('a', 'screen', 'close(front)'), step('b', 'google', 'calendar_events()')), T + 500)
  assert.equal(shownCards(s, T + 600).cards.length, 1)
  // The other way round, and a command nobody quietened.
  s = quieten(workReduce(initialWork(), frame(1, step('a', 'files', 'hide(a.xlsx)')), T), 'r1')
  assert.deepEqual(shownCards(s, T + 10).cards, [])
  s = workReduce(initialWork(), frame(1, step('a', 'screen', 'control(open tasks)')), T)
  assert.equal(shownCards(s, T + 10).cards.length, 1)
  assert.equal(onlyCards({ steps: [step('a', 'files', 'show(a.xlsx)')] }), false)
})
