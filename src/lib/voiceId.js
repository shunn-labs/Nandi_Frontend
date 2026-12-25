// ═══════════════════════════════════════════════════════════
//  voiceId.js  –  Voice ID on the voice server: enroll the owner's voice, check a line
// ═══════════════════════════════════════════════════════════
//
// The voice server keeps the voiceprint and the enrolled lines (never this browser). To enroll,
// the owner reads the prompted lines aloud; each recording goes to
// POST /v1/voiceid/enroll?mic=<this microphone>, which answers accepted, or why not (too short,
// too quiet, does not sound like the others). Recording uses Live's own microphone settings, so
// the voiceprint is made from audio like the audio Live will check. A voice server without voice
// ID answers 404 on status: status() gives null and the Settings card stays hidden.
//
// No Vite-only imports (tests run on plain Node): the caller passes the server address and the
// login header (components/VoiceIdSettings.jsx: AUDIO_BASE and authHeaders).

/** The same as MIC_CONSTRAINTS in lib/live/web/mic.js (voiceId.test.js checks they match). */
export const VOICE_ID_MIC = { audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } }

export const LINE_MAX_MS = 8000          // a prompted line takes 2–5 s; stop by itself after 8

const MESSAGES = {
  401: 'Your session has expired — sign in again.',
  503: 'Voice ID is not running on the voice server.',
}
const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']

/** "Logitech C270 (046d:0825)" → "web-logitech-c270": one voiceprint average per microphone. */
export function micSlug(label) {
  const slug = String(label || '').toLowerCase().replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '')
  return slug ? `web-${slug}` : 'web'
}

function lineForm(blob) {
  const form = new FormData()
  const name = /ogg/.test(blob.type) ? 'line.ogg' : /mp4|m4a/.test(blob.type) ? 'line.m4a' : 'line.webm'
  form.append('file', blob, name)
  return form
}

async function detailOf(res) {
  try {
    const body = await res.text()
    try {
      const data = JSON.parse(body)
      if (typeof data?.detail === 'string') return data.detail
    } catch { /* not JSON */ }
    return body.slice(0, 200)
  } catch {
    return ''
  }
}

/**
 * The voice server's voice ID: { status, enroll, verify, deleteAll, deleteLine }.
 *   base     the voice server, e.g. https://dev-sanjay.shunnlabs.in
 *   headers  () => the login header ({ Authorization: 'Bearer …' })
 */
export function voiceIdClient({ base, headers = () => ({}), fetchFn = (...a) => globalThis.fetch(...a) }) {
  async function call(path, init = {}) {
    let res
    try {
      res = await fetchFn(`${base}${path}`, { cache: 'no-store', ...init, headers: headers() })
    } catch (cause) {
      throw Object.assign(new Error('voice server unreachable'),
        { status: 0, cause, userMessage: "Can't reach the voice server." })
    }
    return res
  }

  async function json(res, what) {
    if (res.ok) return res.json()
    const detail = await detailOf(res)
    const userMessage = MESSAGES[res.status] || (detail ? `${what} failed: ${detail}` : `${what} failed (HTTP ${res.status}).`)
    throw Object.assign(new Error(userMessage), { status: res.status, detail, userMessage })
  }

  const mic = (m) => `mic=${encodeURIComponent(m || 'web')}`
  return {
    /** Enrollment so far, the lines to read and the settings — or null when there is no voice ID. */
    async status() {
      const res = await call('/v1/voiceid/status')
      return res.status === 404 ? null : json(res, 'Voice ID')
    },
    /** One read line → { accepted, reason?, quality, speech_s, enrolled, ready }. */
    async enroll(blob, m) {
      return json(await call(`/v1/voiceid/enroll?${mic(m)}`, { method: 'POST', body: lineForm(blob) }), 'Saving the line')
    },
    /** One line → { verdict: owner|other|short|unknown, score, threshold, speech_s, profile }. */
    async verify(blob, m) {
      return json(await call(`/v1/voiceid/verify?${mic(m)}`, { method: 'POST', body: lineForm(blob) }), 'Checking the line')
    },
    async deleteAll() {
      return json(await call('/v1/voiceid', { method: 'DELETE' }), 'Deleting the voiceprint')
    },
    async deleteLine(id) {
      return json(await call(`/v1/voiceid/clips/${encodeURIComponent(id)}`, { method: 'DELETE' }), 'Deleting the line')
    },
  }
}

/**
 * Records one line with Live's microphone settings. Resolves at once with
 * { stop(), done, mic }: done resolves with { blob, mic } after stop() or maxMs.
 */
export async function recordLine({ maxMs = LINE_MAX_MS, media = globalThis.navigator?.mediaDevices,
  Recorder = globalThis.MediaRecorder } = {}) {
  if (!media?.getUserMedia || !Recorder) {
    throw Object.assign(new Error('no microphone'), { userMessage: 'This browser cannot record from the microphone.' })
  }
  const stream = await media.getUserMedia(VOICE_ID_MIC)
  const track = stream.getAudioTracks()[0]
  const mic = micSlug(track && track.label)
  const type = Recorder.isTypeSupported ? TYPES.find(t => Recorder.isTypeSupported(t)) || '' : ''
  const rec = new Recorder(stream, type ? { mimeType: type } : undefined)
  const chunks = []
  let timer = null
  const release = () => { clearTimeout(timer); stream.getTracks().forEach(t => t.stop()) }
  const done = new Promise((resolve, reject) => {
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data) }
    rec.onstop = () => { release(); resolve({ blob: new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' }), mic }) }
    rec.onerror = (e) => { release(); reject(e?.error || new Error('recording failed')) }
  })
  const stop = () => { if (rec.state !== 'inactive') rec.stop() }
  rec.start()
  timer = setTimeout(stop, maxMs)
  return { stop, done, mic }
}
