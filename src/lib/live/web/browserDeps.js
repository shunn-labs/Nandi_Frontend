// ═══════════════════════════════════════════════════════════
//  browserDeps.js  –  what the in-page Live engine gets from a real browser
//
//  Browser only (it imports files by URL through Vite): lib/live.js loads it
//  with import() when Live is first pressed, so a page that never uses Live
//  never downloads the engine, the speech detector or the Claude SDK. The
//  node tests give engine.js fakes instead of this file.
// ═══════════════════════════════════════════════════════════

// onnxruntime-web doesn't export its WASM build files; imported by path so Vite serves/emits
// them from our own origin (no CDN at runtime), as the wake word does.
import ortWasmUrl from '../../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url'
import ortMjsUrl from '../../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url'
import packJson from '../pack/conversation-pack.json'
import { parsePack } from '../pack.js'
import { SavedClips } from './clipStore.js'
import { loadAnthropic } from './judge.js'
import { openMic } from './mic.js'
import { WebSpeaker } from './speaker.js'
import { loadSileroVad } from './vad.js'
import { loadLiveWakeWord } from './wake.js'
import { WAKE_MODEL_DIR, loadWakeModelMeta } from '../../wakeword/model.js'
import { isDesktop } from '../../desktop.js'
import { getWakeThreshold } from '../../voicePrefs.js'

/** Silero VAD v6.2 (public/live/SOURCE.md). */
export const VAD_MODEL_URL = `${import.meta.env.BASE_URL}live/silero_vad.onnx`

let ortPromise = null
function loadOrt() {
  if (!ortPromise) {
    ortPromise = import('onnxruntime-web/wasm').then((ort) => {
      ort.env.wasm.numThreads = 1
      ort.env.wasm.wasmPaths = { mjs: ortMjsUrl, wasm: ortWasmUrl }
      return ort
    })
    ortPromise.catch(() => { ortPromise = null })
  }
  return ortPromise
}

let pack = null
/** The conversation pack, parsed once. */
export function livePack() {
  if (!pack) pack = parsePack(packJson)
  return pack
}

/**
 * May this page start sound now (without a tap)? True after any tap on the page, in the desktop
 * app (it allows autoplay) and on sites the browser already trusts with sound.
 */
export async function audioAllowed() {
  const ua = globalThis.navigator && navigator.userActivation
  if (ua && (ua.isActive || ua.hasBeenActive)) return true
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext
  if (!AC) return false
  let ctx = null
  try {
    ctx = new AC()
    if (ctx.state === 'running') return true
    await Promise.race([ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 300))])
    return ctx.state === 'running'
  } catch {
    return false
  } finally {
    try {
      const p = ctx && ctx.close()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch { /* already closed */ }
  }
}

/**
 * May this page open the microphone without asking him? Only a clear yes counts (the desktop app always may): a question
 * of the browser's that nobody answers would hold an urgent message back (spec L-044).
 */
export async function micAllowed() {
  if (isDesktop) return true
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state === 'granted'
  } catch {
    return false                                                 // this browser cannot say
  }
}

/** The wake sensitivity chosen in Settings (null = the model's own); the model's own if storage is blocked. */
function wakeThreshold() {
  try {
    return getWakeThreshold()
  } catch {
    return null
  }
}

/** The engine's `deps` in a browser. */
/** fn() when the network is back or a sound device came or went (Live tries again at once). → stop listening */
function onBack(fn) {
  const md = globalThis.navigator && navigator.mediaDevices
  globalThis.addEventListener('online', fn)
  if (md && md.addEventListener) md.addEventListener('devicechange', fn)
  return () => {
    globalThis.removeEventListener('online', fn)
    if (md && md.removeEventListener) md.removeEventListener('devicechange', fn)
  }
}

export function browserDeps() {
  return {
    locks: (globalThis.navigator && navigator.locks) || null,
    openMic,
    loadVad: () => loadSileroVad({ loadOrt, modelUrl: VAD_MODEL_URL }),
    // "hey Nandi" while Live sleeps: voice mode's model and its wake sensitivity (Settings), on the same runtime.
    loadWake: async (opts = {}) => loadLiveWakeWord({
      loadOrt, modelDir: WAKE_MODEL_DIR, meta: await loadWakeModelMeta(), threshold: wakeThreshold, ...opts,
    }),
    createSpeaker: ({ rate }) => new WebSpeaker({ rate }),
    clips: new SavedClips(),
    WebSocket: globalThis.WebSocket,
    fetch: (...a) => globalThis.fetch(...a),
    loadSdk: loadAnthropic,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t),
    setRepeat: (fn, ms) => setInterval(fn, ms),
    clearRepeat: (t) => clearInterval(t),
    online: () => !(globalThis.navigator && navigator.onLine === false),
    onBack,
  }
}
