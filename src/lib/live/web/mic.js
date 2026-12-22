// ═══════════════════════════════════════════════════════════
//  mic.js  –  the page's microphone for Nandi Live (browser only)
//
//  getUserMedia with the browser's echo canceller on (Nandi's own voice
//  comes out of the same device) and its noise suppression and gain control
//  off (the gate measures the room itself, like the app and the Pi). A 16 kHz
//  AudioContext lets the browser resample; where a browser refuses a mic at
//  that rate, the context runs at the device rate and the worklet
//  downsamples (micWorklet.js). The worklet posts 100 ms batches; they are
//  cut here into fresh 10 ms frames for the core.
// ═══════════════════════════════════════════════════════════

import workletUrl from './micWorklet.js?url'
import { cutFrames } from './pcm.js'

export const MIC_CONSTRAINTS = { audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } }

/**
 * Opens the mic. onFrames(frames) gets each batch as 10 ms Int16Array frames; onEnded() when the
 * track ends by itself (unplugged, permission taken back). Resolves with { stop(), sampleRate, label } (label: the device's name, voice ID's mic profile).
 * constraints: Live's (above) unless a caller needs others (the typing box's dictation cleans the sound).
 */
export async function openMic({ onFrames, onEnded = () => {}, constraints = MIC_CONSTRAINTS }) {
  const md = globalThis.navigator && navigator.mediaDevices
  if (!md || !md.getUserMedia) {
    const e = new Error('this browser gives the page no microphone (it needs https)')
    e.name = 'NotSupportedError'
    throw e
  }
  const stream = await md.getUserMedia(constraints)
  const track = stream.getAudioTracks()[0]
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext
  let ctx = null
  let source = null
  let node = null
  let sink = null
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    if (track) track.removeEventListener('ended', ended)
    try { source && source.disconnect() } catch { /* already */ }
    try { node && node.disconnect() } catch { /* already */ }
    if (node) node.port.onmessage = null
    for (const t of stream.getTracks()) {
      try { t.stop() } catch { /* already */ }
    }
    try {
      const p = ctx && ctx.close()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch { /* already */ }
  }
  const ended = () => {
    if (!stopped) onEnded()
  }
  try {
    // A 16 kHz context lets the browser resample (best quality). Some browsers refuse a mic
    // source at a different rate: then run at the device rate and let the worklet downsample.
    try {
      ctx = new AC({ sampleRate: 16000 })
      source = ctx.createMediaStreamSource(stream)
    } catch {
      try { ctx && ctx.close() } catch { /* already */ }
      ctx = new AC()
      source = ctx.createMediaStreamSource(stream)
    }
    await ctx.audioWorklet.addModule(workletUrl)
    node = new AudioWorkletNode(ctx, 'nandi-live-mic')
    let rest = new Int16Array(0)
    node.port.onmessage = (ev) => {
      if (stopped) return
      const [frames, left] = cutFrames(ev.data, rest)
      rest = left
      if (frames.length) onFrames(frames)
    }
    // A worklet node that leads nowhere may never be pulled: route it into a silent gain.
    sink = ctx.createGain()
    sink.gain.value = 0
    source.connect(node).connect(sink).connect(ctx.destination)
    if (ctx.state !== 'running') {
      await Promise.race([ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 1500))])
      if (ctx.state !== 'running') throw new Error('this page may not use sound yet: tap the page, then press Live again')
    }
    if (track) track.addEventListener('ended', ended)
    return { stop, sampleRate: ctx.sampleRate, label: (track && track.label) || '' }   // label: voice ID's mic profile
  } catch (e) {
    stop()
    throw e
  }
}
