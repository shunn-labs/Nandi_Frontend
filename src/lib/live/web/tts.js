// ═══════════════════════════════════════════════════════════
//  tts.js  –  ElevenLabs voice, streamed as raw PCM (the app's ElevenTts)
//
//    v4 / v4 Turbo  → POST /v1/text-to-dialogue/stream        {"inputs":[{text, voice_id}], model_id}
//    Flash / others → POST /v1/text-to-speech/{voice}/stream  {text, model_id}
//    ?output_format=pcm_<voice rate>, header xi-api-key (fetch may send it; only sockets can't)
//
//  If the account refuses v4 Turbo (400 / 403 / 404 / 422), the pack's
//  fallback (Flash v2.5) is used from then on, with a notice. PCM16 needs
//  whole samples, so an odd byte at the end of a network chunk waits for the
//  next one. A stop ends the request at once: the stream's return() aborts
//  the fetch even while a read is waiting (the speaker calls it on stop).
//  A response that sends nothing for 40 s has failed (the app's speech
//  client read timeout).
//
//  warm() (spec L-015, where the build turns it on: the voice server): a tiny request with no key,
//  at most once every WARM_EVERY_S, made just before Nandi is likely to speak (a line goes to the
//  judge, a report is being written), so the voice request finds a connection already open.
//  Measured from the voice server: a fresh connection 294–452 ms to ElevenLabs' first byte, an open
//  one 289–333 ms. Its answer (a 404 without a key) is read and dropped; a failure is ignored.
// ═══════════════════════════════════════════════════════════

import { pcmFromBytes } from '../ears.js'
import { cpLen, cpTake } from '../pyfmt.js'
import { CancelledError, cancelReason, childController, errMessage, monotonicNow } from '../scheduler.js'
import { stripTags } from '../voice.js'

export const ELEVEN_BASE = 'https://api.elevenlabs.io'
/** No bytes for this long: the voice request has failed (Kotlin Http.speech readTimeout). */
export const STALL_S = 40
const FALLBACK_CODES = new Set([400, 403, 404, 422])
/** warm(): at most one warm-up request this often. */
export const WARM_EVERY_S = 3

export function usesDialogue(model) {
  return model.startsWith('eleven_v4') || model === 'eleven_v3_conversational'
}

/** The request for one line: { path, body }. */
export function ttsRequest(model, voiceId, text) {
  if (usesDialogue(model)) {
    return { path: '/v1/text-to-dialogue/stream', body: { inputs: [{ text: cpTake(text, 2000), voice_id: voiceId }], model_id: model } }
  }
  return { path: `/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`, body: { text, model_id: model } }
}

/** An async iterable whose return() aborts its work at once (even during a pending read). */
function abortable(make, parentSignal) {
  const c = childController(parentSignal)
  const inner = make(c.signal)
  const stop = () => {
    if (!c.signal.aborted) c.controller.abort(new CancelledError('stopped'))
    c.dispose()
  }
  return {
    [Symbol.asyncIterator]() { return this },
    async next() {
      try {
        const r = await inner.next()
        if (r.done) stop()
        return r
      } catch (e) {
        stop()
        throw e
      }
    },
    return(value) {
      stop()
      return inner.return(value).catch(() => ({ done: true, value }))
    },
    throw(e) {
      stop()
      return inner.throw(e)
    },
  }
}

