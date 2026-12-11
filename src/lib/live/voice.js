// ═══════════════════════════════════════════════════════════
//  voice.js  –  Nandi's mouth, its saved quick lines, the pretend hands
//
//    LiveVoice        one utterance at a time, instant stop, and a memory of
//                     what it said, so the ears can recognise its own voice
//                     coming back as echo (agent: mouth/voice.py)
//    LiveClips        saved quick lines (agent: mouth/clips.py): made once with
//                     the chosen voice, replayed for free, rotating through the
//                     variants (itertools.cycle in the agent: no randomness)
//    PretendExecutor  the test build's hands (agent: act/pretend.py): shows the
//                     command, "works" for a few seconds, can be cancelled
//
//  Injected (see README.md):
//    speaker  { play(chunks: AsyncIterable<Int16Array>, signal) → Promise<boolean>, stop() }
//             true when it played to the end, false when stopped
//    tts      { voiceId, model, stream(text, signal) → AsyncIterable<Int16Array> } at the pack's voice rate
//    store    (clips) { get(path) → Int16Array | null, set(path, pcm), keys()?, delete(path)? }
//             – default: in memory
// ═══════════════════════════════════════════════════════════

import { pyStrip } from './pyfmt.js'
import { Mutex, cancelReason, deferred, errMessage, guard, isCancel, throwIfCancelled } from './scheduler.js'

export class LiveVoice {
  constructor({ speaker, tts, clips, meter, echoTailS, clock }) {
    this.speaker = speaker
    this.tts = tts
    this.clips = clips
    this.meter = meter
    this.echoTailS = echoTailS
    this.clock = clock
    /** Speaking started / ended (the gate and the conductor). */
    this.onChange = () => {}
    /** For the screen: (text, how) with how = voice | clip | error. */
    this.onSaid = () => {}
    this.spoken = []
    this.mutex = new Mutex()
    this.talking = false
    this.lastEnded = -1e9
  }

  get speaking() {
    return this.talking
  }

  stop() {
    this.speaker.stop()
  }

  // ── echo memory ─────────────────────────────────────────────────────
  hit(s, t0, t1) {
    const end = (s.ended ?? this.clock()) + this.echoTailS
    return s.started <= t1 && end >= t0
  }

  /** Was Nandi speaking (or its echo tail still in the room) between t0 and t1? */
  overlaps(t0, t1) {
    return this.spoken.some(s => this.hit(s, t0, t1))
  }

  textsBetween(t0, t1) {
    return this.spoken.filter(s => this.hit(s, t0, t1)).map(s => s.text)
  }

  lastText() {
    return this.spoken.length ? this.spoken[this.spoken.length - 1].text : ''
  }

  // ── speaking ────────────────────────────────────────────────────────
  /** True if it finished, false if stopped or failed. A cancelled signal stops the speaker. */
  async say(text, signal) {
    const t = pyStrip(text)
    if (!t) return true
    return this.play(t, sig => this.tts.stream(t, sig), 'voice', signal)
  }

  /** A saved quick line (falls back to the live voice if it isn't made yet). */
  async clip(key, signal) {
    const [text, pcm] = this.clips.pick(key)
    if (pcm == null) return this.say(text, signal)
    this.meter.clipPlayed()
    return this.play(text, () => chunksOf(pcm), 'clip', signal)
  }

  /** Saved audio played as Nandi's speech (the echo check): the gate and the echo memory treat it so. */
  async playPcm(text, pcm, signal) {
    this.meter.clipPlayed()
    return this.play(text, () => chunksOf(pcm), 'clip', signal)
  }

  /** A short sound of Nandi's own (a chime): the gate treats it as Nandi speaking; nothing is remembered or shown. */
  async sound(pcm, signal) {
    const release = await this.mutex.lock(signal)
    try {
      this.set(true)
      try {
        throwIfCancelled(signal)
        return await guard(this.speaker.play(chunksOf(pcm), signal), signal)
      } catch (e) {
        if (isCancel(e)) {
          this.speaker.stop()
          throw e
        }
        return false
      } finally {
        this.lastEnded = this.clock()
        this.set(false)
      }
    } finally {
      release()
    }
  }

  async play(text, make, how, signal) {
    const release = await this.mutex.lock(signal)
    try {
      const entry = { text, started: this.clock(), ended: null }
      this.spoken.push(entry)
      while (this.spoken.length > 20) this.spoken.shift()
      this.set(true)
      this.onSaid(text, how)
      try {
        throwIfCancelled(signal)
        return await guard(this.speaker.play(make(signal), signal), signal)
      } catch (e) {
        if (isCancel(e)) {
          this.speaker.stop()
          throw e
        }
        this.onSaid(`(could not speak: ${errMessage(e)})`, 'error')
        return false
      } finally {
        const end = this.clock()
        entry.ended = end
        this.lastEnded = end
        this.set(false)
      }
    } finally {
      release()
    }
  }

  set(s) {
    if (s !== this.talking) {
      this.talking = s
      this.onChange(s)
    }
  }
}

/** Saved PCM as a stream of 2400-sample chunks (100 ms at 24 kHz). */
export async function* chunksOf(pcm, size = 2400) {
  for (let i = 0; i < pcm.length; i += size) yield pcm.subarray(i, Math.min(pcm.length, i + size))
}

