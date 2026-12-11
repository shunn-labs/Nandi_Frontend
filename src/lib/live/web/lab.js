// ═══════════════════════════════════════════════════════════
//  lab.js  –  the Live lab (dev only: live-lab.html, driven by scripts/live-lab.mjs)
//
//  Your recordings (a folder of 16 kHz WAV + JSON label files on your disk,
//  served to this page by the script, never copied) through Live in a real
//  browser:
//
//    gate      the speech detector (Silero, in the page) and the gate only:
//              how many stretches of speech each recording makes. Free:
//              nothing leaves the page.
//    lines     each recording through ElevenLabs Scribe and the judge, as the
//              app's "Run test lines" (LiveTestRun): right/wrong per label.
//              Nothing is spoken.
//    pipeline  each recording in real time through the whole engine (speech
//              detector, gate, Scribe, the judge, pretend commands, no voice):
//              exactly one heard line per recording. Always awake (no wake word).
//    setup     the form on the page: paste the keys once (kept in the lab's
//              own browser profile, like the app keeps them in this browser).
//
//  lines and pipeline use those keys and cost a little (Scribe per second of
//  speech, one Claude Haiku call per line). Nothing here is part of the build.
// ═══════════════════════════════════════════════════════════

import { LiveGate } from '../gate.js'
import { LiveMeter } from '../meter.js'
import { createScheduler, monotonicNow } from '../scheduler.js'
import { LiveStore } from '../store.js'
import { LiveTestRun, TestLine } from '../testRun.js'
import { browserDeps, livePack } from './browserDeps.js'
import { LiveEngine } from './engine.js'
import { ClaudeJudge } from './judge.js'
import { KEY_ITEMS, LiveKeys, maskKey, missingText } from './keys.js'
import { FRAME, joinPcm, readWav } from './pcm.js'
import { TokenPool, fetchToken, scribeFactory } from './scribe.js'
import { syncVad } from './vad.js'
import { openWavSource } from './wavSource.js'

const WAV_PATH = '/__live-lab/wav/'
const sleep = ms => new Promise(r => setTimeout(r, ms))

const logEl = document.getElementById('log')
function log(text) {
  console.log(text)                              // the script prints the page's console
  if (logEl) logEl.textContent += `${text}\n`
}

async function fetchWav(f) {
  const r = await fetch(WAV_PATH + encodeURIComponent(f.file))
  if (!r.ok) throw new Error(`${f.file}: HTTP ${r.status}`)
  return readWav(new Uint8Array(await r.arrayBuffer()))
}

/** The recordings at the pack's mic rate (others are skipped, as the app does). */
async function loadRecordings(files, rate) {
  const out = []
  for (const f of files) {
    const { pcm, rate: r } = await fetchWav(f)
    if (r !== rate) {
      log(`skipped ${f.file}: ${r} Hz (Live needs ${rate} Hz)`)
      continue
    }
    out.push({ ...f, pcm })
  }
  if (!out.length) throw new Error(`No usable recordings (${rate / 1000} kHz WAV + JSON label)`)
  return out
}

function keysOrThrow(pack) {
  const k = new LiveKeys({ storage: localStorage, defaultVoice: pack.models.defaultVoice }).value
  if (k.missing.length) throw new Error(`${missingText(k.missing)} (node scripts/live-lab.mjs --mode setup)`)
  return k
}

/** The keys from this profile's site storage; everything else Live keeps (meter, day logs) stays in memory. */
function labStorage() {
  const mem = new Map()
  const keyItems = new Set(Object.values(KEY_ITEMS))
  return {
    getItem: k => (keyItems.has(k) ? localStorage.getItem(k) : (mem.has(k) ? mem.get(k) : null)),
    setItem: (k, v) => { if (!keyItems.has(k)) mem.set(k, String(v)) },
    removeItem: (k) => { mem.delete(k) },
  }
}

function footer(pack) {
  return `device ${navigator.userAgent} · pack ${pack.hash}`
}

const secs = x => (x == null ? '…' : x.toFixed(2))

// ── gate: the speech detector and the gate, free ────────────────────────
async function runGate(files) {
  const pack = livePack()
  const recs = await loadRecordings(files, pack.micRate)
  const vad = await browserDeps().loadVad()
  const facade = syncVad(vad)
  let t = 0
  const gate = new LiveGate({ vad: facade, prerollMs: pack.timing.prerollMs, hangMs: pack.timing.hangMs,
    echoTailS: pack.timing.echoTailS, clock: () => t, frameMs: pack.frameMs })
  let right = 0
  // one gate for all of them, as a running Live hears them: each recording, then a second of quiet
  for (const rec of recs) {
    const all = joinPcm([rec.pcm, new Int16Array(pack.micRate)])
    const t0 = t
    const stretches = []
    for (let i = 0; i + FRAME <= all.length; i += FRAME) {
      const f = all.slice(i, i + FRAME)
      facade.set(await vad.process(f))
      const out = gate.feed(f)
      if (out.start) stretches.push([t - t0, null])
      if (out.end && stretches.length) stretches[stretches.length - 1][1] = t - t0
      t += pack.frameMs / 1000
    }
    const ok = stretches.length === 1
    if (ok) right++
    log(`${ok ? '✓' : '✗'} ${rec.name}  ${stretches.length} stretch${stretches.length === 1 ? '' : 'es'}` +
      (stretches.length ? `: ${stretches.map(([a, b]) => `${secs(a)}–${secs(b)} s`).join(', ')}` : ''))
  }
  vad.close()
  return `\n${right}/${recs.length} recordings made exactly one stretch of speech (free: nothing left the page)\n${footer(pack)}\n`
}

