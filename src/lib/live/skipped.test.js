// skipped.js — the lines she left out, for half an hour (spec L-037).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEEP_S, MAX, SkippedLines, otherVoice, wasSkipped } from './skipped.js'
import { LiveStore } from './store.js'
import { MemoryStorage } from './test/testRig.js'

const line = (text, to = 'person', what = 'none', source = 'judge') => ({ id: `x-${text}`, text, to, what, source })

test('what counts as left out', () => {
  const T = 'turn on the lamp'
  for (const [rec, want] of [
    [line(T), true], [line(T, 'unclear'), true], [line(T, 'media'), true], [line(T, 'error', '502', 'judge'), true],
    [line(T, 'person', 'not for Nandi: he said so before', 'learned'), true], [line(T, 'person', 'not for the PC', 'pc agent'), true],
    [line(T, 'skip', 'too short to know the voice', 'voice id'), true], [line('yes okay', 'skip', 'too short to know the voice', 'voice id'), false],
    [line(T, 'skip', 'busy: name needed', 'rule'), true], [line(T, 'skip', 'asleep before the answer came', 'rule'), true],
    [line(T, 'nandi', 'not sure enough to act: asked to say it again', 'voice id'), true], [line(T, 'nandi', 'nothing done'), true],
    [line(T, 'nandi', 'quick_command'), false], [line(T, 'echo', "Nandi's own voice", 'rule'), false], [line(T, 'merged', 'joined', 'merge'), false],
    [line(T, 'skip', 'filler / one word', 'rule'), false], [line(T, 'skip', 'he gave it up half way', 'rule'), false], [line('lamp'), false],
  ]) assert.equal(wasSkipped(rec), want, JSON.stringify(rec))
  assert.equal(otherVoice(line(T, 'skip', "not the owner's voice", 'voice id')), true)
  assert.equal(otherVoice(line(T, 'skip', 'too short to know the voice', 'voice id')), false)
})

test('the newest forty of the last half hour; the last one is not somebody else\'s', () => {
  const clock = { t: 100 }
  const s = new SkippedLines({ clock: () => clock.t })
  assert.equal(s.last(60), null)
  for (let i = 0; i < MAX + 5; i++) { s.add(line(`line number ${i}`)); clock.t += 1 }
  assert.deepEqual([s.list().length, s.list()[0].rec.text], [MAX, 'line number 5'])
  s.add(line('news from the television', 'skip', "not the owner's voice", 'voice id'))
  assert.equal(s.last(60).rec.text, `line number ${MAX + 4}`)
  clock.t += 61
  assert.equal(s.last(60), null)
  assert.equal(s.list().length, MAX)
  clock.t += KEEP_S
  assert.equal(s.list().length, 0)
})

test('taken out when done; the same words done another way settle it too', () => {
  const s = new SkippedLines({ clock: () => 100 })
  for (const t of ['turn on the lamp', 'open the front camera', 'call the electrician']) s.add(line(t))
  s.take([s.list()[1]])
  s.settled('Turn on the lamp.')
  assert.deepEqual(s.list().map(x => x.rec.text), ['call the electrician'])
})

test('a new session reads them back from the day log, but not what he has marked since', () => {
  const wall = Date.UTC(2026, 11, 31, 12, 0, 0)
  const storage = new MemoryStorage()
  const old = new LiveStore({ storage, now: () => new Date(wall) })
  const at = minutes => `${wall - minutes * 60000}-1`
  old.log({ ...line('much too old a line'), id: at(40) })
  old.log({ ...line('turn on the lamp'), id: at(20) })
  old.log({ ...line('this one was done later'), id: at(10) })
  old.log({ ...line('open the door please', 'nandi', 'quick_command'), id: at(5) })
  old.label(at(10), 'nandi', 'voice')
  const store = new LiveStore({ storage, now: () => new Date(wall) })
  const s = new SkippedLines({ clock: () => 50 })
  s.restore(store.linesSince(wall - KEEP_S * 1000), wall)
  assert.deepEqual(s.list().map(x => [x.rec.text, x.at]), [['turn on the lamp', 50 - 20 * 60]])
})
