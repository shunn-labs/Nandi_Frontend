// ═══════════════════════════════════════════════════════════
//  keys.js  –  the two keys Live needs, and the chosen voice
//
//  The app's LiveKeys.kt, for a page: ElevenLabs (hearing and the voice),
//  Anthropic (the judge and the reports), an optional ElevenLabs voice ID, and
//  what Nandi should call the owner (optional; it goes only to the judge).
//  Pasted once in Settings › Live conversation and kept in this browser's
//  localStorage for this site only (nandi.live.*): never in the build, never
//  sent anywhere but to ElevenLabs and Anthropic, never shown in full.
//
//  A page cannot encrypt a key against someone who can run code in it, so the
//  Settings hint asks for keys with spend limits.
// ═══════════════════════════════════════════════════════════

export const KEY_ITEMS = {
  elevenLabs: 'nandi.live.elevenlabs',
  anthropic: 'nandi.live.anthropic',
  voiceId: 'nandi.live.voice_id',
  name: 'nandi.live.name',
}

/** What Nandi calls the owner: one short name, spaces tidied (never sent anywhere but to the judge). */
export function cleanName(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
}

/** localStorage, or null when the browser blocks site data (touching it can throw). */
export function siteStorage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function read(storage, item) {
  try {
    return (storage && storage.getItem(item)) || ''
  } catch {
    return ''
  }
}

function write(storage, item, value) {
  if (!storage) return
  try {
    if (value) storage.setItem(item, value)
    else if (typeof storage.removeItem === 'function') storage.removeItem(item)
    else storage.setItem(item, '')
  } catch {
    // site data blocked or full: the key just isn't kept
  }
}

/** A pasted key often carries spaces, a newline or quotes (Kotlin: trim().trim('"', '\'').trim()). */
export function cleanKey(s) {
  return String(s ?? '').trim().replace(/^["']+|["']+$/g, '').trim()
}

/** "sk-ant-…a1b2": enough to tell which key it is. */
export function maskKey(key) {
  const k = String(key ?? '')
  if (!k.trim()) return 'not set'
  if (k.length <= 8) return '••••'
  return `${k.slice(0, 6)}…${k.slice(-4)}`
}

/** Which keys are still missing, in the words the screen uses. */
export function missingOf({ elevenLabs, anthropic }) {
  const out = []
  if (!elevenLabs || !elevenLabs.trim()) out.push('ElevenLabs key')
  if (!anthropic || !anthropic.trim()) out.push('Anthropic key')
  return out
}

/** "Paste your ElevenLabs key and Anthropic key in Live settings first." */
export function missingText(missing) {
  return `Paste your ${missing.join(' and ')} in Live settings first.`
}

export class LiveKeys {
  constructor({ storage = siteStorage(), defaultVoice = '' } = {}) {
    this.storage = storage
    this.defaultVoice = defaultVoice
  }

  /** The keys as stored now (read each time: another tab may have changed them). */
  get value() {
    const elevenLabs = read(this.storage, KEY_ITEMS.elevenLabs)
    const anthropic = read(this.storage, KEY_ITEMS.anthropic)
    const voiceId = read(this.storage, KEY_ITEMS.voiceId).trim() || this.defaultVoice
    const name = cleanName(read(this.storage, KEY_ITEMS.name))
    return { elevenLabs, anthropic, voiceId, name, missing: missingOf({ elevenLabs, anthropic }) }
  }

  /** undefined/null leaves a value as it is; "" clears it (the voice goes back to the default). */
  save({ elevenLabs, anthropic, voiceId, name } = {}) {
    if (name != null) write(this.storage, KEY_ITEMS.name, cleanName(name))
    if (elevenLabs != null) write(this.storage, KEY_ITEMS.elevenLabs, cleanKey(elevenLabs))
    if (anthropic != null) write(this.storage, KEY_ITEMS.anthropic, cleanKey(anthropic))
    if (voiceId != null) write(this.storage, KEY_ITEMS.voiceId, cleanKey(voiceId))
    return this.value
  }
}

/** For the Live button: are both keys there? (No pack needed.) */
export function liveKeysMissing(storage = siteStorage()) {
  return new LiveKeys({ storage }).value.missing
}
