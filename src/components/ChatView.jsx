import React, { useState, useEffect, useRef, useCallback, useMemo, lazy, memo, Suspense } from 'react'
import { flushSync } from 'react-dom'
import TopBar, { AmbientClock } from './TopBar.jsx'
import Core from './Core.jsx'
import Stage from './Stage.jsx'
import JobStrip from './JobStrip.jsx'
import Captions from './Captions.jsx'
import Toasts from './Toasts.jsx'
import ChatInput from './ChatInput.jsx'
import Console from './Console.jsx'
import CommandPalette from './CommandPalette.jsx'
import SettingsPanel from './SettingsPanel.jsx'
import AudioStreamsPanel from './AudioStreamsPanel.jsx'
import VisionBox from './VisionBox.jsx'
import Markdown from './Markdown.jsx'
import ProblemList from './ProblemList.jsx'
import PromptCard from './PromptCard.jsx'
import PlanCard from './PlanCard.jsx'
import NotificationCard from './NotificationCard.jsx'
import Feedback from './Feedback.jsx'
import ActivityCard, { applyActivity } from './ActivityCard.jsx'
import LivePanel from './LivePanel.jsx'
import useVisionBoxes from '../hooks/useVisionBoxes.js'
import useStageItems, { isImageBox, isLiveBox } from '../hooks/useStageItems.js'
import { loadRecentConversation } from '../lib/conversationApi.js'
import { getAmbientDelay, setAmbientDelay, normalizeUiControl } from '../lib/uiPrefs.js'
import {
  ensureConnection,
  onAuthFailure,
  onConnectionChange,
  onMessage,
  sendMessage,
} from '../lib/wsAdapter.js'
import { speak } from '../lib/ttsPlayer.js'
import { stopSpeech, isSpeechBusy, onClipTalking } from '../lib/speechBus.js'
import {
  VOICE_WAKE_EVENT, getSpeakFirst, setSpeakFirst, getVoiceKeep, setVoiceKeep, getWakeEnabled,
} from '../lib/voicePrefs.js'
import { playChime } from '../lib/chime.js'
import { onUiFrame, sendDisplay, sendFeedback, serverHas, onServerFeatures } from '../lib/clientControl.js'
import { createTalkClient } from '../lib/talk.js'
import { createLiveClient } from '../lib/live.js'
import { liveKeysMissing } from '../lib/live/web/keys.js'
import { setPresence, refreshPresence, needsTap, onNeedsTap } from '../lib/presence.js'
import { watchPermission } from '../lib/mediaPermission.js'
import { markNotificationsRead } from '../lib/filesApi.js'
import { scheduleText, waitingText } from '../lib/taskText.js'
import { THEMES, SCHEMES, applyTheme, applyScheme, loadTheme, loadScheme } from '../lib/themes.js'
import {
  asText, toProblem, findPending, insertCard, promptMessage, eventMessage, notificationMessage,
  isOpenPrompt, cardLabel, needsPanel, firstSentence, splitSpeak,
} from '../lib/messages.js'
import { stripEmotionTag } from '../lib/emotionTag.js'
import { micStreamId, publishMic } from '../lib/audioStreams.js'
import { getClientId, getDeviceName } from '../lib/clientId.js'
import { CHAT_WS } from '../lib/endpoints.js'
import {
  isDesktop, desktop, appInFront, onWindowState, onDesktopCommand, getDesktopSettings, setDesktopSetting, reportDesktopState,
  getDesktopDnd, onDesktopDnd,
} from '../lib/desktop.js'
import { PHASE } from '../lib/voicePhase.js'
import DesktopPopup from './desktop/DesktopPopup.jsx'
import { filesOf, namePasted } from './Attachment.jsx'

// Voice mode pulls in the Pipecat client and its WebRTC transport — the
// biggest dependency in the app — so it is only fetched the first time
// someone opens it. If that fetch fails (offline, or a tab still running the
// previous deploy asking for a chunk that no longer exists) it degrades to a
// notice instead of taking the whole app down with it.
function VoiceModeUnavailable({ onClose }) {
  return (
    <div className="voice-mode voice-mode--error" role="alert">
      <div className="voice-mode__error">
        <span>Voice mode could not be loaded — the app may have been updated.</span>
        <button className="voice-mode__retry" onClick={() => window.location.reload()}>Reload</button>
        <button className="voice-mode__retry" onClick={onClose}>Close</button>
      </div>
    </div>
  )
}

const VoiceMode = lazy(() => import('./VoiceMode.jsx').catch((err) => {
  console.error('[voice] could not load voice mode:', err)
  return { default: VoiceModeUnavailable }
}))

// What the core shows for each voice-mode state. Not `listening`: while the
// user talks the core keeps its own calm state (their voice is the dotted wave
// in the voice-mode panel); it only moves for Nandi.
const VOICE_CORE = { connecting: 'thinking', thinking: 'thinking', speaking: 'speaking' }

// How long a "Thinking…" placeholder may go without hearing anything before it
// is called a failure. Every progress frame (the server sends a heartbeat at
// least every ~15 s) restarts it, so a long vision job that keeps reporting in
// is never cut off — only silence is.
const REPLY_TIMEOUT_MS = 90000

// Answered prompts (4 s) and finished jobs (60 s) leave the stage by
// themselves, like answers, notifications, snapshots and files: useStageItems
// says when, Stage closes them (with the fade, never while you hold them).

// Two presses of Esc within this window clear the whole screen.
const DOUBLE_ESC_MS = 600

// After the last window closes the dock layout stays this long, so windows
// that leave one after another (an answered prompt, then a finished job) do
// not swing the core back and forth.
const DOCK_HOLD_MS = 1500

const NARROW_QUERY = '(max-width: 820px)'

// The captions float this far above the dock (App.css .dock__rest), and the core keeps room for at
// least this much caption (an echo line and three lines of reply) once there is one.
const CAPTION_GAP = 18
const CAPTION_ROOM = 104

/** True while `on`, and for `ms` after it turns off. */
function useHeld(on, ms) {
  const [held, setHeld] = useState(on)
  useEffect(() => {
    if (on) { setHeld(true); return undefined }
    const t = setTimeout(() => setHeld(false), ms)
    return () => clearTimeout(t)
  }, [on, ms])
  return on || held
}

/** Phone-sized screens: the stage becomes a scrolling list. */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => !!window.matchMedia?.(NARROW_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW_QUERY)
    if (!mq) return undefined
    const on = () => setNarrow(mq.matches)
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  return narrow
}

/**
 * A long or structured answer, in its own window. It ends in a thumbs-up /
 * thumbs-down when the answer can be pointed at (msg.feedbackRef: its request
 * or turn id); msg.feedback is what was sent.
 */
const AnswerCard = memo(function AnswerCard({ msg, onFeedback }) {
  return (
    <div className={`answer${msg.isError ? ' msg__error-text' : ''}`}>
      <Markdown>{msg.text}</Markdown>
      {msg.errors?.length > 0 && <ProblemList errors={msg.errors} />}
      {onFeedback && msg.feedbackRef && (
        <Feedback verdict={msg.feedback} onSend={(verdict, note) => onFeedback(msg, verdict, note)} />
      )}
    </div>
  )
})

// An alert the brain chose this screen to speak waits while Nandi is talking or
// in a conversation: the newest few are kept, tried again every second, and one
// that arrived more than two minutes ago is dropped rather than read out late.
// Counted from its arrival, by this device's own clock: a device clock that is
// off would make the brain's `created_at` drop fresh alerts (the brain pushes a
// spoken alert the moment it is made; the connect backlog is never spoken).
const ALERT_QUEUE_MAX = 3
const ALERT_MAX_AGE_MS = 120000
const ALERT_RETRY_MS = 1000

const VOICE_LIVE = new Set(['listening', 'thinking', 'speaking'])

/** What the brain is told about voice on this screen (lib/presence.js). */
function voiceWordOf(open, state, phase) {
  if (!open || !VOICE_LIVE.has(state)) return 'off'            // no voice mode, or still connecting
  if (phase === PHASE.SLEEPING) return 'asleep'
  if (phase === PHASE.REPLYING) return 'speaking'
  if (phase === PHASE.LISTEN || phase === PHASE.HEARING || phase === PHASE.FOLLOWUP) return 'listening'
  return state === 'listening' ? 'listening' : 'speaking'      // open mic (no wake word): the session's own state
}

// The desktop app: a clip that already played in the pop-up doesn't start
// again when its window appears on the stage afterwards.
const quietBoxes = new WeakMap()
function quiet(box) {
  if (!quietBoxes.has(box)) quietBoxes.set(box, { ...box, autoplay: false })
  return quietBoxes.get(box)
}
const sameIds = (a, b) => a.size === b.size && [...a].every(x => b.has(x))
// How long a desktop voice session that stopped with an error waits before trying again.
const VOICE_RETRY_MS = 30000
// Live was on in this tab: a reload follows it again (lib/live.js).
const LIVE_KEY = 'nandi_live_on'

const isTyping = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)

/**
 * The main screen. With nothing to show: the dotted core in the middle, the
 * captions under it and the compact bar bottom-left. Once Nandi shows anything
 * (a photo, a PDF, a stream, a plan) it goes on the stage as a window, the
 * windows share the screen, and the core shrinks into a dock along the bottom:
 * [chat bar] [core] [last command → reply] [job · windows]. A folded console
 * runs along the bottom. This component owns the conversation (the chat
 * socket, the brain's display channel) and decides what goes where.
 */
