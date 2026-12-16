// ═══════════════════════════════════════════════════════════
//  voicePrefs.js  –  voice settings kept in this browser
//
//  Read at the moment they are needed (a dictation, Live hearing "Hey Nandi"),
//  so a change in Settings applies to the next one without any shared state.
// ═══════════════════════════════════════════════════════════

const LANG_KEY = 'nandi_voice_lang'
const WAKE_SENS_KEY = 'nandi_voice_wake_sensitivity'

export const VOICE_LANGUAGES = [
  { value: 'auto', label: 'Auto' },
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
]

/** 'auto' | 'en' | 'hi' — the language the audio server listens for. */
export function getVoiceLang() {
  const v = localStorage.getItem(LANG_KEY)
  return VOICE_LANGUAGES.some(l => l.value === v) ? v : 'auto'
}

export function setVoiceLang(value) {
  localStorage.setItem(LANG_KEY, VOICE_LANGUAGES.some(l => l.value === value) ? value : 'auto')
}

// ── wake word ("hey Nandi") for Live, like the Raspberry Pi client ─────

/**
 * How easily "hey Nandi" wakes Live. The model's own threshold (0.99, from
 * its offline evaluation) is a little strict for browser audio, which reaches the
 * model resampled and processed: measured in Chrome on the owner's real recordings,
 * 0.95 heard 18 of 21 takes vs 16 at 0.99, with no false wake in 3 min of real
 * room audio. So 0.95 is the default here; `null` = use the model's .json value.
 */
export const WAKE_SENSITIVITIES = [
  { value: 'strict', label: 'Strict (fewest false wakes)', threshold: null },
  { value: 'normal', label: 'Normal', threshold: 0.95 },
  { value: 'high', label: 'Sensitive', threshold: 0.9 },
]

export function getWakeSensitivity() {
  const v = localStorage.getItem(WAKE_SENS_KEY)
  return WAKE_SENSITIVITIES.some(s => s.value === v) ? v : 'normal'
}

export function setWakeSensitivity(value) {
  localStorage.setItem(WAKE_SENS_KEY, WAKE_SENSITIVITIES.some(s => s.value === value) ? value : 'normal')
}

export function getWakeThreshold() {
  return WAKE_SENSITIVITIES.find(s => s.value === getWakeSensitivity())?.threshold ?? null
}
