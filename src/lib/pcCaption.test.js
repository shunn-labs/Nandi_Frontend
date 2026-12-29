// The PC agent's one line beside the small globe (lib/pcCaption.js, spec L-027): what it says, and for how long.
import test from 'node:test'
import assert from 'node:assert/strict'
import { initialLive, liveReduce } from './live.js'
import {
  DOING_LIMIT_MS, END_HOLD_MS, FAILED, HANDED, HEARD_HOLD_MS, NOT_DONE, WAITING, captionStep, captionView, firstWords,
  globeState, initialCaption, lastWords,
} from './pcCaption.js'

/** Live awake in the mode, driven by its messages; look() → what the window shows. */
function rig({ pcMode = true } = {}) {
  const r = { now: 1_000_000, c: initialCaption(), s: { ...initialLive(), on: true, conn: 'open', listening: true, pcMode } }
  r.step = () => { r.c = captionStep(r.c, r.s, r.now); const v = captionView(r.c, r.s); return [v.kind, v.text] }
  r.look = (ms = 0) => { r.now += ms; return r.step() }
  r.msg = (m) => { r.s = liveReduce(r.s, m); return r.step() }
  r.hear = text => r.msg({ kind: 'partial', text })
  r.pc = (id, state, line = '') => r.msg({ kind: 'pc_line', id, state, line })
  r.line = (id, to) => r.msg({ kind: 'line', id, text: 'x', to, what: '' })
  r.step()
  return r
}

test('a sentence from his first word to done: his words, the short line, green, then only the globe', () => {
  const r = rig()
  assert.equal(r.c.on, true)
  assert.deepEqual(r.look(), ['idle', ''])
  assert.deepEqual(r.hear('can you'), ['hearing', 'can you'])
  assert.deepEqual(r.hear('can you please open the YouTube website for me in the Brave browser'),
    ['hearing', '… YouTube website for me in the Brave browser'], 'the last 8 words')
  assert.deepEqual(r.look(30000)[0], 'hearing', 'as long as he speaks')
  assert.equal(r.hear('')[0], 'hearing', 'his words stay while the brain thinks')
  assert.equal(r.look(HEARD_HOLD_MS - 1)[0], 'hearing')
  assert.deepEqual(r.pc('t1', 'doing', 'Open YouTube in Brave'), ['doing', 'Open YouTube in Brave'])
  assert.equal(r.look(8000)[0], 'doing')
  assert.deepEqual(r.pc('t1', 'doing', 'Switch to the YouTube tab'), ['doing', 'Switch to the YouTube tab'], 'a second look changed it')
  assert.deepEqual(r.pc('t1', 'done'), ['done', 'Switch to the YouTube tab'])
  assert.equal(r.look(END_HOLD_MS - 1)[0], 'done')
  assert.deepEqual(r.look(1), ['idle', ''])
  assert.deepEqual(r.c.lines, {}, 'nothing is kept')
})

test('Hindi shows in English letters, and a line is never longer than 8 words', () => {
  assert.equal(/[\u0900-\u097F]/.test(lastWords('अगला टैब खोलो')), false)
  assert.equal(firstWords('one two three four five six seven eight nine ten'), 'one two three four five six seven eight')
  assert.equal(lastWords('one two'), 'one two')
  assert.equal(lastWords(undefined), '')
})

test('how it can end: refused, failed, answered, taken over by Nandi, not for the PC', () => {
  const r = rig()
  const say = (id) => { r.hear('press send'); r.hear(''); r.pc(id, 'doing', 'Press Send') }
  say('a')
  assert.deepEqual(r.pc('a', 'no'), ['no', NOT_DONE])
  say('b')
  assert.deepEqual(r.pc('b', 'failed'), ['no', FAILED])
  say('c')
  assert.deepEqual(r.pc('c', 'answer'), ['done', 'Press Send'])
  r.look(END_HOLD_MS)
  r.hear('mummy is coming')
  r.hear('')
  assert.deepEqual(r.pc('d', 'ignored'), ['idle', ''], 'at once')
  r.hear('send it to Rahul')
  r.hear('')
  assert.deepEqual(r.pc('e', 'handed'), ['handed', HANDED])
  assert.equal(r.look(90000)[0], 'handed', 'as long as Nandi works')
  assert.deepEqual(r.pc('e', 'nandi'), ['idle', ''], 'then her own report says it')
})

test('an older brain sends no line: his own words turn green', () => {
  const r = rig()
  r.hear('next tab')
  r.hear('')
  assert.deepEqual(r.pc('t', 'done'), ['done', 'next tab'])
})

