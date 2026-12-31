// The desktop app's Live card (lib/livePopup.js): when it comes up and goes away, and what it says.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CLOSE_DELAY_MS, HOVER_HOLD_MS, MAX_HOLD_MS, badgeOf, initialPopup, levelOf, lightOf, liveAwake, needsApp, popupLines,
  popupStatus, popupStep, FAILED_HOLD_MS, SLOW_START_MS, START_LIMIT_MS, startingCard,
} from './livePopup.js'
import { LONG_NOTE } from './liveWords.js'

/** Steps through events; → { p, actions } */
function run(events, p = initialPopup()) {
  const actions = []
  for (const ev of events) {
    const [next, action] = popupStep(p, ev)
    p = next
    actions.push(action)
  }
  return { p, actions }
}

const T = 1_000_000
const live = (awake, extra = {}) => ({ type: 'live', on: true, awake, front: false, now: T, ...extra })

test('Live wakes with the app away: the card comes up; with the app in front: it does not', () => {
  const up = run([live(false), live(true)])
  assert.deepEqual(up.actions, [null, 'show'])
  assert.equal(up.p.open, true)

  const front = run([live(false), live(true, { front: true })])
  assert.deepEqual(front.actions, [null, null])
  assert.equal(front.p.open, false)
  assert.equal(front.p.awake, true, 'it knows Live is awake (the next sleep and wake count)')
})

test('a wake while it is up changes nothing; Live off takes it off at once', () => {
  const { p, actions } = run([live(true), live(true), { type: 'live', on: false, now: T }])
  assert.deepEqual(actions, ['show', null, 'hide'])
  assert.equal(p.open, false)
  assert.deepEqual(run([{ type: 'live', on: false, now: T }]).actions, [null], 'off while not up: nothing to hide')
})

test('after a sleep: 2.5 s, then it slides away, then it is hidden', () => {
  let { p } = run([live(true), live(false, { now: T + 1000 })])
  assert.equal(p.sleptAt, T + 1000)
  let [q, a] = popupStep(p, { type: 'tick', now: T + 1000 + CLOSE_DELAY_MS - 1 })
  assert.equal(a, null, 'not before the delay')
  ;[q, a] = popupStep(q, { type: 'tick', now: T + 1000 + CLOSE_DELAY_MS })
  assert.equal(a, 'leave')
  assert.equal(q.leaving, true)
  assert.deepEqual(popupStep(q, { type: 'tick', now: T + 9e6 })[1], null, 'one slide at a time')
  ;[q, a] = popupStep(q, { type: 'left' })
  assert.equal(a, 'hide')
  assert.deepEqual(q, { ...initialPopup() }, 'back to the start')
})

test('it waits while Nandi speaks or the mouse is on it (and 10 s after), a minute at most', () => {
  const { p } = run([live(true), live(false)])
  const at = (ms, ev = {}) => popupStep(p, { type: 'tick', now: T + ms, ...ev })[1]
  assert.equal(at(CLOSE_DELAY_MS, { speaking: true }), null, 'the goodnight is still being said')
  assert.equal(at(CLOSE_DELAY_MS, { hovering: true }), null, 'the mouse is on the card')
  assert.equal(at(CLOSE_DELAY_MS + 5000, { hoverAt: T + CLOSE_DELAY_MS }), null, 'the mouse left 5 s ago')
  assert.equal(at(CLOSE_DELAY_MS + HOVER_HOLD_MS, { hoverAt: T + CLOSE_DELAY_MS }), 'leave', '10 s after it left')
  assert.equal(at(CLOSE_DELAY_MS + MAX_HOLD_MS - 1, { speaking: true }), null)
  assert.equal(at(CLOSE_DELAY_MS + MAX_HOLD_MS, { speaking: true }), 'leave', 'never more than a minute')
  assert.equal(at(CLOSE_DELAY_MS + MAX_HOLD_MS, { hovering: true }), 'leave')
})

