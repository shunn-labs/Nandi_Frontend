// ═══════════════════════════════════════════════════════════
//  wavSource.js  –  recordings instead of the mic (dev only: the lab page)
//
//  Same shape as mic.js: frames go to onFrames in 100 ms batches of fresh
//  10 ms Int16Array frames, in real time. While no recording plays it sends
//  silence, like a quiet room, so the gate and Live's clock keep running.
//  play(pcm) queues one recording plus a second of silence (so its stretch
//  of speech ends, as the app's injectWav does) and resolves once it has all
//  been sent. Paced by the clock, so a late timer catches up instead of
//  drifting.
// ═══════════════════════════════════════════════════════════

import { FRAME } from './pcm.js'

const BATCH_MS = 100

export function openWavSource({ onFrames, rate = 16000, now = () => performance.now(),
  setRepeat = (fn, ms) => setInterval(fn, ms), clearRepeat = (t) => clearInterval(t) }) {
  const queue = []                 // { pcm, at, done }
  const t0 = now()
  let sent = 0
  let stopped = false

  function nextFrame() {
    const f = new Int16Array(FRAME)
    while (queue.length) {
      const q = queue[0]
      if (q.at >= q.pcm.length) {
        queue.shift()
        q.done()
        continue
      }
      f.set(q.pcm.subarray(q.at, Math.min(q.pcm.length, q.at + FRAME)))
      q.at += FRAME
      break
    }
    return f
  }

  function tick() {
    if (stopped) return
    const due = Math.floor((now() - t0) / 10)
    const frames = []
    while (sent < due) {
      frames.push(nextFrame())
      sent++
    }
    if (frames.length) onFrames(frames)
    // a recording that has just run out is done now, not at the next frame
    while (queue.length && queue[0].at >= queue[0].pcm.length) queue.shift().done()
  }

  const timer = setRepeat(tick, BATCH_MS)

  return {
    sampleRate: rate,
    /** Plays one recording (16 kHz PCM16) followed by a second of silence. */
    play(pcm) {
      const all = new Int16Array(pcm.length + rate)
      all.set(pcm, 0)
      return new Promise((resolve) => {
        if (stopped) {
          resolve()
          return
        }
        queue.push({ pcm: all, at: 0, done: resolve })
      })
    },
    stop() {
      if (stopped) return
      stopped = true
      clearRepeat(timer)
      while (queue.length) queue.shift().done()
    },
  }
}
