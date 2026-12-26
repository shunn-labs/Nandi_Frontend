// ═══════════════════════════════════════════════════════════
//  quickActions.js  –  the brain's quick actions, for the judge (spec L-020)
//
//  Nandi's brain keeps a short list of one-step device commands it runs at
//  once, by rule, without a model call (its quick road: open an app, the
//  volume, media, a timer, a light). Chetana's judge reads that list in its
//  user context (JudgeContext.quickActions) and, when exactly one listed
//  action does the whole command, names it in the verdict's `action`; a
//  low-risk quick_command carries it to the brain as `quick` (tasks.js,
//  brainLink.js), and the brain checks it all again before it runs.
//
//  This feed fetches the list as the brain renders it for the prompt:
//    GET <httpUrl>/api/live/quick-actions, Authorization: Bearer <login>
//    → { text, count, version }
//  at start and every QUICK_REFRESH_MS, and again when the page signs in
//  with a new token (the engine calls refresh()). Signed out: nothing is
//  asked and the text is empty. 404 (an older brain, no quick road): empty.
//  Any other failure keeps the last text: a stale list only means the judge
//  may name an action the brain then refuses, which costs nothing. One fetch
//  at a time; the token is read for each call and never kept or logged.
//
//  Injected: fetch, getToken, setRepeat / clearRepeat (the page's timers,
//  the ones the engine's idle pump uses). The same file runs in Chetana's
//  server copy of Live, with its brain address.
// ═══════════════════════════════════════════════════════════

/** How often the list is fetched again: 5 minutes. */
export const QUICK_REFRESH_MS = 300000
/** The longest text kept (the judge's context cuts it further). */
export const QUICK_MAX_CHARS = 20000

export class QuickActionsFeed {
  /**
   * fetch        the page's fetch(url, init)
   * httpUrl      the brain's http(s) base, e.g. https://brain.example.invalid (a trailing slash is fine)
   * getToken     () → the brain's login token, or null / "" when signed out (read for every call)
   * setRepeat    (fn, ms) → id, clearRepeat(id): the page's repeating timer
   * onError      (e) once per streak of network failures (the panel's console; nothing else is told)
   */
  constructor({ fetch, httpUrl, getToken, setRepeat, clearRepeat, onError = () => {}, refreshMs = QUICK_REFRESH_MS }) {
    this.fetch = fetch
    this.url = `${String(httpUrl || '').replace(/\/+$/, '')}/api/live/quick-actions`
    this.getToken = getToken
    this.setRepeat = setRepeat
    this.clearRepeat = clearRepeat
    this.onError = onError
    this.refreshMs = refreshMs
    /** The list as prompt text; '' = none (signed out, not fetched yet, or a brain without a quick road). */
    this.text = ''
    /** The brain's version stamp of the text, and how many actions it lists. */
    this.version = ''
    this.count = 0
    /** Why the last fetch failed: an HTTP status as text, or 'network'; '' = it worked (or nothing was asked). */
    this.failed = ''
    this.timer = null
    this.inflight = null
    this.told = false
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

  /** Stops the repeating timer (a fetch under way finishes by itself); the text stays for a later start(). */
  stop() {
    if (this.timer == null) return
    this.clearRepeat(this.timer)
    this.timer = null
  }

  /** One fetch, shared while one is under way. Resolves once the text is up to date; never rejects. */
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
      if (status === '404') this.clear()                           // an older brain: no quick road, nothing to list
      return                                                       // anything else: the last text stays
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
    this.text = typeof body.text === 'string' ? body.text.slice(0, QUICK_MAX_CHARS) : ''
    this.version = body.version == null ? '' : String(body.version)
    this.count = Number.isFinite(Number(body.count)) ? Number(body.count) : 0
    this.failed = ''
    this.told = false
  }

  clear() {
    this.text = ''
    this.version = ''
    this.count = 0
  }
}