// ── lines: Scribe + the judge per recording (LiveTestRun) ───────────────
async function runLines(files, { pace = 2 } = {}) {
  const pack = livePack()
  const keys = keysOrThrow(pack)
  const recs = await loadRecordings(files, pack.micRate)
  const deps = browserDeps()
  const meter = new LiveMeter({ prices: pack.prices, micRate: pack.micRate, frameMs: pack.frameMs })   // its own: no storage
  const judge = new ClaudeJudge({ apiKey: keys.anthropic, pack, meter, loadSdk: deps.loadSdk })
  const tokens = new TokenPool({ mint: sig => fetchToken(keys.elevenLabs, { fetch: deps.fetch, signal: sig }) })
  const sched = createScheduler({ now: monotonicNow })
  const pump = setInterval(() => sched.pump(), 10)
  try {
    const factory = scribeFactory({ pack, tokens, WebSocket: deps.WebSocket, setTimer: deps.setTimer,
      clearTimer: deps.clearTimer, now: monotonicNow })
    const lines = recs.map(r => new TestLine(r.name, r.label, r.pcm))
    log(`${lines.length} recordings through Scribe and the judge (pace ${pace}×)…`)
    const res = await LiveTestRun.run(lines, pack, judge, meter, new LiveStore(), factory, {
      pace, clock: monotonicNow, scheduler: sched,
      progress: row => log(`  ${row.ok ? '✓' : '✗'} ${row.name}: ${row.decided} (${row.what})`),
    })
    return `\n${res.report()}${footer(pack)}\n`
  } finally {
    clearInterval(pump)
    tokens.close()
  }
}

// ── pipeline: the whole engine in real time, pretend commands, no voice ──
async function runPipeline(files) {
  const pack = livePack()
  keysOrThrow(pack)
  const recs = await loadRecordings(files, pack.micRate)
  const deps = browserDeps()
  let src = null
  const heard = []
  const engine = new LiveEngine({
    pack, storage: labStorage(), brain: null, voice: false, sleeps: false,
    deps: {
      ...deps,
      locks: null,                                  // the lab never competes with an open app page
      clips: undefined,
      openMic: async ({ onFrames }) => {
        src = openWavSource({ onFrames, rate: pack.micRate })
        return src
      },
    },
    onMessage: (m) => {
      if (m.kind === 'line') heard.push(m)
      else if (m.kind === 'notice') log(`  · ${m.text}`)
      else if (m.type === 'error') log(`  ! ${m.error}`)
    },
  })
  const started = await engine.start()
  if (!started.ok) throw new Error(started.error || 'Live did not start')
  let right = 0
  try {
    await sleep(1000)                               // a quiet second first, as a room before you speak
    for (const rec of recs) {
      const from = heard.length
      await src.play(rec.pcm)                       // real time, then a second of quiet
      const until = performance.now() + (pack.timing.finalWaitS + 6) * 1000
      while (heard.length === from && performance.now() < until) await sleep(100)
      await sleep(2500)                             // a second line would come in this time
      const got = heard.slice(from)
      const ok = got.length === 1
      if (ok) right++
      log(`${ok ? '✓' : '✗'} ${rec.name}  ${got.length} line${got.length === 1 ? '' : 's'}` +
        got.map(l => `  [${l.to} · ${l.what}] "${l.text}"`).join(''))
    }
    const m = engine.meter.snapshot()
    return `\n${right}/${recs.length} recordings gave exactly one heard line · median text ${m.medianSttMs} ms · ` +
      `median judge ${m.medianLlmMs} ms · connect ${m.medianConnectMs} ms · $${m.cost.total.toFixed(4)}\n${footer(pack)}\n`
  } finally {
    engine.dispose()
  }
}

// ── setup: the key form ─────────────────────────────────────────────────
function showKeys() {
  const pack = livePack()
  const k = new LiveKeys({ storage: localStorage, defaultVoice: pack.models.defaultVoice }).value
  const el = document.getElementById('saved')
  if (el) el.textContent = `ElevenLabs ${maskKey(k.elevenLabs)} · Anthropic ${maskKey(k.anthropic)} · voice ${k.voiceId}`
  return k
}

const form = document.getElementById('keys')
if (form) {
  form.addEventListener('submit', (ev) => {
    ev.preventDefault()
    const v = id => document.getElementById(id).value
    const pack = livePack()
    new LiveKeys({ storage: localStorage, defaultVoice: pack.models.defaultVoice })
      .save({ elevenLabs: v('k-eleven') || null, anthropic: v('k-anthropic') || null, voiceId: v('k-voice') || null })
    form.reset()
    showKeys()
  })
  showKeys()
}

window.liveLab = {
  ready: true,
  keys: () => {
    const k = showKeys()
    return { elevenLabs: maskKey(k.elevenLabs), anthropic: maskKey(k.anthropic), voiceId: k.voiceId, missing: k.missing }
  },
  /** files: [{ name, file, label }]. Resolves with the report text. */
  async run(mode, files, opts = {}) {
    if (mode === 'gate') return runGate(files)
    if (mode === 'lines') return runLines(files, opts)
    if (mode === 'pipeline') return runPipeline(files)
    throw new Error(`unknown mode ${mode}`)
  },
}
