// ═══════════════════════════════════════════════════════════
//  pcm.js  –  16-bit audio helpers for the page's Live adapters
//
//  The core takes 10 ms frames of 16 kHz PCM16 (Int16Array, a fresh array
//  for every frame: the gate keeps the last 600 ms of them as its pre-roll).
//  The mic worklet posts 100 ms batches; cutFrames() makes the frames. The
//  lab reads recordings with readWav(), the Kotlin Pcm.readWav.
// ═══════════════════════════════════════════════════════════

/** Samples per 10 ms frame at 16 kHz (Kotlin Pcm.FRAME). */
export const FRAME = 160

/** One float sample in [-1, 1] → PCM16. */
export function toInt16(v) {
  const s = Math.round(v * 32768)
  return s > 32767 ? 32767 : s < -32768 ? -32768 : s
}

/** Float samples → PCM16 samples. */
export function floatToInt16(x) {
  const out = new Int16Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = toInt16(x[i])
  return out
}

/**
 * A batch of samples → whole frames, each a fresh Int16Array. A leftover part-frame is
 * returned too, for the next batch: [frames, rest].
 */
export function cutFrames(samples, rest = new Int16Array(0), frame = FRAME) {
  let all = samples
  if (rest.length) {
    all = new Int16Array(rest.length + samples.length)
    all.set(rest, 0)
    all.set(samples, rest.length)
  }
  const frames = []
  let i = 0
  for (; i + frame <= all.length; i += frame) frames.push(all.slice(i, i + frame))
  return [frames, all.slice(i)]
}

/** Int16Arrays joined. */
export function joinPcm(parts) {
  let n = 0
  for (const p of parts) n += p.length
  const out = new Int16Array(n)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/** A 16-bit PCM WAV file (bytes) → { pcm: mono Int16Array, rate }. Stereo is averaged (Kotlin Pcm.readWav). */
export function readWav(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const id = off => String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3])
  let off = 12
  let ch = 1
  let rate = 16000
  let bits = 16
  while (off + 8 <= b.length) {
    const kind = id(off)
    const size = v.getInt32(off + 4, true)
    if (kind === 'fmt ') {
      ch = v.getInt16(off + 10, true)
      rate = v.getInt32(off + 12, true)
      bits = v.getInt16(off + 22, true)
    }
    if (kind === 'data') {
      if (bits !== 16) throw new Error('only 16-bit PCM WAV')
      const n = Math.trunc(Math.min(size, b.length - off - 8) / 2 / ch)
      const out = new Int16Array(n)
      for (let i = 0; i < n; i++) {
        let s = 0
        for (let c = 0; c < ch; c++) s += v.getInt16(off + 8 + (i * ch + c) * 2, true)
        out[i] = Math.trunc(s / ch)
      }
      return { pcm: out, rate }
    }
    if (size < 0) break
    off += 8 + size + (size % 2)
  }
  throw new Error('no data chunk')
}

/** PCM16 mono → a WAV file (bytes), for tests and the lab (Kotlin Pcm.wav). */
export function writeWav(pcm, rate = 16000) {
  const out = new Uint8Array(44 + pcm.length * 2)
  const v = new DataView(out.buffer)
  const put = (off, s) => { for (let i = 0; i < 4; i++) out[off + i] = s.charCodeAt(i) }
  put(0, 'RIFF')
  v.setInt32(4, 36 + pcm.length * 2, true)
  put(8, 'WAVE')
  put(12, 'fmt ')
  v.setInt32(16, 16, true)
  v.setInt16(20, 1, true)
  v.setInt16(22, 1, true)
  v.setInt32(24, rate, true)
  v.setInt32(28, rate * 2, true)
  v.setInt16(32, 2, true)
  v.setInt16(34, 16, true)
  put(36, 'data')
  v.setInt32(40, pcm.length * 2, true)
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + 2 * i, pcm[i], true)
  return out
}
