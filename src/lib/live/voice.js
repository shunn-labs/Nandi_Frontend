// ═══════════════════════════════════════════════════════════
//  voice.js  –  Nandi's mouth, its saved quick lines, the pretend hands
//
//    LiveVoice        one utterance at a time, instant stop, and a memory of
//                     what it said, so the ears can recognise its own voice
//                     coming back as echo (agent: mouth/voice.py)
//    LiveClips        saved quick lines (agent: mouth/clips.py): made once with
//                     the chosen voice, replayed for free; each time a version
//                     picked at random, never one of the last two used (spec
//                     L-007; the page remembers them across visits)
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

/** Voice tags such as [laughs] or [sighs] (spec L-005): what the voice model acts out, never shown or spoken as words. */
const TAG_RE = /\s*\[[a-z][a-z ]{1,24}\]\s*/gi

/** The text without its voice tags. */
export function stripTags(text) {
  const s = String(text ?? '')
  if (!s.includes('[')) return s
  return s.replace(TAG_RE, ' ').replace(/ {2,}/g, ' ').trim()
}

export class LiveVoice {
  /** tags: voice tags go to the voice (the pack's persona.voice_tags); otherwise they are taken out first. */
  constructor({ speaker, tts, clips, meter, echoTailS, clock, tags = false }) {
    this.tags = tags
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
    /** How often Nandi was stopped: a line that still waited for its turn at a stop is not said after it (spec L-023). */
    this.stops = 0
    /** He is on a call (spec L-034): no word and no sound until it is over. Set by setStill(). */
    this.still = false
  }

  get speaking() {
    return this.talking
  }

  /** Nandi is likely to speak soon: the voice's connection is opened now (spec L-015; a no-op where the voice has none). */
  warm() {
    if (this.tts && typeof this.tts.warm === 'function') this.tts.warm()
  }

  /** Quiet at once: the line being said, and every line that waits behind it. */
  stop() {
    this.stops++
    this.speaker.stop()
  }

  /** spec L-034: quiet at once and from now on: a line that comes meanwhile is not said at all (null, as with hold). */
  setStill(on) {
    const before = this.still
    this.still = on
    if (on && !before) this.stop()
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

  /** The last n things Nandi said, oldest first. */
  recentTexts(n) {
    return this.spoken.slice(-n).map(s => s.text)
  }

  // ── speaking ────────────────────────────────────────────────────────
  /**
   * True if it finished, false if stopped or failed. A cancelled signal stops the speaker. opts (spec L-023):
   *   hold()    asked when its turn has come and its first sound is ready: true = not now. Nothing is said or shown,
   *             and the answer is null (not said at all, which is neither finished nor cut)
   *   onStart() its first sound goes out
   *   info      gets heardS (how long it was heard, 0 = not at all) and failed (the voice did not work)
   */
  async say(text, signal, opts = {}) {
    const t = pyStrip(text)
    const plain = stripTags(t)
    if (!plain) return true
    const forVoice = this.tags ? t : plain                     // shown and remembered (for echo) without tags
    return this.play(plain, sig => this.tts.stream(forVoice, sig), 'voice', signal, opts)
  }

  /** A saved quick line (falls back to the live voice if it isn't made yet). opts: as in say(). */
  async clip(key, signal, opts = {}) {
    const [text, pcm] = this.clips.pick(key)
    if (pcm == null) return this.say(text, signal, opts)
    this.meter.clipPlayed()
    return this.play(text, () => chunksOf(pcm), 'clip', signal, opts)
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
      if (this.still) return false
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

  async play(text, make, how, signal, { hold = null, onStart = null, info = {} } = {}) {
    const stops = this.stops
    info.heardS = 0
    info.failed = false
    const release = await this.mutex.lock(signal)
    try {
      if (stops !== this.stops) return false                   // stopped while it waited for its turn
      if (this.still) return null                              // he is on a call (spec L-034)
      let ready = null
      if (hold) {
        try {
          ready = await guard(firstReady(make(signal)), signal)
        } catch (e) {
          if (isCancel(e)) throw e
          info.failed = true
          this.onSaid(`(could not speak: ${errMessage(e)})`, 'error')
          return false
        }
        const stopped = stops !== this.stops
        if (stopped || hold()) {
          ready.drop()
          return stopped ? false : null
        }
      }
      const entry = { text, started: this.clock(), ended: null }
      this.spoken.push(entry)
      while (this.spoken.length > 20) this.spoken.shift()
      this.set(true)
      this.onSaid(text, how)
      let heardFrom = null
      const first = () => {
        heardFrom = this.clock()
        if (onStart) onStart()
      }
      try {
        throwIfCancelled(signal)
        return await guard(this.speaker.play(noted(ready ? ready.chunks : make(signal), first), signal), signal)
      } catch (e) {
        if (isCancel(e)) {
          this.speaker.stop()
          throw e
        }
        info.failed = true
        this.onSaid(`(could not speak: ${errMessage(e)})`, 'error')
        return false
      } finally {
        const end = this.clock()
        info.heardS = heardFrom == null ? 0 : Math.max(0.01, end - heardFrom)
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

/** The same chunks; onFirst() when the first one is taken. */
async function* noted(chunks, onFirst) {
  let first = true
  for await (const c of chunks) {
    if (first) {
      first = false
      onFirst()
    }
    yield c
  }
}

/** Waits for the first chunk: { chunks (all of them, that one too), drop() (not needed after all: the source is closed) }. */
async function firstReady(source) {
  const it = source[Symbol.asyncIterator]()
  const first = await it.next()
  const close = () => { if (typeof it.return === 'function') Promise.resolve(it.return()).catch(() => {}) }
  async function* all() {
    try {
      for (let n = first; !n.done; n = await it.next()) yield n.value
    } finally {
      close()
    }
  }
  return { chunks: all(), drop: close }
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
  /**
   * random   () → [0, 1) (tests pass a fixed one)
   * recent   { get(key) → [version numbers], set(key, list) }: the versions used last, kept by the page
   *          across visits (default: in memory)
   */
  constructor({ tts, texts, store = new MemoryClipStore(), random = Math.random, recent = null }) {
    this.tts = tts
    this.texts = texts
    this.store = store
    this.random = random
    this.next = new Map()
    this.recent = recent ?? { get: k => this.next.get(k) ?? [], set: (k, v) => { this.next.set(k, v) } }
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

  /** [text, audio or null if not made yet]: a version at random, never one of the last two used. */
  pick(key) {
    const variants = this.texts[key]
    if (!variants) return [key, null]
    const i = this.choose(key, variants.length)
    return [variants[i], this.store.get(this.path(key, i))]
  }

  choose(key, n) {
    if (n <= 1) return 0
    let last = []
    try {
      last = (this.recent.get(key) || []).filter(x => Number.isInteger(x) && x >= 0 && x < n)
    } catch { /* storage blocked: as if nothing was used */ }
    const avoid = new Set(last.slice(-Math.min(2, n - 1)))
    const options = []
    for (let i = 0; i < n; i++) if (!avoid.has(i)) options.push(i)
    const r = Number(this.random())
    const i = options[Math.min(options.length - 1, Math.max(0, Math.floor((Number.isFinite(r) ? r : 0) * options.length)))]
    try {
      this.recent.set(key, [...last.filter(x => x !== i), i].slice(-2))
    } catch { /* not kept: fine */ }
    return i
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
