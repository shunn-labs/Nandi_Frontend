// Tests for presence.js's `asks`: may the brain ask about a card aloud on this page (Brain: manager/munshi)?
// The page around it is a stand-in. Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'

const page = { hidden: false, used: true }
const listeners = {}
globalThis.document = {
  get hidden() { return page.hidden }, hasFocus: () => true, querySelector: () => null, addEventListener() {},
}
globalThis.window = { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn) } }
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', maxTouchPoints: 0,
  get userActivation() { return { hasBeenActive: page.used } },
  mediaDevices: { next: null, async getUserMedia() { const t = this.next; return { getAudioTracks: () => [t] } } },
} })
const { registerFields, refreshPresence, sendPresence, setPresence, setPresenceSender, speechBlocked } = await import('./presence.js')

const sent = []
setPresenceSender((frame) => { sent.push(frame); return true })
const last = () => sent[sent.length - 1]
const now = () => { sendPresence(); return last().asks }

test('the page says it knows Munshi when it registers', () => {
  assert.ok(registerFields().features.includes('munshi'))
})

test('nothing said yet: not here', () => {
  assert.equal(now(), false)
})

test('his setting and the microphone allow it: here', () => {
  setPresence({ asks: true })
  assert.equal(now(), true)
})

test('a page nobody has touched may not play sound: not here', () => {
  page.used = false
  assert.equal(now(), false)
  page.used = true
  assert.equal(now(), true)
})

test('Live running here can always ask, whatever the page itself may do', () => {
  setPresence({ asks: false, live_asks: true })
  assert.equal(now(), true)
  page.used = false
  assert.equal(now(), true)
  page.used = true
  setPresence({ live_asks: false, asks: true })
})

test('it can no longer ask: the brain hears it at once, not after the usual two seconds', () => {
  assert.equal(now(), true)
  const before = sent.length
  setPresence({ asks: false })
  assert.equal(sent.length, before + 1)
  assert.equal(last().asks, false)
})

test('Do Not Disturb, or sound the browser refused: not here', () => {
  setPresence({ asks: true, dnd: true })
  assert.equal(now(), false)
  setPresence({ dnd: false })
  assert.equal(now(), true)
  speechBlocked()
  assert.equal(last().asks, false)
  for (const fn of listeners.keydown) fn({ type: 'keydown', isTrusted: true })      // his next key unlocks sound
  refreshPresence()
  assert.equal(now(), true)
})

test('a call on this PC: no card is asked here, also with Live on; the brain hears it at once', () => {
  page.hidden = false
  setPresence({ asks: true, live_asks: true, dnd: false })
  assert.equal(now(), true)
  assert.equal(last().in_call, false)
  const before = sent.length
  setPresence({ in_call: true })
  assert.equal(sent.length, before + 1)
  assert.deepEqual([last().asks, last().in_call], [false, true])
  setPresence({ in_call: false })
  assert.equal(now(), true)
  assert.ok(registerFields().features.includes('call'))
})

test("this page's own microphone is said at once, and that it is over", async () => {
  assert.equal(now() && last().mic, false)
  const track = { stop() {}, addEventListener() {} }
  navigator.mediaDevices.next = track
  const before = sent.length
  await navigator.mediaDevices.getUserMedia({ audio: true })
  assert.equal(sent.length, before + 1)
  assert.equal(last().mic, true)
  track.stop()
  sendPresence()
  assert.equal(last().mic, false)
})
