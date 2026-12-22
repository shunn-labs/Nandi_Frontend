import React, { useState, useRef, useCallback, useEffect, useLayoutEffect, forwardRef, useImperativeHandle } from 'react'
import Attachment, { filesOf, namePasted } from './Attachment.jsx'
import { IconPaperclip, IconMic, IconSend, IconCamera } from './Icons.jsx'
import { MAX_RECORD_MS } from '../lib/audioRecorder.js'
import { Dictation, joinWords } from '../lib/dictation.js'
import { stopSpeech, isSpeechBusy } from '../lib/speechBus.js'
import { getSpaceMode } from '../lib/uiPrefs.js'

// The box grows with what is in it up to six lines, then scrolls.
const MAX_BOX_PX = 168
// Taller than this, the text has wrapped past one line.
const ONE_LINE_PX = 50

const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/**
 * The compact, voice-first bar: a big mic button first, then the text box,
 * attach, and Send only once there is something to send.
 *
 * The mic (the button, or the Space key: tap, or hold — Settings) is live
 * dictation (lib/dictation.js): it turns blue, and your words appear in the box
 * once steady, a second or so behind, never swapped. The bar turns into two rows:
 * the words across its whole width, the buttons under them; the box grows, then
 * scrolls. Press the mic (or Space) again to stop: the words wait in the box. Enter sends, also while
 * still dictating. Esc or ✕ throws the dictation away. Without a live ticket
 * from the voice server the words come when you stop, from one recording (with
 * the voice check, as before).
 *
 * Everything sent from here is answered aloud once, typed or dictated (not while
 * Live is on: ChatView's say() leaves the voice to Live).
 *
 * Typing or starting the mic while Nandi is speaking (or about to) cuts her
 * voice off — her clips included. The mic button then listens at once; the
 * globe and Space only stop her (ChatView).
 *
 * onMicPhase(phase)         'idle' | 'recording' (dictating) | 'transcribing' (the last words)
 * camera                    optional { on, onToggle }: the camera button (this device's camera,
 *                           shared with Nandi — the menu's "Share camera")
 * micBlocked()              optional: '' or why the mic may not start now (Live listens instead)
 * onSend(text, attachments, { spoken })   spoken: its reply is read out
 * ref: focus(), toggleMic(opts), startMic(opts), stopMic(), cancelMic(),
 *      send() → true when something was sent or is about to be (Enter outside the text box;
 *      while dictating, it stops and sends)
 *      opts { spoken: true }: the desktop app's globe — the words go at once when it stops.
 */
