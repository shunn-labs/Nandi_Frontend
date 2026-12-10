// ═══════════════════════════════════════════════════════════
//  speaker.js  –  Live's voice out through WebAudio (the app's SpeakerOut)
//
//  play(chunks, signal) plays PCM16 chunks at the voice rate (24 kHz) back to
//  back and resolves true when the last sample has been played, false when
//  stop() cut it off. stop() is instant: every scheduled buffer stops and the
//  chunk stream's return() is called, so a TTS request still downloading is
//  aborted too. A failing stream (the voice request failed) flushes what was
//  scheduled and rejects, so LiveVoice shows "(could not speak: …)".
//
//  Its own AudioContext at the device's rate (WebAudio resamples the 24 kHz
//  buffers). A page may only start sound after a tap (the autoplay rule):
//  ready() resumes the context and fails if it stays suspended.
// ═══════════════════════════════════════════════════════════

/** Seconds of lead before the first buffer, so it is not clipped. */
const LEAD_S = 0.05

function settle() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  const d = {
    promise,
    done: false,
    resolve(v) { if (!d.done) { d.done = true; resolve(v) } },
    reject(e) { if (!d.done) { d.done = true; reject(e) } },
  }
  return d
}

export class WebSpeaker {
  /** AudioContext: the browser's constructor (or a test fake). */
  constructor({ rate, AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext, leadS = LEAD_S,
    setTimer = (fn, ms) => setTimeout(fn, ms) }) {
    this.rate = rate
    this.AudioContext = AudioContext
    this.leadS = leadS
    this.setTimer = setTimer
    this.ctx = null
    this.current = null
  }

  context() {
    if (!this.ctx) this.ctx = new this.AudioContext()
    return this.ctx
  }

  /** Resumes the context; rejects when the page may not play sound yet (no tap). */
  async ready(waitMs = 1500) {
    const ctx = this.context()
    if (ctx.state === 'running') return
    const resumed = Promise.resolve().then(() => ctx.resume()).catch(() => {})
    await Promise.race([resumed, new Promise(r => this.setTimer(r, waitMs))])
    if (ctx.state !== 'running') throw new Error('this page may not play sound yet: tap the page, then press Live again')
  }

  play(chunks, signal) {
    this.stop()
    const ctx = this.context()
    const d = settle()
    const it = chunks[Symbol.asyncIterator]()
    const run = { d, it, sources: new Set(), next: 0, fed: false }
    this.current = run
    if (signal) {
      if (signal.aborted) {
        this.stop()
        return d.promise
      }
      const onAbort = () => { if (this.current === run) this.stop() }
      signal.addEventListener('abort', onAbort, { once: true })
      d.promise.then(() => signal.removeEventListener('abort', onAbort), () => signal.removeEventListener('abort', onAbort))
    }
    const feed = async () => {
      try {
        for (;;) {
          const r = await it.next()
          if (r.done || d.done) break
          const pcm = r.value
          if (!pcm || !pcm.length) continue
          const buf = ctx.createBuffer(1, pcm.length, this.rate)
          const ch = buf.getChannelData(0)
          for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768
          const src = ctx.createBufferSource()
          src.buffer = buf
          src.connect(ctx.destination)
          const at = Math.max(run.next, ctx.currentTime + this.leadS)
          run.next = at + pcm.length / this.rate
          run.sources.add(src)
          src.onended = () => {
            run.sources.delete(src)
            if (run.fed && run.sources.size === 0) this.finish(run, true)
          }
          src.start(at)
        }
        run.fed = true
        if (run.sources.size === 0) this.finish(run, true)    // nothing to play, or all of it already played
      } catch (e) {
        if (d.done) return                                     // stopped: the stream's abort is expected
        this.flush(run)
        if (this.current === run) this.current = null
        d.reject(e)
      }
    }
    feed()
    return d.promise
  }

  finish(run, value) {
    if (this.current === run) this.current = null
    run.d.resolve(value)
  }

  flush(run) {
    for (const src of run.sources) {
      src.onended = null
      try {
        src.stop()
      } catch { /* not started or already stopped */ }
      try {
        src.disconnect()
      } catch { /* already disconnected */ }
    }
    run.sources.clear()
  }

  /** Stops at once: play() resolves false. */
  stop() {
    const run = this.current
    if (!run) return
    this.current = null
    this.flush(run)
    run.d.resolve(false)
    try {
      const r = run.it.return && run.it.return()
      if (r && typeof r.catch === 'function') r.catch(() => {})
    } catch { /* the stream is already over */ }
  }

  close() {
    this.stop()
    const ctx = this.ctx
    this.ctx = null
    if (ctx) {
      try {
        const p = ctx.close()
        if (p && typeof p.catch === 'function') p.catch(() => {})
      } catch { /* already closed */ }
    }
  }
}

/** Live without sound (the lab's pipeline mode): every line "plays" at once and ends. */
export class SilentSpeaker {
  async ready() {}
  async play(chunks) {
    for await (const _ of chunks) { /* drain */ }
    return true
  }
  stop() {}
  close() {}
}
