import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, memo } from 'react'
import TopBar, { AmbientClock } from './TopBar.jsx'
import Core from './Core.jsx'
import Stage from './Stage.jsx'
import JobStrip from './JobStrip.jsx'
import Captions, { LiveWords } from './Captions.jsx'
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
import MemoryPlanCard from './MemoryPlanCard.jsx'
import JobPlanCard from './JobPlanCard.jsx'
import NotificationCard from './NotificationCard.jsx'
import DakBox from './DakBox.jsx'
import ActivityCard, { applyActivity } from './ActivityCard.jsx'
import WorkStack from './WorkStack.jsx'
import TalkWindow from './TalkWindow.jsx'
import LivePopup from './desktop/LivePopup.jsx'
import PcCaption from './desktop/PcCaption.jsx'
import SecretCard from './SecretCard.jsx'
import useVisionBoxes from '../hooks/useVisionBoxes.js'
import useCards from '../hooks/useCards.js'
import useTalkCorner from '../hooks/useTalkCorner.js'
import { Desk } from '../lib/stage/desk.ts'
import { loadRecentConversation, loadRecentLines } from '../lib/conversationApi.js'
import {
  getAmbientDelay, setAmbientDelay, getTalkLinger, setTalkLinger, getAskCards, setAskCards, getSpaceMode, normalizeUiControl,
} from '../lib/uiPrefs.js'
import {
  ensureConnection,
  onAuthFailure,
  onConnectionChange,
  onMessage,
  sendLine,
  sendMessage,
} from '../lib/wsAdapter.js'
import { speak } from '../lib/ttsPlayer.js'
import { stopSpeech, isSpeechBusy, onClipTalking } from '../lib/speechBus.js'
import { playChime } from '../lib/chime.js'
import { onServerFeatures, onUiFrame, sendDisplay, serverHas } from '../lib/clientControl.js'
import { createTalkClient } from '../lib/talk.js'
import { createMunshi } from '../lib/munshi.js'
import { munshiView } from '../lib/munshiView.js'
import { createEars } from '../lib/oneLine.js'
import { hearLine } from '../lib/audioRecorder.js'
import { watchPermission } from '../lib/mediaPermission.js'
import { createStore } from '../lib/store.js'
import { createLiveClient } from '../lib/live.js'
import { liveVoice, setPresence } from '../lib/presence.js'
import { anyRunning, foldWithBox, historyCards, initialWork, markAsked, quieten, runningCards, tuckAway, workLine, workReduce } from '../lib/work.js'
import { globeTapAction, liveLight } from '../lib/globe.js'
import { initialLiveLog, liveLogStep, noticeToShow } from '../lib/liveLog.js'
import { LONG_NOTE, longListening } from '../lib/liveWords.js'
import { boxTurns, buildTurns } from '../lib/turns.js'
import { hush, onlyHushed, talkActivity, talkFoldsAt, talkIsUp } from '../lib/talkBox.js'
import { dakBack, dakDone, dakLock, dakSeen, fetchDak, markNotificationsRead } from '../lib/filesApi.js'
import { showFileHere } from '../lib/showFile.js'
import {
  dakActs, dakBoard, dakChime, dakClosed, dakDoneHere, dakFromList, dakFromState, dakInitial, dakLink, dakLockedHere, dakReport, dakWanted,
} from '../lib/dak.js'
import { scheduleText, waitingText } from '../lib/taskText.js'
import { THEMES, SCHEMES, applyTheme, applyScheme, loadTheme, loadScheme } from '../lib/themes.js'
import {
  asText, toProblem, findPending, insertCard, promptMessage, eventMessage, notificationMessage,
  isOpenPrompt, cardLabel, needsPanel, firstSentence, splitSpeak, aboutCards, letGo,
} from '../lib/messages.js'
import { stripEmotionTag } from '../lib/emotionTag.js'
import { roman } from '../lib/roman.js'
import { micStreamId, publishMic } from '../lib/audioStreams.js'
import { getClientId, getDeviceName } from '../lib/clientId.js'
import { API_BASE, CHAT_WS } from '../lib/endpoints.js'
import {
  isDesktop, desktop, desktopContract, appInFront, onDesktopCommand, reportDesktopState, canOpenDesktopSettings, openDesktopSettings,
  canCaption, canPopup,
} from '../lib/desktop.js'
import { filesOf, namePasted } from './Attachment.jsx'

// How long a "Thinking…" placeholder may go without hearing anything before it
// is called a failure. Every progress frame (the server sends a heartbeat at
// least every ~15 s) restarts it, so a long vision job that keeps reporting in
// is never cut off — only silence is.
const REPLY_TIMEOUT_MS = 90000

// A typed line that may be about the cards on the screen opens the conversation box only after this long, or with
// the first sign that it is something else. The brain's small AI has at most 2.5 s to read such a line.
const HOLD_MS = 3000

// Two presses of Esc within this window clear the whole screen.
const DOUBLE_ESC_MS = 600

// The Nandi box is kept this long after it folds, for its fade (TalkWindow.css .talk--leaving).
const TALK_LEAVE_MS = 220
// Narrower than this the Nandi box spans the top of the screen instead of its right corner (TalkWindow.css).
const TALK_TOP_QUERY = '(max-width: 719px)'
// The room his live words take above the typing box (App.css .live-words): the core keeps clear of it.
const LIVE_WORDS_ROOM = 84

// After the last card closes the dock layout stays this long, so cards that
// leave one after another (an answered prompt, then a finished job) do not
// swing the core back and forth.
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
 * A long or structured answer, in its own window. (The thumbs-up / thumbs-down
 * under it is gone: Nandi now learns from what he says — "from next time …".)
 */
const AnswerCard = memo(function AnswerCard({ msg }) {
  return (
    <div className={`answer${msg.isError ? ' msg__error-text' : ''}`}>
      <Markdown>{msg.text}</Markdown>
      {msg.errors?.length > 0 && <ProblemList errors={msg.errors} />}
    </div>
  )
})

// Live was on in this tab: a reload follows it again (lib/live.js). In the desktop app also after the app or
// the PC started again: Live there may stay on all day.
const LIVE_KEY = 'nandi_live_on'
const liveMemory = () => (isDesktop ? localStorage : sessionStorage)

/** This page can open a microphone at all (a browser gives one only to a secure page). */
const hasMic = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/** A reply from the brain's Munshi to a line for a card: her words about it, or used up / refused. */
const aboutCard = (data) => !!data.card || data.status === 'duplicate' || data.status === 'refused'

const isTyping = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)

/**
 * The main screen. With nothing to show: the dotted core in the middle, the
 * captions under it and the compact bar bottom-left. Once Nandi shows anything
 * (a photo, a PDF, a stream, a plan) it goes on the stage as a card, the cards
 * share the screen, and the core shrinks into a dock along the bottom:
 * [chat bar] [core] [last command → reply] [job · cards]. A folded console
 * runs along the bottom. This component owns the conversation (the chat
 * socket, the brain's display channel) and decides what goes where; the cards
 * themselves are hooks/useCards.js.
 */
