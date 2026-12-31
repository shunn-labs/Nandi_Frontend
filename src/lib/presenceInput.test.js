// "Which device did he touch last?" (spec L-040): a real input tells the brain at once, then at most every 5 s while he
// uses the page. The page must be there before the module loads, so this has a file of its own.
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'

mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
const on = {}
globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener: (type, fn) => { on[type] = fn }, removeEventListener: () => {} }
globalThis.document = { hidden: false, hasFocus: () => true, addEventListener: () => {}, querySelector: () => null }

const { setPresenceSender, sendPresence } = await import('./presence.js')

const frames = []
const key = (after = 0, trusted = true) => { mock.timers.tick(after); on.keydown({ type: 'keydown', isTrusted: trusted }) }

test('his first key is said at once; while he types, one frame in 5 s; a scripted event is not he', () => {
  setPresenceSender((f) => { frames.push(f); return true })
  sendPresence()
  assert.equal('last_input_s' in frames[0], false, 'nothing touched since the page loaded')
  key(1000, false)
  assert.equal(frames.length, 1)
  key()
  assert.deepEqual([frames.length, frames[1].last_input_s], [2, 0])
  for (let i = 0; i < 40; i++) key(200)                            // 8 s of typing
  assert.equal(frames.length, 3)
  mock.timers.tick(30_000)
  assert.equal(frames.length, 3, 'he stopped: nothing is sent for that')
  sendPresence()
  assert.equal(frames[3].last_input_s, 30, 'the ping carries it')
  key()
  assert.deepEqual([frames.length, frames[4].last_input_s], [5, 0], 'back: at once')
})

test('no socket: nothing is thrown, and the next chance is 5 s later', () => {
  frames.length = 0
  setPresenceSender(() => false)
  key(10_000)
  setPresenceSender((f) => { frames.push(f); return true })
  key(1000)
  assert.equal(frames.length, 0)
  key(5000)
  assert.equal(frames.length, 1)
})
