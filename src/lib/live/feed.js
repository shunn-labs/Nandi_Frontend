// ═══════════════════════════════════════════════════════════
//  feed.js  –  a list Nandi's brain keeps for Live, read with the owner's login
//
//    GET <httpUrl><path>, Authorization: Bearer <login>  → an object with a `version`
//  at start and every REFRESH_MS, and again when the page signs in with a new
//  token (the engine calls refresh()). Signed out: nothing is asked and the
//  list is empty. 404 (an older brain without it): empty. Any other failure
//  keeps the last list. One fetch at a time; the token is read for each call
//  and never kept or logged.
//
//  The lists: quickActions.js (spec L-020) and words.js (spec L-031) say what
//  to keep of the answer (take) and what "empty" is (clear).
//
//  Injected: fetch, getToken, setRepeat / clearRepeat (the page's timers, the
//  ones the engine's idle pump uses). The same file runs in the voice server's
//  copy of Live, with its brain address.
// ═══════════════════════════════════════════════════════════

/** How often a list is fetched again: 5 minutes. */
export const REFRESH_MS = 300000

export class BrainFeed {
  /**
   * path         the list's address on the brain, e.g. /api/live/words
   * fetch        the page's fetch(url, init)
   * httpUrl      the brain's http(s) base, e.g. https://brain.example.invalid (a trailing slash is fine)
   * getToken     () → the brain's login token, or null / "" when signed out (read for every call)
   * setRepeat    (fn, ms) → id, clearRepeat(id): the page's repeating timer
   * onError      (e) once per streak of network failures (the panel's console; nothing else is told)
   */
  constructor({ path, fetch, httpUrl, getToken, setRepeat, clearRepeat, onError = () => {}, refreshMs = REFRESH_MS }) {
    this.fetch = fetch
    this.url = `${String(httpUrl || '').replace(/\/+$/, '')}${path}`
    this.getToken = getToken
    this.setRepeat = setRepeat
    this.clearRepeat = clearRepeat
    this.onError = onError
    this.refreshMs = refreshMs
    /** The brain's version stamp of the list, '' = none here. */
    this.version = ''
    /** Why the last fetch failed: an HTTP status as text, or 'network'; '' = it worked (or nothing was asked). */
    this.failed = ''
    this.timer = null
    this.inflight = null
    this.told = false
  }

  /** Keeps what this list needs of the brain's answer (an object). */
  take(_body) {}

  /** Nothing is known: signed out, or a brain without this list. */
  clear() {
    this.version = ''
  }

  /** The repeating timer is running (start() was called and stop() was not). */
  get running() {
    return this.timer != null
  }

  /** Fetches now, then every refreshMs. A second start() while running does nothing. */
  start() {
    if (this.timer != null) return
    this.timer = this.setRepeat(() => { this.refresh() }, this.refreshMs)
    this.refresh()
  }

  /** Stops the repeating timer (a fetch under way finishes by itself); the list stays for a later start(). */
  stop() {
    if (this.timer == null) return
    this.clearRepeat(this.timer)
    this.timer = null
  }

  /** One fetch, shared while one is under way. Resolves once the list is up to date; never rejects. */
  refresh() {
    if (this.inflight) return this.inflight
    this.inflight = this.fetchOnce().catch(() => {}).finally(() => { this.inflight = null })
    return this.inflight
  }

  async fetchOnce() {
    let token = ''
    try {
      token = this.getToken() || ''
    } catch {
      token = ''                                                   // storage blocked: signed out
    }
    if (!token) {
      this.clear()
      return
    }
    let r
    try {
      r = await this.fetch(this.url, { headers: { authorization: `Bearer ${token}` } })
    } catch (e) {
      this.failed = 'network'
      if (!this.told) {                                            // once per streak
        this.told = true
        this.onError(e)
      }
      return
    }
    if (r == null || !r.ok) {
      const status = r == null ? 'network' : String(r.status)
      this.failed = status
      if (status === '404') this.clear()                           // an older brain: it has no such list
      return                                                       // anything else: the last list stays
    }
    let body = null
    try {
      body = await r.json()
    } catch {
      body = null
    }
    if (body == null || typeof body !== 'object' || Array.isArray(body)) {
      this.failed = 'body'
      return
    }
    this.version = body.version == null ? '' : String(body.version)
    this.take(body)
    this.failed = ''
    this.told = false
  }
}