const ChatInput = forwardRef(function ChatInput({
  onSend,
  onMicPhase,
  camera,
  micBlocked,
}, ref) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState([])
  const [uploading, setUploading] = useState(false)
  // idle → recording (dictating) → transcribing (the last words) → idle. phaseRef is the same
  // value without waiting for a render: hold-Space can press and release within one frame.
  const [phase, setPhaseState] = useState('idle')
  const phaseRef = useRef('idle')
  const [elapsed, setElapsed] = useState(0)
  // Mic and speech failures, said on the line above the bar.
  const [micError, setMicError] = useState('')
  const attachRef = useRef(null)
  const textareaRef = useRef(null)
  const micBtnRef = useRef(null)
  // The latest text and attachments without waiting for a render (a dictation ends and sends at once).
  const textRef = useRef(text)
  textRef.current = text
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  const uploadingRef = useRef(uploading)
  uploadingRef.current = uploading
  // The dictation under way, what was in the box before it, and whether it goes when it stops.
  const dictRef = useRef(null)
  const baseRef = useRef('')
  const sendOnStopRef = useRef(false)
  const recording = phase === 'recording'
  const transcribing = phase === 'transcribing'
  // Two rows — the words across the whole width on top, the buttons under them — from the moment
  // dictation starts or typed text wraps, until the box is empty again (switching back and forth on
  // every wrap would itself flicker).
  const [wrapped, setWrapped] = useState(false)
  const tall = wrapped || phase !== 'idle'

  const setPhase = useCallback((next) => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])

  useEffect(() => { onMicPhase?.(phase) }, [phase, onMicPhase])

  // The dictation's clock (only this bar re-renders for it).
  useEffect(() => {
    if (!recording) return undefined
    const started = Date.now()
    setElapsed(0)
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500)
    return () => clearInterval(id)
  }, [recording])

  // The box grows with its text up to six lines; while dictating it keeps the newest words in view.
  useLayoutEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, MAX_BOX_PX) + 'px'
    if (phaseRef.current !== 'idle') ta.scrollTop = ta.scrollHeight
    if (!text && phase === 'idle') { if (wrapped) setWrapped(false) }
    else if (!wrapped && (phase !== 'idle' || ta.scrollHeight > ONE_LINE_PX)) setWrapped(true)
  }, [text, phase, wrapped])

  const handleAttachChange = useCallback((ready, isUploading) => {
    setAttachments(ready)
    setUploading(isUploading)
  }, [])

  // Typed or dictated, a message is answered aloud once (ChatView: not while Live is on).
  const sendText = (value) => {
    const trimmed = String(value || '').trim()
    const atts = attachmentsRef.current
    if (!trimmed && atts.length === 0) return false
    if (uploadingRef.current) return false
    onSend(trimmed, atts, { spoken: true })
    setText('')
    textRef.current = ''
    setAttachments([])
    attachRef.current?.clear()
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    return true
  }
  const handleSend = () => sendText(textRef.current)

  // ── Mic (live dictation) ────────────────────────────────
  const setLevel = (lvl) => micBtnRef.current?.style.setProperty('--lvl', lvl.toFixed(2))

  const showMicError = (err) => {
    console.error('[mic] error:', err)
    const denied = err?.name === 'NotAllowedError' || /permission/i.test(err?.message || '')
    const noDevice = err?.name === 'NotFoundError'
    // transcribe() says in words what failed (session expired, speech service down, server
    // unreachable, not the owner's voice); anything else gets the raw reason.
    setMicError(
      denied
        ? 'Microphone blocked. Allow mic access for this site, then try again.'
        : noDevice
          ? 'No microphone found.'
          : err?.userMessage || `Could not transcribe: ${err?.message || 'unknown error'}`
    )
  }

  const startMic = async ({ spoken = false } = {}) => {
    if (phaseRef.current !== 'idle') return
    const blocked = micBlocked?.()
    if (blocked) { setMicError(blocked); return }
    if (isSpeechBusy()) stopSpeech()
    setMicError('')
    const base = textRef.current
    const d = new Dictation({
      onText: (words) => { if (dictRef.current === d) setText(joinWords(base, words)) },
      onLevel: (lvl) => { if (dictRef.current === d) setLevel(lvl) },
      onNotice: (line) => { if (dictRef.current === d) setMicError(line) },
    })
    dictRef.current = d
    baseRef.current = base
    sendOnStopRef.current = spoken
    setPhase('recording')
    try {
      await d.start()
    } catch (err) {
      if (dictRef.current === d) {
        dictRef.current = null
        d.cancel()
        setLevel(0)
        setPhase('idle')
        showMicError(err)
      }
      return
    }
    // A forgotten mic stops by itself (its words wait in the box).
    setTimeout(() => { if (dictRef.current === d && phaseRef.current === 'recording') micRef.current.stopMic() }, MAX_RECORD_MS)
  }

  // Stop: the last words come back (a second or two), then they wait in the box, or go at once
  // when asked (Enter while dictating, the desktop globe).
  const stopMic = async ({ send = false } = {}) => {
    const d = dictRef.current
    if (phaseRef.current !== 'recording' || !d) return
    if (send) sendOnStopRef.current = true
    setPhase('transcribing')
    let words = d.text
    try {
      words = await d.stop()
    } catch (err) {
      showMicError(err)
    }
    if (dictRef.current !== d) return                      // thrown away meanwhile
    dictRef.current = null
    setLevel(0)
    const full = joinWords(baseRef.current, words)
    setText(full)
    textRef.current = full
    setPhase('idle')
    if (sendOnStopRef.current) sendText(full)
    sendOnStopRef.current = false
  }

  const cancelMic = () => {
    const d = dictRef.current
    if (!d || phaseRef.current === 'idle') return
    dictRef.current = null
    d.cancel()
    setLevel(0)
    setText(baseRef.current)
    sendOnStopRef.current = false
    setPhase('idle')
  }

  const toggleMic = (opts) => {
    if (phaseRef.current === 'idle') startMic(opts)
    else if (phaseRef.current === 'recording') stopMic()
  }

  // Enter: sends; while dictating it stops first and sends what was said.
  const sendNow = () => {
    if (phaseRef.current === 'recording') { stopMic({ send: true }); return true }
    if (phaseRef.current === 'transcribing') { sendOnStopRef.current = true; return true }
    return handleSend()
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendNow()
    }
  }

  // Read by the parent (core click, hold Space, Esc, Enter) through the ref. A ref keeps the
  // latest handlers, which close over the current state.
  const micRef = useRef(null)
  micRef.current = { startMic, stopMic, cancelMic, toggleMic, send: sendNow }
  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    send: () => micRef.current.send(),
    toggleMic: (opts) => micRef.current.toggleMic(opts),
    startMic: (opts) => micRef.current.startMic(opts),
    stopMic: () => micRef.current.stopMic(),
    cancelMic: () => micRef.current.cancelMic(),
  }), [])

  // Stop listening when the bar goes away.
  useEffect(() => () => { dictRef.current?.cancel(); dictRef.current = null }, [])

  const handleChange = (e) => {
    // Typing while Nandi talks means you want to cut in.
    if (isSpeechBusy()) stopSpeech()
    setText(e.target.value)
  }

  const hasContent = text.trim().length > 0 || attachments.length > 0
  const showSend = hasContent && phase === 'idle'

  return (
    <>
      <Attachment ref={attachRef} onChange={handleAttachChange} />

      {micError && (
        <div className="chat-input-error" role="alert">
          {micError}
          <button
            className="chat-input-error__dismiss"
            onClick={() => setMicError('')}
            aria-label="Dismiss"
          >✕</button>
        </div>
      )}

      <div className={`chat-input-bar${tall ? ' chat-input-bar--tall' : ''}${recording ? ' chat-input-bar--listening' : ''}${transcribing ? ' chat-input-bar--busy' : ''}`}>
        <button
          ref={micBtnRef}
          className={`chat-input-bar__mic${recording ? ' chat-input-bar__mic--on' : ''}`}
          title={recording ? 'Stop dictating (Enter sends)' : transcribing ? 'Writing the last words…' : `Dictate (or ${getSpaceMode() === 'tap' ? 'tap' : 'hold'} Space)`}
          aria-label={recording ? 'Stop dictating' : 'Dictate'}
          aria-pressed={recording}
          onClick={(e) => {
            // After a mouse click the button gives the focus up, so a later Enter
            // sends the words instead of clicking the mic again.
            if (e.detail > 0) e.currentTarget.blur()
            toggleMic()
          }}
          disabled={transcribing}
        >
          <IconMic />
        </button>

        {/* While dictating, the words appear here as you speak (read-only until you stop). */}
        <textarea
          ref={textareaRef}
          className="chat-input-bar__textarea"
          placeholder={recording ? 'Listening… speak, then Enter to send' : transcribing ? 'Writing…' : 'Talk, or type to Nandi'}
          aria-label="Message Nandi"
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={(e) => {
            // A pasted screenshot or copied file becomes an attachment, like a drop;
            // plain text pastes as usual.
            const files = filesOf(e.clipboardData)
            if (!files.length) return
            e.preventDefault()
            attachRef.current?.addFiles(namePasted(files))
          }}
          rows={1}
          readOnly={phase !== 'idle'}
        />
        {recording && (
          <div className="chat-input-bar__dict" role="status" aria-label="Dictating — Enter sends, Esc throws it away">
            <span className="chat-input-bar__time">{clock(elapsed)}</span>
            <button className="chat-input-bar__icon-btn" title="Throw away (Esc)" aria-label="Cancel dictation" onClick={cancelMic}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
        )}
        {transcribing && <div className="chat-input-bar__dict chat-input-bar__dict--busy" role="status">writing…</div>}

        {/* This device's camera, shared with Nandi (a live window on the stage). */}
        {camera && (
          <button
            className={`chat-input-bar__icon-btn${camera.on ? ' chat-input-bar__icon-btn--on' : ''}`}
            title={camera.on ? 'Stop camera' : 'Start camera'}
            aria-label={camera.on ? 'Stop camera' : 'Start camera'}
            aria-pressed={!!camera.on}
            onClick={(e) => {
              if (e.detail > 0) e.currentTarget.blur()     // a later Space is hold-to-talk, not this button
              camera.onToggle()
            }}
          >
            <IconCamera size={16} />
          </button>
        )}

        <button
          className="chat-input-bar__icon-btn"
          title="Attach files"
          aria-label="Attach files"
          onClick={() => attachRef.current?.triggerSelect()}
        >
          <IconPaperclip size={16} />
        </button>

        {showSend && (
          <button
            className="chat-input-bar__icon-btn chat-input-bar__icon-btn--send"
            title="Send"
            aria-label="Send"
            onClick={handleSend}
            disabled={uploading}
          >
            <IconSend size={16} />
          </button>
        )}
      </div>
    </>
  )
})

export default ChatInput