test('awake again while waiting or sliding away: it stays', () => {
  const waiting = run([live(true), live(false), live(true, { now: T + 500 })])
  assert.deepEqual(waiting.actions, ['show', null, null])
  assert.equal(waiting.p.sleptAt, 0, 'no countdown any more')
  assert.equal(popupStep(waiting.p, { type: 'tick', now: T + 9e6 })[1], null, 'awake: ticks do nothing')

  const leaving = run([live(true), live(false), { type: 'tick', now: T + CLOSE_DELAY_MS }, live(true, { now: T + 2600 })])
  assert.deepEqual(leaving.actions, ['show', null, 'leave', 'show'], 'it comes back up')
  assert.equal(leaving.p.leaving, false)
  assert.deepEqual(popupStep(leaving.p, { type: 'left' }), [leaving.p, null], 'a late end of the slide is ignored')
})

test('the talk key: up with the app away (also while it is up), never over the app itself', () => {
  assert.deepEqual(run([live(true, { front: true }), { type: 'summon', front: false, now: T }]).actions, [null, 'show'])
  const again = run([live(true), { type: 'summon', front: false, now: T }])
  assert.deepEqual(again.actions, ['show', 'show'], 'up already: shown again (brought in front)')
  assert.equal(again.p.sleptAt, 0, 'awake: no countdown')
  assert.deepEqual(run([{ type: 'summon', front: true, now: T }]).actions, [null])

  // Pressed while Live is asleep: it is being woken. If it never wakes, the card goes like after a sleep.
  const { p } = run([live(false), { type: 'summon', front: false, now: T + 100 }])
  assert.equal(p.open, true)
  assert.equal(p.sleptAt, T + 100)
  assert.equal(popupStep(p, { type: 'tick', now: T + 100 + CLOSE_DELAY_MS })[1], 'leave')
  const woke = popupStep(p, live(true, { now: T + 300 }))
  assert.deepEqual(woke, [{ ...p, awake: true, sleptAt: 0 }, null], 'it woke: the card just stays')
})

test('X, Sleep, Close, Esc slide it away; the app in front, Open Nandi or a card for the app hide it at once', () => {
  const up = run([live(true)]).p
  const [d, a] = popupStep(up, { type: 'dismiss' })
  assert.equal(a, 'leave')
  assert.deepEqual(popupStep(d, { type: 'dismiss' })[1], null, 'already going')
  assert.deepEqual(popupStep(d, { type: 'left' })[1], 'hide')

  assert.deepEqual(popupStep(up, { type: 'away' }), [{ ...up, open: false }, 'hide'])
  assert.deepEqual(popupStep(initialPopup(), { type: 'away' })[1], null, 'not up: nothing to hide')
  assert.deepEqual(popupStep(initialPopup(), { type: 'dismiss' })[1], null)
})

test('closed by the window manager: hidden until Live next wakes', () => {
  const { p, actions } = run([live(true), { type: 'closed' }])
  assert.deepEqual(actions, ['show', null], 'the shell already hid it')
  assert.equal(p.open, false)
  assert.deepEqual(run([live(false), live(true)], p).actions, [null, 'show'], 'the next wake brings it back')
})

test('Live awake for the card: on, listening, the socket open, not asleep', () => {
  const s = { on: true, conn: 'open', listening: true, asleep: false }
  assert.equal(liveAwake(s), true)
  assert.equal(liveAwake({ ...s, asleep: true }), false)
  assert.equal(liveAwake({ ...s, conn: 'connecting' }), false)
  assert.equal(liveAwake({ ...s, listening: false }), false)
  assert.equal(liveAwake({ ...s, on: false }), false)
  assert.equal(liveAwake(null), false)
})

