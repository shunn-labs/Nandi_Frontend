import React, { useState, useRef, useCallback, useEffect, forwardRef, useImperativeHandle } from 'react'
import Attachment, { filesOf, namePasted } from './Attachment.jsx'
import MicWave from './MicWave.jsx'
import { IconPaperclip, IconMic, IconSend, IconCamera } from './Icons.jsx'
import { startRecording, stopRecording, cancelRecording } from '../lib/audioRecorder.js'
import { stopSpeech, isSpeechBusy } from '../lib/speechBus.js'

// The recorder's RMS runs small (speech is ~0.02–0.2); this maps it to 0..1.
const MIC_GAIN = 5

const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/**
 * The compact, voice-first bar: a big mic button first, then a short text box,
 * attach, and Send only once there is something to send.
 *
 * The mic (the Talk button, or hold Space) is press to start, press again to
 * stop and transcribe — it no longer stops by itself on a pause. While it
 * records, the text box gives way to a dotted wave of your voice, the time, and
 * ✕ to throw the recording away. The speech server checks the voice against the
 * owner's voiceprint (lib/audioRecorder.js): someone else's recording is refused
 * with "Not authorized…" on the line above the bar, and nothing is sent.
 *
 * A recording sent straight away is a spoken turn: its answer is read out. One
 * that only fills the text box ("Auto-send after speech" off) is sent later as
 * a typed message, and answered in text.
 *
 * Typing or starting the mic while Nandi is speaking (or about to) cuts her
 * voice off — her clips included. The mic button then listens at once; the
 * globe and Space only stop her (ChatView).
 *
 * onMicPhase(phase)         'idle' | 'recording' | 'transcribing'
 * camera                    optional { on, onToggle }: the camera button (this device's camera,
 *                           shared with Nandi — the menu's "Share camera")
 * micBlocked()              optional: '' or why the mic may not start now (Live listens instead)
 * onSend(text, attachments, { spoken })   spoken: a spoken turn (the mic), its reply is read out
 * ref: focus(), toggleMic(opts), startMic(opts), stopMic(), cancelMic(),
 *      send() → true when something was sent (Enter pressed outside the text box)
 *      opts { spoken: true }: the desktop app's globe — the transcript is always sent at
 *      once, whatever "Auto-send after speech" says.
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
  // idle → recording → transcribing → idle. phaseRef is the same value without
  // waiting for a render: hold-Space can press and release within one frame.
  const [phase, setPhaseState] = useState('idle')
  const phaseRef = useRef('idle')
  const [elapsed, setElapsed] = useState(0)
  // Mic and STT failures were console-only: the button just stopped pulsing
  // and nothing was transcribed, with no hint as to why.
  const [micError, setMicError] = useState('')
  const attachRef = useRef(null)
  const textareaRef = useRef(null)
  const micBtnRef = useRef(null)
  const levelRef = useRef(0)
  // The attachments at the moment the transcript comes back, not when the
  // recording started.
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  const recording = phase === 'recording'

  const setPhase = useCallback((next) => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])

  useEffect(() => { onMicPhase?.(phase) }, [phase, onMicPhase])

  // The recording's clock (only this bar re-renders for it).
  useEffect(() => {
    if (!recording) return undefined
    const started = Date.now()
    setElapsed(0)
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500)
    return () => clearInterval(id)
  }, [recording])

  // Auto-resize textarea
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'
  }, [text])

  const handleAttachChange = useCallback((ready, isUploading) => {
    setAttachments(ready)
    setUploading(isUploading)
  }, [])

  const handleSend = useCallback(() => {
    const trimmed = text.trim()
    if (!trimmed && attachments.length === 0) return false
    if (uploading) return false

    onSend(trimmed, attachments)
    setText('')
    setAttachments([])
    attachRef.current?.clear()

    // Reset textarea height
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    return true
  }, [text, attachments, uploading, onSend])

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  // ── Mic (STT) ───────────────────────────────────────────
  const startMic = async ({ spoken = false } = {}) => {
    if (phaseRef.current !== 'idle') return
    const blocked = micBlocked?.()
    if (blocked) { setMicError(blocked); return }
    if (isSpeechBusy()) stopSpeech()
    setMicError('')
    levelRef.current = 0
    setPhase('recording')
    try {
      const transcribed = await startRecording(
        (rms) => { levelRef.current = Math.min(1, rms * MIC_GAIN) },
        { onStop: () => setPhase('transcribing') },
      )
      if (transcribed) {
        // The globe's turn always goes at once; otherwise the auto-send setting decides.
        // Sent at once, it is a spoken turn: the answer is read out.
        const autoSend = spoken || localStorage.getItem('nandi_auto_send_stt') !== 'false'
        if (autoSend) {
          onSend(transcribed, attachmentsRef.current, { spoken: true })
          attachRef.current?.clear()
        } else {
          setText(prev => prev ? `${prev} ${transcribed}` : transcribed)
        }
      }
    } catch (err) {
      console.error('[mic] error:', err)
      const denied =
        err?.name === 'NotAllowedError' || /permission/i.test(err?.message || '')
      const noDevice = err?.name === 'NotFoundError'

      // transcribe() says in words what failed (session expired, speech
      // service down, server unreachable, not the owner's voice); anything
      // else gets the raw reason.
      setMicError(
        denied
          ? 'Microphone blocked. Allow mic access for this site, then try again.'
          : noDevice
            ? 'No microphone found.'
            : err?.userMessage || `Could not transcribe: ${err?.message || 'unknown error'}`
      )
    } finally {
      levelRef.current = 0
      setPhase('idle')
    }
  }

  // Stop and transcribe. The recorder copes with a stop that arrives while
  // the microphone is still opening (a quick tap of Space).
  const stopMic = () => { if (phaseRef.current === 'recording') stopRecording() }
  const cancelMic = () => { if (phaseRef.current === 'recording') cancelRecording() }
  const toggleMic = (opts) => {
    if (phaseRef.current === 'idle') startMic(opts)
    else if (phaseRef.current === 'recording') stopMic()
  }

  // Read by the parent (core click, hold Space, Esc) through the ref. A ref
  // keeps the latest handlers, which close over the current state.
  const micRef = useRef(null)
  micRef.current = { startMic, stopMic, cancelMic, toggleMic, send: handleSend }
  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    // A transcript waiting in the box (auto-send off) goes with Enter even
    // though the focus is not in the box (ChatView's key handler calls this).
    send: () => (phaseRef.current === 'idle' ? micRef.current.send() : false),
    toggleMic: (opts) => micRef.current.toggleMic(opts),
    startMic: (opts) => micRef.current.startMic(opts),
    stopMic: () => micRef.current.stopMic(),
    cancelMic: () => micRef.current.cancelMic(),
  }), [])

  const handleChange = (e) => {
    // Typing while Nandi talks means you want to cut in.
    if (isSpeechBusy()) stopSpeech()
    setText(e.target.value)
  }

  const hasContent = text.trim().length > 0 || attachments.length > 0
  const showSend = hasContent && phase === 'idle'
  const transcribing = phase === 'transcribing'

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

      <div className={`chat-input-bar${recording ? ' chat-input-bar--listening' : ''}${transcribing ? ' chat-input-bar--busy' : ''}`}>
        <button
          ref={micBtnRef}
          className={`chat-input-bar__mic${recording ? ' chat-input-bar__mic--on' : ''}`}
          title={recording ? 'Stop and send' : transcribing ? 'Transcribing…' : 'Talk (or hold Space)'}
          aria-label={recording ? 'Stop recording' : 'Talk'}
          aria-pressed={recording}
          onClick={(e) => {
            // After a mouse click the button gives the focus up, so a later Enter
            // sends the transcript instead of clicking the mic again.
            if (e.detail > 0) e.currentTarget.blur()
            toggleMic()
          }}
          disabled={transcribing}
        >
          <IconMic />
        </button>

        {/* Hidden, not unmounted, while the mic is on: what was typed stays. */}
        <textarea
          ref={textareaRef}
          className="chat-input-bar__textarea"
          placeholder="Talk, or type to Nandi"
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
          hidden={phase !== 'idle'}
        />
        {recording && (
          <div className="chat-input-bar__rec" role="status" aria-label="Recording — press the mic again to send">
            <MicWave levelRef={levelRef} active pulseRef={micBtnRef} className="chat-input-bar__wave" />
            <span className="chat-input-bar__time">{clock(elapsed)}</span>
            <button className="chat-input-bar__icon-btn" title="Cancel (Esc)" aria-label="Cancel recording" onClick={cancelMic}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
        )}
        {transcribing && <div className="chat-input-bar__rec chat-input-bar__rec--busy" role="status">Transcribing…</div>}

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