test('one command after another: the newest shows, the end of an older one disturbs nothing', () => {
  const r = rig()
  r.hear('open files')
  r.hear('')
  r.pc('1', 'doing', 'Open Files')
  r.hear('next tab')
  assert.deepEqual(r.pc('1', 'done'), ['hearing', 'next tab'])
  r.hear('')
  assert.deepEqual(r.look(1000), ['hearing', 'next tab'], 'its turn comes')
  assert.deepEqual(r.pc('2', 'doing', 'Next tab'), ['doing', 'Next tab'])
  // two at once: the older one ends while the newer one's line shows, or while his words wait
  r.pc('3', 'doing', 'Volume up')
  assert.deepEqual(r.pc('2', 'done'), ['doing', 'Volume up'])
  r.hear('mute it')
  r.hear('')
  r.look(HEARD_HOLD_MS - 10)
  assert.deepEqual(r.pc('3', 'done'), ['hearing', 'mute it'])
  assert.equal(r.look(HEARD_HOLD_MS - 10)[0], 'hearing', 'the brain starts on it only now')
})

test('while Nandi works on one, the next command shows, then "working" again', () => {
  const r = rig()
  r.hear('write to Rahul')
  r.hear('')
  r.pc('1', 'handed')
  r.hear('next tab')
  r.hear('')
  assert.equal(r.pc('2', 'doing', 'Next tab')[0], 'doing')
  assert.equal(r.pc('2', 'done')[0], 'done')
  assert.deepEqual(r.look(END_HOLD_MS), ['handed', HANDED])
  assert.deepEqual(r.pc('1', 'nandi'), ['idle', ''])
})

test('words that go nowhere leave at once, or after a while', () => {
  const r = rig()
  r.hear('someone else talks')
  assert.deepEqual(r.line('1', 'skip'), ['idle', ''], 'not his voice')
  r.hear('Nandi’s own voice')
  assert.deepEqual(r.line('2', 'echo'), ['idle', ''])
  r.hear('hello')
  r.hear('')
  assert.deepEqual(r.look(HEARD_HOLD_MS), ['idle', ''], 'no answer came')
  r.pc('t', 'doing', 'Open Files')
  assert.deepEqual(r.look(DOING_LIMIT_MS), ['idle', ''], 'the brain is gone')
})

test('a card waits for his OK: the line says so; his answer and the end still show', () => {
  const r = rig()
  r.pc('t', 'doing', 'Press Send')
  const task = status => r.msg({ kind: 'task', id: 't', text: 'press send', status })
  assert.deepEqual(task('needs_you'), ['waiting', WAITING])
  assert.deepEqual(r.hear('yes'), ['hearing', 'yes'])
  assert.deepEqual(r.line('9', 'nandi'), ['hearing', 'yes'])
  task('done')
  assert.deepEqual(r.pc('t', 'done'), ['hearing', 'yes'], 'his own word stays')
  assert.deepEqual(r.look(HEARD_HOLD_MS), ['idle', ''])
})

test('only in the mode, and only while Live is awake; an old sentence does not come back', () => {
  const r = rig({ pcMode: false })
  assert.equal(r.c.on, false)
  const off = r.c
  r.hear('Nandi, what time is it')
  assert.equal(r.c, off, 'outside the mode nothing happens')
  r.msg({ kind: 'pc_mode', on: true })
  assert.equal(r.c.on, true)
  r.pc('t', 'doing', 'Open Files')
  r.msg({ kind: 'sleep', asleep: true })
  assert.equal(r.c.on, false)
  r.msg({ kind: 'sleep', asleep: false })
  assert.deepEqual(r.look(), ['idle', ''])
  r.msg({ kind: 'pc_mode', on: false })
  assert.equal(r.c.on, false)
  assert.equal(r.s.pcLine, null)
})

test('nothing changed: the same object, so nothing is drawn again', () => {
  const r = rig()
  r.pc('t', 'doing', 'Open Files')
  const c = r.c
  r.look(100)
  assert.equal(r.c, c)
})

test('the globe: busy while it works, amber for a card, moving with Nandi’s voice', () => {
  assert.equal(globeState('idle'), 'idle')
  assert.equal(globeState('hearing'), 'idle')
  assert.equal(globeState('doing'), 'thinking')
  assert.equal(globeState('handed'), 'thinking')
  assert.equal(globeState('waiting', true), 'needs')
  assert.equal(globeState('done', true), 'speaking')
})