export default function ChatView({ onLogout }) {
  // ── Conversation ───────────────────────────────────────
  const [messages, setMessages] = useState([])
  const [connected, setConnected] = useState(false)
  // What each capability has connected now ({android: [{id, name, ...}]}), from the brain.
  const [capDevices, setCapDevices] = useState({})
  // The brain's work as task cards (lib/work.js), and whether any are up (the core stands aside).
  const [work, setWork] = useState(initialWork)
  const [workUp, setWorkUp] = useState(false)

  // ── Settings ───────────────────────────────────────────
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [showLogs, setShowLogs] = useState(() => localStorage.getItem('nandi_show_logs') !== 'false')
  const [theme, setThemeState] = useState(loadTheme)
  const [scheme, setSchemeState] = useState(loadScheme)

  // ── Screen ─────────────────────────────────────────────
  // Every card on this screen, and where it stands (lib/stage/desk.ts; joined to this page further down).
  const [desk] = useState(() => new Desk())
  // The Nandi box (further down): is it up, and from which moment on it shows the conversation.
  const [talkUp, setTalkUp] = useState(false)
  const talkUpRef = useRef(false)
  const [talkSince, setTalkSince] = useState(0)
  // Closed by hand (its ✕, or Clear): it stays down until the conversation moves again. What a command about
  // the cards says is no such move: `hushes` are those commands (lib/talkBox.js).
  const [talkDismissedAt, setTalkDismissedAt] = useState(0)
  const [hushes, setHushes] = useState([])
  const talkTurnsRef = useRef([])            // the turns in the box now
  // The owner's Dak (lib/dak.js): the bell's count, and the box's items once it was opened.
  const [dak, setDak] = useState(dakInitial)
  // When the Dak box was opened (0 = closed): it is a card on the stage until he closes it.
  const [dakOpenAt, setDakOpenAt] = useState(0)
  const dakOpenRef = useRef(0)
  dakOpenRef.current = dakOpenAt
  const openDakRef = useRef(null)
  // The brain's offer handed to Live and not answered yet (its id): told back once, whatever happens.
  const dakOfferRef = useRef('')
  // What the box shows, for TalkWindow to read (lib/talkBox.js; filled in further down).
  const talkStoreRef = useRef(null)
  if (!talkStoreRef.current) {
    talkStoreRef.current = createStore({ turns: [], prompts: [], activities: [], coreState: 'idle' })
  }
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [consoleTab, setConsoleTab] = useState('transcript')
  const [tasksVersion, setTasksVersion] = useState(0)   // bumped by tasks_changed: the Tasks tab reloads
  const [routinesVersion, setRoutinesVersion] = useState(0)  // likewise for routines_changed
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [ambient, setAmbient] = useState(false)
  const [ambientDelay, setAmbientDelayState] = useState(getAmbientDelay)
  // The owner's quiet time before the Nandi box folds (seconds; Settings → Interface).
  const [talkLinger, setTalkLingerState] = useState(getTalkLinger)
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
  // ── Spoken turns ───────────────────────────────────────
  // Nandi's voices on this page: Live (its own engine), and the answer to a
  // message sent from the bar — typed or dictated (the mic, the Space key), or the
  // core (the desktop app's globe): its short reply is read out once (not while
  // Live is on: say() leaves the voice to Live). This page never starts talking
  // by itself. The requests whose replies are read out:
  const spokenTurnsRef = useRef(new Set())
  // ── Live audio ─────────────────────────────────────────
  const [streamsOpen, setStreamsOpen] = useState(false)
  // This device's mic, broadcast to the audio server. Owned here so it keeps
  // running when the live audio panel closes.
  const [micShare, setMicShare] = useState({ on: false, busy: false, error: '' })
  const micShareRef = useRef(null)

  const vision = useVisionBoxes(desk)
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

  const setMicPhase = useCallback((phase) => {
    micPhaseRef.current = phase
    setMicPhaseState(phase)
    if (phase !== 'idle') munshiRef.current?.stop()        // he dictates: that is his answer, or something else
  }, [])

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
  // the mic in the bar waits, and replies are shown but not read out.
  const liveRef = useRef(null)
  if (!liveRef.current) {
    liveRef.current = createLiveClient({
      brain: {
        getToken: () => localStorage.getItem('user_token') || '',     // read for every task
        url: CHAT_WS, clientId: getClientId(), deviceName: getDeviceName(),
        httpUrl: API_BASE,                                             // GET /api/live/quick-actions: the brain's quick road list for the judge (L-020)
        recentChat: n => loadRecentLines(n),                           // at each wake: what was just said in chat
      },
    })
  }
  const [liveUi, setLiveUi] = useState({ on: false, listening: false, asleep: false, inCall: false, tap: false, speaking: false, hearing: false, door: false, pcMode: false, long: false, error: '' })
  // Everything Live heard and said, for the console's Transcript (the screen shows two lines).
  const [liveLog, setLiveLog] = useState(initialLiveLog)
  // Live's tasks (his words and her answer, by the brain's request id): the transcript's turns (lib/turns.js).
  const [liveTasks, setLiveTasks] = useState([])
  const liveOnRef = useRef(false)
  // Live listening and awake: cards say what to say to answer them by voice.
  const liveAwake = liveUi.on && liveUi.listening && !liveUi.asleep
  // The desktop app's Live card (contract 3), and the talk key's wake that waits for Live to start.
  const popupRef = useRef(null)
  const wakeWhenReadyRef = useRef(0)          // until when (ms) Live is woken as soon as it listens; 0 = no
  // Settings opened by the Live button because a key is missing: scroll to the Live section.
  const [settingsFocus, setSettingsFocus] = useState('')
  useEffect(() => {
    const client = liveRef.current
    let lastError = ''
    let lastNotice = ''
    const off = client.subscribe((st) => {
      if (st.on && !liveOnRef.current) munshiRef.current?.stop()       // Live asks about the cards now
      liveOnRef.current = st.on
      if (!st.on) {
        try { liveMemory().removeItem(LIVE_KEY) } catch { /* storage blocked */ }
      }
      // Live could not start, or stopped by itself: say why once (a missing key opens its settings).
      if (!st.on && st.error && st.error !== lastError) {
        if (st.needKeys) {
          if (wakeWhenReadyRef.current) desktop?.showMain()        // asked with the talk key: the app comes forward for it
          setSettingsFocus('live')
          setSettingsOpen(true)
        }
        toast('Live', st.error, 'alert')
      }
      lastError = st.error
      // A problem Live reports while on (the wake word did not load, the brain refused the sign-in):
      // once, as a pop-up. The old Live panel showed these on its notice line.
      if (st.on && st.notice !== lastNotice && noticeToShow(st.notice)) toast('Live', st.notice)
      lastNotice = st.on ? st.notice : ''
      const listening = st.on && st.conn === 'open' && st.listening
      // The brain hears whether Live is awake here (spec L-016: it offers his Dak to an awake Live), and
      // that Live can ask about a card here, asleep too: it wakes for it (spec L-017).
      // Not while he is on a call here (spec L-034): she says nothing then.
      setPresence({ voice: liveVoice(st), live_asks: liveVoice(st) !== 'off' && !st.call })
      // Live went off before an offer it took was answered (Live on the voice server may not say so).
      if (!st.on && dakOfferRef.current) {
        sendDisplay({ type: 'dak_offer_result', offer_id: dakOfferRef.current, outcome: 'no_answer' })
        dakOfferRef.current = ''
      }
      // Started by the talk key: wake it the moment it listens (it starts asleep), and bring up its card.
      if (wakeWhenReadyRef.current) {
        if (!st.on || Date.now() > wakeWhenReadyRef.current) wakeWhenReadyRef.current = 0
        else if (listening) {
          wakeWhenReadyRef.current = 0
          if (st.asleep) client.wake('shortcut')
          popupRef.current?.summon()
        }
      }
      // door: Live hands his spoken answers to the brain's open cards (a brain with "control").
      // hearing: he is speaking to an awake Live right now (its partial words): it keeps the Nandi box up.
      // long: he tells something long (spec L-038): its words stay above the typing box, the Nandi box may go meanwhile.
      const long = longListening(st)
      const next = { on: st.on, listening, asleep: listening && !!st.asleep, inCall: listening && st.call === 'on', tap: st.on && !!st.tap,
        speaking: st.on && !!st.speaking, hearing: listening && !st.asleep && !long && !!asText(st.partial).trim(),
        door: listening && !!st.door, pcMode: listening && !!st.pcMode, long, error: st.on ? '' : asText(st.error) }
      setLiveUi(prev => (prev.on === next.on && prev.listening === next.listening && prev.asleep === next.asleep
        && prev.inCall === next.inCall && prev.tap === next.tap && prev.speaking === next.speaking && prev.hearing === next.hearing
        && prev.door === next.door && prev.pcMode === next.pcMode && prev.long === next.long && prev.error === next.error ? prev : next))
      if (st.on) setLiveLog(log => liveLogStep(log, st))
      if (Array.isArray(st.tasks)) setLiveTasks(prev => (prev === st.tasks ? prev : st.tasks))
    })
    // Reloaded while Live was on here: start it again (after one tap if the page may not play sound yet).
    let wasOn = false
    try { wasOn = liveMemory().getItem(LIVE_KEY) === '1' } catch { /* storage blocked */ }
    if (wasOn) client.resume()
    // What the brain wrote for a Live task (a list, a table, more than its spoken line) comes
    // back only to Live's own connection: it gets the same Answer card a typed long answer gets.
    const offAnswer = client.onAnswer(({ id, text }) => {
      const shown = stripEmotionTag(splitSpeak(text).display).trim()
      if (!shown) return
      const reply = {
        role: 'ai', id: `live-answer-${id}`, text: shown, ts: Date.now(),
        isError: false, fromServer: true, errors: [], panel: true,
      }
      setMessages(prev => (prev.some(m => m.id === reply.id) ? prev : [...prev, reply]))
    })
    return () => { off(); offAnswer(); client.dispose() }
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
  // onDone(outcome, info): optional, told how the line ended ('ended' = said to the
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
      (outcome, info) => {
        if (sayTokenRef.current === token) {        // not when a newer reply took over
          voiceLevelRef.current = 0
          setTtsSpeaking(false)
        }
        try { onDone?.(outcome, info) } catch (err) { console.warn('[tts] after-speech step failed:', err) }
      },
      { onBlocked: () => toast('Sound is blocked', 'Click anywhere on the page once so Nandi can speak.'), onStart },
    )
  }, [toast])

  // ── Talk mode (lib/talk.js) ────────────────────────────
  // With talk mode on (the brain said "talk" when this screen registered) the
  // brain sends ONE device at a time a line to say (talk_say) and then listens
  // there for the owner's answer. This page never speaks first (Live and the
  // Talk button are its voices), so every talk_say is turned down at once as
  // `speak_off` and the brain tries the next device; presence.js tells it the
  // same, so it rarely asks. The client stays for the talk frames' bookkeeping
  // ("Got it" on a card, talk_closed). It is made once.
  const sayRef = useRef(say)
  sayRef.current = say
  const talkRef = useRef(null)
  if (!talkRef.current) {
    talkRef.current = createTalkClient({
      speak: (text, { onStart, onEnd }) => {
        sayRef.current(text, onEnd, { onStart })
        return { stop: () => stopSpeech() }
      },
      listen: () => null,                        // no listening window here (talk.js: failed no_session)
      isBusy: () => liveOnRef.current || isSpeechBusy() || micPhaseRef.current !== 'idle',
      blockedReason: () => 'speak_off',
      send: (frame) => sendDisplay(frame),
    })
  }
  useEffect(() => () => talkRef.current?.dispose(), [])
  // Whatever kept this screen busy just ended: a waiting talk starts now, not on its next look.
  useEffect(() => { talkRef.current?.poke() }, [ttsSpeaking, micPhase])

  // ── Munshi: a card asked aloud, Live off (lib/munshi.js) ─
  // The brain's card manager picks one device to ask about a card (`prompt_ask`). With Live on, Live says
  // the line and hears the answer (needsYou, further down). With Live off this page does: it says the
  // line, opens the mic for his next sentence and sends that as a spoken chat line that names the card.
  const [munshiOn, setMunshiOn] = useState(() => serverHas('munshi'))     // the brain has it
  useEffect(() => {
    const read = () => setMunshiOn(serverHas('munshi'))
    read()
    return onServerFeatures(read)
  }, [])
  const [askCards, setAskCardsState] = useState(getAskCards)
  const [micAllowed, setMicAllowed] = useState('unknown')
  useEffect(() => watchPermission('microphone', setMicAllowed), [])
  // Only with a microphone he has allowed: a card must never bring up the browser's own question.
  const canAsk = askCards && hasMic() && (micAllowed === 'granted' || micAllowed === 'unknown')
  const canAskRef = useRef(canAsk)
  canAskRef.current = canAsk
  const [asking, setAsking] = useState({ id: '', phase: '', hearing: false, note: '', say: '' })
  const munshiRef = useRef(null)
  if (!munshiRef.current) {
    munshiRef.current = createMunshi({
      speak: (text, { onEnd }) => {
        setCaption(c => ({ key: Date.now(), echo: c?.echo, text, short: true }))
        sayRef.current(text, onEnd)
        return { stop: () => stopSpeech() }
      },
      // The mic and the speech detector are Live's, loaded for the first card (then kept).
      ears: createEars({
        openMic: opts => import('../lib/live/web/mic.js').then(m => m.openMic(opts)),
        loadVad: () => import('../lib/live/web/browserDeps.js').then(m => m.browserDeps().loadVad()),
        hearLine,
        deaf: isSpeechBusy,
      }),
      send: (words, { card, heard }) => sendLine(words, {
        mode: 'voice', card, lang: heard?.lang || '', ...(heard?.voice ? { speaker: { ...heard.voice, via: 'stt' } } : {}),
      }),
      isBusy: () => isSpeechBusy() || micPhaseRef.current !== 'idle',
      blocked: () => (liveOnRef.current ? 'live' : canAskRef.current ? '' : 'off'),
      onState: setAsking,
    })
  }
  useEffect(() => () => munshiRef.current?.dispose(), [])
  // She has just stopped talking, or he has just finished dictating: a waiting question goes now.
  useEffect(() => { munshiRef.current?.poke() }, [speaking, micPhase])
  // The brain asks here only while this page can (lib/presence.js); Live on answers for itself (above).
  useEffect(() => setPresence({ asks: canAsk && !liveUi.on }), [canAsk, liveUi.on])
  // The mic button on a card: listen for his answer now, or stop listening.
  const listenToCard = useCallback((id, seconds) => {
    stopSpeech()
    munshiRef.current.listenNow(id, seconds)
  }, [])
  // What every open card shows about it (components/AnswerRow.jsx).
  useLayoutEffect(() => {
    munshiView.set({ on: munshiOn, canListen: hasMic() && !liveUi.on, ...asking, listen: listenToCard })
  }, [munshiOn, liveUi.on, asking, listenToCard])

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

  // ── A command about the cards ("clear the screen", "close the second one") ──
  // What it does is seen on the stage. The conversation box does not come up for it, and goes again if it came up
  // for it alone (lib/talkBox.js).
  const hushesRef = useRef(hushes)
  hushesRef.current = hushes
  const hushTask = useCallback((id) => {
    const now = Date.now()
    const next = hush(hushesRef.current, id, now)
    hushesRef.current = next
    setHushes(next)
    setWork(w => quieten(w, id))
    if (onlyHushed(talkTurnsRef.current, next)) setTalkDismissedAt(now)
  }, [])
  // Live gave the brain his words as a task, and only the brain saw what they were (spec L-025).
  const hushedTasksRef = useRef(new Set())
  useEffect(() => {
    for (const t of liveTasks) {
      if (!t.screen || hushedTasksRef.current.has(t.id)) continue
      hushedTasksRef.current.add(t.id)
      hushTask(t.id)
    }
  }, [liveTasks, hushTask])
  // A typed line that may be one is held back until the brain has said so. Live's own list of words.
  const mayBeAboutCardsRef = useRef(() => false)
  useEffect(() => {
    import('../lib/cardLine.js').then((m) => { mayBeAboutCardsRef.current = m.mayBeAboutCards })
      .catch(err => console.warn('[cards] the word list did not load:', err))
  }, [])

  // ── The cards on this screen (hooks/useCards.js) ───────
  // Everything Nandi shows is a card, and one rule book says how long it stays, what a lock is and what "clear
  // the screen" does (lib/stage/rules.ts). Buttons, keys, the clock and the brain all act on them through this.
  const {
    items, view, chips, act, clear: clearStage, back: bringBack, fromBrain: cardsFromBrain, show: showCard,
    reopen: reopenAnswer, newTurn, noTurn, replied, addKey, copyKey, leaveFull, closeTop,
  } = useCards(desk, {
    vision, aspects, messages, setMessages, dak, dakOpenAt, work, stageRef,
    speaking: speaking || liveUi.speaking,
    talk: { up: talkUp, at: talkSince },
    openDak: () => openDakRef.current(),
    closeDak: () => {
      setDakOpenAt(0)
      setDak(s => dakClosed(s))                     // the next board numbers afresh
    },
    dakDo: acts => dakDoRef.current(acts),
    dakReport: () => (dakOpenAt ? dakReport(dak) : null),
    foldTalk: () => {
      talkUpRef.current = false
      setTalkUp(false)
      setTalkDismissedAt(Date.now())
    },
    foldTasks: ids => setWork(w => tuckAway(w, Date.now(), ids)),
    cleared: () => {
      setCaption(null)
      setTalkDismissedAt(Date.now())
      setWork(w => tuckAway(w, Date.now()))
    },
    hush: hushTask,
  })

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

      // His spoken answer to a card, heard here with Live off (lib/munshi.js).
      const munshi = munshiRef.current
      if (munshi.owns(requestId)) {
        if (data.type === 'response' && aboutCard(data)) {
          const line = stripEmotionTag(asText(data.speech) || asText(data.response_text)).trim()
          const got = munshi.reply(requestId, {
            say: line, listenS: Number(data.listen_s) || 0, quiet: data.status === 'duplicate' || data.status === 'refused',
          })
          if (got?.used) {
            setMessages(prev => [...prev, { role: 'user', text: got.text, ts: Date.now(), voice: true },
              { role: 'ai', id: `answer-${requestId}`, text: roman(line), ts: Date.now(), fromServer: true, errors: [], spoken: line }])
            setCaption({ key: Date.now(), echo: got.text, text: line, short: true })
          }
          return
        }
        // Not an answer after all: the brain runs his words as a new message, and this is its first frame.
        showTurnRef.current(munshi.taken(requestId), requestId, { spoken: true, voice: true })
      }

      // The same answer heard twice, or used up otherwise: nothing to show or say.
      if (data.status === 'duplicate') {
        clearReplyTimer(requestId)
        spokenTurnsRef.current.delete(requestId)
        setMessages(prev => prev.filter(m => !(m.thinking && m.requestId === requestId)))
        return
      }

      // Progress: the server is still on it. Show what it is doing and restart
      // that request's timeout.
      if (data.type === 'progress') {
        if (!timers.has(requestId)) return   // answered, timed out or cleared
        armReplyTimer(requestId)
        setMessages(prev => {
          const i = findPending(prev, requestId)
          if (i < 0) return prev
          const next = [...letGo(prev, requestId)]        // the brain is at work on it: not about the cards
          next[i] = { ...next[i], progress: asText(data.message) }
          return next
        })
        return
      }

      // Any other typed frame is not an answer (stream deltas — `delta`,
      // `speech_delta` — included). Untyped ones come from older servers, and
      // are an answer only if they carry a response or an error.
      if (data.type && data.type !== 'response') return

      // It was about the cards on this screen, and the brain's client control has done it (spec L-025). That is
      // seen on the stage: no answer card and no box, only a short sound, or the one line Nandi has to say.
      if (data.screen) {
        clearReplyTimer(requestId)
        noTurn(requestId)
        const said = stripEmotionTag(asText(data.speech)).trim()
        setMessages(prev => aboutCards(prev, requestId, said))
        setCaption(said ? c => ({ key: Date.now(), echo: c?.echo, text: said, short: true }) : null)
        if (!spokenTurnsRef.current.delete(requestId)) return
        if (said) say(said)
        else if (!liveOnRef.current) playChime(data.screen === 'no' ? 'no' : 'ok')
        return
      }
      // Two outputs: `response` is what is shown (it may be long — a story, a
      // list), `speech` the short line Nandi says. An older brain sends only
      // `response`, and then the whole of it is read out, as before. A stray
      // <speak>…</speak> block in the text is never shown.
      const { display, speech: blockSpeech } = splitSpeak(asText(data.response_text))
      const speech = stripEmotionTag(asText(data.speech) || blockSpeech).trim()
      // A reply may open with an emotion tag ("[calm] ") meant for the speech
      // voice. It is never shown; speak() turns it into the voice's emotion.
      const spoken = speech || display
      // A line that was only said shows in English letters; a screen part is as the brain wrote it.
      const shown = stripEmotionTag(display).trim()
      const text = !shown || shown === speech ? roman(speech) : shown
      if (!data.type && !text && !data.error) return

      clearReplyTimer(requestId)

      const errors = Array.isArray(data.errors) ? data.errors.map(toProblem) : []
      const replyText = text || asText(data.error) ||
        (errors.length ? 'Something went wrong — details below.' : 'The server sent an empty reply.')
      // A long answer gets a card, except when the command opened one that says the same (a sheet with the same
      // table): `show_card: false`. Both ways what is said and written under the core is its short line.
      const long = needsPanel(replyText, errors)
      const panel = long && data.show_card !== false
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
        elsewhere: long && !panel,
        spoken: speech,       // the short line Nandi says for a long answer (the Nandi box shows it)
      }

      setMessages(prev => {
        const i = findPending(prev, requestId)
        if (i < 0) return [...prev, reply]
        const next = [...prev]
        next[i] = reply
        return next
      })
      replied(requestId)
      // The subtitles carry what Nandi says. A long answer is in its card, so
      // for it they show the spoken line (or, from an older brain, the answer's
      // first sentence); a short one is shown whole.
      setCaption(c => ({
        key: Date.now(), echo: c?.echo, isError: reply.isError,
        text: long ? (speech || firstSentence(replyText)) : replyText, short: long,
      }))

      // Read out when it answers a message from the bar (typed or dictated) or the core; a
      // message from elsewhere (a card's button, a routine) gets its answer in text.
      const spokenTurn = spokenTurnsRef.current.delete(requestId)
      if (!spokenTurn || !spoken.trim()) return
      // He typed an answer to a card and Munshi asks something back: said here, and then he may just say it.
      const again = Number(data.listen_s) > 0 && !!data.card
        && munshi.ask({ id: data.card, say: spoken, listen_s: data.listen_s })
      if (!again) say(spoken)
    })

    ensureConnection()
  }, [onLogout, armReplyTimer, clearReplyTimer, say, replied, noTurn])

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
        setWork(w => workReduce(w, f))
        break
      case 'work':
        // The brain's work as task cards (lib/work.js). A task still moving keeps the reply that
        // waits on it from timing out, as a job card does.
        if (f.state === 'running' && replyTimersRef.current.has(f.request_id)) armReplyTimer(f.request_id)
        setWork(w => workReduce(w, f))
        break
      case 'work_stop_ack':
        setWork(w => workReduce(w, f))
        break
      case 'ui_disconnected':
        setCapDevices({})
        break
      case 'devices':
        setCapDevices(prev => ({ ...prev, [asText(f.domain)]: Array.isArray(f.devices) ? f.devices : [] }))
        break
      case 'prompt':
        setMessages(prev => (prev.some(m => m.role === 'prompt' && m.id === f.id) ? prev : insertCard(prev, promptMessage(f))))
        // Live's task waits for this card: Live says once that it needs his OK. (With Munshi it does not: what
        // to say comes with `prompt_ask`, and Live hears of the open cards further down, by their ids.) The
        // card's request_id names the task, so Live marks the right one of several running (L-021).
        if (liveOnRef.current && !serverHas('munshi')) {
          liveRef.current.needsYou(asText(f.title) || asText(f.message), true, { requestId: asText(f.request_id) })
        }
        break
      case 'prompt_ask':
        // The brain wants this device, and no other, to ask about a card and hear the answer: he sees it too.
        showCard(asText(f.id))
        if (liveOnRef.current) {
          const id = asText(f.id)
          const known = liveCardsRef.current.get(id)
          liveRef.current.needsYou(known?.title || '', true,
            { id, requestId: known?.requestId || '', say: asText(f.say), lang: asText(f.lang), listen_s: Number(f.listen_s) || 0 })
        } else munshiRef.current.ask(f)
        break
      case 'show_secret':
        addKey(f)
        break
      case 'prompt_closed':
        // by: 'voice' | 'typed' — answered by his words (the brain's card door), not a tap.
        // outcome 'changed': his words redo it (a new card comes) or his new request replaced it.
        setMessages(prev => prev.map(m => (m.role === 'prompt' && m.id === f.id
          ? { ...m, status: asText(f.outcome) || 'closed', by: asText(f.by) } : m)))
        munshiRef.current.closed(asText(f.id))
        if (liveOnRef.current && !serverHas('munshi')) liveRef.current.needsYou('', false)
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
        // Never read out here: this page does not speak first (presence.js tells the
        // brain so, and it picks another device to say it). Card, chime and toast only.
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
      case 'dak_state': {
        // The bell (lib/dak.js). Something new: the chime, and on the desktop app with its window
        // away a system notice that says nothing of what it is. Nothing opens by itself.
        setDak(s => dakFromState(s, f))
        const chime = dakChime(f)
        // Cleared, locked or brought back by his words or on another screen: an open board loads again.
        if (!chime && f.changed === true && dakOpenRef.current) dakLoadRef.current?.(false)
        if (!chime) break
        playChime(chime)
        if (dakOpenRef.current) dakLoadRef.current?.(true)            // the box is open: the new item shows at once
        else if (isDesktop && !appInFront() && typeof Notification !== 'undefined') {
          try {
            const n = new Notification('Nandi', { body: 'Nandi has something for you', icon: '/logo.png', silent: true })
            n.onclick = () => { desktop.showMain(); openDakRef.current?.() }
          } catch { /* notifications unavailable */ }
        }
        break
      }
      case 'dak_offer': {
        // The brain offers his Dak to Live here (spec L-016). Live says it at his next pause; a Live
        // that cannot take it (off, another page drives it; asleep, unless the brain says to wake for it) is
        // answered for at once.
        const id = asText(f.offer_id)
        if (!id) break
        if (dakOfferRef.current && dakOfferRef.current !== id) {
          sendDisplay({ type: 'dak_offer_result', offer_id: dakOfferRef.current, outcome: 'no_answer' })
        }
        dakOfferRef.current = id
        // Something urgent switches Live on here when it is off (spec L-044: his rule, only for urgent).
        const urgent = f.wake === 'urgent'
        if (urgent && !liveOnRef.current) stopSpeech()
        Promise.resolve(liveOnRef.current || urgent ? liveRef.current.offer(f) : false).catch(() => false).then((took) => {
          if (took || dakOfferRef.current !== id) return
          dakOfferRef.current = ''
          sendDisplay({ type: 'dak_offer_result', offer_id: id, outcome: 'no_answer' })
        })
        break
      }
      case 'call_state': {
        // The brain sees that he is on a call on this PC, or that it is over (its manager/pc_calls.py):
        // Live is quiet meanwhile and back after it, as on the phone (spec L-034).
        const call = asText(f.state) === 'on'
        setPresence({ in_call: call })
        liveRef.current?.callState(call ? 'on' : '')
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
      case 'card_do':
      case 'close_cards':
      case 'window':
        cardsFromBrain(f)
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
  }), [armReplyTimer, toast, showCard, addKey, cardsFromBrain])

  const handlePromptAnswer = useCallback((id, action, content) => {
    if (munshiRef.current.current()?.id === id) munshiRef.current.stop()       // he tapped it: nothing more to ask
    const sent = sendDisplay({ type: 'prompt_answer', id, action, content: content || {} })
    setMessages(prev => prev.map(m => (m.role === 'prompt' && m.id === id ? { ...m, status: sent ? 'sent' : 'not sent' } : m)))
  }, [])

  const handleStopTask = useCallback((item) => {
    if (!sendDisplay({ type: 'activity_stop', id: item.id })) return
    setMessages(prev => prev.map(m => (m.role === 'activity' && m.id === item.id ? { ...m, stopping: true } : m)))
  }, [])

  // A task card's Stop: the whole task, or one step of it (lib/work.js; the brain's manager/work.py).
  const handleWorkStop = useCallback((requestId, stepId) => {
    if (!sendDisplay({ type: 'work_stop', request_id: requestId, ...(stepId ? { step_id: stepId } : {}) })) return
    setWork(w => markAsked(w, requestId, stepId))
  }, [])

  // ── Sending ────────────────────────────────────────────
  // A message of his on the screen, with the placeholder its answer will replace. `spoken`: that answer is
  // read out (the bar sends every message so: typed or dictated). `voice`: he said it to a card's open mic.
  // `held`: it may be about the cards, so the conversation box waits for the brain's word.
  const showTurn = useCallback((text, requestId, { attachments = [], spoken = false, voice = false, held = false } = {}) => {
    if (spoken && requestId) {
      const turns = spokenTurnsRef.current
      turns.add(requestId)
      while (turns.size > 20) turns.delete(turns.values().next().value)   // answers that never came
    }
    setMessages(prev => [
      ...prev,
      { role: 'user', text: text || '(file attachment)', ts: Date.now(), requestId, voice, held,
        attachments: attachments.length > 0 ? attachments : undefined },
      { role: 'ai', text: '', thinking: true, requestId, held, progress: '', ts: Date.now() },
    ])
    if (held) setTimeout(() => setMessages(prev => letGo(prev, requestId)), HOLD_MS)
    setCaption({ key: Date.now(), echo: text || 'Sent a file', text: '', short: true })
    armReplyTimer(requestId)
  }, [armReplyTimer])
  const showTurnRef = useRef(null)
  showTurnRef.current = (text, requestId, options) => { newTurn(requestId); showTurn(text, requestId, options) }

  const handleSend = useCallback((text, attachments, { spoken = false } = {}) => {
    if (!text && attachments.length === 0) return
    munshiRef.current.stop()                       // whatever a card was being asked: he writes instead
    stopSpeech()
    setAmbient(false)

    // Sent first, because the placeholder needs the request id that the
    // server's progress frames and answer will quote back.
    const { status, requestId } = sendMessage(text, attachments)
    newTurn(requestId)
    const held = status === 'sent' && attachments.length === 0 && mayBeAboutCardsRef.current(text)
    showTurn(text, requestId, { attachments, spoken, held })
    if (status !== 'offline') return
    // Nothing is going to reconnect by itself, so say so now rather than
    // showing a placeholder that can never resolve.
    clearReplyTimer(requestId)
    failPending(requestId, 'Not connected — your message was not sent. Sign in again and retry.')
  }, [clearReplyTimer, failPending, newTurn, showTurn])

  // "Change something…" on a plan card is an ordinary chat message: the brain
  // makes a new plan, sends a new card and closes the old one.
  const handlePlanChange = useCallback((text) => {
    handleSend(`Change the plan: ${text}`, [])
  }, [handleSend])
  // The same for a memory plan ("Remember this?"): memory__plan(change=…) plans it again.
  const handleMemoryPlanChange = useCallback((text) => {
    handleSend(`Change the memory plan: ${text}`, [])
  }, [handleSend])

  // The transcript goes. A question that still waits, and a card he has locked, stay.
  const clearConversation = useCallback(() => {
    setMessages(prev => prev.filter(m => isOpenPrompt(m) || desk.isLocked(m.id)))
    setCaption(null)
    clearAllReplyTimers()
  }, [clearAllReplyTimers, desk])

  // A frame from a vision panel goes through the normal upload pipeline, so it
  // appears as an attachment chip above the bar exactly like a dropped file.
  const handleVisionCapture = useCallback((file) => {
    window.dispatchEvent(new CustomEvent('nandi-drop-files', { detail: [file] }))
    setTimeout(() => chatInputRef.current?.focus(), 50)
  }, [])

  // The Live button (top bar, the desktop tray, Ctrl+Alt+L). On: Nandi stops
  // talking here, so there is one voice; Live takes this page's mic and
  // sign-in. A key missing: its settings open instead. Off: Live stops
  // listening (tasks already given still finish).
  const setLive = useCallback((on) => {
    const client = liveRef.current
    if (!on) { client.stop(); return }
    if (client.getState().on && !client.getState().tap) return
    // No check for keys here: on the voice server Live needs none in this browser. Where it does (Live in
    // this page), the start says needKeys and the settings open (the subscription above).
    liveOnRef.current = true
    stopSpeech()
    try { liveMemory().setItem(LIVE_KEY, '1') } catch { /* storage blocked */ }
    client.start()
  }, [])
  const toggleLive = useCallback(() => setLive(!liveRef.current.getState().on), [setLive])
  const endPcAgent = useCallback(() => { liveRef.current.pcModeOff() }, [])      // the PC agent badge (spec L-024)
  const liveMicBlocked = useCallback(() => (liveOnRef.current ? 'Live is on: Nandi already hears you through Live.' : ''), [])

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
  const handleShowLogsChange = useCallback((next) => {
    localStorage.setItem('nandi_show_logs', next)
    setShowLogs(next)
  }, [])

  const changeAmbientDelay = useCallback((seconds) => setAmbientDelayState(setAmbientDelay(seconds)), [])
  const changeTalkLinger = useCallback((seconds) => setTalkLingerState(setTalkLinger(seconds)), [])
  const changeAskCards = useCallback((on) => {
    setAskCardsState(setAskCards(on))
    if (!on) munshiRef.current.stop()
  }, [])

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

  // ── The owner's Dak (lib/dak.js; Brain: manager/dak.py) ─────
  // The box loads when it opens; what it shows as new is then marked seen (by id, so an item
  // that came meanwhile stays new), and the bell on every screen follows.
  const loadDak = useCallback(async (markSeen) => {
    try {
      const data = await fetchDak()
      setDak(s => dakFromList(s, data))
      const fresh = (Array.isArray(data?.items) ? data.items : []).filter(i => i && !i.seen && i.id).map(i => String(i.id))
      if (markSeen && fresh.length) await dakSeen(fresh)
      return data
    } catch (err) {
      setDak(s => ({ ...s, error: err?.message || 'not reachable' }))
      return null
    }
  }, [])
  const dakLoadRef = useRef(null)
  dakLoadRef.current = loadDak
  const openDak = useCallback(async () => {
    if (dakOpenRef.current) showCard('dak')
    else setDakOpenAt(Date.now())
    return loadDak(true)
  }, [loadDak, showCard])
  openDakRef.current = openDak
  // Opened with the link of a WhatsApp message (/open?q=14, /open?dak=<id>; public/open): his Dak, at that question or thing. Once: the address is clean again.
  useEffect(() => {
    const want = dakLink(window.location.search)
    if (!want) return
    window.history.replaceState(null, '', window.location.pathname)
    setDak(s => dakWanted(s, want))
    openDakRef.current().then((data) => {
      if (want.question && data && !(data.items || []).some(i => i?.source_ref?.question === want.question)) {
        toast('Dak', `Question ${want.question} is closed already.`)
      }
    })
  }, [toast])
  const toggleDak = useCallback(() => {
    if (desk.has('dak')) act([{ do: 'close', what: 'dak' }])
    else openDak()
  }, [desk, act, openDak])
  const clearDak = useCallback((ids) => {
    setDak(s => dakDoneHere(s, ids))
    dakDone(ids).catch(err => {
      setDak(s => ({ ...s, error: `Not cleared: ${err?.message || 'not reachable'}` }))
      loadDak(false)
    })
  }, [loadDak])
  // A lock keeps a thing through "clear all"; "Bring back" undoes the last clearing (10 minutes). The brain then
  // tells every open board (dak_state), which loads again.
  const lockDak = useCallback((ids, on) => {
    setDak(s => dakLockedHere(s, ids, on))
    dakLock(ids, on).catch(err => {
      setDak(s => ({ ...s, error: `Not ${on ? 'locked' : 'unlocked'}: ${err?.message || 'not reachable'}` }))
      loadDak(false)
    })
  }, [loadDak])
  const backDak = useCallback(() => {
    dakBack().then(() => loadDak(false)).catch(err => setDak(s => ({ ...s, error: `Nothing came back: ${err?.message || 'not reachable'}` })))
  }, [loadDak])
  const boardDak = useCallback((change) => setDak(s => dakBoard(s, change)), [])
  // What the brain asks of the board (card_do: dak_open, dak_list, dak_next, dak_prev; hooks/useCards.js).
  const dakNowRef = useRef(dak)
  dakNowRef.current = dak
  const dakDo = useCallback((acts) => {
    const open = !!dakOpenRef.current && !desk.isClosing('dak')    // fading out: closed (an open brings it back)
    const r = dakActs(dakNowRef.current, acts, open)
    dakNowRef.current = r.s
    setDak(prev => dakActs(prev, acts, open).s)
    if (r.opens) openDak()
    else if (r.done.some(d => d.do === 'dak_open' || d.do === 'dak_list')) showCard('dak')
    return r
  }, [desk, openDak, showCard])
  const dakDoRef = useRef(null)
  dakDoRef.current = dakDo
  const handleSendRef = useRef(null)
  handleSendRef.current = handleSend
  // An item that proposes something: his yes sends its command as if he had typed it.
  const answerDak = useCallback((item, yes) => {
    if (yes && item.action) handleSendRef.current?.(item.action.then, [])
    clearDak([item.id])
  }, [clearDak])
  const retryDak = useCallback(() => {
    setDak(s => ({ ...s, error: '' }))
    loadDak(true)
  }, [loadDak])
  // Live's answer to an offer (spec L-016): told to the brain; his yes opens the box first, so the
  // items he said yes to still show as new.
  useEffect(() => liveRef.current.onDak((e) => {
    if (dakOfferRef.current === e.offer_id) dakOfferRef.current = ''
    if (e.outcome === 'action_yes' || e.outcome === 'action_no') {   // his answer by voice to an item's own question: done with it
      if (e.item_id) clearDak([e.item_id])
      return
    }
    const tell = () => sendDisplay({ type: 'dak_offer_result', offer_id: e.offer_id, outcome: e.outcome })
    if (e.outcome === 'shown') openDak().finally(tell)
    else tell()
  }), [openDak, clearDak])

  // "Got it" on a card Nandi says (or said) out loud: the brain closes the talk
  // everywhere, and a line still playing or listening here stops at once.
  const handleTalkAck = useCallback((msg) => {
    if (!msg?.talkId) return
    const sent = sendDisplay({ type: 'talk_ack', talk_id: msg.talkId })
    if (sent) talkRef.current?.ackedHere(msg.talkId)
    setMessages(prev => prev.map(m => (m.id === msg.id ? { ...m, talkAck: sent ? 'sent' : 'failed' } : m)))
  }, [])

  // A card's body. Every handler here is stable, so this function is too, and
  // a card's body is rebuilt only when its own item changes.
  const renderContent = useCallback((item) => {
    const m = item.data
    switch (item.type) {
      case 'vision': return <VisionBox box={m} onCapture={handleVisionCapture} onAspect={setAspect} />
      case 'plan': return <PlanCard msg={m} onAnswer={handlePromptAnswer} onChange={handlePlanChange} />
      case 'memoryPlan': return <MemoryPlanCard msg={m} onAnswer={handlePromptAnswer} onChange={handleMemoryPlanChange} />
      case 'jobPlan': return <JobPlanCard msg={m} onAnswer={handlePromptAnswer} />
      case 'prompt': return <PromptCard msg={m} onAnswer={handlePromptAnswer} />
      case 'job': return <ActivityCard item={m} onStop={handleStopTask} />
      case 'notification': return <NotificationCard msg={m} onTalkAck={handleTalkAck} />
      case 'answer': return <AnswerCard msg={m} />
      case 'dak': return <DakBox dak={m} onShowFile={showFileHere} onAnswer={answerDak} onClear={clearDak} onLock={lockDak}
        onBack={backDak} onBoard={boardDak} onRetry={retryDak} />
      case 'key': return <SecretCard item={m} desk={desk} onCopy={copyKey} />
      default: return null
    }
  }, [handleVisionCapture, handlePromptAnswer, handlePlanChange, handleMemoryPlanChange, handleStopTask, setAspect,
    handleTalkAck, liveAwake, liveUi.door, answerDak, clearDak, lockDak, backDak, boardDak, retryDak, desk, copyKey])

  const raiseCard = useCallback(id => desk.raise(id), [desk])

  // ── The desktop app ────────────────────────────────────
  // One spoken turn (the globe; an older app's `wake`): the mic listens until a
  // tap (or Space) stops it, the words go at once (whatever "Auto-send after
  // speech" says) and the reply is read out.
  // While Live listens the mic refuses and says why: Live is the ear then.
  const spokenTurn = useCallback(() => {
    if (isSpeechBusy()) stopSpeech()
    chatInputRef.current?.startMic({ spoken: true })
  }, [])

  // The talk key of a contract-3 app (Ctrl+Alt+N, the tray's Talk to Nandi,
  // `nandi --wake`), which this page answers itself: Live wakes (awake already,
  // it stays awake) and its card comes up over the other apps. Live off: it
  // starts, and wakes as soon as it listens; the card is there at once and says
  // so, and why when it takes long or can't start. A key missing: the app
  // comes forward on Settings › Live conversation.
  const talkKey = useCallback(() => {
    const client = liveRef.current
    const st = client.getState()
    if (st.on && !st.tap) {
      if (st.conn !== 'open' || !st.listening) {       // still starting: woken as soon as it listens
        wakeWhenReadyRef.current = Date.now() + 30000
        popupRef.current?.summon({ starting: true })
        return
      }
      client.wake('shortcut')
      popupRef.current?.summon()
      return
    }
    wakeWhenReadyRef.current = Date.now() + 30000
    setLive(true)
    popupRef.current?.summon({ starting: true })
  }, [setLive])

  // Its commands: Live on/off (the tray, Ctrl+Alt+L, `nandi --live`); `wake`
  // (the app's talk key; an older app's too) and `sleep`. Anything else is
  // ignored, an older app's Speak switch too (this page never speaks first).
  // `wake` from a contract-3 app is talkKey(); from an older app, with Live on
  // it wakes Live (awake already, it stays awake) and with Live off it is one
  // spoken turn, as before. `sleep` puts Live to sleep (the talk key never
  // does; 0.3 has no sender for it yet).
  useEffect(() => {
    if (!isDesktop) return undefined
    return onDesktopCommand((c) => {
      switch (c?.command) {
        case 'live': setLive(typeof c.on === 'boolean' ? c.on : !liveRef.current.getState().on); break
        case 'wake':
          if (desktopContract >= 3) talkKey()
          else if (liveRef.current.getState().on) liveRef.current.wake('shortcut')
          else spokenTurn()
          break
        case 'sleep': if (liveRef.current.getState().on) liveRef.current.sleep('shortcut'); break
        default:
      }
    })
  }, [setLive, spokenTurn, talkKey])

  // The tray follows this: its Live switch, and why Live stopped. A contract-3
  // app also hears whether Live is asleep, and that this page answers the talk
  // key itself (talk). An older app (contract 1) also shows its Speak switch,
  // always off now (this page never speaks first), and "paused": this page no
  // longer listens for "Hey Nandi" there.
  useEffect(() => {
    if (!isDesktop) return
    reportDesktopState({
      connected,
      speakOn: false,
      live: liveUi.on,
      liveListening: liveUi.listening,
      liveError: liveUi.error,
      liveDown: false,            // Live runs in this page: there is no PC service to be down
      ...(desktopContract >= 3 ? { liveAsleep: liveUi.asleep, talk: true } : {}),
      ...(desktopContract < 2 ? { paused: true, voice: 'off', phase: null } : {}),
    })
  }, [connected, liveUi.on, liveUi.listening, liveUi.error, liveUi.asleep])

  const hasItems = items.length > 0
  const narrow = useNarrow()
  // Small cards (pills, chips) leave the core its place in the middle.
  const stageMode = useHeld(view.open > 0, DOCK_HOLD_MS)

  // Opening a stream that is already on screen brings its card to the front.
  const { boxes, openStream: openNewStream, focusRequest } = vision
  const openStream = useCallback((streamId, label) => {
    const open = boxes.find(b => b.streamId === streamId && b.type !== 'audio_stream')
    if (open) showCard(open.id)
    else openNewStream(streamId, label)
  }, [boxes, openNewStream, showCard])
  const consoleVision = useMemo(() => ({ ...vision, openStream }), [vision, openStream])

  // The brain showed again a file, a live mic or a stream that is already open: the same.
  useEffect(() => {
    if (focusRequest?.id) showCard(focusRequest.id)
  }, [focusRequest, showCard])

  // The dock's height, for the stage's bottom edge. Written straight to a CSS
  // variable: it changes with the bar (attachments, a notice), and a React
  // state per change would re-render the whole screen.
  // The same measure tells the core how much of the bottom is taken: the dock, and the captions
  // floating above it. Once there is a caption its box is kept even while it is faded, and
  // counted as at least three lines, so the core does not move with every exchange. With Live on,
  // his live words float above the typing box (LiveWords, outside the dock's height): their room
  // is kept too, so they never cover the core.
  const liveOn = liveUi.on
  useEffect(() => {
    const dock = dockRef.current, main = mainRef.current
    if (!dock || !main) return undefined
    const measure = () => {
      main.style.setProperty('--dock-h', `${Math.ceil(dock.offsetHeight)}px`)
      const rest = restRef.current
      const dockTop = dock.getBoundingClientRect().top
      const captionH = rest && rest.offsetHeight ? Math.max(rest.offsetHeight, CAPTION_ROOM) : 0
      const wordsH = liveOn ? LIVE_WORDS_ROOM : 0
      const above = Math.max(captionH ? CAPTION_GAP + captionH : 0, wordsH)
      bottomTakenRef.current = Math.max(0, Math.ceil(main.getBoundingClientRect().bottom - (dockTop - above)))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(dock)
    ro.observe(main)
    if (restRef.current) ro.observe(restRef.current)
    return () => ro.disconnect()
  }, [liveOn])

  // ── What Nandi is doing ────────────────────────────────
  const pending = useMemo(() => [...messages].reverse().find(m => m.thinking), [messages])
  const activities = useMemo(() => messages.filter(m => m.role === 'activity'), [messages])
  const runningJob = useMemo(() => [...activities].reverse().find(a => a.state !== 'done'), [activities])
  const promptOpen = messages.some(isOpenPrompt)
  const workRunning = anyRunning(work)
  // The core moves for Nandi only: while the user talks (the Talk button) it
  // keeps whatever calm state it would otherwise show.
  const coreState = !connected ? 'offline'
    : speaking || liveUi.speaking ? 'speaking'
    : asking.phase === 'listening' || asking.phase === 'thinking' ? asking.phase        // his answer to a card
    : promptOpen ? 'needs'
    : runningJob || workRunning ? 'working'
    : micPhase === 'transcribing' || pending ? 'thinking'
    : 'idle'
  // Task cards in the middle: the core stands aside for them (lib/globe.js).
  const coreMode = ambient ? 'ambient' : stageMode ? (narrow ? 'narrow-dock' : 'dock') : workUp ? 'aside' : 'center'

  // ── The conversation as turns, and the Nandi box ──────────
  // lib/turns.js joins the chat, Live and the brain's cards by request id: the console's Transcript
  // shows every turn, newest first; the Nandi box (lib/talkBox.js, TalkWindow) the recent ones,
  // newest first too, in a panel pinned to the top right. The box opens when the conversation moves
  // (a command sent, a reply, a step) and folds after the owner's quiet time (Settings; 12 s by
  // default): a task running, a reply pending, an open card or someone talking — Nandi, or he — keeps
  // it, and the quiet time counts from when the talking ended. After its ✕, or "clear the screen", it
  // stays down until something newer happens. The globe stays where it is; the cards on the stage make
  // room for the box (the owner's choice); his words while he speaks show above the typing box.
  const cardList = useMemo(() => Object.values(work.cards), [work])
  const turns = useMemo(() => buildTurns({ messages, liveLines: liveLog.entries, cards: cardList, liveTasks }),
    [messages, liveLog.entries, cardList, liveTasks])
  const busy = speaking || liveUi.speaking || liveUi.hearing || micPhase !== 'idle'
  // When the talking last started or ended: the quiet time counts from its end.
  const [busyAt, setBusyAt] = useState(0)
  const busySeenRef = useRef(false)
  useEffect(() => {
    if (!busySeenRef.current && !busy) { busySeenRef.current = true; return }
    busySeenRef.current = true
    setBusyAt(Date.now())
  }, [busy])
  const talkAct = useMemo(
    () => talkActivity({ cards: cardList, messages, liveLines: liveLog.entries, busy, busyAt, hushes, small: chips }),
    [cardList, messages, liveLog.entries, busy, busyAt, hushes, chips])
  useEffect(() => {
    const now = Date.now()
    const linger = talkLinger * 1000
    const up = talkIsUp(talkAct, now, talkDismissedAt, linger, talkUpRef.current)
    talkUpRef.current = up
    setTalkUp(up)
    if (up) setTalkSince(s => s || Math.min(talkAct.at || now, now) - 2000)
    if (!up) return undefined
    const foldsAt = talkFoldsAt(talkAct, linger)
    if (!foldsAt) return undefined
    const t = setTimeout(() => { talkUpRef.current = false; setTalkUp(false) }, Math.max(0, foldsAt - now) + 30)
    return () => clearTimeout(t)
  }, [talkAct, talkDismissedAt, talkLinger])
  const talkHeld = useHeld(talkUp, TALK_LEAVE_MS)
  useEffect(() => { if (!talkHeld) setTalkSince(0) }, [talkHeld])
  // Folding: the captions it replaced do not come back with the last exchange (the box showed it),
  // and neither do the finished task cards it showed (lib/work.js foldWithBox): the box clears
  // completely; the Transcript and the Activity tab keep everything.
  useEffect(() => {
    if (talkUp || !talkHeld) return
    setCaption(null)
    setWork(w => foldWithBox(w, Date.now()))
  }, [talkUp, talkHeld])

  // The box at the top right takes room: the core centres itself in what is left (beside it; under it on a
  // phone), and the cards make room for it: on the stage it is a corner the layout leaves free
  // (hooks/useTalkCorner.js), in a phone's list two CSS variables on the main area (App.css .stage--list:
  // --talk-right, --talk-top). Back to nothing when it folds.
  const talkDockRef = useRef(null)
  const { corner, cardsUnder } = useTalkCorner(talkUp && !narrow, mainRef, talkDockRef)
  const roomFor = useCallback((n, one) => {
    desk.one = one
    desk.setRoom(n, Date.now() / 1000)
  }, [desk])
  const sideTakenRef = useRef({ right: 0, top: 0 })
  useLayoutEffect(() => {
    const main = mainRef.current
    const box = talkDockRef.current
    const clear = () => {
      sideTakenRef.current = { right: 0, top: 0 }
      if (main) { main.style.removeProperty('--talk-right'); main.style.removeProperty('--talk-top') }
    }
    if (!talkHeld || !main || !box) { clear(); return undefined }
    const measure = () => {
      const m = main.getBoundingClientRect()
      const b = box.getBoundingClientRect()
      if (!b.width || !m.width) return
      const onTop = !!window.matchMedia?.(TALK_TOP_QUERY).matches
      const right = onTop ? 0 : Math.max(0, Math.ceil(m.right - b.left + 12))
      const top = onTop ? Math.max(0, Math.ceil(b.bottom - m.top + 8)) : 0
      const was = sideTakenRef.current
      if (was.right === right && was.top === top) return
      sideTakenRef.current = { right, top }
      main.style.setProperty('--talk-right', `${right}px`)
      main.style.setProperty('--talk-top', `${top}px`)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    ro.observe(main)
    return () => { ro.disconnect(); clear() }
  }, [talkHeld])
  const talkTurns = useMemo(() => (talkHeld ? boxTurns(turns, talkSince) : []), [turns, talkHeld, talkSince])
  talkTurnsRef.current = talkTurns
  const dismissTalk = useCallback(() => act([{ do: 'close', what: 'talk' }]), [act])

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
    blocked: micPhase !== 'idle' || speaking || !!pending || promptOpen || !!runningJob || workUp || workRunning
      || paletteOpen || settingsOpen || consoleOpen || streamsOpen || isDragging || hasItems || talkHeld,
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
  useEffect(() => { if (speaking || promptOpen || workUp || talkUp) setAmbient(false) }, [speaking, promptOpen, workUp, talkUp])

  // ── Commands (menu and palette) ────────────────────────
  const openConsole = useCallback((tab) => { setConsoleTab(tab); setConsoleOpen(true) }, [])

  // What a navigate / ui_set frame from the brain does here (see uiControlRef).
  uiControlRef.current = ({ action, view, target, value }) => {
    if (action === 'navigate') {
      setAmbient(false)
      if (view === 'chat') { setConsoleOpen(false); setSettingsOpen(false); setStreamsOpen(false); return }
      if (view === 'settings') { setSettingsOpen(true); return }
      if (view === 'streams') { setStreamsOpen(true); return }
      openConsole(view)
      return
    }
    switch (target) {
      case 'theme': if (THEMES[value]) setTheme(value); break
      case 'scheme': if (SCHEMES[value]) setScheme(value); break
      case 'ambient': setAmbient(value); break
      case 'camera': if (value) vision.startCamera(); else vision.stopCamera(); break
      case 'camera_sound': vision.setCameraSound(value); break
      case 'microphone': if (value !== micShare.on) toggleMicShare(value); break
      case 'logs': handleShowLogsChange(value); break
      default:
    }
  }
  // The Talk button's mic (a spoken turn: its answer is read out).
  const toggleMic = useCallback(() => {
    chatInputRef.current?.toggleMic()
  }, [])
  // The globe. While Nandi talks (or is about to) a tap only stops her — the
  // next tap listens. Otherwise it toggles the mic, as the Talk button does; in
  // the desktop app it is always sent at once (one spoken turn, the reply read out).
  // With Nandi Live on, the globe is Live's switch instead: a tap wakes it or puts it to sleep
  // (its colour: green awake, deep blue asleep), as Wake and Sleep on the old Live panel did.
  const globeTap = useCallback(() => {
    const st = liveRef.current.getState()
    const action = globeTapAction({ on: st.on, listening: st.conn === 'open' && st.listening, asleep: st.asleep })
    if (action === 'wake') { liveRef.current.wake('tap'); return }
    if (action === 'sleep') { liveRef.current.sleep('tap'); return }
    if (action === 'none') return
    if (isSpeechBusy()) { stopSpeech(); return }
    // Listening for his answer to a card: the tap ends that.
    if (['listening', 'thinking'].includes(munshiRef.current.current()?.phase)) { munshiRef.current.stop(); return }
    chatInputRef.current?.toggleMic(isDesktop ? { spoken: true } : undefined)
  }, [])
  // The docked globe is a button. After a mouse click it gives the focus up,
  // so a later Space reaches hold-to-talk instead of clicking the button again.
  const dockGlobeClick = useCallback((e) => {
    if (e.detail > 0) e.currentTarget.blur()
    globeTap()
  }, [globeTap])
  const openStreams = useCallback(() => setStreamsOpen(true), [])
  const autoArrange = useCallback(() => stageRef.current?.autoArrange(), [])

  const cameraSound = Boolean(vision.cameraPath?.sound)     // its microphone goes along
  // How the Space key dictates (Settings → Space key), read at each render for the hints.
  const spaceHint = getSpaceMode() === 'tap' ? 'tap Space' : 'hold Space'
  const menuItems = [
    { label: 'Settings', onSelect: () => setSettingsOpen(true) },
    { label: consoleOpen ? 'Close console' : 'Open console', hint: 'Ctrl `', onSelect: () => setConsoleOpen(o => !o) },
    { label: 'Logs', hint: 'L', onSelect: () => openConsole('logs') },
    { label: 'Files', onSelect: () => openConsole('files') },
    { label: 'Scheduled tasks', onSelect: () => openConsole('tasks') },
    { label: 'Routines', onSelect: () => openConsole('routines') },
    { label: 'Camera events', onSelect: () => openConsole('events') },
    { label: 'Live audio', onSelect: openStreams },
    { label: vision.cameraOn ? 'Stop sharing camera' : 'Share camera', onSelect: vision.toggleCamera },
    null,
    { label: 'Auto-arrange the cards', hint: 'O', onSelect: autoArrange },
    { label: 'Clear the screen', hint: 'Esc Esc', onSelect: clearStage },
    { label: 'Bring back what closed', hint: 'U', onSelect: bringBack },
    { label: 'Ambient mode', onSelect: () => setAmbient(true) },
    { label: 'All commands', hint: 'Ctrl K', onSelect: () => setPaletteOpen(true) },
  ]

  const commands = [
    { label: 'Ask Nandi', hint: '/', onSelect: () => chatInputRef.current?.focus() },
    { label: 'Talk', hint: isDesktop ? 'click the core' : spaceHint, onSelect: isDesktop ? spokenTurn : toggleMic },
    { label: 'Stop Nandi talking', hint: 'Space', onSelect: stopSpeech },
    { label: 'Open live audio streams', onSelect: openStreams },
    { label: micShare.on ? 'Stop sharing this microphone' : 'Share this microphone', onSelect: () => toggleMicShare(!micShare.on) },
    { label: 'Open settings', onSelect: () => setSettingsOpen(true) },
    ...(canOpenDesktopSettings ? [{ label: 'Open desktop app settings', hint: 'Ctrl ,', onSelect: () => openDesktopSettings('general') }] : []),
    { label: 'Open transcript', hint: 'console', onSelect: () => openConsole('transcript') },
    { label: 'Open logs', hint: 'L', onSelect: () => openConsole('logs') },
    { label: 'Open activity', hint: 'console', onSelect: () => openConsole('activity') },
    { label: 'Open devices', hint: 'console', onSelect: () => openConsole('devices') },
    { label: 'Open files', hint: 'console', onSelect: () => openConsole('files') },
    { label: 'Open scheduled tasks', hint: 'console', onSelect: () => openConsole('tasks') },
    { label: consoleOpen ? 'Close console' : 'Open console', hint: 'Ctrl `', onSelect: () => setConsoleOpen(o => !o) },
    { label: vision.cameraOn ? 'Stop sharing camera' : 'Share camera', onSelect: vision.toggleCamera },
    { label: cameraSound ? 'Camera: microphone off' : 'Share camera with sound', onSelect: () => vision.setCameraSound(!cameraSound) },
    { label: 'Auto-arrange the cards', hint: 'O', onSelect: autoArrange },
    { label: 'Clear the screen', hint: 'Esc Esc', onSelect: clearStage },
    { label: 'Bring back what closed', hint: 'U', onSelect: bringBack },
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
  keysRef.current = { ambient, paletteOpen, settingsOpen, speaking, clearStage, bringBack, leaveFull, closeTop, stopAllJobs,
                      cycleTheme, clearConversation, consoleOpen, consoleTab }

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
      if (k.ambient) { if (!['Shift', 'Control', 'Meta', 'Alt'].includes(e.key)) setAmbient(false); return }
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen(o => !o); return }
      if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); k.clearConversation(); return }
      if (mod && (e.key === '`' || e.code === 'Backquote')) { e.preventDefault(); setConsoleOpen(o => !o); return }
      if (k.paletteOpen || k.settingsOpen) return

      if (e.key === 'Escape') {
        // The browser's own full screen: its Esc is the browser's.
        if (document.fullscreenElement) return
        // Esc while dictating throws the recording away.
        if (micPhaseRef.current === 'recording') { spaceHeldRef.current = false; chatInputRef.current?.cancelMic(); return }
        // A card full screen by voice: Esc leaves that first.
        if (k.leaveFull()) return
        if (e.shiftKey) { k.stopAllJobs(); return }
        // A card is being asked aloud: neither said to its end nor listened for (the card stays).
        if (munshiRef.current.current()) { munshiRef.current.stop(); return }
        if (k.speaking || isSpeechBusy()) { stopSpeech(); return }
        const now = performance.now()
        if (now - lastEscRef.current < DOUBLE_ESC_MS) { k.clearStage(); lastEscRef.current = 0; return }
        lastEscRef.current = now
        k.closeTop()
        return
      }
      // He starts typing while the page listens for his answer to a card: he answers that way.
      if (isTyping(document.activeElement) && !mod && !e.altKey && e.key.length === 1
        && munshiRef.current.current()?.phase === 'listening') munshiRef.current.stop()
      if (isTyping(document.activeElement) || mod || e.altKey) return
      if (e.key === '/') { e.preventDefault(); chatInputRef.current?.focus(); return }
      if (e.key === 'o' || e.key === 'O') { stageRef.current?.autoArrange(); return }
      if (e.key === 'u' || e.key === 'U') { k.bringBack(); return }
      if (e.key === 't' || e.key === 'T') { k.cycleTheme(); return }
      // L: straight to the recent logs (again: close them).
      if (e.key === 'l' || e.key === 'L') {
        if (k.consoleOpen && k.consoleTab === 'logs') setConsoleOpen(false)
        else { setConsoleTab('logs'); setConsoleOpen(true) }
        return
      }
      // Enter sends what is waiting in the bar (dictated words) even though the focus is not in
      // the text box; while dictating it stops and sends. A focused button or link keeps Enter
      // for itself.
      if (e.key === 'Enter' && !e.shiftKey) {
        const tag = document.activeElement?.tagName
        if (tag === 'BUTTON' || tag === 'A') return
        if (chatInputRef.current?.send()) e.preventDefault()
        return
      }
      // Space: while Nandi talks (or is about to), a press only stops her —
      // that press never starts the mic, even held. Otherwise it dictates, as
      // Settings → Space key says: tap (press to start, press again to stop;
      // the words wait in the box for Enter) or hold (stops on letting go).
      // A focused button takes Space itself (the browser clicks it).
      if (e.code === 'Space' && document.activeElement?.tagName !== 'BUTTON') {
        e.preventDefault()
        if (e.repeat) return
        if (isSpeechBusy()) {
          stopSpeech()
          spaceStoppedRef.current = true
          return
        }
        if (getSpaceMode() === 'tap') {
          if (!spaceStoppedRef.current) chatInputRef.current?.toggleMic()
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

  const showHint = messages.length === 0 && !hasItems && coreState === 'idle' && coreMode === 'center' && !talkHeld
  // The camera button in the chat bar: the same switch as the menu's "Share camera".
  const cameraOn = vision.cameraOn
  const toggleCamera = vision.toggleCamera
  const camera = useMemo(() => ({ on: cameraOn, onToggle: toggleCamera }), [cameraOn, toggleCamera])
  const micNotice = micShare.on && !micShare.busy
    ? { label: 'Mic shared', title: `This device's microphone is being shared as ${micStreamId()}`, onClick: openStreams }
    : cameraSound
      ? { label: 'Camera with sound', title: 'This device\'s microphone goes along with its camera. Click to turn it off.',
        onClick: () => vision.setCameraSound(false) }
      : null
  // A brain that sends task cards (work.known) shows them instead of the old job pill.
  const jobStrip = work.known ? null : <JobStrip job={runningJob} pending={pending ? pending.progress : null} onStop={handleStopTask} />
  const openPrompts = useMemo(() => messages.filter(isOpenPrompt), [messages])
  // With Munshi, Live is told of every open card by its id (those from before it was on, or from a
  // reconnect, too) and when one is gone; what to say about one comes with `prompt_ask`.
  const liveCardsRef = useRef(new Map())            // id → { title, requestId }, as Live was told
  const liveHears = munshiOn && liveUi.on && liveUi.listening
  useEffect(() => {
    const told = liveCardsRef.current
    if (!liveHears) { told.clear(); return }
    const open = new Set(openPrompts.map(p => p.id))
    for (const id of [...told.keys()]) {
      if (open.has(id)) continue
      told.delete(id)
      liveRef.current.needsYou('', false, { id, outcome: messages.find(m => m.role === 'prompt' && m.id === id)?.status || '' })
    }
    for (const p of openPrompts) {
      if (told.has(p.id)) continue
      told.set(p.id, { title: p.title || p.message, requestId: p.requestId || '' })
      liveRef.current.needsYou(told.get(p.id).title, true, { id: p.id, requestId: p.requestId || '' })   // requestId: its task (L-021)
    }
  }, [openPrompts, messages, liveHears])
  // The card being asked here is gone (closed while this screen was disconnected, or its time ran out).
  useEffect(() => {
    if (asking.id && messages.some(m => m.role === 'prompt' && m.id === asking.id && !isOpenPrompt(m))) munshiRef.current.closed(asking.id)
  }, [asking.id, messages])
  const workStack = (placement) => (
    <WorkStack work={work} prompts={openPrompts} activities={activities} live={liveUi.on ? liveRef.current : null}
      placement={placement} onStop={handleWorkStop} onShown={setWorkUp} />
  )

  // The Nandi box's data, written to its store before paint (TalkWindow reads it, so the rest of
  // the screen need not re-render for every step or tick of the box's cards).
  const talkData = useMemo(() => ({
    turns: talkTurns, prompts: openPrompts, activities, voice: liveAwake && liveUi.door,
    coreState, onStop: handleWorkStop, onDismiss: dismissTalk,
  }), [talkTurns, openPrompts, activities, liveAwake, liveUi.door, coreState, handleWorkStop, dismissTalk])
  useLayoutEffect(() => { talkStoreRef.current.set(talkData) }, [talkData])
  const cardCount = view.open + view.small

  return (
    <div className={`screen${stageMode ? ' screen--stage' : ''}${ambient ? ' screen--ambient' : ''}${liveUi.on ? ' screen--live' : ''}${talkHeld ? ' screen--talk' : ''}`}
      onPointerDownCapture={ambient ? () => setAmbient(false) : undefined}>
      <TopBar coreState={coreState} menuItems={menuItems} scheme={scheme} onScheme={setScheme} notice={micNotice}
        live={{ on: liveUi.on, listening: liveUi.listening, asleep: liveUi.asleep, onToggle: toggleLive }}
        pcAgent={liveUi.pcMode ? { onOff: endPcAgent } : null}
        dak={{ unseen: dak.unseen, open: !!dakOpenAt, onToggle: toggleDak }} />

      <main className="screen__main" ref={mainRef}>
        <Core state={coreState} mode={coreMode} dockRef={globeRef}
          amplitudeRef={voiceLevelRef} anchorRefs={coreAnchors} bottomTakenRef={bottomTakenRef} sideTakenRef={sideTakenRef}
          onActivate={globeTap} light={liveLight(liveUi)} liveSpeaking={liveUi.speaking} />

        {!stageMode && work.known && !talkHeld && workStack('middle')}

        <Stage ref={stageRef} items={items} view={view} renderContent={renderContent} act={act}
          onRaise={raiseCard} narrow={narrow} corner={corner} onUnder={cardsUnder} onRoom={roomFor} onArrangedChange={setArranged} />

        {/* The Nandi box: pinned to the top right, the newest exchange on top (the cards make room). */}
        {talkHeld && (
          <div className="talk-dock" ref={talkDockRef}>
            <TalkWindow store={talkStoreRef.current} leaving={!talkUp} />
          </div>
        )}

        <section className="voice" aria-label="Nandi">
          {showHint && (
            <p className="voice__hint" ref={hintRef}>
              {/* With Live on the globe is Live's switch (its colour: green awake, deep blue asleep). */}
              {liveUi.on && liveUi.listening
                ? (liveUi.asleep ? (liveUi.inCall ? <>Quiet while you are on a call · tap the globe to wake Nandi</>
                  : <>Say “Hey Nandi”, or tap the globe, to wake Live</>)
                  : liveUi.long ? <>{LONG_NOTE}</>
                  : liveUi.pcMode ? <>PC agent is on · every sentence is a command for your PC</>
                    : <>Live is listening · tap the globe to put it to sleep</>)
                : liveUi.on && !liveUi.tap ? <>Live is connecting…</>
                : <>Click the core or {spaceHint.split(' ')[0]} <kbd>Space</kbd> to talk · tap either to stop Nandi</>}
            </p>
          )}
          {/* Under the core while it is in the middle; in the dock otherwise. */}
          {!stageMode && <div className="voice__strip" ref={stripRef}>{jobStrip}</div>}

          <div className="dock" ref={dockRef}>
            <div className="voice__bar">
              {/* What he is saying right now, just above the typing box (gone once Live sends it to Nandi). */}
              {liveUi.on && <LiveWords client={liveRef.current} />}
              {/* Reloaded while Live was on, and the page may not play sound yet: any tap starts it. */}
              {liveUi.tap && (
                <button type="button" className="voice-mode__unblock" onClick={() => liveRef.current.start()}>
                  Tap anywhere to resume Live
                </button>
              )}
              <div className="voice__input">
                <ChatInput ref={chatInputRef} onSend={handleSend} onMicPhase={setMicPhase}
                  camera={camera} micBlocked={liveMicBlocked} />
              </div>
            </div>

            {/* Where the core sits while cards are on the stage. */}
            <button className="dock__globe" ref={globeRef} onClick={dockGlobeClick} tabIndex={stageMode ? 0 : -1}
              aria-hidden={!stageMode}
              aria-label={liveUi.on && liveUi.listening ? (liveUi.asleep ? 'Wake Nandi Live' : 'Put Nandi Live to sleep')
                : speaking ? 'Stop Nandi talking' : 'Talk to Nandi'}
              title={liveUi.on && liveUi.listening ? (liveUi.asleep ? 'Live is asleep: click to wake it' : 'Live is awake: click to put it to sleep')
                : speaking ? 'Stop talking (Space)' : `Talk (or ${spaceHint})`} />

            <div className="dock__rest" ref={restRef}>
              {/* The dock's task lines live in the Nandi box while it is up. With Live on, his words show
                  above the typing box and everything Nandi says is in the box, so there are no captions. */}
              {!talkHeld && !liveUi.on && (
                <Captions caption={caption} hold={!!pending || speaking} docked={stageMode && !narrow} />)}
              {stageMode && (
                <div className="dock__end">
                  {work.known ? (talkHeld ? null : workStack('dock')) : jobStrip}
                  <span className="dock__count">{cardCount === 1 ? '1 card' : `${cardCount} cards`}</span>
                  {arranged && (
                    <button className="dock__btn" onClick={autoArrange} title="Put every card back in place (O)">Auto-arrange</button>
                  )}
                  <button className="dock__btn" onClick={clearStage} disabled={!hasItems}
                    title="Close every card (Esc Esc). A live camera and what you locked stay; U brings the rest back">Clear</button>
                </div>
              )}
            </div>
          </div>
        </section>

        <Toasts toasts={toasts} onDismiss={dismissToast} />
        {canPopup && <LivePopup ref={popupRef} client={liveRef.current} items={items} workLine={workLine(work)} />}
        {canCaption && <PcCaption client={liveRef.current} items={items} />}
        {ambient && <AmbientClock />}
      </main>

      <Console
        open={consoleOpen} onToggle={() => setConsoleOpen(o => !o)}
        tab={consoleTab} onTab={setConsoleTab}
        turns={turns} activities={activities} onStopActivity={handleStopTask} onWorkStop={handleWorkStop} onOpenAnswer={reopenAnswer}
        workNow={runningCards(work)} workHistory={historyCards(work)}
        showLogs={showLogs} connected={connected} capDevices={capDevices}
        vision={consoleVision} tasksVersion={tasksVersion} routinesVersion={routinesVersion}
      />

      {settingsOpen && (
        <SettingsPanel
          onClose={() => { setSettingsOpen(false); setSettingsFocus('') }}
          focus={settingsFocus}
          onLogout={onLogout}
          showLogs={showLogs}
          onShowLogsChange={handleShowLogsChange}
          theme={theme}
          onThemeChange={setTheme}
          scheme={scheme}
          onSchemeChange={setScheme}
          onOpenAudioStreams={() => { setSettingsOpen(false); setStreamsOpen(true) }}
          ambientDelay={ambientDelay}
          onAmbientDelayChange={changeAmbientDelay}
          talkLinger={talkLinger}
          onTalkLingerChange={changeTalkLinger}
          askCards={askCards}
          onAskCardsChange={changeAskCards}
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

      {isDragging && (
        <div className="drop-overlay">
          <span className="drop-overlay__label">Drop files to attach</span>
        </div>
      )}
    </div>
  )
}
