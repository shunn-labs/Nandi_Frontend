// ═══════════════════════════════════════════════════════════
//  scribe.js  –  ElevenLabs Scribe realtime from the page
//
//  The app's ScribeSession (LiveNet.kt) for a browser. The protocol and the
//  one-session-per-stretch logic are the core's (ears.js: ScribeProtocol,
//  LiveEars); this is only the socket.
//
//  A page's WebSocket cannot send the xi-api-key header, so every session
//  carries a single-use token in its URL instead (ElevenLabs' API reference:
//  auth is the xi-api-key header or a `token` query parameter):
//
//    POST https://api.elevenlabs.io/v1/single-use-token/realtime_scribe
//         xi-api-key: <key>                      → {"token": "…"}
//    wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=…&…&token=<token>
//
//  A token works for one connection and expires after 15 minutes. The core
//  opens a fresh session for each stretch of speech, so TokenPool keeps one
//  minted spare ready (no wait when you start talking), refills it right after
//  each use and throws away a spare older than 10 minutes.
//
//  NOT VERIFIED against the live service: no key was used to build this.
//  Settings › Live conversation › Test keys runs exactly this path.
// ═══════════════════════════════════════════════════════════

import { ScribeProtocol } from '../ears.js'
import { cancelReason, errMessage, guard, isCancel, monotonicNow } from '../scheduler.js'
import { jsonObj } from '../types.js'

export const TOKEN_URL = 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe'
/** A spare older than this is thrown away (a token expires after 15 minutes). */
export const TOKEN_MAX_AGE_S = 600
/** Kotlin: withTimeout(6000) around the handshake. */
export const OPEN_TIMEOUT_S = 6

/** The session's address: the core's URL plus the single-use token. */
export function scribeUrl(baseUrl, token) {
  return `${baseUrl}&token=${encodeURIComponent(token)}`
}

/**
 * Why a token request failed. A 400 is spelled out in words: LiveEars reads "400" in an open
 * error as "the multilingual flag was refused" and would wrongly switch that off.
 */
function tokenWhy(status, detail) {
  if (status === 400) return 'transcriber token: the request was refused (bad request)'
  if (status === 401) return 'transcriber token: the ElevenLabs key was refused (HTTP 401)'
  return `transcriber token: HTTP ${status}${detail ? ` ${detail}` : ''}`
}

/** Mints one single-use Scribe token with the key. */
export async function fetchToken(key, { fetch = globalThis.fetch, signal } = {}) {
  let r
  try {
    r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'xi-api-key': key }, signal })
  } catch (e) {
    if (signal && signal.aborted) throw cancelReason(signal)
    throw new Error(`transcriber token: ${errMessage(e)}`)
  }
  if (!r.ok) {
    let detail = ''
    try {
      detail = (await r.text()).slice(0, 200)
    } catch { /* no body */ }
    throw new Error(tokenWhy(r.status, detail))
  }
  let body = null
  try {
    body = await r.json()
  } catch { /* not JSON */ }
  const token = body && typeof body.token === 'string' ? body.token : ''
  if (!token) throw new Error('transcriber token: no token in the answer')
  return token
}

/**
 * One fresh token per session: take() gives the spare when it is young enough (waiting for it if
 * it is still being minted), else mints one; either way a new spare is minted right after.
 * mint(signal) → Promise<token>.
 */
export class TokenPool {
  constructor({ mint, now = monotonicNow, maxAgeS = TOKEN_MAX_AGE_S, keepSpare = true }) {
    this.mint = mint
    this.now = now
    this.maxAgeS = maxAgeS
    this.keepSpare = keepSpare
    this.spare = null              // { at, promise }
    this.closed = false
  }

  /** Mints a spare now (if there is none). */
  refill() {
    if (this.closed || !this.keepSpare || this.spare) return
    const at = this.now()
    const promise = Promise.resolve().then(() => this.mint())
    promise.catch(() => {})        // a failed spare is noticed by the take() that wants it
    this.spare = { at, promise }
  }

  /** Mints the first spare and waits for it: Live checks the key and the network before it says it is on. */
  async prime(signal) {
    this.refill()
    if (!this.spare) return
    const s = this.spare
    try {
      await guard(s.promise, signal)
    } catch (e) {
      if (this.spare === s && !isCancel(e)) this.spare = null
      throw e
    }
  }

  /** A token for one session. */
  async take(signal) {
    if (this.closed) throw new Error('transcriber tokens: Live is off')
    const s = this.spare
    this.spare = null                                    // single use: nobody else gets this one
    if (s) {
      let token = null
      try {
        token = await guard(s.promise, signal)
      } catch (e) {
        if (isCancel(e)) {
          if (!this.spare && !this.closed) this.spare = s   // not used: keep it
          throw e
        }
        token = null                                     // the spare failed: mint a fresh one
      }
      if (token != null && this.now() - s.at <= this.maxAgeS) {
        this.refill()
        return token
      }
    }
    const token = await guard(this.mint(signal), signal)
    this.refill()
    return token
  }

