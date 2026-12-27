import React, { memo, useEffect, useRef, useState } from 'react'
import { startFrameConsumer } from '../lib/visionFrames.js'
import { playStream, resolveStream } from '../lib/mediaHub.js'
import { quality } from '../lib/mediaRoute.js'
import { isOwnMicrophone, soundButton } from '../lib/tileSound.js'
import { getMyClientId } from '../lib/clientControl.js'
import { downloadFile } from '../lib/filesApi.js'
import AudioBox from './AudioBox.jsx'
import FileViewer from './FileViewer.jsx'
import { setCameraFacing } from '../lib/uiPrefs.js'
import { IconMic, IconMicOff, IconSpeaker, IconSpeakerOff } from './Icons.jsx'

/**
 * VisionBox — the picture inside a vision panel on the stage. The panel around
 * it carries the title and Close; this draws the media and its own tools.
 *
 * box.type === 'stream'  → live view. The vision server says how to play the
 *                          stream id (mediaHub.resolveStream): from the media hub
 *                          over WebRTC into a <video> (the camera's own quality), or
 *                          JPEG frames over WebSocket drawn on a canvas
 *                          (visionFrames.js). Auto-reconnect + manual refresh.
 * box.type === 'frame'   → static base64 image (box.mime, JPEG if unset)
 * box.type === 'camera'  → local producer preview (uses producer ref for switching)
 * box.type === 'file'    → a file from Nandi's file store (FileViewer: picture, video,
 *                          PDF, text, table, document preview…)
 * box.type === 'audio'         → a clip from the audio server (AudioBox)
 * box.type === 'audio_stream'  → a live mic from the audio server (AudioBox)
 *
 * Buttons:
 *   📸 Capture  — grab current frame as a File and inject into the chat
 *                 attachment strip (same flow as uploading a file)
 *   🔄 Refresh  — re-connect the live view (stream only)
 *   ⤺  Switch  — flip front ↔ back camera (camera only)
 *   ⤓  Save    — download the frame from Nandi's files (frames the brain stored)
 *   (Closing is the panel's job.)
 * The corner of a live view says how good the picture is (size, pictures per
 * second); a click adds the way it came, its bitrate, delay and loss. The other
 * corner is about sound: a live view that has some gets a speaker button, this
 * device's own camera a microphone button (off until he presses it or asks for it).
 *
 * onAspect(boxId, width / height) reports the media's real shape once it is
 * known (and again if a stream changes resolution), so the window can take
 * that shape instead of letterboxing the picture. It takes the box id, so the
 * parent can pass one stable function for every box (memo stays effective).
 */
function VisionBox({ box, onCapture, onAspect }) {
  const aspect = (r) => onAspect?.(box.id, r)
  if (box.type === 'file') return <FileViewer box={box} onAspect={aspect} />
  // Audio has nothing to capture and no picture, so it is its own component
  // rather than more branches in MediaBox (and its hooks).
  if (box.type === 'audio' || box.type === 'audio_stream') return <AudioBox box={box} />
  return <MediaBox box={box} onCapture={onCapture} onAspect={aspect} />
}

export default memo(VisionBox)

