// Live's lines kept for the console's Transcript (lib/liveLog.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { HUSH_MS, KEEP, initialLiveLog, liveLogStep, mergeTranscript, noticeToShow } from './liveLog.js'

const T = 1_700_000_000_000

test('each heard line once, with how Live took it; each new thing Nandi said once', () => {
  let log = initialLiveLog()
  log = liveLogStep(log, { lines: [{ id: 'l1', text: 'turn off the lights', to: 'nandi' }], said: '' }, T)
  log = liveLogStep(log, { lines: [{ id: 'l1', text: 'turn off the lights', to: 'nandi' }, { id: 'l2', text: 'chai banao', to: 'ignored' }],
    said: 'Done, the lights are off.' }, T + 1000)
  const same = liveLogStep(log, { lines: [{ id: 'l2', text: 'chai banao', to: 'ignored' }], said: 'Done, the lights are off.' }, T + 2000)
  assert.equal(same, log, 'nothing new: the same log')
  assert.deepEqual(log.entries.map(e => [e.who, e.text, e.to, e.ts]), [
    ['you', 'turn off the lights', 'nandi', T],
    ['you', 'chai banao', 'ignored', T + 1000],
    ['nandi', 'Done, the lights are off.', '', T + 1000],
  ])
})

test('empty lines and lines without an id are left out; a null state changes nothing', () => {
  const log = initialLiveLog()
  assert.equal(liveLogStep(log, null), log)
  const next = liveLogStep(log, { lines: [{ id: '', text: 'x' }, { id: 'a', text: '  ' }, null], said: '   ' }, T)
  assert.deepEqual(next.entries, [])
})

test(`at most ${KEEP} lines are kept`, () => {
  let log = initialLiveLog()
  for (let i = 0; i < KEEP + 20; i++) log = liveLogStep(log, { lines: [{ id: `l${i}`, text: `line ${i}`, to: 'nandi' }] }, T + i)
  assert.equal(log.entries.length, KEEP)
  assert.equal(log.entries[0].text, 'line 20')
})

test('the Transcript: chat and Live lines in time order', () => {
  const messages = [{ id: 'm1', role: 'user', text: 'hi', ts: T }, { id: 'm2', role: 'ai', text: 'hello', ts: T + 3000 }]
  const entries = [{ id: 'live-heard-1', role: 'live', who: 'you', text: 'lights off', ts: T + 1000 }]
  assert.deepEqual(mergeTranscript(messages, entries).map(m => m.id), ['m1', 'live-heard-1', 'm2'])
  assert.equal(mergeTranscript(messages, []), messages)
})

test("Live's notices: a problem pops up, its routine status lines do not", () => {
  assert.equal(noticeToShow("The wake word model couldn't load (HTTP 404): tap the globe to wake Nandi."), true)
  assert.equal(noticeToShow('Speech detector problem: no audio'), true)
  assert.equal(noticeToShow('The brain refused the sign-in: sign in again. Commands wait until then.'), true)
  assert.equal(noticeToShow('Dropped 2 commands not sent yet'), true)
  assert.equal(noticeToShow('Live is on, asleep: say “hey Nandi”; nothing is sent until then.'), false)
  assert.equal(noticeToShow('Live is off'), false)
  assert.equal(noticeToShow('Echo check: Nandi says 3 of its saved lines and listens to its own voice…'), false)
  assert.equal(noticeToShow('Made 12 of 12 saved quick lines with the voice (one-time cost)'), false)
  assert.equal(noticeToShow(''), false)
  assert.equal(noticeToShow(undefined), false)
})

test('a command about the cards is marked, and so is what Nandi says about it, until his next line to her', () => {
  const said = (log, text, now) => liveLogStep(log, { said: text }, now)
  const heard = (log, id, text, to, now, what) => liveLogStep(log, { lines: [{ id, text, to, ...(what ? { what } : {}) }] }, now)
  let log = heard(initialLiveLog(), 'a', 'close card 5', 'nandi', T, 'screen')
  log = said(log, 'There is no card 5.', T + 500)
  log = heard(log, 'b', 'chai banao', 'ignored', T + 900)                  // room talk is not his next line to her
  log = said(log, 'Cards 1 and 2 are open.', T + 1500)
  log = heard(log, 'c', 'what time is it', 'nandi', T + 3000)
  log = said(log, 'It is five.', T + 3500)
  assert.deepEqual(log.entries.map(e => e.what || ''), ['screen', 'screen', '', 'screen', '', ''])
  let late = heard(initialLiveLog(), 'a', 'lock it', 'nandi', T, 'screen')
  late = said(late, 'Your timer is done.', T + HUSH_MS)
  assert.equal(late.entries[1].what, undefined, 'much later it is about something else')
})

test('the pieces of something long are marked: the Transcript has them, the Nandi box does not (spec L-038)', () => {
  let log = initialLiveLog()
  const line = (id, text, what) => ({ id, text, to: 'nandi', what })
  const lines = [line('1', 'long listening on', 'long listening on'), line('2', 'Open the sheet.', 'long listening'), line('3', "That's it.", 'long listening')]
  log = liveLogStep(log, { on: true, listening: true, mode: 'dictation', lines, said: 'Shall I start?' }, T)
  log = liveLogStep(log, { on: true, listening: true, mode: 'talking', lines: [...lines, line('4', 'yes', 'long listening: started')], said: 'Okay.' }, T + 5000)
  log = liveLogStep(log, { on: true, listening: true, mode: 'talking', lines: [line('5', 'what is the time', 'question')], said: 'The sheet is open.' }, T + 9000)
  assert.deepEqual(log.entries.map(e => [e.text, e.what ?? '']), [['long listening on', 'long'], ['Open the sheet.', 'long'], ["That's it.", 'long'],
    ['Shall I start?', 'long'], ['yes', 'long'], ['Okay.', ''], ['what is the time', ''], ['The sheet is open.', '']])
})
