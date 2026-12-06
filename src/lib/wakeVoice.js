// ═══════════════════════════════════════════════════════════
//  wakeVoice.js  –  voice mode that behaves like the Raspberry Pi client
//
//  Wraps a VoiceSession (the WebRTC conversation) and a WakeListener
//  ("hey Nandi" on this device) in the Pi client's turn-taking
//  (Nandi_Voice_Client v2, nandi_voice/turns.py), adapted to WebRTC, where
//  the audio server still decides when a sentence ends:
//
//    SLEEPING   mic closed to the server; only the wake word runs
//       │  "hey Nandi" / "hi Nandi" (or a tap)            → wake beep
//    LISTEN     mic open; nothing said within 6 s          → sleep beep → SLEEPING
//       │  the server hears speech
//    HEARING    the server's VAD + Smart Turn end the sentence
//       │  the turn goes to the brain
//    REPLYING   mic closed again (room talk can't interrupt); the wake word runs:
//       │       "hey Nandi" ducks her voice and opens the mic → LISTEN, and
//       │       what you say next interrupts her (full duplex)
//       │  the reply is over
//    FOLLOW-UP  mic open for 15 s, no wake word needed      → silence: sleep beep → SLEEPING
//
//  With the wake word off the mic simply stays open (the old behaviour).
//  Either way the conversation survives drops and the server's idle timeout:
//  it reconnects with the Pi's backoff (1, 2, 4, 8, 16, 30 s) until voice
//  mode is ended.
//
//  Talk mode (lib/talk.js), when the brain switched it on:
//    * listenFor(s) opens the mic for s seconds without the wake word, right
//      after Nandi said something she wants an answer to (LISTEN, timed by
//      the brain's listen_s), and says whether he spoke (heard) or not (ended);
//    * holdWake(true) keeps the wake word deaf while her own line plays here;
//    * a real "hey Nandi" (never a tap or the Wake button) first asks the
//      brain whether this device answers, when several heard it (options.claim:
//      at most 800 ms, and it goes ahead if no answer comes).
// ═══════════════════════════════════════════════════════════

import { VoiceSession } from './voiceSession.js'
import { WakeListener } from './wakeword/wakeListener.js'
import { playBeep } from './beeps.js'

import { PHASE } from './voicePhase.js'

export { PHASE }

const LISTEN_S = 6           // after the wake word, how long to wait for speech
const NOTHING_HEARD_S = 8    // the user stopped and no turn started
const REPLY_TIMEOUT_S = 420    // only a safety net: above the audio server's 400 s turn limit, so a long spoken task is not cut
const BACKOFF_S = [1, 2, 4, 8, 16, 30]
// Errors a retry can't fix: the user must act (sign in, allow the mic).
const FATAL = new Set(['auth', 'mic', 'forbidden'])

export class WakeVoice {
  /**
   * handlers: everything VoiceSession takes (onState, onUserText, onBotText, …,
   * onError, onAudioBlocked), plus
   *   onPhase(phase, { until })   wake phase; `until` = ms timestamp a timed phase ends
   *   onWakeScore(score)          the wake detector's score per 80 ms frame
   *   onWakeReady(ok, error)      the wake-word model loaded (or failed: tap-to-talk still works)
   *   onReconnect({ inS, attempt })  lost the session; retrying in `inS` seconds
   * options: { wake: bool, threshold: number|null, followupS: number, beeps: bool, audioElement,
   *            quietConnect: bool, claim }   quietConnect: no "ready" / "connected" beep at all (the
   *                                    page started this session by itself: nobody asked for it)
   *            claim({ score, snrDb })  optional (clientControl's claimWake): null = wake at once,
   *                                    or a Promise of go (true) / another device answers (false)
   */
  constructor(handlers = {}, options = {}) {
    this.h = handlers
    this.opts = { wake: true, threshold: null, followupS: 15, beeps: true, quietConnect: false, ...options }
    this.phase = null
    this.timer = null
    this.retryTimer = null
    this.attempt = 0
    this.stopped = false
    this.connectedOnce = false
    this.muted = false
    this.userSpeaking = false
    this.lastState = 'idle'
    this.connectArgs = null
    this.listener = null
    this.claiming = false         // a wake claim is waiting for the brain's answer
    this.wakeHeld = false         // talk mode: deaf to the wake word while her own line plays
    this.talkWindow = null        // talk mode: the listening window after a talk ({ cb, timer })
    this.session = new VoiceSession(this._sessionHandlers(), { audioElement: options.audioElement || null })
  }

  // ── public (same shape as VoiceSession, for VoiceMode) ──────────