function MediaBox({ box, onCapture, onAspect }) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const consumerRef = useRef(null)
  const whepRef = useRef('')
  const [state, setState] = useState(box.type === 'frame' ? 'live' : 'connecting')
  const [, forceRender] = useState(0)
  // stream only: 'pending' until the server says 'webrtc' (media hub) or 'ws'
  const [transport, setTransport] = useState('pending')
  const [resolveTick, setResolveTick] = useState(0)
  const [picture, setPicture] = useState(null)        // stream over WebRTC: mediaRoute.quality()
  const [details, setDetails] = useState(false)
  // ── The sound that comes with a live view ──
  const own = React.useMemo(() => box.type === 'stream' && isOwnMicrophone(box.streamId,
    { clientId: getMyClientId(), ua: navigator.userAgent, touch: navigator.maxTouchPoints > 0 }), [box.type, box.streamId])
  const [hasSound, setHasSound] = useState(false)     // does the stream carry any?
  const [hear, setHear] = useState(!own)              // does he want to hear it here?
  const [blocked, setBlocked] = useState(false)       // the browser wants a tap first
  const [micBusy, setMicBusy] = useState(false)       // own camera: the microphone is being switched

  // ── Stream mode: ask the server how to play this stream id ──
  useEffect(() => {
    if (box.type !== 'stream') return
    let cancelled = false
    resolveStream(box.streamId).then((r) => {
      if (cancelled) return
      whepRef.current = r.whep || ''
      setTransport(r.transport === 'webrtc' ? 'webrtc' : 'ws')
    })
    return () => { cancelled = true }
  }, [box.type, box.streamId, resolveTick])

  // ── Stream mode: start the player / frame consumer with auto-reconnect ──
  useEffect(() => {
    if (box.type !== 'stream' || transport === 'pending') return

    let waitingTimer = null
    const onState = (s) => {
      if (s === 'offline' || s === 'failed' || s === 'disconnected') {
        setState('offline')
      } else if (s === 'live' || s === 'connected') {
        setState('live')
      } else if (s === 'waiting') {
        // The server has told us there is no producer on this stream id.
        // Folding that into 'connecting' made a stream that does not exist —
        // a typo in the box above, a camera that was never started — look
        // exactly like one that is about to come up, forever.
        setState('waiting')
      } else if (s === 'connecting' || s === 'refused') {
        setState(s)
      }
      // Still nothing after a while: ask again how to play it (the camera may
      // have come up on the other path).
      if (s === 'live') {
        if (waitingTimer) { clearTimeout(waitingTimer); waitingTimer = null }
      } else if (!waitingTimer && (s === 'waiting' || s === 'offline')) {
        waitingTimer = setTimeout(() => setResolveTick(t => t + 1), 12000)
      }
    }

    if (transport === 'webrtc') {
      consumerRef.current = playStream(box.streamId, videoRef.current,
        { whep: whepRef.current, onState, sound: box.sound !== false, onSound: setHasSound })
      return () => {
        if (waitingTimer) clearTimeout(waitingTimer)
        consumerRef.current?.close()
      }
    }

    let lastSize = ''
    consumerRef.current = startFrameConsumer(box.streamId, {
      onFrame: (image) => {
        const canvas = canvasRef.current
        if (!canvas) { image.close?.(); return }
        if (canvas.width !== image.width || canvas.height !== image.height) {
          canvas.width = image.width
          canvas.height = image.height
        }
        canvas.getContext('2d').drawImage(image, 0, 0)
        image.close?.()
        const size = `${image.width}x${image.height}`
        if (size !== lastSize) {
          lastSize = size
          reportAspect(image.width, image.height)
        }
      },
      onState,
    })

    return () => {
      if (waitingTimer) clearTimeout(waitingTimer)
      consumerRef.current?.close()
    }
  }, [box.type, box.streamId, box.sound, transport, resolveTick])

  // ── Stream mode: heard or not ──
  const playAloud = (on) => {
    const video = videoRef.current
    if (!video) return
    video.muted = !on
    if (!on) return
    setBlocked(false)
    video.play?.()?.catch?.((err) => {
      if (err?.name !== 'NotAllowedError') return
      video.muted = true                              // no sound without a tap, but always the picture
      video.play?.().catch(() => {})
      setBlocked(true)
    })
  }
  useEffect(() => {
    if (box.type === 'stream' && transport === 'webrtc') playAloud(hasSound && hear)
  }, [box.type, transport, hasSound, hear]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggleSound = () => {
    const on = blocked || !hear
    setHear(on)
    playAloud(on)                                     // right here in the tap: that is what the browser waits for
  }

  // ── Stream mode: how good is the picture? ──
  useEffect(() => {
    if (box.type !== 'stream' || transport !== 'webrtc' || state !== 'live') { setPicture(null); return }
    let before = null
    let gone = false
    const id = setInterval(async () => {
      const now = await consumerRef.current?.getStats?.()
      if (gone || !now) return
      const q = quality(before, now)
      before = now
      setPicture(p => (p?.short === q?.short && p?.long === q?.long ? p : q))
    }, 2000)
    return () => { gone = true; clearInterval(id) }
  }, [box.type, transport, state])

  // ── Camera mode: attach local stream and react to switches ──
  useEffect(() => {
    if (box.type !== 'camera') return

    // Initial attach
    if (videoRef.current && box.producer) {
      videoRef.current.srcObject = box.producer.getStream()
      setState('live')

      // Listen for camera-switch stream changes
      const unsubscribe = box.producer.onStreamChange((newStream) => {
        const video = videoRef.current
        if (video && video.srcObject !== newStream) video.srcObject = newStream
        forceRender(n => n + 1) // refresh the front / back label and the microphone button
      })

      return unsubscribe
    }
  }, [box.type, box.producer])

  // ── Capture: produce a File and inject into chat attachments ──
  const handleCapture = () => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')

    // Captures are JPEG, except that a PNG frame stays PNG: re-encoding it
    // would blur sharp overlays and turn any transparency black.
    const outType = box.type === 'frame' && box.mime === 'image/png' ? 'image/png' : 'image/jpeg'

    const finalize = (blob) => {
      if (!blob) return
      const safeLabel = (box.label || box.streamId || 'capture')
        .replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)
      const ext = outType === 'image/png' ? 'png' : 'jpg'
      const filename = `capture_${safeLabel}_${Date.now()}.${ext}`
      const file = new File([blob], filename, { type: outType })
      onCapture?.(file, box.label)
    }

    if (box.type === 'frame') {
      // Re-encode the existing base64 image as a File
      const img = new Image()
      img.onload = () => {
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        ctx.drawImage(img, 0, 0)
        canvas.toBlob(finalize, outType, 0.92)
      }
      img.src = `data:${box.mime || 'image/jpeg'};base64,${box.imageB64}`
      return
    }

    if (box.type === 'stream' && transport !== 'webrtc') {
      // The JPEG exactly as the server sent it — no second encode.
      const last = consumerRef.current?.getLastFrame?.()
      if (last?.blob) { finalize(last.blob); return }
      const shown = canvasRef.current
      if (!shown || !shown.width) return
      shown.toBlob(finalize, outType, 0.92)
      return
    }

    const video = videoRef.current
    if (!video || !video.videoWidth) return
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    ctx.drawImage(video, 0, 0)
    canvas.toBlob(finalize, outType, 0.92)
  }

  // ── Refresh stream consumer ──
  // Don't set state here: the consumer reports 'connecting' and then 'live'
  // (once a frame is drawn) through onState above.
  const handleRefresh = () => {
    consumerRef.current?.refresh?.()
  }

  // ── Switch camera (camera type only) ──
  const handleSwitchCamera = async () => {
    if (!box.producer) return
    try {
      const facing = await box.producer.switchCamera()
      if (facing) setCameraFacing(facing)       // the next "Share camera" opens this side
    } catch (err) {
      alert(`Camera switch failed: ${err.message}`)
    }
  }

  // ── The microphone that goes along with this device's camera ──
  const toggleMicrophone = async () => {
    setMicBusy(true)
    try { await box.producer.setSound(!box.producer.hasSound()) } finally { setMicBusy(false) }
  }

  const [saveError, setSaveError] = useState('')
  const handleSave = async () => {
    setSaveError('')
    try {
      const ext = box.mime === 'image/png' ? 'png' : 'jpg'
      await downloadFile(box.fileId, `${(box.label || 'frame').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}.${ext}`)
    } catch (err) {
      setSaveError(err.message)
    }
  }

  const reportAspect = (w, h) => {
    if (w > 0 && h > 0) onAspect?.(w / h)
  }

  // Rebuilt only when the frame changes, not on every render of the window.
  const frameSrc = React.useMemo(
    () => (box.type === 'frame' ? `data:${box.mime || 'image/jpeg'};base64,${box.imageB64}` : ''),
    [box.type, box.mime, box.imageB64])

  const facingLabel = box.type === 'camera' && box.producer
    ? (box.producer.getFacingMode() === 'environment' ? 'back' : 'front')
    : null
  // Which path this device's camera took: the media hub, or the JPEG fallback.
  const cameraPath = box.type === 'camera' && box.producer
    ? (box.producer.path || (box.producer.transport === 'webrtc' ? 'hub' : 'jpeg'))
    : null
  const pathTitle = cameraPath === 'hub' ? 'Sent through the media hub at the camera\'s own quality'
    : cameraPath === 'jpeg' ? `Sent as JPEG frames (slower): ${box.producer?.fallback || 'the vision server has no media hub'}`
    : undefined

  const speaker = box.type === 'stream' && transport === 'webrtc' && hasSound && state === 'live'
    ? soundButton({ hear, blocked, own }) : null
  const microphone = cameraPath === 'hub' && box.producer.canSound?.() ? { on: box.producer.hasSound() } : null

  return (
    <div className={`vbox${speaker || microphone ? ' vbox--sound' : ''}`}>
      {box.type === 'frame' ? (
        <img
          className="vbox__media"
          src={frameSrc}
          alt={box.label}
          draggable={false}
          onLoad={(e) => reportAspect(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
        />
      ) : box.type === 'stream' && transport !== 'webrtc' ? (
        <canvas ref={canvasRef} className="vbox__media" />
      ) : (
        <video
          ref={videoRef}
          className="vbox__media"
          autoPlay
          playsInline
          muted
          onLoadedMetadata={(e) => reportAspect(e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
          onResize={(e) => reportAspect(e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
        />
      )}

      {box.type !== 'frame' && (picture && state === 'live' ? (
        <button type="button" className="vbox__state vbox__state--live vbox__state--more" title={picture.long}
          onClick={() => setDetails(d => !d)}>
          LIVE · {picture.short}{details && <><br />{picture.long}</>}
        </button>
      ) : (
        <span className={`vbox__state vbox__state--${state}`} title={pathTitle}>
          {state === 'live' ? (box.type === 'camera' ? `LIVE · ${cameraPath} · ${facingLabel}` : 'LIVE') : state}
        </span>
      ))}

      {/* Where the picture comes from, on the picture itself (like a CCTV overlay). */}
      {(box.streamId || box.camera) && (
        <span className="vbox__id" title="Stream ID">{box.streamId || box.camera}</span>
      )}

      <div className="vbox__tools">
        {box.type === 'camera' && (
          <button className="vbox__tool" title="Switch front / back camera" onClick={handleSwitchCamera}>Switch</button>
        )}
        {box.type === 'stream' && (
          <button className="vbox__tool" title="Reconnect" onClick={handleRefresh}>Reconnect</button>
        )}
        {box.type === 'frame' && box.fileId && (
          <button className="vbox__tool" title={saveError || 'Download this frame'} onClick={handleSave}>
            {saveError ? 'Save failed' : 'Save'}
          </button>
        )}
        <button className="vbox__tool" title="Attach this frame to your next message" onClick={handleCapture}>Attach</button>
      </div>

      {speaker && (
        <button type="button" className={`vbox__sound${speaker.on ? ' vbox__sound--on' : ''}`} title={speaker.title}
          aria-pressed={speaker.on} onClick={toggleSound}>
          {speaker.on ? <IconSpeaker size={14} /> : <IconSpeakerOff size={14} />}{speaker.text}
        </button>
      )}
      {microphone && (
        <button type="button" className={`vbox__sound${microphone.on ? ' vbox__sound--on' : ''}`} disabled={micBusy}
          title={microphone.on ? 'Everybody who may open this camera also hears this device. Click to stop.'
            : 'Send this device\'s sound along with the picture'}
          aria-pressed={microphone.on} onClick={toggleMicrophone}>
          {microphone.on ? <IconMic size={14} /> : <IconMicOff size={14} />}{microphone.on ? 'Microphone on' : 'Microphone off'}
        </button>
      )}

      {state !== 'live' && box.type === 'stream' && (
        <div className="vbox__placeholder">
          {state === 'connecting' && 'Connecting…'}
          {state === 'waiting' && 'No producer on this stream yet · waiting…'}
          {state === 'offline' && 'No frames · auto-retrying…'}
          {state === 'refused' && 'This camera has its microphone on · only its owner can open it'}
          {state === 'failed' && 'Connection failed · retrying…'}
        </div>
      )}
    </div>
  )
}
