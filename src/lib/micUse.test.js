// Tests for micUse.js: does this page use the microphone right now? Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { micInUse, onMicUse, watchMic } from './micUse.js'

function track() {
  const on = {}
  return { stopped: 0, stop() { this.stopped++ }, addEventListener(type, fn) { on[type] = fn }, end() { on.ended?.() } }
}
const media = () => ({
  asked: [], deny: null, next: [],
  async getUserMedia(c) {
    this.asked.push(c)
    if (this.deny) throw this.deny
    const t = this.next.shift() ?? []
    return { getAudioTracks: () => t }
  },
})

test('from the first sound track given out until the last one is stopped or ends; told once each way', async () => {
  const md = media()
  watchMic(md)
  watchMic(md)                                                  // a second time changes nothing
  const seen = []
  const off = onMicUse(() => seen.push(micInUse()))
  const [a, b] = [track(), track()]
  md.next = [[a], [b], []]
  const c = { audio: true }
  const s = await md.getUserMedia(c)
  assert.deepEqual([md.asked, s.getAudioTracks(), micInUse()], [[c], [a], true])
  await md.getUserMedia({ audio: { echoCancellation: true } })
  await md.getUserMedia({ video: true })                        // a camera without sound
  assert.deepEqual(seen, [true])
  a.stop()
  a.stop()
  assert.deepEqual([a.stopped, micInUse()], [2, true])
  b.end()                                                       // unplugged
  assert.deepEqual([seen, micInUse()], [[true, false], false])
  off()
  md.next = [[track()]]
  const t = (await md.getUserMedia(c)).getAudioTracks()[0]
  t.stop()
  assert.deepEqual(seen, [true, false])
})

test('a refusal goes through unchanged; a browser without microphones is fine', async () => {
  const md = media()
  watchMic(md)
  md.deny = Object.assign(new Error('no'), { name: 'NotAllowedError' })
  await assert.rejects(md.getUserMedia({ audio: true }), { name: 'NotAllowedError' })
  assert.equal(micInUse(), false)
  watchMic(undefined)
  watchMic({})
})