  async connect({ lang = 'auto', duplex = 'full' } = {}) {
    this.stopped = false
    // Wake-word barge-in needs full duplex: "hey Nandi" + your words interrupt her.
    this.connectArgs = { lang, duplex: this.opts.wake ? 'full' : duplex, wake: this.opts.wake ? 'device' : null }
    if (this.opts.wake) {
      this.session.serverMic = false      // nothing reaches the server before "hey Nandi"
      this._loadListener()
    }
    await this.session.connect(this.connectArgs)
  }

  dispose() {
    if (this.talkWindow) this._endTalkWindow(this.talkWindow, 'ended')
    this.stopped = true
    clearTimeout(this.timer)
    clearTimeout(this.retryTimer)
    this.listener?.dispose()
    this.listener = null
    this.session.dispose()
  }

  setMuted(muted) {
    this.muted = !!muted
    this.session.setMuted(this.muted)
    if (this.opts.wake && this.session.connected) {
      this._enter(PHASE.SLEEPING, { beep: false })
      if (this.muted) this.listener?.pause()     // deaf to the wake word too until unmuted
    }
    return this.muted
  }

  sendText(text) { return this.session.sendText(text) }

  resumeAudio() { this.session.resumeAudio() }

  /** Wake up as if "hey Nandi" was heard (a tap on the orb, the Wake button). */
  wake() {
    if (!this.opts.wake || !this.session.connected || this.muted) return
    this._onWake(null)
  }

  get wakeEnabled() { return !!this.opts.wake }

  // ── talk mode (lib/talk.js) ───────────────────────────────────

  /**
   * Open the mic for `seconds` without the wake word, after Nandi said a line she
   * wants an answer to. cb.onListening() once it is open, then exactly one of
   * cb.onHeard() (he started speaking: an ordinary turn goes on from there) or
   * cb.onEnded() (nothing said in time: back to sleep). False when it can't:
   * no session, muted, or in the middle of something (not asleep).
   */
  listenFor(seconds, cb = {}) {
    if (this.stopped || this.muted || !this.session.connected) return false
    const secs = Math.max(1, Number(seconds) || LISTEN_S)
    if (this.opts.wake && this.phase !== PHASE.SLEEPING) return false
    if (this.talkWindow) this._endTalkWindow(this.talkWindow, 'ended')
    const w = { cb, timer: null }
    this.talkWindow = w
    if (this.opts.wake) {
      this._enter(PHASE.LISTEN, { seconds: secs })        // its end (or his voice) closes the window
    } else {
      // The open mic hears everything already: only the clock is new.
      w.timer = setTimeout(() => this._endTalkWindow(w, 'ended'), secs * 1000)
    }
    if (this.talkWindow === w) {
      try { cb.onListening?.() } catch (err) { console.warn('[voice] talk window:', err) }
    }
    return true
  }

  /** The talk was answered elsewhere or cancelled: close its window, quietly. */
  cancelListen() {
    const w = this.talkWindow
    if (!w) return
    this.talkWindow = null
    clearTimeout(w.timer)
    if (this.opts.wake && this.phase === PHASE.LISTEN) this._enter(PHASE.SLEEPING, { beep: false })
  }

  /** Deaf to the wake word while on: Nandi's own line plays here and must not wake her. */
  holdWake(on) {
    this.wakeHeld = !!on
    if (this.wakeHeld) this.listener?.pause()
    else if (!this.muted && (this.phase === PHASE.SLEEPING || this.phase === PHASE.REPLYING)) this.listener?.resume()
  }

  _endTalkWindow(w, how) {
    if (this.talkWindow !== w) return
    this.talkWindow = null
    clearTimeout(w.timer)
    try {
      if (how === 'heard') w.cb.onHeard?.()
      else w.cb.onEnded?.()
    } catch (err) {
      console.warn('[voice] talk window:', err)
    }
  }

  // ── session events ─────────────────────────────────────────────

  _sessionHandlers() {
    const h = this.h
    return {
      onUserText: (t) => h.onUserText?.(t),
      onBotText: (t) => h.onBotText?.(t),
      onProgress: (t) => h.onProgress?.(t),
      onEngines: (e) => h.onEngines?.(e),
      onNotice: (t) => h.onNotice?.(t),
      onLevels: (l) => h.onLevels?.(l),
      onTurn: (t) => h.onTurn?.(t),
      onAudioBlocked: (b) => h.onAudioBlocked?.(b),
      onState: (state) => this._onState(state),
      onError: (err) => this._onError(err),
      onUserSpeaking: (speaking) => this._onUserSpeaking(speaking),
    }
  }