test('the badge and the status line (the phone card’s words)', () => {
  const s = { on: true, conn: 'open', listening: true, asleep: false, mode: 'idle', speaking: false, link: 'ok', tasks: [] }
  assert.equal(badgeOf(null), 'off')
  assert.equal(badgeOf({ ...s, on: false }), 'off')
  assert.equal(badgeOf({ ...s, conn: 'connecting' }), 'starting')
  assert.equal(badgeOf({ ...s, asleep: true }), 'asleep')
  assert.equal(badgeOf(s), 'awake')
  assert.equal(badgeOf({ ...s, mode: 'dictation' }), 'long listening')                      // spec L-038
  assert.equal(popupStatus({ ...s, mode: 'dictation' }), LONG_NOTE)
  assert.equal(badgeOf({ ...s, mode: 'talking', pcMode: true }), 'PC agent')                // spec L-024
  assert.equal(badgeOf({ ...s, asleep: true, pcMode: true }), 'asleep')
  assert.equal(popupStatus({ ...s, pcMode: true }), 'Listening · every sentence is a command for this PC')

  assert.equal(popupStatus({ ...s, on: false }), 'Not listening')
  assert.equal(popupStatus({ ...s, listening: false }), 'Starting…')
  assert.equal(popupStatus({ ...s, speaking: true, asleep: true }), 'Nandi is speaking', 'the goodnight')
  assert.equal(popupStatus({ ...s, asleep: true }), 'Asleep · say “hey Nandi” to wake it (nothing is sent)')
  assert.equal(popupStatus({ ...s, link: 'refused' }), 'Listening · sign in again for commands')
  assert.equal(popupStatus({ ...s, link: 'down' }), "Listening · can't reach the brain, trying again")
  const tasks = [{ status: 'running', text: 'Lights off' }, { status: 'done', text: 'Weather' }]
  assert.equal(popupStatus({ ...s, tasks }), 'Working: Lights off')
  assert.equal(popupStatus({ ...s, tasks: [...tasks, { status: 'needs_you', text: 'Send it' }] }), 'Waiting for your OK on the screen')
  assert.equal(popupStatus(s), 'Listening · say “Nandi …”')
})

test('the lines: what is heard, else what you said, else a hint; then Nandi’s words and any error', () => {
  assert.deepEqual(popupLines({ partial: 'turn the', lastHeard: 'hello', said: 'Hi', error: '' }),
    { heard: { kind: 'partial', text: '“turn the”' }, said: 'Nandi: Hi', error: '' })
  assert.deepEqual(popupLines({ partial: '', lastHeard: 'what time is it', said: '' }).heard, { kind: 'you', text: 'You: what time is it' })
  assert.deepEqual(popupLines({ asleep: true }).heard, { kind: 'hint', text: 'Asleep' })
  assert.deepEqual(popupLines({}).heard, { kind: 'hint', text: 'Say “Nandi …”' })
  assert.equal(popupLines({ error: 'The mic stopped' }).error, 'The mic stopped')
  assert.deepEqual(popupLines(null), { heard: { kind: 'hint', text: 'Say “Nandi …”' }, said: '', error: '' })
})

test('the level bar: -70 dB empty, -10 dB full', () => {
  assert.equal(levelOf(-90), 0)
  assert.equal(levelOf(-70), 0)
  assert.equal(levelOf(-40), 0.5)
  assert.equal(levelOf(-10), 1)
  assert.equal(levelOf(3), 1)
  assert.equal(levelOf(undefined), 0)
  assert.equal(levelOf('x'), 0)
})

test('what opens the app instead: an Allow or a question waiting, a plan, a picture or file, a notification with files', () => {
  assert.equal(needsApp({ type: 'vision', kind: 'media' }), true)
  assert.equal(needsApp({ type: 'prompt', alert: true }), true)
  assert.equal(needsApp({ type: 'prompt', alert: false }), false, 'answered already')
  assert.equal(needsApp({ type: 'plan', alert: true }), true)
  assert.equal(needsApp({ type: 'plan', alert: false }), false)
  assert.equal(needsApp({ type: 'memoryPlan', alert: true }), true, 'a memory plan waiting for his OK')
  assert.equal(needsApp({ type: 'memoryPlan', alert: false }), false)
  assert.equal(needsApp({ type: 'jobPlan', alert: true }), true, 'a long job waiting for his yes')
  assert.equal(needsApp({ type: 'notification', data: { fileIds: ['f1'] } }), true)
  assert.equal(needsApp({ type: 'notification', data: { fileIds: [] } }), false)
  assert.equal(needsApp({ type: 'job' }), false, 'a job is the status line')
  assert.equal(needsApp({ type: 'answer' }), true, 'the text Nandi wrote to be read')
  assert.equal(needsApp({ type: 'key' }), true, 'a key: the card has no place for it')
  assert.equal(needsApp({ type: 'prompt', alert: true, quiet: true }), false, 'it only waits here too: nothing opens')
  assert.equal(needsApp(null), false)
})