/** An in-memory clip store (the page may preload it from IndexedDB). */
export class MemoryClipStore {
  constructor() {
    this.map = new Map()
  }

  get(path) { return this.map.get(path) ?? null }
  set(path, pcm) { this.map.set(path, pcm) }
  has(path) { return this.map.has(path) }
  keys() { return [...this.map.keys()] }
  delete(path) { this.map.delete(path) }
}

/** Java's String.hashCode() as unsigned hex (Integer.toHexString): the phone's clip names. */
export function textHashHex(text) {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(16)
}

/**
 * Saved quick lines: the texts come from the pack; the audio is kept by `store` under
 * <voice>/<model>/<key>_<n>_<text hash>.pcm, so a new voice, model or wording gets its own set
 * (a line changed in the pack is made again; the old one is dropped). Phone: LiveClips, a1100b0.
 */
export class LiveClips {
  constructor({ tts, texts, store = new MemoryClipStore() }) {
    this.tts = tts
    this.texts = texts
    this.store = store
    this.next = new Map()
  }

  dir() {
    return `${this.tts.voiceId}/${this.tts.model}/`
  }

  name(key, i) {
    const text = this.texts[key]?.[i] ?? ''
    return `${key}_${i}_${textHashHex(text)}.pcm`
  }

  path(key, i) {
    return this.dir() + this.name(key, i)
  }

  has(key, i) {
    return this.store.get(this.path(key, i)) != null
  }

  all() {
    const out = []
    for (const [k, v] of Object.entries(this.texts)) for (let i = 0; i < v.length; i++) out.push([k, i])
    return out
  }

  missing() {
    return this.all().filter(([k, i]) => !this.has(k, i))
  }

  /** Makes any clip that isn't stored yet. Returns how many were made. */
  async ensure({ force = false, onError = () => {}, signal } = {}) {
    const todo = force ? this.all() : this.missing()
    let made = 0
    for (const [key, i] of todo) {
      let pcm
      try {
        const parts = []
        for await (const part of this.tts.stream(this.texts[key][i], signal)) parts.push(part)
        let n = 0
        for (const p of parts) n += p.length
        pcm = new Int16Array(n)
        let o = 0
        for (const p of parts) {
          pcm.set(p, o)
          o += p.length
        }
      } catch (e) {
        if (isCancel(e) || (signal && signal.aborted)) throw (isCancel(e) ? e : cancelReason(signal))
        onError(`clip ${key}_${i} not made: ${errMessage(e)}`)
        continue
      }
      this.store.set(this.path(key, i), pcm)
      made++
    }
    if (made > 0 && typeof this.store.keys === 'function' && typeof this.store.delete === 'function') {
      // lines whose wording changed: the old clips go (only this voice and model's own set)
      const keep = new Set(this.all().map(([k, i]) => this.name(k, i)))
      const dir = this.dir()
      for (const p of this.store.keys()) {
        if (!p.startsWith(dir)) continue
        const rest = p.slice(dir.length)
        if (!rest.includes('/') && !keep.has(rest)) this.store.delete(p)
      }
    }
    return made
  }

  /** The n longest quick lines already made, longest first (the echo check plays these): [text, pcm]. */
  longest(n) {
    return this.all()
      .map(([k, i]) => [this.store.get(this.path(k, i)), k, i])
      .filter(([pcm]) => pcm != null)
      .sort((a, b) => (b[0].length - a[0].length) || (b[1] < a[1] ? -1 : b[1] > a[1] ? 1 : 0) || (b[2] - a[2]))
      .slice(0, n)
      .map(([pcm, k, i]) => [this.texts[k][i], pcm])
  }

  /** [text, audio or null if not made yet], rotating through the variants. */
  pick(key) {
    const variants = this.texts[key]
    if (!variants) return [key, null]
    const i = this.next.get(key) ?? 0
    this.next.set(key, (i + 1) % variants.length)
    return [variants[i], this.store.get(this.path(key, i))]
  }
}

/**
 * The pretend executor: nothing in the home changes. It shows the command, "works" for workS
 * seconds and can be cancelled at any moment, so stopping a running command can be tested safely.
 * onEvent(state, command) with state = started | done | cancelled.
 */
export class PretendExecutor {
  constructor(workS, onEvent, { scheduler }) {
    this.workS = workS
    this.onEvent = onEvent
    this.scheduler = scheduler
    this.sig = null
    this.command = ''
  }

  get running() {
    return this.sig != null
  }

  /** True if it finished, false if cancelled by cancel(); a cancelled signal rejects (and says "cancelled"). */
  async run(command, signal) {
    this.command = command
    this.onEvent('started', command)
    const sig = deferred()
    this.sig = sig
    try {
      const finished = (await this.scheduler.timeout(sig.promise.then(() => false), this.workS, signal)) ?? true
      this.onEvent(finished ? 'done' : 'cancelled', command)
      return finished
    } catch (e) {
      if (isCancel(e)) this.onEvent('cancelled', command)
      throw e
    } finally {
      this.sig = null
    }
  }

  cancel() {
    return this.sig ? this.sig.complete() : false
  }
}