  _onState(state) {
    const prev = this.lastState
    this.lastState = state
    if (state === 'error') return               // _onError decides what the UI sees
    this.h.onState?.(state)
    if (!['listening', 'thinking', 'speaking'].includes(state)) return

    if (prev === 'connecting' || prev === 'idle' || prev === 'error') this._connected()
    if (!this.opts.wake) return

    if (state === 'thinking' || state === 'speaking') {
      if (this.phase === PHASE.LISTEN) {
        // Woken during a reply: she keeps talking until your words interrupt
        // her; a new turn ('thinking') means your request went through.
        if (state === 'thinking') this._enter(PHASE.REPLYING)
      } else if (this.phase !== PHASE.REPLYING) {
        // A turn went to the brain (said or typed), or she speaks unprompted.
        this._enter(PHASE.REPLYING)
      }
    } else if (prev === 'thinking' || prev === 'speaking') {
      // Back to 'listening': the reply is over, or the user cut it short.
      this.session.duck(false)
      if (this.phase === PHASE.REPLYING) this._enter(PHASE.FOLLOWUP)
    }
  }

  _connected() {
    clearTimeout(this.retryTimer)
    this.attempt = 0
    // Back after a drop that came while asleep (the audio server ends a session
    // that heard nothing for 10 minutes): no beep, nobody was talking to her.
    // Nothing moves the phase while the session is down, so it is still the one
    // it had when it dropped.
    const droppedAsleep = this.connectedOnce && this.phase === PHASE.SLEEPING
    if (this.opts.beeps && !this.opts.quietConnect && !droppedAsleep) {
      playBeep(this.connectedOnce ? 'connected' : 'ready')
    }
    this.connectedOnce = true
    if (!this.opts.wake) {
      this._setPhase(PHASE.OPEN)
      return
    }
    this._attachListener()
    this._enter(PHASE.SLEEPING, { beep: false })
  }

  _onError(err) {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.listener?.detach()
    if (this.talkWindow) this._endTalkWindow(this.talkWindow, 'ended')
    if (FATAL.has(err?.code) || !this.connectedOnce) {
      // Can't fix itself (or never connected at all): show it, with "Try again".
      this.h.onState?.('error')
      this.h.onError?.(err)
      if (this.opts.beeps && this.connectedOnce) playBeep('error')
      return
    }
    // Dropped, server restarted, idle timeout: stay in voice mode and come back.
    const inS = BACKOFF_S[Math.min(this.attempt, BACKOFF_S.length - 1)]
    this.attempt++
    this.h.onState?.('connecting')
    this.h.onReconnect?.({ inS, attempt: this.attempt })
    this.retryTimer = setTimeout(() => {
      if (this.stopped) return
      if (this.opts.wake) this.session.serverMic = false     // back asleep until "hey Nandi"
      this.session.connect(this.connectArgs)
    }, inS * 1000)
  }

  _onUserSpeaking(speaking) {
    this.userSpeaking = !!speaking
    if (!this.opts.wake) {
      if (speaking && this.talkWindow) this._endTalkWindow(this.talkWindow, 'heard')
      return
    }
    // The server sent the sentence to the brain while you were still talking:
    // the mic stayed open for the rest (see REPLYING); close it now.
    if (!speaking && this.phase === PHASE.REPLYING) this.session.setServerMic(false)
    if (speaking) {
      if (this.phase === PHASE.LISTEN || this.phase === PHASE.FOLLOWUP) this._enter(PHASE.HEARING)
      else if (this.phase === PHASE.HEARING) clearTimeout(this.timer)
    } else if (this.phase === PHASE.HEARING) {
      // The turn normally starts now (thinking); if it doesn't, don't hang.
      this._later(NOTHING_HEARD_S, () => {
        if (this.phase === PHASE.HEARING) this._enter(PHASE.FOLLOWUP)
      })
    }
  }

  // ── wake word ──────────────────────────────────────────────────

  _loadListener() {
    if (this.listener) return
    this.listener = new WakeListener({
      onWake: (score) => this._onWake(score),
      onScore: (score) => this.h.onWakeScore?.(score),
    }, { threshold: this.opts.threshold })
    this.listener.init()
      .then(() => this.h.onWakeReady?.(true))
      .catch((err) => {
        console.warn('[wake] the wake word could not start:', err)
        this.h.onWakeReady?.(false, err)
      })
  }