  close() {
    this.closed = true
    this.spare = null
  }
}

const OPEN = 1

/**
 * One Scribe connection (the core's SttSession). onMessage gets every JSON object the server sends.
 * WebSocket is the browser's (or a test fake); timers are setTimeout / clearTimeout.
 */
export class ScribeSession {
  constructor({ url, tokens, onMessage, micRate = 16000, before = '', WebSocket = globalThis.WebSocket,
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t), now = monotonicNow,
    openTimeoutS = OPEN_TIMEOUT_S }) {
    this.url = url
    this.tokens = tokens
    this.onMessage = onMessage
    this.micRate = micRate
    /** What was said before (spec L-031): goes with the first message, then ''. */
    this.before = before
    this.WebSocket = WebSocket
    this.setTimer = setTimer
    this.clearTimer = clearTimer
    this.now = now
    this.openTimeoutS = openTimeoutS
    this.ws = null
    this.isClosed = false
    /** From open() to the socket being open, token wait included (ms). */
    this.connectMs = 0
    this.closing = false
  }

  async open(signal) {
    const t0 = this.now()
    const token = await this.tokens.take(signal)
    if (this.closing) throw new Error('transcriber connection: closed while connecting')
    await new Promise((resolve, reject) => {
      let done = false
      let timer = null
      let ws
      const finish = (err) => {
        if (done) return
        done = true
        if (timer != null) this.clearTimer(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
        if (err) {
          this.isClosed = true
          try {
            if (ws) ws.close()
          } catch { /* already closed */ }
          reject(err)
        } else {
          resolve()
        }
      }
      const onAbort = () => finish(cancelReason(signal))
      if (signal) {
        if (signal.aborted) {
          finish(cancelReason(signal))
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        ws = new this.WebSocket(scribeUrl(this.url, token))
      } catch (e) {
        finish(new Error(`transcriber connection: ${errMessage(e)}`))
        return
      }
      this.ws = ws
      timer = this.setTimer(() => finish(new Error(`transcriber connection: no answer in ${this.openTimeoutS} s`)),
        this.openTimeoutS * 1000)
      ws.onopen = () => finish(null)
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return
        const o = jsonObj(ev.data)
        if (o) this.onMessage(o)
      }
      // a refused handshake shows only as an error and a close (1006): the browser hides the HTTP code
      ws.onerror = () => {
        this.isClosed = true
        finish(new Error('transcriber connection failed'))
      }
      ws.onclose = (ev) => {
        this.isClosed = true
        const code = ev && ev.code
        const reason = (ev && ev.reason) || ''
        finish(new Error(`transcriber connection closed (${code}${reason ? ` ${reason}` : ''})`))
      }
    })
    this.connectMs = (this.now() - t0) * 1000
    if (this.closing) {
      this.close()
      throw new Error('transcriber connection: closed while connecting')
    }
  }

  async send(bytes) {
    const w = this.ws
    if (!w) throw new Error('transcriber not connected')
    if (w.readyState !== OPEN) throw new Error('transcriber connection closed')
    w.send(ScribeProtocol.chunkMessage(bytes, false, this.micRate, this.before))
    this.before = ''
  }

  async commit() {
    const w = this.ws
    if (w && w.readyState === OPEN) w.send(ScribeProtocol.chunkMessage(new Uint8Array(0), true, this.micRate))
  }

  async close() {
    this.closing = true
    this.isClosed = true
    const w = this.ws
    if (!w) return
    try {
      w.close(1000)
    } catch { /* already closed */ }
  }
}

/**
 * The session factory the core's LiveEars (and LiveTestRun) takes: (multilang, onMessage, withWords) → session.
 * The URL is ScribeProtocol.buildUrl with the pack's model, key terms, languages and mic rate. A pack that names
 * his languages (spec L-028) also gets each word's probability; multilang false (refused before): neither.
 * words (spec L-031): his word list (WordsFeed) or null, read for each session: its key words instead of the
 * pack's, and its sentence with the first sound; withWords false (refused before): neither.
 */
export function scribeFactory({ pack, tokens, words = null, WebSocket, setTimer, clearTimer, now }) {
  return (multilang, onMessage, withWords = true) => {
    const list = withWords ? words : null
    return new ScribeSession({
      url: ScribeProtocol.buildUrl(pack.models.stt, list ? list.terms(pack.models.sttKeyterms) : pack.models.sttKeyterms, multilang, pack.micRate,
        multilang ? { languages: pack.models.sttLanguages, times: pack.models.sttLanguages.length > 0 } : {}),
      before: list ? list.context : '', tokens, onMessage, micRate: pack.micRate, WebSocket, setTimer, clearTimer, now,
    })
  }
}