export default function ChatView({ onLogout }) {
  // ── Conversation ───────────────────────────────────────
  const [messages, setMessages] = useState([])
  const [connected, setConnected] = useState(false)
  // What each capability has connected now ({android: [{id, name, ...}]}), from the brain.
  const [capDevices, setCapDevices] = useState({})

  // ── Settings ───────────────────────────────────────────
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [ttsEnabled, setTtsEnabled] = useState(() => localStorage.getItem('nandi_tts_enabled') !== 'false')
  const [showLogs, setShowLogs] = useState(() => localStorage.getItem('nandi_show_logs') !== 'false')
  const [theme, setThemeState] = useState(loadTheme)
  const [scheme, setSchemeState] = useState(loadScheme)

  // ── Screen ─────────────────────────────────────────────
  // Prompt and answer cards the user dismissed (or that finished). They stay in
  // the transcript; only their card goes.
  const [hidden, setHidden] = useState(() => new Set())
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [consoleTab, setConsoleTab] = useState('transcript')
  const [tasksVersion, setTasksVersion] = useState(0)   // bumped by tasks_changed: the Tasks tab reloads
  const [routinesVersion, setRoutinesVersion] = useState(0)  // likewise for routines_changed
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [ambient, setAmbient] = useState(false)
  const [ambientDelay, setAmbientDelayState] = useState(getAmbientDelay)
  // A window was moved, resized or maximised by hand: offer Auto-arrange.
  const [arranged, setArranged] = useState(false)
  const [toasts, setToasts] = useState([])
  const [caption, setCaption] = useState(null)
  const [isDragging, setIsDragging] = useState(false)
  // Each vision panel's picture shape (width / height), once its media loads.
  const [aspects, setAspects] = useState({})

  // ── Voice ──────────────────────────────────────────────
  // Nandi is talking: a reply being read out (or still loading), or one of her
  // clips (play_audio in her voice) playing.
  const [ttsSpeaking, setTtsSpeaking] = useState(false)
  const [clipSpeaking, setClipSpeaking] = useState(false)
  const speaking = ttsSpeaking || clipSpeaking
  // Which utterance `ttsSpeaking` belongs to: speak() cuts the previous one
  // off and its onEnd fires late, so it must not clear the new one.
  const sayTokenRef = useRef(0)
  // Space pressed to stop Nandi: that press must not also start the mic.
  const spaceStoppedRef = useRef(false)
  // Dictation in the bar: idle | recording | transcribing (ChatInput owns it).
  const [micPhase, setMicPhaseState] = useState('idle')
  const micPhaseRef = useRef('idle')
  // Hold Space to talk: set on key-down, so the key-up stops the recording
  // even if it comes before React has re-rendered (a quick tap).
  const spaceHeldRef = useRef(false)
  // Nandi's voice level for the core (never the user's). A ref: it changes 60
  // times a second.
  const voiceLevelRef = useRef(0)
  // Voice mode: a live conversation through the audio server. While it is
  // open its state drives the core and its lines the captions.
  const [voiceOpen, setVoiceOpen] = useState(false)
  const [voiceState, setVoiceState] = useState('idle')
  // The wake-word phase (wakeVoice.js PHASE) and what is being said, for the
  // desktop app's pop-up and tray.
  const [voicePhase, setVoicePhase] = useState(null)
  const [voicePhaseUntil, setVoicePhaseUntil] = useState(0)
  const [voiceLive, setVoiceLive] = useState({ user: '', bot: '' })
  const [voiceProgress, setVoiceProgress] = useState('')
  const [lastVoiceTurn, setLastVoiceTurn] = useState(null)
  const voiceCtlRef = useRef(null)
  const micLevelRef = useRef(0)
  // Muted in the voice panel (deaf to the wake word too), and Nandi's voice held
  // back by the browser until a tap: both told by VoiceMode.
  const [voiceMuted, setVoiceMuted] = useState(false)
  const [voiceAudioBlocked, setVoiceAudioBlocked] = useState(false)
  // "Nandi may speak first" and "Keep voice mode on" (Settings ▸ Voice; the
  // brain can switch both with ui_set). Keeping voice mode on needs the wake
  // word, so Settings says when that switch moves.
  const [speakFirst, setSpeakFirstState] = useState(getSpeakFirst)
  const [voiceKeep, setVoiceKeepState] = useState(getVoiceKeep)
  const [wakeOn, setWakeOn] = useState(getWakeEnabled)
  // Kept voice mode was ended by hand: it stays off until started again (or a reload).
  const [keepPaused, setKeepPaused] = useState(false)
  // The open voice session was started by the page itself ("Keep voice mode on"): no connect beeps.
  const [voiceQuiet, setVoiceQuiet] = useState(false)
  const [micGranted, setMicGranted] = useState(false)
  const [pageVisible, setPageVisible] = useState(() => !document.hidden)
  // The browser still wants one tap on this page before it plays sound.
  const [soundNeedsTap, setSoundNeedsTap] = useState(needsTap)
  // ── Desktop app (lib/desktop.js) ───────────────────────
  // Listening is always on unless paused (by the user, or while another app
  // uses the mic). Until the app's settings arrive nothing starts.
  const [desktopPaused, setDesktopPaused] = useState(null)
  const [autoPaused, setAutoPaused] = useState(false)
  // Do Not Disturb as the app sees it: { dnd: GNOME's switch (null elsewhere), call: another app on the mic }.
  const [desktopDnd, setDesktopDnd] = useState(null)
  // Talk mode is on for this socket (the brain said so in `registered.features`).
  const [talkOn, setTalkOn] = useState(() => serverHas('talk'))
  useEffect(() => onServerFeatures(() => setTalkOn(serverHas('talk'))), [])
  const [appFront, setAppFront] = useState(() => !isDesktop || appInFront())
  const [popupIds, setPopupIds] = useState(() => new Set())
  const shownInPopupRef = useRef(new Set())
  const pendingWakeRef = useRef(false)
  const desktopPausedRef = useRef(null)
  desktopPausedRef.current = desktopPaused
  // ── Live audio ─────────────────────────────────────────
  const [streamsOpen, setStreamsOpen] = useState(false)
  // This device's mic, broadcast to the audio server. Owned here so it keeps
  // running when the live audio panel closes.
  const [micShare, setMicShare] = useState({ on: false, busy: false, error: '' })
  const micShareRef = useRef(null)

  const vision = useVisionBoxes()
  // The brain driving this screen's own UI (navigate / ui_set frames on the
  // control channel). A ref: the channel listener below is subscribed once and
  // must always run the current setters; the function is assigned further down,
  // once those setters exist.
  const uiControlRef = useRef(null)
  const chatInputRef = useRef(null)
  const stageRef = useRef(null)
  const mainRef = useRef(null)
  const dockRef = useRef(null)
  // The slot in the dock the core moves into while windows are on the stage.
  const globeRef = useRef(null)
  // Kept just under the core by Core itself, wherever the core moves.
  const hintRef = useRef(null)
  const stripRef = useRef(null)
  const coreAnchors = useMemo(() => [hintRef, stripRef], [])
  // The captions' box (the dock's floating part), and how many pixels at the bottom of the main
  // area the dock and the captions above it take: the core keeps itself and its pill clear of them.
  const restRef = useRef(null)
  const bottomTakenRef = useRef(0)
  const dragCountRef = useRef(0)
  const lastEscRef = useRef(0)

  // onMessage is registered once, so it closes over the first render's
  // `ttsEnabled`. A ref keeps the callback reading today's value.
  const ttsEnabledRef = useRef(ttsEnabled)
  useEffect(() => { ttsEnabledRef.current = ttsEnabled }, [ttsEnabled])
  const setMicPhase = useCallback((phase) => {
    micPhaseRef.current = phase
    setMicPhaseState(phase)
  }, [])
  // While voice mode is open Nandi already speaks every reply she gives there,
  // and a chat reply read out on top would talk over her.
  const voiceOpenRef = useRef(false)
  useEffect(() => { voiceOpenRef.current = voiceOpen }, [voiceOpen])
  // "Keep voice mode on" in effect: a browser then follows the desktop app's
  // rule wherever that rule decides something (alwaysVoice).
  const keepOn = !isDesktop && voiceKeep && wakeOn
  const alwaysVoice = isDesktop || keepOn
  const alwaysVoiceRef = useRef(alwaysVoice)
  alwaysVoiceRef.current = alwaysVoice
  // In a conversation now. In a browser that is the same as voice mode being
  // open; in the desktop app (and a browser that keeps voice mode on) voice
  // mode is always open, and only counts once Nandi is awake (asleep, typed
  // replies are read out and the bar is usable). A browser that keeps voice
  // mode on shows the panel while muted too: it is the only way to unmute.
  const voiceEngaged = voiceOpen && (!alwaysVoice || (voicePhase !== null && voicePhase !== PHASE.SLEEPING)
    || (keepOn && voiceMuted))
  const voiceEngagedRef = useRef(false)
  useEffect(() => { voiceEngagedRef.current = voiceEngaged }, [voiceEngaged])
  // A voice conversation is awake, or she is answering in it (whatever the
  // panel shows): an alert this screen must speak waits for that to end, so
  // meanwhile the brain hears that this screen cannot speak first (presence `hold`).
  const voiceAwake = voiceOpen
    && ((voicePhase !== null && voicePhase !== PHASE.SLEEPING) || voiceState === 'thinking' || voiceState === 'speaking')
  const voiceAwakeRef = useRef(false)
  voiceAwakeRef.current = voiceAwake
  const voicePhaseRef = useRef(null)
  voicePhaseRef.current = voicePhase

  const toast = useCallback((title, body = '', tone, action) => {
    setToasts(prev => [...prev.slice(-3), { id: `${Date.now()}-${Math.random()}`, title, body, tone, action }])
  }, [])
  const dismissToast = useCallback((id) => setToasts(prev => prev.filter(t => t.id !== id)), [])

  // ── Reply timeouts ─────────────────────────────────────
  // One timeout per outstanding request: requestId → timeout id. The map keeps
  // send order, so its last key is the newest placeholder still waiting.
  const replyTimersRef = useRef(new Map())

  const clearReplyTimer = useCallback((requestId) => {
    const timers = replyTimersRef.current
    clearTimeout(timers.get(requestId))
    timers.delete(requestId)
  }, [])

  const clearAllReplyTimers = useCallback(() => {
    const timers = replyTimersRef.current
    for (const id of timers.values()) clearTimeout(id)
    timers.clear()
  }, [])

  // Turns one request's placeholder into an error. A no-op if that placeholder
  // is already gone, so a reply that landed first is never overwritten.
  const failPending = useCallback((requestId, reason) => {
    setMessages(prev => {
      const i = findPending(prev, requestId)
      if (i < 0) return prev
      const next = [...prev]
      next[i] = { role: 'ai', text: reason, ts: Date.now(), isError: true }
      return next
    })
    setCaption(c => ({ key: Date.now(), echo: c?.echo, text: reason, short: true, isError: true }))
  }, [])

  // (Re)starts a request's timeout. Map.set on an existing key keeps its
  // position, so re-arming on progress does not disturb the send order.
  const armReplyTimer = useCallback((requestId) => {
    const timers = replyTimersRef.current
    clearTimeout(timers.get(requestId))
    timers.set(requestId, setTimeout(() => {
      timers.delete(requestId)
      failPending(requestId, 'No response from the server. Check your connection and try again.')
    }, REPLY_TIMEOUT_MS))
  }, [failPending])

  useEffect(() => clearAllReplyTimers, [clearAllReplyTimers])

  // ── Nandi Live (lib/live.js) ───────────────────────────
  // Live runs in this page: it listens through this page's mic with the
  // owner's own keys (Settings › Live conversation) and hands commands to the
  // brain as this page. While Live is on it is Nandi's only voice and ear here:
  // voice mode stays closed, the mic in the bar waits, and replies are shown but
  // not read out.
  const liveRef = useRef(null)
  if (!liveRef.current) {
    liveRef.current = createLiveClient({
      brain: {
        getToken: () => localStorage.getItem('user_token') || '',     // read for every task
        url: CHAT_WS, clientId: getClientId(), deviceName: getDeviceName(),
      },
    })
  }
  const [liveUi, setLiveUi] = useState({ on: false, listening: false, tap: false })
  const liveOnRef = useRef(false)
  // Settings opened by the Live button because a key is missing: scroll to the Live section.
  const [settingsFocus, setSettingsFocus] = useState('')
  useEffect(() => {
    const client = liveRef.current
    let lastError = ''
    const off = client.subscribe((st) => {
      liveOnRef.current = st.on
      if (!st.on) {
        try { sessionStorage.removeItem(LIVE_KEY) } catch { /* storage blocked */ }
      }
      // Live could not start, or stopped by itself: say why once (a missing key opens its settings).
      if (!st.on && st.error && st.error !== lastError) {
        if (st.needKeys) { setSettingsFocus('live'); setSettingsOpen(true) }
        toast('Live', st.error, 'alert')
      }
      lastError = st.error
      const next = { on: st.on, listening: st.on && st.conn === 'open' && st.listening, tap: st.on && !!st.tap }
      setLiveUi(prev => (prev.on === next.on && prev.listening === next.listening && prev.tap === next.tap ? prev : next))
    })
    // Reloaded while Live was on here: start it again (after one tap if the page may not play sound yet).
    let wasOn = false
    try { wasOn = sessionStorage.getItem(LIVE_KEY) === '1' } catch { /* storage blocked */ }
    if (wasOn) client.resume()
    return () => { off(); client.dispose() }
  }, [toast])
  // "Tap anywhere to resume Live": the first touch or key on the page starts it.
  useEffect(() => {
    if (!liveUi.tap) return undefined
    const go = () => liveRef.current.start()
    window.addEventListener('pointerdown', go, true)
    window.addEventListener('keydown', go, true)
    return () => {
      window.removeEventListener('pointerdown', go, true)
      window.removeEventListener('keydown', go, true)
    }
  }, [liveUi.tap])

  // ── Speaking ───────────────────────────────────────────
  // onDone(outcome): optional, told how the line ended ('ended' = said to the
  // end; see ttsPlayer) — also when a newer line cut it off.
  // options.onStart(): when the first sound plays (talk mode reports `speaking` then).
  const say = useCallback((text, onDone, { onStart } = {}) => {
    if (liveOnRef.current) {                 // Live is Nandi's voice now: nothing is read out here
      try { onDone?.('stopped') } catch (err) { console.warn('[tts] after-speech step failed:', err) }
      return
    }
    const token = ++sayTokenRef.current
    setTtsSpeaking(true)
    speak(
      text,
      (vol) => { if (sayTokenRef.current === token) voiceLevelRef.current = Math.min(1, vol * 4) },
      (outcome) => {
        if (sayTokenRef.current === token) {        // not when a newer reply took over
          voiceLevelRef.current = 0
          setTtsSpeaking(false)
        }
        try { onDone?.(outcome) } catch (err) { console.warn('[tts] after-speech step failed:', err) }
      },
      { onBlocked: () => toast('Sound is blocked', 'Click anywhere on the page once so Nandi can speak.'), onStart },
    )
  }, [toast])

  // ── Alerts this screen was chosen to speak ─────────────
  // The brain picks ONE device to say an alert (notification.speak === true).
  // The one chosen must not skip it, so while Nandi is talking, in a voice
  // conversation or taking dictation it waits here and is said when she is free.
  const alertsRef = useRef({ queue: [], speaking: false, timer: null })

  const pumpAlerts = useCallback(() => {
    const a = alertsRef.current
    const now = Date.now()
    a.queue = a.queue.filter(x => now - x.at <= ALERT_MAX_AGE_MS)
    if (a.speaking && !isSpeechBusy()) a.speaking = false       // its end was never reported: do not wait for ever
    if (!a.queue.length) {
      if (!a.speaking) { clearInterval(a.timer); a.timer = null }
      return
    }
    if (a.speaking || isSpeechBusy() || voiceAwakeRef.current || micPhaseRef.current !== 'idle') return
    if (!getSpeakFirst()) { a.queue = []; return }              // switched off while it waited
    const next = a.queue.shift()
    a.speaking = true
    say(next.text, (outcome) => {
      a.speaking = false
      // Cut off (Esc, Space, the core, typing, sending, or a newer line taking
      // over): she is to be quiet, so what was still waiting goes too (its cards stay).
      if (outcome === 'stopped') a.queue = []
      // "listen": the line was said to the end and a wake-word session is asleep
      // here → open its listening window, as the Wake button does. Else nothing.
      if (outcome === 'ended' && next.listen && voiceOpenRef.current && voicePhaseRef.current === PHASE.SLEEPING) {
        voiceCtlRef.current?.wake()
      }
    })
  }, [say])

  const queueAlert = useCallback((text, listen) => {
    if (!text || !getSpeakFirst()) return                       // "Nandi may speak first" is off: the card is enough
    const at = Date.now()                                       // its arrival (see ALERT_MAX_AGE_MS)
    const a = alertsRef.current
    a.queue = [...a.queue, { text, listen, at }].slice(-ALERT_QUEUE_MAX)
    // The first try comes a second later, after the chime.
    if (a.timer) return
    a.timer = setInterval(() => {
      try {
        pumpAlerts()
      } catch (err) {
        // Said once, not every second: what was waiting is dropped (its card stays).
        clearInterval(a.timer)
        a.timer = null
        a.queue = []
        a.speaking = false
        console.warn('[alerts] could not speak an alert:', err)
      }
    }, ALERT_RETRY_MS)
  }, [pumpAlerts])

  useEffect(() => () => {
    const a = alertsRef.current
    clearInterval(a.timer)
    a.timer = null
    a.queue = []
  }, [])

  // ── Talk mode (lib/talk.js) ────────────────────────────
  // With talk mode on (the brain said "talk" when this screen registered) the
  // brain sends ONE device at a time a line to say (talk_say) and then listens
  // there for the owner's answer; cards never speak by themselves then (they
  // come with speak:false), so the alert queue above only serves older brains.
  // The client reads everything through refs, so it is made once.
  const voiceStateRef = useRef('idle')
  voiceStateRef.current = voiceState
  const sayRef = useRef(say)
  sayRef.current = say
  const dndRef = useRef(null)
  dndRef.current = desktopDnd
  const micDeniedRef = useRef(false)
  const talkRef = useRef(null)
  if (!talkRef.current) {
    talkRef.current = createTalkClient({
      speak: (text, { onStart, onEnd }) => {
        // Her own line must not wake her: the wake word is deaf while it plays.
        voiceCtlRef.current?.holdWake?.(true)
        sayRef.current(text, (outcome) => {
          voiceCtlRef.current?.holdWake?.(false)
          onEnd(outcome)
        }, { onStart })
        return { stop: () => stopSpeech() }
      },
      listen: (seconds, cb) => {
        const ctl = voiceCtlRef.current
        if (!voiceOpenRef.current || !ctl?.listenFor || !ctl.listenFor(seconds, cb)) return null
        return { stop: () => voiceCtlRef.current?.cancelListen?.() }
      },
      // In a voice turn (with an open mic, only once a turn is under way), Nandi
      // already talking here, or dictation: the talk waits until that ends.
      isBusy: () => {
        if (liveOnRef.current) return true       // Live is the voice here: the talk waits (or goes elsewhere)
        if (isSpeechBusy() || micPhaseRef.current !== 'idle') return true
        if (!voiceOpenRef.current) return false
        const state = voiceStateRef.current
        if (state === 'thinking' || state === 'speaking') return true
        const phase = voicePhaseRef.current
        return phase !== null && phase !== PHASE.SLEEPING && phase !== PHASE.OPEN
      },
      blockedReason: () => {
        if (!getSpeakFirst()) return 'speak_off'
        if (dndRef.current?.call) return 'in_call'
        if (dndRef.current?.dnd === true) return 'dnd'
        if (micDeniedRef.current) return 'no_mic'
        return ''
      },
      send: (frame) => sendDisplay(frame),
    })
  }
  useEffect(() => () => talkRef.current?.dispose(), [])
  // The microphone refused for this site: a talk could not hear the answer here.
  useEffect(() => watchPermission('microphone', (state) => { micDeniedRef.current = state === 'denied' }), [])
  // Whatever kept this screen busy just ended: a waiting talk starts now, not on its next look.
  useEffect(() => { talkRef.current?.poke() }, [voiceState, voicePhase, ttsSpeaking, micPhase])

  // Nandi's clips playing on this screen (speak tool) count as her talking.
  useEffect(() => onClipTalking(setClipSpeaking), [])

  // The globe moves with her voice; a clip's level isn't measured, so while
  // only a clip talks it gets a gentle, speech-like motion instead.
  useEffect(() => {
    if (!clipSpeaking || ttsSpeaking) return undefined
    let raf = 0
    const t0 = performance.now()
    const tick = (now) => {
      const t = (now - t0) / 1000
      voiceLevelRef.current = 0.22 + 0.12 * Math.sin(t * 7.3) * Math.sin(t * 2.1 + 1)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); voiceLevelRef.current = 0 }
  }, [clipSpeaking, ttsSpeaking])

  // ── Chat socket ────────────────────────────────────────
  useEffect(() => {
    onConnectionChange((val) => setConnected(val))

    // An expired or invalid token used to produce an endless reconnect loop.
    // Send the user back to login instead.
    onAuthFailure(() => {
      localStorage.removeItem('user_token')
      onLogout()
    })

    onMessage((data) => {
      const timers = replyTimersRef.current

      // The request this frame is about. Current servers quote request_id
      // back. Older ones send none, so their frame goes to the newest
      // placeholder still waiting. A frame that names a request is never
      // redirected to another one.
      const requestId = data.request_id || [...timers.keys()].pop()

      // Progress: the server is still on it. Show what it is doing and restart
      // that request's timeout.
      if (data.type === 'progress') {
        if (!timers.has(requestId)) return   // answered, timed out or cleared
        armReplyTimer(requestId)
        setMessages(prev => {
          const i = findPending(prev, requestId)
          if (i < 0) return prev
          const next = [...prev]
          next[i] = { ...prev[i], progress: asText(data.message) }
          return next
        })
        return
      }

      // Any other typed frame is not an answer (stream deltas — `delta`,
      // `speech_delta` — included). Untyped ones come from older servers, and
      // are an answer only if they carry a response or an error.
      if (data.type && data.type !== 'response') return
      // Two outputs: `response` is what is shown (it may be long — a story, a
      // list), `speech` the short line Nandi says. An older brain sends only
      // `response`, and then the whole of it is read out, as before. A stray
      // <speak>…</speak> block in the text is never shown.
      const { display, speech: blockSpeech } = splitSpeak(asText(data.response_text))
      const speech = stripEmotionTag(asText(data.speech) || blockSpeech).trim()
      // A reply may open with an emotion tag ("[calm] ") meant for the speech
      // voice. It is never shown; speak() turns it into the voice's emotion.
      const spoken = speech || display
      const text = stripEmotionTag(display).trim() || speech
      if (!data.type && !text && !data.error) return

      clearReplyTimer(requestId)

      const errors = Array.isArray(data.errors) ? data.errors.map(toProblem) : []
      const replyText = text || asText(data.error) ||
        (errors.length ? 'Something went wrong — details below.' : 'The server sent an empty reply.')
      const panel = needsPanel(replyText, errors)
      const reply = {
        role: 'ai',
        id: `answer-${requestId || Date.now()}`,
        text: replyText,
        ts: Date.now(),
        isError: data.status === 'error' || (!text && !!data.error),
        // Rendered as markdown even when it is an error; the client's own
        // notices (timeout, offline) are not.
        fromServer: true,
        errors,
        panel,
        // What a thumbs-up / thumbs-down on this answer points at.
        feedbackRef: typeof requestId === 'string' ? requestId : '',
      }

      setMessages(prev => {
        const i = findPending(prev, requestId)
        if (i < 0) return [...prev, reply]
        const next = [...prev]
        next[i] = reply
        return next
      })
      // The subtitles carry what Nandi says. A long answer is in its window,
      // so for it they show the spoken line (or, from an older brain, the
      // answer's first sentence); a short one is shown whole.
      setCaption(c => ({
        key: Date.now(), echo: c?.echo, isError: reply.isError,
        text: panel ? (speech || firstSentence(replyText)) : replyText, short: panel,
      }))

      if (spoken.trim() && ttsEnabledRef.current && !voiceEngagedRef.current) say(spoken)
    })

    ensureConnection()
  }, [onLogout, armReplyTimer, clearReplyTimer, say])

  // ── Windows that leave by themselves, or on request ─────
  // A new turn (typed, dictated, or a voice-mode turn) retires the answer and
  // notification cards still up from before: the new answer takes their
  // place. Snapshots and files stay for that turn — a follow-up ("what does
  // this bill say?") still needs them — and go when a newer turn brings
  // pictures or files of its own, when their own time runs out, or on request.
  // Windows the user is holding (hovered, moved, maximised) stay until let go.
  const turnStartRef = useRef(0)
  const newTurn = useCallback(() => {
    turnStartRef.current = Date.now()
    const ids = itemsRef.current.filter(i => i.type === 'answer' || i.type === 'notification').map(i => i.id)
    if (ids.length) stageRef.current?.expire(ids)
  }, [])

  // "Remove this image", "close that card": the brain's screen__close tool.
  //   front        the window on top (never a live camera or mic view)
  //   last_answer / answers, last_image / images, files, notifications
  //   all          everything except live views (like Clear)
  //   file_ids     the windows showing those files
  const closeCards = useCallback((what, fileIds = []) => {
    const list = itemsRef.current
    const isLive = (i) => i.type === 'vision' && isLiveBox(i.data)
    const isImage = (i) => i.type === 'vision' && isImageBox(i.data)
    const isFile = (i) => i.type === 'vision' && i.data.type === 'file'
    const newest = (arr) => (arr.length ? [arr.reduce((a, b) => (b.at >= a.at ? b : a))] : [])
    const pick = fileIds.length
      ? list.filter(i => i.type === 'vision' && (fileIds.includes(i.data.fileId) || fileIds.includes(i.data.file?.file_id)))
      : []
    switch (what) {
      case 'front': {
        const byId = new Map(list.map(i => [i.id, i]))
        const order = stageRef.current?.order() || []
        const top = [...order].reverse().map(id => byId.get(id)).find(i => i && !isLive(i))
        if (top) pick.push(top)
        break
      }
      case 'last_answer': pick.push(...newest(list.filter(i => i.type === 'answer'))); break
      case 'answers': pick.push(...list.filter(i => i.type === 'answer')); break
      case 'last_image': pick.push(...newest(list.filter(isImage))); break
      case 'images': pick.push(...list.filter(isImage)); break
      case 'files': pick.push(...list.filter(isFile)); break
      case 'notifications': pick.push(...list.filter(i => i.type === 'notification')); break
      case 'all': pick.push(...list.filter(i => !isLive(i))); break
      default:
    }
    const ids = [...new Set(pick.map(i => i.id))]
    if (ids.length) stageRef.current?.close(ids)
  }, [])

  // "Open" in the transcript: the answer's (or notification's) card comes back with a fresh time.
  const reopenAnswer = useCallback((m) => {
    if (!m?.id) return
    setHidden(prev => {
      if (!prev.has(m.id)) return prev
      const next = new Set(prev)
      next.delete(m.id)
      return next
    })
    setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, reopenedAt: Date.now() } : x)))
    stageRef.current?.touch(m.id)
    setTimeout(() => stageRef.current?.focus(m.id), 60)
  }, [])

  // The recent conversation the brain keeps (Postgres), so answers that left
  // the screen — or are from an earlier visit — can be read and opened again.
  useEffect(() => {
    let cancelled = false
    loadRecentConversation().then((list) => {
      if (cancelled || !list.length) return
      setMessages(prev => {
        const have = new Set(prev.map(m => m.id).filter(Boolean))
        const add = list.filter(m => !have.has(m.id))
        return add.length ? [...add, ...prev] : prev
      })
    })
    return () => { cancelled = true }
  }, [])

  // ── Cards, live jobs, devices and events (brain display channel) ─────
  useEffect(() => onUiFrame((f) => {
    switch (f.action) {
      case 'ui_snapshot':
        setCapDevices(f.devices && typeof f.devices === 'object' ? f.devices : {})
        setMessages(prev => {
          let next = prev
          for (const p of (Array.isArray(f.prompts) ? f.prompts : [])) {
            if (!next.some(m => m.role === 'prompt' && m.id === p.id)) next = insertCard(next, promptMessage(p))
          }
          for (const a of (Array.isArray(f.activities) ? f.activities : [])) next = applyActivity(next, a)
          // Cards that closed while this screen was disconnected.
          const open = new Set((f.prompts || []).map(p => p.id))
          return next.map(m => (m.role === 'prompt' && (m.status === 'open' || m.status === 'sent') && !open.has(m.id))
            ? { ...m, status: 'expired' } : m)
        })
        break
      case 'ui_disconnected':
        setCapDevices({})
        break
      case 'devices':
        setCapDevices(prev => ({ ...prev, [asText(f.domain)]: Array.isArray(f.devices) ? f.devices : [] }))
        break
      case 'prompt':
        setMessages(prev => (prev.some(m => m.role === 'prompt' && m.id === f.id) ? prev : insertCard(prev, promptMessage(f))))
        // Live's task waits for this card: Live says once that it needs his OK.
        if (liveOnRef.current) liveRef.current.needsYou(asText(f.title) || asText(f.message), true)
        break
      case 'prompt_closed':
        setMessages(prev => prev.map(m => (m.role === 'prompt' && m.id === f.id ? { ...m, status: asText(f.outcome) || 'closed' } : m)))
        if (liveOnRef.current) liveRef.current.needsYou('', false)
        break
      case 'prompt_invalid':
        setMessages(prev => prev.map(m => (m.role === 'prompt' && m.id === f.id ? { ...m, status: 'invalid' } : m)))
        break
      case 'activity': {
        // A job is alive: keep the reply that is waiting on it from timing out.
        const pending = [...replyTimersRef.current.keys()].pop()
        if (pending && f.state === 'running') armReplyTimer(pending)
        setMessages(prev => applyActivity(prev, f))
        break
      }
      case 'activity_stop_ack':
        if (!f.stopped) {
          setMessages(prev => prev.map(m => (m.role === 'activity' && m.id === f.id ? { ...m, stopping: false } : m)))
        }
        break
      case 'notification':
      case 'notifications': {
        // One pushed live, or the unread ones that arrived while this screen
        // was away (sent on connect). Shown here, so marked read.
        const items = (f.action === 'notification' ? [f.notification] : (Array.isArray(f.items) ? f.items : []))
          .filter(n => n && typeof n === 'object')
        if (!items.length) break
        const notes = items.map(notificationMessage).reverse()
        setMessages(prev => notes.reduce((list, n) => (list.some(m => m.id === n.id) ? list : insertCard(list, n)), prev))
        const alert = notes.some(n => n.level === 'error')
        playChime(alert ? 'alert' : 'info')
        if (notes.length === 1) toast(notes[0].title, firstSentence(notes[0].body, 160), notes[0].level === 'error' ? 'alert' : undefined)
        else toast(`${notes.length} notifications`, 'arrived while this screen was away')
        // Who reads a live one out (a backlog is never read out). A brain that
        // knows where the owner is says so in the notification itself:
        //   speak: true   this screen is the one voice for it — also with
        //                 "read answers aloud" off; it waits if Nandi is busy
        //                 (listen: true → then open the wake-word window);
        //   speak: false  another device says it, or nobody may: card and chime only.
        // An older brain sends neither, and then the old rule holds: with
        // voice on, it is read out after the chime unless Nandi is already
        // speaking — its `speech` line, or its first sentence.
        const speakHere = f.action === 'notification' ? items[0].speak : false
        if (speakHere === true) {
          queueAlert(asText(items[0].speech).trim() || notes[0].title, items[0].listen === true)
        } else if (f.action === 'notification' && speakHere !== false
            && ttsEnabledRef.current && !isSpeechBusy() && !voiceEngagedRef.current) {
          const spoken = asText(items[0].speech).trim() || firstSentence(notes[0].body || notes[0].title, 240)
          if (spoken) setTimeout(() => { if (!isSpeechBusy() && !voiceEngagedRef.current) say(spoken) }, 900)
        }
        // The desktop app with its window away: a system notification too.
        if (isDesktop && f.action === 'notification' && !appInFront() && typeof Notification !== 'undefined') {
          try {
            const n = new Notification(notes[0].title || 'Nandi', { body: firstSentence(notes[0].body, 200), icon: '/logo.png', silent: true })
            n.onclick = () => desktop.showMain()
          } catch { /* notifications unavailable */ }
        }
        markNotificationsRead(notes.map(n => n.notificationId).filter(Boolean)).catch(() => {})
        break
      }
      case 'tasks_changed': {
        // A task was created, changed or ran. The Tasks tab follows; a new one
        // is confirmed here so the user sees what was set up and when it runs.
        setTasksVersion(v => v + 1)
        if (f.change === 'created' && f.task) {
          toast(`Scheduled · ${f.task.title}`, `${scheduleText(f.task)} · ${waitingText(f.task)}`, undefined,
            { label: 'View tasks', onSelect: () => { setConsoleTab('tasks'); setConsoleOpen(true) } })
        }
        break
      }
      case 'routines_changed':
        // A routine was saved by voice, run, switched off or deleted. The
        // Routines tab follows; nothing is announced, because the reply the
        // user is already reading says what happened.
        setRoutinesVersion(v => v + 1)
        break
      case 'close_cards':
        closeCards(asText(f.what), Array.isArray(f.file_ids) ? f.file_ids.map(asText).filter(Boolean) : [])
        break
      case 'navigate':
      case 'ui_set': {
        // The brain drives this screen: its screen__control tool ("open my
        // tasks", "dark mode"), or a script on POST /api/clients/{id}/control.
        // A view or setting this build does not know is ignored, not an error.
        const ctl = normalizeUiControl(f)
        if (ctl) uiControlRef.current?.(ctl)
        else console.warn('[client-ctrl] ignored UI frame', f)
        break
      }
      case 'event': {
        const ev = eventMessage(f)
        setMessages(prev => insertCard(prev, ev))
        toast(`${cardLabel(ev)} · ${ev.title}`, ev.text === ev.title ? '' : ev.text.slice(ev.title.length + 3))
        break
      }
      // Talk mode: a line for this device to say and listen after; its cancel; its end.
      case 'talk_say':
        if (serverHas('talk')) talkRef.current?.say(f)
        break
      case 'talk_cancel':
        talkRef.current?.cancel(f)
        break
      case 'talk_closed': {
        talkRef.current?.closed(f)
        // The card says how it ended ("Answered on Phone"); "Got it" goes.
        const outcome = { outcome: asText(f.outcome), by: asText(f.by), via: asText(f.via), at: Date.now() }
        const nid = asText(f.notification_id)
        const tid = asText(f.talk_id)
        setMessages(prev => prev.map(m => (m.role === 'notification'
          && ((nid && m.notificationId === nid) || (tid && m.talkId === tid)) ? { ...m, talkOutcome: outcome } : m)))
        break
      }
      default:
    }
  }), [armReplyTimer, toast, say, closeCards, queueAlert])

  const handlePromptAnswer = useCallback((id, action, content) => {
    const sent = sendDisplay({ type: 'prompt_answer', id, action, content: content || {} })
    setMessages(prev => prev.map(m => (m.role === 'prompt' && m.id === id ? { ...m, status: sent ? 'sent' : 'not sent' } : m)))
  }, [])

  const handleStopTask = useCallback((item) => {
    if (!sendDisplay({ type: 'activity_stop', id: item.id })) return
    setMessages(prev => prev.map(m => (m.role === 'activity' && m.id === item.id ? { ...m, stopping: true } : m)))
  }, [])

  // A thumbs-up / thumbs-down on an answer or a notification card: one frame to
  // the brain (it learns from it and sends no reply). What was sent stays on
  // the message, so the card still shows it when it is opened again.
  const handleFeedback = useCallback((m, verdict, note) => {
    const about = m.role === 'notification'
      ? { ref: m.notificationId, kind: 'notification' }
      : { ref: m.feedbackRef, kind: 'answer' }
    if (!sendFeedback({ ...about, verdict, note })) return false
    setMessages(prev => prev.map(x => (x.id === m.id ? { ...x, feedback: verdict } : x)))
    return true
  }, [])

  // ── Sending ────────────────────────────────────────────
  const handleSend = useCallback((text, attachments) => {
    if (!text && attachments.length === 0) return
    stopSpeech()
    setAmbient(false)
    newTurn()

    // Sent first, because the placeholder needs the request id that the
    // server's progress frames and answer will quote back.
    const { status, requestId } = sendMessage(text, attachments)

    setMessages(prev => [
      ...prev,
      { role: 'user', text: text || '(file attachment)', ts: Date.now(),
        attachments: attachments.length > 0 ? attachments : undefined },
      { role: 'ai', text: '', thinking: true, requestId, progress: '', ts: Date.now() },
    ])
    setCaption({ key: Date.now(), echo: text || 'Sent a file', text: '', short: true })

    if (status === 'offline') {
      // Nothing is going to reconnect by itself, so say so now rather than
      // showing a placeholder that can never resolve.
      failPending(requestId, 'Not connected — your message was not sent. Sign in again and retry.')
      return
    }
    armReplyTimer(requestId)
  }, [armReplyTimer, failPending, newTurn])

  // "Change something…" on a plan card is an ordinary chat message: the brain
  // makes a new plan, sends a new card and closes the old one.
  const handlePlanChange = useCallback((text) => {
    handleSend(`Change the plan: ${text}`, [])
  }, [handleSend])

  const clearConversation = useCallback(() => {
    setMessages([])
    setCaption(null)
    clearAllReplyTimers()
  }, [clearAllReplyTimers])

  // A frame from a vision panel goes through the normal upload pipeline, so it
  // appears as an attachment chip above the bar exactly like a dropped file.
  const handleVisionCapture = useCallback((file) => {
    window.dispatchEvent(new CustomEvent('nandi-drop-files', { detail: [file] }))
    setTimeout(() => chatInputRef.current?.focus(), 50)
  }, [])

  // ── Voice mode ─────────────────────────────────────────
  // By hand (the chat bar, the menu, the palette, Ctrl+H, `navigate voice`) it
  // cuts Nandi off and leaves the clock screen; already open (kept on, asleep),
  // it wakes her instead. `auto` — exactly `true`, the chat bar passes its click
  // event — is the desktop app or "Keep voice mode on" starting it by itself
  // (the page shown again, a retry after an error): then what she is saying and
  // the clock screen stay, and in a browser the session starts without a beep.
  const openVoice = useCallback((auto) => {
    if (micPhaseRef.current !== 'idle') return   // dictation has the microphone
    if (liveOnRef.current) {                     // Live already listens here: one ear at a time
      if (auto !== true) toast('Live is on', 'Nandi already hears you through Live. Turn Live off for voice mode.')
      return
    }
    const byItself = auto === true
    if (voiceOpenRef.current) {
      if (!byItself) window.dispatchEvent(new Event(VOICE_WAKE_EVENT))
      return
    }
    voiceOpenRef.current = true           // now, not after the next commit: no reply may start speaking in between
    if (!alwaysVoiceRef.current) voiceEngagedRef.current = true
    if (!byItself) {
      stopSpeech()
      setAmbient(false)
    }
    voiceLevelRef.current = 0
    setKeepPaused(false)                  // wanted again (matters only with "Keep voice mode on")
    setVoiceQuiet(byItself && !isDesktop)
    setVoiceState('connecting')
    setVoiceOpen(true)
  }, [toast])

  const closeVoice = useCallback(() => {
    voiceOpenRef.current = false
    voiceEngagedRef.current = false
    setVoiceOpen(false)
    setVoiceState('idle')
    voiceLevelRef.current = 0
  }, [])

  // The desktop app: pausing is a setting the app keeps (tray, Ctrl+H, the top
  // bar, `nandi --pause` all change the same one). Voice mode follows it.
  const setListening = useCallback((on) => {
    setDesktopPaused(!on)
    setDesktopSetting('paused', !on)
  }, [])
  // End (the voice panel, Ctrl+H, the menu): in the desktop app it pauses
  // listening; in a browser it ends voice mode — and with "Keep voice mode on"
  // it then stays ended until it is started again by hand, or the page reloads.
  const endVoice = useCallback(() => {
    if (isDesktop) { setListening(false); return }
    setKeepPaused(true)
    closeVoice()
  }, [setListening, closeVoice])

  // The Live button (top bar, the desktop tray, Ctrl+Alt+L). On: voice mode
  // closes and Nandi stops talking here, so there is one voice; Live takes this
  // page's mic and sign-in. A key missing: its settings open instead. Off: Live
  // stops listening (tasks already given still finish).
  const setLive = useCallback((on) => {
    const client = liveRef.current
    if (!on) { client.stop(); return }
    if (client.getState().on && !client.getState().tap) return
    if (liveKeysMissing().length) {
      setSettingsFocus('live')
      setSettingsOpen(true)
      return
    }
    liveOnRef.current = true
    if (voiceOpenRef.current) closeVoice()
    stopSpeech()
    try { sessionStorage.setItem(LIVE_KEY, '1') } catch { /* storage blocked */ }
    client.start()
  }, [closeVoice])
  const toggleLive = useCallback(() => setLive(!liveRef.current.getState().on), [setLive])
  const liveMicBlocked = useCallback(() => (liveOnRef.current ? 'Live is on: Nandi already hears you through Live.' : ''), [])

  // Nandi's level only: VoiceMode keeps the user's for its own dotted wave.
  const handleVoiceLevel = useCallback((amplitude) => { voiceLevelRef.current = Math.min(1, amplitude) }, [])

  // What was heard and what Nandi is saying, as subtitles.
  const handleVoiceCaption = useCallback(({ user, bot }) => {
    setVoiceLive({ user: user || '', bot: bot || '' })
    if (!user && !bot) return
    setCaption({ key: Date.now(), echo: user, text: bot, short: true })
  }, [])

  const handleVoicePhase = useCallback((phase, until) => {
    setVoicePhase(phase)
    setVoicePhaseUntil(until || 0)
  }, [])

  // A finished voice exchange. It went through the audio server's own brain
  // socket, so the chat socket never saw it — it is added to the transcript here.
  // `reply` is what the brain showed (it may be long, like a story); only its
  // short spoken line was said, so a long one opens in its own window.
  // `id` is the turn's request id at the brain: what feedback on the answer points at.
  const handleVoiceTurn = useCallback(({ id, user, reply, status }) => {
    // Another device of his answered the same "Hey Nandi" (the brain's wake referee): it shows the
    // turn, this one shows nothing.
    if (status === 'duplicate') return
    const ts = Date.now()
    const added = []
    if (user) added.push({ role: 'user', text: user, ts, voice: true })
    if (reply) {
      added.push({ role: 'ai', id: `voice-${ts}`, text: reply, ts, voice: true, fromServer: true,
                   isError: status === 'error', errors: [], panel: needsPanel(reply, []),
                   feedbackRef: typeof id === 'string' ? id : '' })
    }
    if (added.length) setMessages(prev => [...prev, ...added])
    setLastVoiceTurn({ at: ts, user: user || '', reply: reply || '', status })
  }, [])

  // ── Live audio streams ─────────────────────────────────
  const listenToStream = useCallback((stream) => {
    vision.openAudioStream(stream.id, stream.name ? `${stream.name} (live)` : stream.id)
    setStreamsOpen(false)
  }, [vision])

  const stopMicShare = useCallback(() => {
    micShareRef.current?.stop?.()
    micShareRef.current = null
  }, [])

  const toggleMicShare = useCallback(async (next) => {
    stopMicShare()
    if (!next) {
      setMicShare({ on: false, busy: false, error: '' })
      return
    }
    // Stands for this attempt until it is replaced or stopped; anything that
    // arrives for an older attempt is dropped.
    const attempt = { stop: null }
    micShareRef.current = attempt
    const current = () => micShareRef.current === attempt
    const lost = (message) => {
      if (!current()) return
      stopMicShare()
      setMicShare({ on: false, busy: false, error: message })
    }
    setMicShare({ on: true, busy: true, error: '' })
    try {
      const share = await publishMic(micStreamId(), `${getDeviceName()} mic`, {
        onState: (state) => {
          if (state === 'failed') lost('The microphone stream dropped. Turn sharing on again to reconnect.')
          else if (state === 'ended') lost('The microphone stopped (unplugged, or access was withdrawn).')
        },
      })
      if (!current()) {
        share.stop()
        return
      }
      attempt.stop = share.stop
      setMicShare({ on: true, busy: false, error: '' })
    } catch (err) {
      if (!current()) return
      micShareRef.current = null
      const denied = err?.name === 'NotAllowedError'
      setMicShare({
        on: false,
        busy: false,
        error: denied
          ? 'Microphone blocked. Allow mic access for this site, then try again.'
          : err?.userMessage || `Could not share the microphone: ${err?.message || 'unknown error'}`,
      })
    }
  }, [stopMicShare])

  // A broadcast must not outlive the signed-in view.
  useEffect(() => stopMicShare, [stopMicShare])

  // ── Settings ───────────────────────────────────────────
  const setTts = useCallback((next) => {
    localStorage.setItem('nandi_tts_enabled', next)
    if (!next) stopSpeech()
    setTtsEnabled(next)
  }, [])

  const handleShowLogsChange = useCallback((next) => {
    localStorage.setItem('nandi_show_logs', next)
    setShowLogs(next)
  }, [])

  const changeAmbientDelay = useCallback((seconds) => setAmbientDelayState(setAmbientDelay(seconds)), [])

  // "Nandi may speak first": off, nothing still waiting is read out, and the
  // brain hears at once (can_speak) so it speaks somewhere else.
  const changeSpeakFirst = useCallback((next) => {
    setSpeakFirst(!!next)
    setSpeakFirstState(!!next)
    if (!next) alertsRef.current.queue = []
    refreshPresence()
  }, [])

  // "Keep voice mode on" (browsers only; the desktop app always listens). It
  // cannot be switched on without the wake word, like its switch in Settings.
  // Switched off, the sleeping session it was keeping goes too.
  const changeVoiceKeep = useCallback((next) => {
    if (isDesktop || (next && !getWakeEnabled())) return
    setVoiceKeep(!!next)
    setVoiceKeepState(!!next)
    if (next) setKeepPaused(false)
    else if (voiceOpenRef.current && !voiceEngagedRef.current) closeVoice()
  }, [closeVoice])

  // The wake word was switched in Settings. Off, voice mode is no longer kept
  // on, so a session sleeping out of sight ends (it could not be woken by voice).
  const handleWakeChange = useCallback((on) => {
    setWakeOn(!!on)
    if (on) setKeepPaused(false)
    else if (!isDesktop && voiceOpenRef.current && !voiceEngagedRef.current) closeVoice()
  }, [closeVoice])

  const setTheme = useCallback((key) => setThemeState(applyTheme(key)), [])
  const setScheme = useCallback((key) => setSchemeState(applyScheme(key)), [])
  const cycleTheme = useCallback(() => {
    const keys = Object.keys(THEMES)
    setThemeState(prev => applyTheme(keys[(keys.indexOf(prev) + 1) % keys.length]))
  }, [])

  // Camera failures used to be an inline notice in the vision column.
  useEffect(() => {
    if (!vision.cameraError) return
    toast('Camera', vision.cameraError, 'alert')
    vision.clearCameraError()
  }, [vision.cameraError, vision.clearCameraError, toast])

  // ── What is on screen ──────────────────────────────────
  const setAspect = useCallback((id, ratio) => {
    setAspects(prev => (Math.abs((prev[id] || 0) - ratio) < 0.01 ? prev : { ...prev, [id]: ratio }))
  }, [])

  // Everything on the stage, as window descriptors. An unchanged window keeps
  // the same descriptor object, so only windows that changed re-render.
  const items = useStageItems({ boxes: vision.boxes, aspects, messages, hidden })

  // "Got it" on a card Nandi says (or said) out loud: the brain closes the talk
  // everywhere, and a line still playing or listening here stops at once.
  const handleTalkAck = useCallback((msg) => {
    if (!msg?.talkId) return
    const sent = sendDisplay({ type: 'talk_ack', talk_id: msg.talkId })
    if (sent) talkRef.current?.ackedHere(msg.talkId)
    setMessages(prev => prev.map(m => (m.id === msg.id ? { ...m, talkAck: sent ? 'sent' : 'failed' } : m)))
  }, [])

  // A window's body. Every handler here is stable, so this function is too,
  // and a window's body is rebuilt only when its own item changes.
  const renderBody = useCallback((item) => {
    const m = item.data
    switch (item.type) {
      case 'vision': return <VisionBox box={m} onCapture={handleVisionCapture} onAspect={setAspect} />
      case 'plan': return <PlanCard msg={m} onAnswer={handlePromptAnswer} onChange={handlePlanChange} />
      case 'prompt': return <PromptCard msg={m} onAnswer={handlePromptAnswer} />
      case 'job': return <ActivityCard item={m} onStop={handleStopTask} />
      case 'notification': return <NotificationCard msg={m} onFeedback={handleFeedback} onTalkAck={handleTalkAck} />
      case 'answer': return <AnswerCard msg={m} onFeedback={handleFeedback} />
      default: return null
    }
  }, [handleVisionCapture, handlePromptAnswer, handlePlanChange, handleStopTask, setAspect, handleFeedback, handleTalkAck])

  // On the stage. While the desktop pop-up shows a window's content, the stage
  // shows a placeholder instead (one player, one stream at a time).
  const renderContent = useCallback((item) => {
    if (popupIds.has(item.id)) return <div className="stage-elsewhere">Showing in the pop-up</div>
    if (item.type === 'vision' && item.data.autoplay && shownInPopupRef.current.has(item.id)) {
      return renderBody({ ...item, data: quiet(item.data) })
    }
    return renderBody(item)
  }, [renderBody, popupIds])

  const handlePopupShowing = useCallback((ids) => {
    ids.forEach(id => shownInPopupRef.current.add(id))
    setPopupIds(prev => (sameIds(prev, ids) ? prev : ids))
  }, [])

  // Closing a window: a vision box goes from the boxes, a card from the stage
  // (it stays in the transcript). Read through a ref so the function is stable.
  const boxesRef = useRef(vision.boxes)
  boxesRef.current = vision.boxes
  const itemsRef = useRef(items)
  itemsRef.current = items
  const visionClose = vision.close
  const visionCloseAll = vision.closeAll
  const closeCard = useCallback((id) => {
    if (boxesRef.current.some(b => b.id === id)) visionClose(id)
    else setHidden(prev => new Set(prev).add(id))
  }, [visionClose])

  const clearStage = useCallback(() => {
    visionCloseAll()
    setHidden(prev => new Set([...prev, ...itemsRef.current.map(c => c.id)]))
  }, [visionCloseAll])

  // A newer turn's pictures, files or clips replace the ones from before it.
  useEffect(() => {
    const since = turnStartRef.current
    if (!since) return
    const media = vision.boxes.filter(b => !isLiveBox(b))
    if (!media.some(b => b.at >= since)) return
    const older = media.filter(b => b.at < since).map(b => b.id)
    if (older.length) stageRef.current?.expire(older)
  }, [vision.boxes])

  // A voice-mode turn is a new turn too.
  useEffect(() => { if (voiceOpen && voiceState === 'thinking') newTurn() }, [voiceOpen, voiceState, newTurn])

  // ── The desktop app ────────────────────────────────────
  // Its settings (paused?), its commands (tray, shortcut, `nandi --wake`) and
  // whether its window is in front (then Nandi answers here, not in the pop-up).
  const wakeFromDesktop = useCallback(() => {
    if (desktopPausedRef.current) {
      pendingWakeRef.current = true
      setDesktopPaused(false)
      setDesktopSetting('paused', false)
      return
    }
    if (voiceOpenRef.current && voiceCtlRef.current) window.dispatchEvent(new Event(VOICE_WAKE_EVENT))
    else pendingWakeRef.current = true        // still connecting: wake as soon as it can
  }, [])

  useEffect(() => {
    if (!isDesktop) return undefined
    let alive = true
    const refresh = () => getDesktopSettings().then((snap) => {
      if (!alive || !snap) return
      setDesktopPaused(!!snap.settings.paused)
      setAutoPaused(!!snap.settings.pauseWhenMicBusy && !!snap.status.micBusy)
    })
    refresh()
    const offCommand = onDesktopCommand((c) => {
      switch (c?.command) {
        case 'settings': refresh(); break
        case 'wake': wakeFromDesktop(); break
        case 'mic-busy': setAutoPaused(!!c.busy); break
        case 'restart-voice': if (voiceOpenRef.current) closeVoice(); break     // the effect below opens it again
        case 'speak': changeSpeakFirst(!!c.on); break                            // the tray's Speak switch
        case 'live': setLive(typeof c.on === 'boolean' ? c.on : !liveRef.current.getState().on); break  // tray, Ctrl+Alt+L
        default:
      }
    })
    const offWindow = onWindowState((st) => setAppFront(st.visible && st.focused))
    setAppFront(appInFront())
    return () => { alive = false; offCommand(); offWindow() }
  }, [wakeFromDesktop, closeVoice, changeSpeakFirst, setLive])

  // Do Not Disturb as the app sees it (talk mode sends no talk here meanwhile):
  // GNOME's switch, or another app using the mic (a call). An older app says nothing.
  useEffect(() => {
    if (!isDesktop) return undefined
    let alive = true
    getDesktopDnd().then((d) => { if (alive && d && typeof d === 'object') setDesktopDnd(d) })
    const off = onDesktopDnd((d) => setDesktopDnd(d && typeof d === 'object' ? d : null))
    return () => { alive = false; off() }
  }, [])

  // "Keep voice mode on" (a browser) needs two things the desktop app does not:
  // the microphone already allowed — it is never asked for from here — and the
  // page on screen. A hidden phone page is suspended, and its session would
  // hold a slot on the audio server for nothing: it is closed as the page
  // hides and comes back when the page shows again.
  useEffect(() => {
    if (!keepOn) return undefined
    return watchPermission('microphone', (state) => setMicGranted(state === 'granted'))
  }, [keepOn])
  useEffect(() => {
    if (!keepOn) return undefined
    const onVisibility = () => {
      if (document.hidden && voiceOpenRef.current) {
        // Closed and reported now, inside the event: the page may not run again
        // until it is shown. "Hidden" goes in the same step as the close, or the
        // effect below would see a closed session on a visible page and reopen it.
        try {
          flushSync(() => { setPageVisible(false); closeVoice() })
        } catch (err) {
          console.warn('[voice] closing as the page hides:', err)
        }
        setPresence({ voice: 'off', can_listen: false, hold: false })
      }
      setPageVisible(!document.hidden)
    }
    setPageVisible(!document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [keepOn, closeVoice])

  // Voice mode is on whenever listening isn't paused (the desktop app); in a
  // browser that keeps it on, while the page shows, the microphone is allowed
  // and it was not ended by hand. A browser's session is never closed from
  // here: that is End, or the page hiding (above).
  const voiceShouldRun = !liveUi.on && (isDesktop
    ? desktopPaused === false && !autoPaused
    : keepOn && micGranted && pageVisible && !keepPaused)
  useEffect(() => {
    if (!alwaysVoice) return
    if (voiceShouldRun && !voiceOpen && micPhase === 'idle') openVoice(true)
    else if ((isDesktop || liveUi.on) && !voiceShouldRun && voiceOpen) closeVoice()
  }, [alwaysVoice, voiceShouldRun, voiceOpen, micPhase, openVoice, closeVoice, liveUi.on])

  // A wake that came while it was paused or still connecting.
  useEffect(() => {
    if (!pendingWakeRef.current || voicePhase !== PHASE.SLEEPING) return
    pendingWakeRef.current = false
    window.dispatchEvent(new Event(VOICE_WAKE_EVENT))
  }, [voicePhase])

  // Voice stopped with an error nobody sees (the panel is hidden): try again later.
  useEffect(() => {
    if (!alwaysVoice || !voiceOpen || voiceState !== 'error') return undefined
    const t = setTimeout(() => { if (voiceOpenRef.current) closeVoice() }, VOICE_RETRY_MS)
    return () => clearTimeout(t)
  }, [alwaysVoice, voiceOpen, voiceState, closeVoice])

  // ── What the brain is told about this screen (lib/presence.js) ──
  // Voice here is off, asleep, listening or speaking; "can listen" = a voice
  // session is connected with its wake word (or its open mic) armed, not muted;
  // "hold" = a conversation is awake, so this screen may not speak first now.
  const voiceWord = voiceWordOf(voiceOpen, voiceState, voicePhase)
  const canListen = (voiceWord === 'asleep' || voiceWord === 'listening') && !voiceMuted
  useEffect(() => {
    setPresence({ voice: voiceWord, can_listen: canListen, hold: voiceAwake })
  }, [voiceWord, canListen, voiceAwake])
  // Talk mode also hears this device's Listen switch (voice mode on and not muted; the
  // desktop app: listening not paused) and Do Not Disturb (the desktop app only).
  const listenOn = (isDesktop ? desktopPaused === false : voiceOpen) && !voiceMuted
  const dndOn = !!desktopDnd && (desktopDnd.dnd === true || desktopDnd.call === true)
  useEffect(() => {
    setPresence({ listen_on: listenOn, dnd: dndOn })
  }, [listenOn, dndOn])
  useEffect(() => () => setPresence({ voice: 'off', can_listen: false, hold: false }), [])
  useEffect(() => {
    setSoundNeedsTap(needsTap())          // a tap between the first render and this is not missed
    return onNeedsTap(setSoundNeedsTap)
  }, [])

  // "Tap once so Nandi can speak": the tap itself is what the browser wanted;
  // a voice session whose sound was held back is let through as well.
  const unlockSound = useCallback(() => {
    voiceCtlRef.current?.resumeAudio?.()
    refreshPresence()
  }, [])

  // The tray icon and the "lower other sounds" follow this.
  useEffect(() => {
    if (!isDesktop) return
    reportDesktopState({
      phase: voiceOpen ? voicePhase : null,
      voice: voiceOpen ? voiceState : 'off',
      paused: !!desktopPaused,
      autoPaused: !desktopPaused && autoPaused,
      connected,
      speakOn: speakFirst,        // the tray's Speak switch shows it
      talk: talkOn,               // the app then watches for calls (another app using the mic)
      live: liveUi.on,            // the tray's Live switch shows it
      liveListening: liveUi.listening,
      liveDown: false,            // Live runs in this page now: there is no PC service to be down
    })
  }, [voiceOpen, voicePhase, voiceState, desktopPaused, autoPaused, connected, speakFirst, talkOn, liveUi.on, liveUi.listening])

  const openAppAt = useCallback((itemId) => {
    desktop?.showMain()
    if (itemId) setTimeout(() => stageRef.current?.focus(itemId), 150)
  }, [])
  const popupSend = useCallback((text) => !!voiceCtlRef.current?.sendText(text), [])
  const popupWake = useCallback(() => window.dispatchEvent(new Event(VOICE_WAKE_EVENT)), [])

  const hasItems = items.length > 0
  const narrow = useNarrow()
  const stageMode = useHeld(hasItems, DOCK_HOLD_MS)

  // Opening a stream that is already on screen brings its window to the front.
  const visionOpenStream = vision.openStream
  const openStream = useCallback((streamId, label) => {
    const existing = boxesRef.current.find(b => b.streamId === streamId && b.type !== 'audio_stream')
    if (existing) stageRef.current?.focus(existing.id)
    else visionOpenStream(streamId, label)
  }, [visionOpenStream])
  const consoleVision = useMemo(() => ({ ...vision, openStream }), [vision, openStream])

  // The brain showed again a live mic or stream that is already open: bring
  // its window to the front, as opening it from the console does.
  const focusRequest = vision.focusRequest
  useEffect(() => {
    if (focusRequest?.id) stageRef.current?.focus(focusRequest.id)
  }, [focusRequest])

  // The dock's height, for the stage's bottom edge. Written straight to a CSS
  // variable: it changes with the bar (voice mode, attachments), and a React
  // state per change would re-render the whole screen.
  // The same measure tells the core how much of the bottom is taken: the dock, and the captions
  // floating above it (the voice panel is more than twice as tall as the chat bar). Once there is
  // a caption its box is kept even while it is faded, and counted as at least three lines, so the
  // core does not move with every exchange.
  useEffect(() => {
    const dock = dockRef.current, main = mainRef.current
    if (!dock || !main) return undefined
    const measure = () => {
      main.style.setProperty('--dock-h', `${Math.ceil(dock.offsetHeight)}px`)
      const rest = restRef.current
      const dockTop = dock.getBoundingClientRect().top
      const captionH = rest && rest.offsetHeight ? Math.max(rest.offsetHeight, CAPTION_ROOM) : 0
      const top = captionH ? dockTop - CAPTION_GAP - captionH : dockTop
      bottomTakenRef.current = Math.max(0, Math.ceil(main.getBoundingClientRect().bottom - top))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(dock)
    ro.observe(main)
    if (restRef.current) ro.observe(restRef.current)
    return () => ro.disconnect()
  }, [])

  // ── What Nandi is doing ────────────────────────────────
  const pending = useMemo(() => [...messages].reverse().find(m => m.thinking), [messages])
  const activities = useMemo(() => messages.filter(m => m.role === 'activity'), [messages])
  const runningJob = useMemo(() => [...activities].reverse().find(a => a.state !== 'done'), [activities])
  const promptOpen = messages.some(isOpenPrompt)
  // The core moves for Nandi only. In voice mode its connecting / thinking /
  // speaking states drive it; while the user talks (dictation, or voice mode
  // listening) it keeps whatever calm state it would otherwise show.
  const voiceCore = voiceEngaged ? VOICE_CORE[voiceState] : null
  const coreState = voiceCore ? voiceCore
    : !connected && !voiceEngaged ? 'offline'
    : speaking ? 'speaking'
    : promptOpen ? 'needs'
    : runningJob ? 'working'
    : micPhase === 'transcribing' || pending ? 'thinking'
    : 'idle'
  const coreMode = ambient ? 'ambient' : stageMode ? (narrow ? 'narrow-dock' : 'dock') : 'center'

  const stopAllJobs = useCallback(() => {
    activities.filter(a => a.state !== 'done' && a.can_stop).forEach(handleStopTask)
  }, [activities, handleStopTask])

  // ── Ambient mode, by itself ────────────────────────────
  // After a while with no input and nothing going on, only the core and a
  // clock stay. Never while anything is on the stage (a video being watched
  // has no input either), Nandi is busy or talking, or a panel is open.
  const lastInputRef = useRef(Date.now())
  useEffect(() => {
    const touch = () => { lastInputRef.current = Date.now() }
    const opts = { passive: true, capture: true }
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']
    events.forEach(e => window.addEventListener(e, touch, opts))
    return () => events.forEach(e => window.removeEventListener(e, touch, opts))
  }, [])
  // Nandi doing something counts as activity too.
  useEffect(() => { lastInputRef.current = Date.now() }, [messages, caption, ambient])
  const ambientGate = useRef({})
  ambientGate.current = {
    ambient, delay: ambientDelay,
    blocked: micPhase !== 'idle' || speaking || !!pending || promptOpen || !!runningJob || voiceEngaged
      || paletteOpen || settingsOpen || consoleOpen || streamsOpen || isDragging || hasItems,
  }
  useEffect(() => {
    const id = setInterval(() => {
      const g = ambientGate.current
      if (g.ambient || !g.delay || g.blocked || document.hidden) return
      if (Date.now() - lastInputRef.current >= g.delay * 1000) setAmbient(true)
    }, 5000)
    return () => clearInterval(id)
  }, [])
  // …and it steps aside when Nandi has something to show or say.
  const itemCount = items.length
  const prevItemCount = useRef(itemCount)
  useEffect(() => {
    if (itemCount > prevItemCount.current) setAmbient(false)
    prevItemCount.current = itemCount
  }, [itemCount])
  useEffect(() => { if (speaking || promptOpen) setAmbient(false) }, [speaking, promptOpen])

  // ── Commands (menu and palette) ────────────────────────
  const openConsole = useCallback((tab) => { setConsoleTab(tab); setConsoleOpen(true) }, [])

  // What a navigate / ui_set frame from the brain does here (see uiControlRef).
  uiControlRef.current = ({ action, view, target, value }) => {
    if (action === 'navigate') {
      setAmbient(false)
      if (view === 'chat') { setConsoleOpen(false); setSettingsOpen(false); setStreamsOpen(false); return }
      if (view === 'settings') { setSettingsOpen(true); return }
      if (view === 'voice') { openVoice(); return }
      if (view === 'streams') { setStreamsOpen(true); return }
      openConsole(view)
      return
    }
    switch (target) {
      case 'theme': if (THEMES[value]) setTheme(value); break
      case 'scheme': if (SCHEMES[value]) setScheme(value); break
      case 'tts': setTts(value); break
      case 'ambient': setAmbient(value); break
      case 'camera': if (value) vision.startCamera(); else vision.stopCamera(); break
      case 'logs': handleShowLogsChange(value); break
      case 'speak_first': changeSpeakFirst(value); break
      case 'voice_keep': changeVoiceKeep(value); break
      default:
    }
  }
  // Dictation; not during voice mode, which already has the microphone.
  const toggleMic = useCallback(() => {
    if (!voiceEngagedRef.current) chatInputRef.current?.toggleMic()
  }, [])
  // The globe. While Nandi talks (or is about to) a tap only stops her — the
  // next tap listens; also in voice mode, which keeps a session open while she
  // reads an alert or a reply (kept on, the desktop app). Otherwise it toggles
  // dictation, as the mic does. In voice mode it wakes Nandi, like saying "hey Nandi".
  const globeTap = useCallback(() => {
    if (isSpeechBusy()) { stopSpeech(); return }
    if (voiceOpenRef.current) { window.dispatchEvent(new Event(VOICE_WAKE_EVENT)); return }
    chatInputRef.current?.toggleMic()
  }, [])
  // The docked globe is a button. After a mouse click it gives the focus up,
  // so a later Space reaches hold-to-talk instead of clicking the button again.
  const dockGlobeClick = useCallback((e) => {
    if (e.detail > 0) e.currentTarget.blur()
    globeTap()
  }, [globeTap])
  const openStreams = useCallback(() => setStreamsOpen(true), [])
  const autoArrange = useCallback(() => stageRef.current?.autoArrange(), [])

  // Always-on listening and its switch (the top bar, the menu, the palette):
  // the desktop app's own setting, or a browser that keeps voice mode on.
  const listeningPaused = isDesktop ? !!desktopPaused : !voiceOpen
  const toggleListening = isDesktop ? () => setListening(!!desktopPaused) : (voiceOpen ? endVoice : openVoice)

  const menuItems = [
    { label: 'Settings', onSelect: () => setSettingsOpen(true) },
    { label: consoleOpen ? 'Close console' : 'Open console', hint: 'Ctrl `', onSelect: () => setConsoleOpen(o => !o) },
    { label: 'Logs', hint: 'L', onSelect: () => openConsole('logs') },
    { label: 'Files', onSelect: () => openConsole('files') },
    { label: 'Scheduled tasks', onSelect: () => openConsole('tasks') },
    { label: 'Routines', onSelect: () => openConsole('routines') },
    alwaysVoice
      ? { label: listeningPaused ? 'Listen for “Hey Nandi”' : 'Pause listening', hint: 'Ctrl H', onSelect: toggleListening }
      : { label: voiceOpen ? 'End voice mode' : 'Voice mode', hint: 'Ctrl H', onSelect: voiceOpen ? endVoice : openVoice },
    { label: 'Live audio', onSelect: openStreams },
    { label: vision.cameraOn ? 'Stop sharing camera' : 'Share camera', onSelect: vision.toggleCamera },
    { label: ttsEnabled ? 'Captions only' : 'Turn voice on', onSelect: () => setTts(!ttsEnabled) },
    null,
    { label: 'Auto-arrange windows', hint: 'O', onSelect: autoArrange },
    { label: 'Clear the screen', hint: 'Esc Esc', onSelect: clearStage },
    { label: 'Ambient mode', onSelect: () => setAmbient(true) },
    { label: 'All commands', hint: 'Ctrl K', onSelect: () => setPaletteOpen(true) },
  ]

  const commands = [
    { label: 'Ask Nandi', hint: '/', onSelect: () => chatInputRef.current?.focus() },
    { label: 'Talk', hint: 'hold Space', onSelect: toggleMic },
    { label: 'Stop Nandi talking', hint: 'Space', onSelect: stopSpeech },
    alwaysVoice
      ? { label: listeningPaused ? 'Listen for “Hey Nandi”' : 'Pause listening', hint: 'Ctrl H', onSelect: toggleListening }
      : { label: voiceOpen ? 'End voice mode' : 'Voice mode: say “Hey Nandi”', hint: 'Ctrl H', onSelect: voiceOpen ? endVoice : openVoice },
    { label: 'Open live audio streams', onSelect: openStreams },
    { label: micShare.on ? 'Stop sharing this microphone' : 'Share this microphone', onSelect: () => toggleMicShare(!micShare.on) },
    { label: 'Open settings', onSelect: () => setSettingsOpen(true) },
    { label: 'Open transcript', hint: 'console', onSelect: () => openConsole('transcript') },
    { label: 'Open logs', hint: 'L', onSelect: () => openConsole('logs') },
    { label: 'Open activity', hint: 'console', onSelect: () => openConsole('activity') },
    { label: 'Open devices', hint: 'console', onSelect: () => openConsole('devices') },
    { label: 'Open files', hint: 'console', onSelect: () => openConsole('files') },
    { label: 'Open scheduled tasks', hint: 'console', onSelect: () => openConsole('tasks') },
    { label: consoleOpen ? 'Close console' : 'Open console', hint: 'Ctrl `', onSelect: () => setConsoleOpen(o => !o) },
    { label: vision.cameraOn ? 'Stop sharing camera' : 'Share camera', onSelect: vision.toggleCamera },
    { label: ttsEnabled ? 'Captions only' : 'Turn voice on', onSelect: () => setTts(!ttsEnabled) },
    { label: 'Auto-arrange windows', hint: 'O', onSelect: autoArrange },
    { label: 'Clear the screen', hint: 'Esc Esc', onSelect: clearStage },
    { label: 'Clear the conversation', hint: 'Ctrl L', onSelect: clearConversation },
    { label: 'Stop what is running', hint: 'Shift Esc', onSelect: stopAllJobs },
    { label: 'Ambient mode', onSelect: () => setAmbient(true) },
    ...Object.entries(SCHEMES).map(([key, label]) => ({
      label: `Appearance: ${label}${key === scheme ? ' (current)' : ''}`, hint: 'look', onSelect: () => setScheme(key),
    })),
    ...Object.entries(THEMES).map(([key, t]) => ({
      label: `Accent: ${t.name}${key === theme ? ' (current)' : ''}`, hint: 'T', onSelect: () => setTheme(key),
    })),
    { label: 'Sign out', onSelect: onLogout },
  ]

  // ── Keyboard ───────────────────────────────────────────
  // Read through a ref so the listener is attached once.
  const keysRef = useRef(null)
  keysRef.current = { ambient, paletteOpen, settingsOpen, speaking, clearStage, stopAllJobs, cycleTheme, clearConversation,
                      consoleOpen, consoleTab, openVoice, endVoice, setListening, desktopPaused }

  useEffect(() => {
    // Hold Space to talk: key-down starts, key-up (or leaving the window with
    // the key still down) stops and sends.
    const releaseSpace = () => {
      if (!spaceHeldRef.current) return false
      spaceHeldRef.current = false
      chatInputRef.current?.stopMic()
      return true
    }
    const onKeyDown = (e) => {
      const k = keysRef.current
      const mod = e.ctrlKey || e.metaKey
      // Ctrl+H: voice mode on/off, from anywhere (also while typing, in ambient
      // mode, over the palette). Ctrl on every OS: Cmd+H hides the app on a Mac.
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        if (k.ambient) setAmbient(false)
        if (isDesktop) k.setListening(!!k.desktopPaused)
        else if (voiceOpenRef.current) k.endVoice()
        else { setPaletteOpen(false); k.openVoice() }
        return
      }
      if (k.ambient) { if (!['Shift', 'Control', 'Meta', 'Alt'].includes(e.key)) setAmbient(false); return }
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen(o => !o); return }
      if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); k.clearConversation(); return }
      if (mod && (e.key === '`' || e.code === 'Backquote')) { e.preventDefault(); setConsoleOpen(o => !o); return }
      if (k.paletteOpen || k.settingsOpen) return

      if (e.key === 'Escape') {
        // Esc while dictating throws the recording away.
        if (micPhaseRef.current === 'recording') { spaceHeldRef.current = false; chatInputRef.current?.cancelMic(); return }
        if (e.shiftKey) { k.stopAllJobs(); return }
        if (k.speaking || isSpeechBusy()) { stopSpeech(); return }
        const now = performance.now()
        if (now - lastEscRef.current < DOUBLE_ESC_MS) { k.clearStage(); lastEscRef.current = 0; return }
        lastEscRef.current = now
        stageRef.current?.closeTop()
        return
      }
      if (isTyping(document.activeElement) || mod || e.altKey) return
      if (e.key === '/') { e.preventDefault(); chatInputRef.current?.focus(); return }
      if (e.key === 'o' || e.key === 'O') { stageRef.current?.autoArrange(); return }
      if (e.key === 't' || e.key === 'T') { k.cycleTheme(); return }
      // L: straight to the recent logs (again: close them).
      if (e.key === 'l' || e.key === 'L') {
        if (k.consoleOpen && k.consoleTab === 'logs') setConsoleOpen(false)
        else { setConsoleTab('logs'); setConsoleOpen(true) }
        return
      }
      // Enter sends what is waiting in the bar (a transcript left there when
      // auto-send is off) even though the focus is not in the text box. A
      // focused button or link keeps Enter for itself.
      if (e.key === 'Enter' && !e.shiftKey) {
        const tag = document.activeElement?.tagName
        if (voiceEngagedRef.current || micPhaseRef.current !== 'idle' || tag === 'BUTTON' || tag === 'A') return
        if (chatInputRef.current?.send()) e.preventDefault()
        return
      }
      // Space: while Nandi talks (or is about to), a press only stops her —
      // that press never starts the mic, even held. Otherwise hold to talk.
      // A focused button takes Space itself (the browser clicks it).
      if (e.code === 'Space' && document.activeElement?.tagName !== 'BUTTON') {
        e.preventDefault()
        if (e.repeat || voiceEngagedRef.current) return
        if (isSpeechBusy()) {
          stopSpeech()
          spaceStoppedRef.current = true
          return
        }
        if (!spaceStoppedRef.current && !spaceHeldRef.current) {
          spaceHeldRef.current = true
          chatInputRef.current?.startMic()
        }
      }
    }
    const onKeyUp = (e) => {
      if (e.code !== 'Space') return
      if (spaceStoppedRef.current) {
        spaceStoppedRef.current = false
        e.preventDefault()
        return
      }
      if (releaseSpace()) e.preventDefault()
    }
    const onBlur = () => { spaceStoppedRef.current = false; releaseSpace() }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // ── Global drag-and-drop ───────────────────────────────
  useEffect(() => {
    const onDragEnter = (e) => { e.preventDefault(); dragCountRef.current++; setIsDragging(true) }
    const onDragLeave = (e) => { e.preventDefault(); if (--dragCountRef.current === 0) setIsDragging(false) }
    const onDragOver = (e) => e.preventDefault()
    const onDrop = (e) => {
      e.preventDefault()
      dragCountRef.current = 0
      setIsDragging(false)
      if (e.dataTransfer.files.length) {
        window.dispatchEvent(new CustomEvent('nandi-drop-files', { detail: e.dataTransfer.files }))
      }
    }
    // Ctrl+V of a screenshot or a copied file anywhere on the page (not in a text
    // field, which handles its own paste) attaches it, as in ChatGPT or Claude.
    const onPaste = (e) => {
      const el = document.activeElement
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)) return
      const files = filesOf(e.clipboardData)
      if (!files.length) return
      e.preventDefault()
      window.dispatchEvent(new CustomEvent('nandi-drop-files', { detail: namePasted(files) }))
    }
    document.addEventListener('dragenter', onDragEnter)
    document.addEventListener('dragleave', onDragLeave)
    document.addEventListener('dragover', onDragOver)
    document.addEventListener('drop', onDrop)
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('dragenter', onDragEnter)
      document.removeEventListener('dragleave', onDragLeave)
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('drop', onDrop)
      document.removeEventListener('paste', onPaste)
    }
  }, [])

  const showHint = messages.length === 0 && !hasItems && coreState === 'idle' && !voiceEngaged
  const voiceBusy = voiceOpen && (voiceState === 'thinking' || voiceState === 'speaking')
  const micNotice = micShare.on && !micShare.busy
    ? { label: 'Mic shared', title: `This device's microphone is being shared as ${micStreamId()}`, onClick: openStreams }
    : null
  const jobStrip = <JobStrip job={runningJob} pending={pending ? pending.progress : null} onStop={handleStopTask} />

  return (
    <div className={`screen${stageMode ? ' screen--stage' : ''}${ambient ? ' screen--ambient' : ''}`}
      onPointerDownCapture={ambient ? () => setAmbient(false) : undefined}>
      <TopBar coreState={coreState} menuItems={menuItems} scheme={scheme} onScheme={setScheme} notice={micNotice}
        assistant={isDesktop && desktopPaused !== null
          ? { listening: !desktopPaused && !autoPaused, auto: !desktopPaused && autoPaused, onToggle: () => setListening(!!desktopPaused) }
          : keepOn ? { listening: voiceOpen, auto: false, onToggle: toggleListening }
          : undefined}
        speak={{ on: speakFirst, onToggle: () => changeSpeakFirst(!speakFirst) }}
        live={{ on: liveUi.on, listening: liveUi.listening, onToggle: toggleLive }} />

      <main className="screen__main" ref={mainRef}>
        <Core state={coreState} mode={coreMode} dockRef={globeRef}
          amplitudeRef={voiceLevelRef} anchorRefs={coreAnchors} bottomTakenRef={bottomTakenRef}
          onActivate={globeTap} />

        <Stage ref={stageRef} items={items} renderContent={renderContent} onClose={closeCard}
          onClear={clearStage} narrow={narrow} onArrangedChange={setArranged}
          speaking={speaking || voiceBusy} />

        <section className="voice" aria-label="Nandi">
          {showHint && (
            <p className="voice__hint" ref={hintRef}>
              {alwaysVoice && voiceOpen
                ? <>Say “Hey Nandi”, click the core, or hold <kbd>Space</kbd> to talk</>
                : <>Click the core or hold <kbd>Space</kbd> to talk · tap either to stop Nandi</>}
            </p>
          )}
          {/* Under the core while it is in the middle; in the dock otherwise. */}
          {!stageMode && <div className="voice__strip" ref={stripRef}>{jobStrip}</div>}

          <div className="dock" ref={dockRef}>
            <div className="voice__bar">
              {voiceOpen && (
                <Suspense fallback={<div className="voice-mode voice-mode--loading">Starting voice mode…</div>}>
                  <VoiceMode onTurn={handleVoiceTurn} onLevel={handleVoiceLevel} onState={setVoiceState}
                    onCaption={handleVoiceCaption} onClose={endVoice} onPhase={handleVoicePhase}
                    onProgress={setVoiceProgress} micLevelRef={micLevelRef} controlRef={voiceCtlRef}
                    onMuted={setVoiceMuted} onAudioBlocked={setVoiceAudioBlocked}
                    quietStart={voiceQuiet} hidden={alwaysVoice && !voiceEngaged} />
                </Suspense>
              )}
              {/* A browser that keeps voice mode on, reloaded and not touched yet: sound waits for one tap. */}
              {keepOn && !voiceEngaged && (soundNeedsTap || voiceAudioBlocked) && (
                <button type="button" className="voice-mode__unblock" onClick={unlockSound}>
                  Tap once so Nandi can speak
                </button>
              )}
              {/* Reloaded while Live was on, and the page may not play sound yet: any tap starts it. */}
              {liveUi.tap && (
                <button type="button" className="voice-mode__unblock" onClick={() => liveRef.current.start()}>
                  Tap anywhere to resume Live
                </button>
              )}
              {/* Hidden rather than unmounted during voice mode, so a half-typed
                  message and its attachments are still there afterwards. */}
              <div className="voice__input" hidden={voiceOpen && voiceEngaged}>
                <ChatInput ref={chatInputRef} onSend={handleSend} onMicPhase={setMicPhase} onVoiceMode={openVoice}
                  micBlocked={liveMicBlocked} />
              </div>
            </div>

            {/* Where the core sits while windows are on the stage. */}
            <button className="dock__globe" ref={globeRef} onClick={dockGlobeClick} tabIndex={stageMode ? 0 : -1}
              aria-hidden={!stageMode}
              aria-label={speaking ? 'Stop Nandi talking' : 'Talk to Nandi'}
              title={speaking ? 'Stop talking (Space)' : 'Talk (or hold Space)'} />

            <div className="dock__rest" ref={restRef}>
              <Captions caption={caption} hold={!!pending || speaking || voiceBusy} docked={stageMode && !narrow} />
              {stageMode && (
                <div className="dock__end">
                  {jobStrip}
                  <span className="dock__count">{items.length === 1 ? '1 window' : `${items.length} windows`}</span>
                  {arranged && (
                    <button className="dock__btn" onClick={autoArrange} title="Put every window back in place (O)">Auto-arrange</button>
                  )}
                  <button className="dock__btn" onClick={clearStage} disabled={!hasItems} title="Close every window (Esc Esc)">Clear</button>
                </div>
              )}
            </div>
          </div>
        </section>

        <Toasts toasts={toasts} onDismiss={dismissToast} />
        {liveUi.on && <LivePanel client={liveRef.current} onOff={() => setLive(false)} />}
        {ambient && <AmbientClock />}
      </main>

      <Console
        open={consoleOpen} onToggle={() => setConsoleOpen(o => !o)}
        tab={consoleTab} onTab={setConsoleTab}
        messages={messages} activities={activities} onStopActivity={handleStopTask} onOpenAnswer={reopenAnswer}
        showLogs={showLogs} connected={connected} capDevices={capDevices}
        vision={consoleVision} tasksVersion={tasksVersion} routinesVersion={routinesVersion}
      />

      {settingsOpen && (
        <SettingsPanel
          onClose={() => { setSettingsOpen(false); setSettingsFocus('') }}
          focus={settingsFocus}
          onLogout={onLogout}
          ttsEnabled={ttsEnabled}
          onTtsChange={setTts}
          showLogs={showLogs}
          onShowLogsChange={handleShowLogsChange}
          theme={theme}
          onThemeChange={setTheme}
          scheme={scheme}
          onSchemeChange={setScheme}
          onOpenAudioStreams={() => { setSettingsOpen(false); setStreamsOpen(true) }}
          ambientDelay={ambientDelay}
          onAmbientDelayChange={changeAmbientDelay}
          speakFirst={speakFirst}
          onSpeakFirstChange={changeSpeakFirst}
          voiceKeep={voiceKeep}
          onVoiceKeepChange={changeVoiceKeep}
          onWakeChange={handleWakeChange}
          live={liveRef.current}
        />
      )}

      {streamsOpen && (
        <AudioStreamsPanel
          onClose={() => setStreamsOpen(false)}
          onListen={listenToStream}
          micShare={micShare}
          onToggleMicShare={toggleMicShare}
        />
      )}

      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}

      {isDesktop && voiceOpen && (
        <DesktopPopup
          phase={voicePhase} voiceState={voiceState} phaseUntil={voicePhaseUntil}
          liveUser={voiceLive.user} liveBot={voiceLive.bot} progress={voiceProgress} lastTurn={lastVoiceTurn}
          items={items} renderBody={renderBody} micLevelRef={micLevelRef} botLevelRef={voiceLevelRef}
          appFront={appFront} onSend={popupSend} onWake={popupWake} onOpenApp={openAppAt} onShowing={handlePopupShowing}
        />
      )}

      {isDragging && (
        <div className="drop-overlay">
          <span className="drop-overlay__label">Drop files to attach</span>
        </div>
      )}
    </div>
  )
}