export class ElevenTts {
  constructor({ key, voiceId, pack, meter = null, onNotice = () => {}, fetch = globalThis.fetch, now = monotonicNow,
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t), stallS = STALL_S, warm = false }) {
    this.key = key
    this.voiceId = voiceId
    this.pack = pack
    this.meter = meter
    this.onNotice = onNotice
    this.fetch = fetch
    this.now = now
    this.setTimer = setTimer
    this.clearTimer = clearTimer
    this.stallS = stallS
    /** v4 Turbo until the account refuses it; then the fallback. */
    this.model = pack.models.tts
    this.voiceRate = pack.voiceRate
    /** warm() sends its request only where the build asks for it (a browser would log a refused request). */
    this.warms = warm
    this.warmedAt = -1e9
  }

  /** Opens the connection to ElevenLabs ahead of a voice request (see the header); never throws, never waits. */
  warm() {
    if (!this.warms) return
    const now = this.now()
    if (now - this.warmedAt < WARM_EVERY_S) return
    this.warmedAt = now
    try {
      Promise.resolve(this.fetch(`${ELEVEN_BASE}/v1/models`, { method: 'GET' }))
        .then(r => (r && typeof r.arrayBuffer === 'function' ? r.arrayBuffer() : null))    // read it: the connection goes back to the pool
        .catch(() => {})
    } catch { /* a fetch that throws at once: no warm-up, nothing else changes */ }
  }

  /** PCM16 chunks at the pack's voice rate. */
  stream(text, signal) {
    return abortable(sig => this.chunks(text, sig, signal), signal)
  }

  async *chunks(text, signal, outer) {
    const fallback = this.pack.models.ttsFallback
    for (let attempt = 0; attempt <= 1; attempt++) {
      const m = this.model
      // voice tags ([laughs]) only for a model that acts them out (v4 / v3); Flash would read them aloud
      const { path, body } = ttsRequest(m, this.voiceId, usesDialogue(m) ? text : stripTags(text))
      const t0 = this.now()
      // our own controller: the stall watchdog aborts the request; `signal` (a stop) does too
      const c = childController(signal)
      let stalled = false
      let timer = null
      const arm = () => {
        if (timer != null) this.clearTimer(timer)
        timer = this.setTimer(() => {
          stalled = true
          c.controller.abort(new Error('stalled'))
        }, this.stallS * 1000)
      }
      const why = (e) => {
        if (outer && outer.aborted) return cancelReason(outer)
        if (signal.aborted) return cancelReason(signal)
        if (stalled) return new Error(`ElevenLabs voice: no data in ${this.stallS} s`)
        return new Error(`ElevenLabs voice: ${errMessage(e)}`)
      }
      try {
        arm()
        let r
        try {
          r = await this.fetch(`${ELEVEN_BASE}${path}?output_format=pcm_${this.voiceRate}`, {
            method: 'POST',
            headers: { 'xi-api-key': this.key, 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: c.signal,
          })
        } catch (e) {
          throw why(e)
        }
        if (r.status >= 400) {
          let detail = ''
          try {
            detail = (await r.text()).slice(0, 300)
          } catch { /* no body */ }
          if (attempt === 0 && m !== fallback && FALLBACK_CODES.has(r.status)) {
            this.model = fallback
            this.onNotice(`${m} refused (${r.status}); using ${fallback}`)
            continue
          }
          throw new Error(`ElevenLabs voice HTTP ${r.status}: ${detail}`)
        }
        if (this.meter) this.meter.ttsChars(cpLen(text))
        if (!r.body) return
        const reader = r.body.getReader()
        let carry = -1
        let first = true
        try {
          for (;;) {
            arm()
            let part
            try {
              part = await reader.read()
            } catch (e) {
              throw why(e)
            }
            if (part.done) break
            const value = part.value
            if (!value || !value.length) continue
            if (first) {
              first = false
              if (this.meter) this.meter.ttsFirstByte((this.now() - t0) * 1000)
            }
            let bytes = value
            if (carry >= 0) {
              bytes = new Uint8Array(value.length + 1)
              bytes[0] = carry
              bytes.set(value, 1)
            }
            carry = bytes.length % 2 === 1 ? bytes[bytes.length - 1] : -1
            const even = bytes.length - (bytes.length % 2)
            if (even > 0) yield pcmFromBytes(bytes.subarray(0, even))
          }
        } finally {
          try {
            reader.releaseLock()
          } catch { /* a read is still pending: the abort below ends it */ }
        }
        return
      } finally {
        if (timer != null) this.clearTimer(timer)
        if (!c.signal.aborted) c.controller.abort(new CancelledError('done'))
        c.dispose()
      }
    }
  }
}