test('the light by the badge: green awake, red asleep, amber while it connects, none when off', () => {
  const on = { on: true, conn: 'open', listening: true }
  assert.equal(lightOf(null), 'off')
  assert.equal(lightOf({ on: false, conn: 'open', listening: true }), 'off')
  assert.equal(lightOf({ on: true, conn: 'connecting', listening: false }), 'connecting')
  assert.equal(lightOf({ ...on, listening: false }), 'connecting', 'the mic is not open yet')
  assert.equal(lightOf({ ...on, conn: 'closed' }), 'connecting', 'the socket is being reopened')
  assert.equal(lightOf({ ...on, asleep: true }), 'asleep')
  assert.equal(lightOf(on), 'awake')
})

test('the talk key while Live is off: the card is up at once and waits; awake, it is an ordinary card', () => {
  const summon = { type: 'summon', front: false, now: T, starting: true }
  const { p, actions } = run([{ type: 'live', on: true, awake: false, front: false, now: T }, summon])
  assert.deepEqual(actions, [null, 'show'])
  assert.equal(p.startedAt, T)
  assert.equal(popupStep(p, { type: 'tick', now: T + START_LIMIT_MS })[1], null, 'it stays while Live starts')
  const up = run([live(true, { now: T + 4000 }), { type: 'summon', front: false, now: T + 4001 }], p)
  assert.equal(up.actions[0], null, 'up already')
  assert.equal(up.p.startedAt, 0)
  const slept = run([live(false, { now: T + 9000 }), { type: 'tick', now: T + 9000 + CLOSE_DELAY_MS }], up.p)
  assert.deepEqual(slept.actions, [null, 'leave'], 'and goes after a sleep as ever')
  assert.deepEqual(run([{ ...summon, front: true }]).actions, [null], 'the app in front shows it itself')
})

test('Live could not start: the card stays with the reason, then goes; switched off by hand, it goes at once', () => {
  const { p } = run([{ type: 'summon', front: false, now: T, starting: true }])
  const failed = run([{ type: 'live', on: false, awake: false, front: false, now: T + 2000, failed: true }], p)
  assert.deepEqual(failed.actions, [null])
  assert.equal(popupStep(failed.p, { type: 'tick', now: T + 2000 + FAILED_HOLD_MS - 1 })[1], null)
  assert.equal(popupStep(failed.p, { type: 'tick', now: T + 2000 + FAILED_HOLD_MS })[1], 'leave')
  assert.equal(popupStep(failed.p, { type: 'tick', now: T + 2000 + FAILED_HOLD_MS, hovering: true })[1], null, 'he is reading it')
  const again = popupStep(failed.p, { type: 'summon', front: false, now: T + 5000, starting: true })
  assert.deepEqual([again[1], again[0].failedAt, again[0].startedAt], ['show', 0, T + 5000], 'the key again: another try')
  assert.deepEqual(run([{ type: 'live', on: false, awake: false, front: false, now: T + 2000 }], p).actions, ['hide'])
  assert.equal(popupStep(p, { type: 'tick', now: T + START_LIMIT_MS + FAILED_HOLD_MS })[1], 'leave', 'never for ever')
  assert.deepEqual(popupStep(p, { type: 'dismiss' })[1], 'leave')
})

test('what the card says while the key waits for Live', () => {
  const s = { on: true, conn: 'connecting', listening: false }
  assert.equal(startingCard(s, { waited: 1000 }).status, 'Starting…')
  assert.equal(startingCard(s, { waited: SLOW_START_MS }).hint, 'Waiting for the voice server.')
  assert.equal(startingCard({ ...s, conn: 'open' }, { waited: SLOW_START_MS }).hint, 'Waiting for the microphone.')
  assert.equal(startingCard(s, { waited: SLOW_START_MS, online: false }).hint, 'No internet connection.')
  assert.equal(startingCard(s, { waited: START_LIMIT_MS }).status, 'Live did not start')
  const f = startingCard({ on: false, error: 'The microphone is blocked.' }, { waited: 3000, failed: true })
  assert.deepEqual([f.status, f.hint, f.badge], ['Live could not start', 'The microphone is blocked.', 'off'])
})