  async _attachListener() {
    const track = this.session.localMicTrack()
    if (!this.listener || !track) return
    try {
      await this.listener.attach(track)
      if (this.muted || this.wakeHeld || (this.phase !== PHASE.SLEEPING && this.phase !== PHASE.REPLYING)) this.listener.pause()
    } catch (err) {
      console.warn('[wake] cannot listen to the mic:', err)
      this.h.onWakeReady?.(false, err)
    }
  }

  _onWake(score) {
    if (!this._mayWake(score)) return
    // A real "hey Nandi" (score set; never a tap): when the brain referees, it says
    // which of the devices that heard it answers. Held at most 800 ms, then on anyway.
    if (score !== null && this.opts.claim) {
      if (this.claiming) return
      let pending = null
      try {
        pending = this.opts.claim({ score, snrDb: this.listener?.snrDb?.() ?? null })
      } catch (err) {
        console.warn('[wake] claim failed, waking anyway:', err)
      }
      if (pending && typeof pending.then === 'function') {
        this.claiming = true
        pending.then((go) => go, () => true).then((go) => {
          this.claiming = false
          if (go === false) {
            console.info(`[wake] "hey Nandi" (score ${score.toFixed(3)}): another device answers`)
            return
          }
          if (this._mayWake(score)) this._woken(score)
        })
        return
      }
    }
    this._woken(score)
  }

  _mayWake(score) {
    if (this.stopped || this.muted || !this.session.connected) return false
    return this.phase === PHASE.SLEEPING || this.phase === PHASE.REPLYING || score === null
  }

  _woken(score) {
    if (score !== null) console.info(`[wake] "hey Nandi" (score ${score.toFixed(3)})`)
    if (this.phase === PHASE.REPLYING && (this.session.botSpeaking || this.lastState === 'speaking')) {
      this.session.duck(true)      // she is talking: make room for what comes next
    }
    this._enter(PHASE.LISTEN)
  }

  // ── phases ─────────────────────────────────────────────────────

  _enter(phase, { beep = true, seconds = 0 } = {}) {
    const from = this.phase
    clearTimeout(this.timer)
    const s = this.session
    switch (phase) {
      case PHASE.SLEEPING:
        s.setServerMic(false)
        s.duck(false)
        if (!this.wakeHeld) this.listener?.resume()
        if (beep && this.opts.beeps && from && from !== PHASE.SLEEPING) playBeep('sleep')
        this._setPhase(phase)
        break
      case PHASE.LISTEN: {
        const secs = seconds || LISTEN_S
        this.listener?.pause()
        if (beep && this.opts.beeps) playBeep('wake')
        s.setServerMic(true)
        this._setPhase(phase, secs)
        this._later(secs, () => {
          if (this.phase !== PHASE.LISTEN) return
          // Nothing said. Back to the reply if she is still talking, else to sleep.
          if (s.botSpeaking || this.lastState === 'speaking' || this.lastState === 'thinking') {
            s.duck(false)
            this._enter(PHASE.REPLYING)
          } else {
            this._enter(PHASE.SLEEPING)
          }
        })
        break
      }
      case PHASE.HEARING:
        this.listener?.pause()
        s.setServerMic(true)
        this._setPhase(phase)
        break
      case PHASE.REPLYING:
        // Close the mic so room talk can't interrupt her - unless the user is
        // still mid-sentence (the server cut the turn early): then it closes
        // when they stop, and the rest isn't lost.
        s.setServerMic(from === PHASE.HEARING && this.userSpeaking)
        if (!this.wakeHeld) this.listener?.resume()
        this._setPhase(phase)
        this._later(REPLY_TIMEOUT_S, () => { if (this.phase === PHASE.REPLYING) this._enter(PHASE.FOLLOWUP) })
        break
      case PHASE.FOLLOWUP: {
        s.duck(false)
        const secs = Number(this.opts.followupS) || 0
        if (secs <= 0) {
          this._enter(PHASE.SLEEPING)
          break
        }
        this.listener?.pause()
        s.setServerMic(true)
        this._setPhase(phase, secs)
        this._later(secs, () => { if (this.phase === PHASE.FOLLOWUP) this._enter(PHASE.SLEEPING) })
        break
      }
      default:
    }
  }

  _setPhase(phase, seconds = 0) {
    this.phase = phase
    this.h.onPhase?.(phase, { until: seconds ? Date.now() + seconds * 1000 : 0 })
    // A talk's listening window ends with LISTEN: heard if he spoke, else ended.
    const w = this.talkWindow
    if (w && this.opts.wake && phase !== PHASE.LISTEN) this._endTalkWindow(w, phase === PHASE.HEARING ? 'heard' : 'ended')
  }

  _later(seconds, fn) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { if (!this.stopped) fn() }, seconds * 1000)
  }
}
