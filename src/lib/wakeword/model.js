// ═══════════════════════════════════════════════════════════
//  model.js  –  where the "hey Nandi" model lives, and its own settings
//
//  One model for the whole page: voice mode's wake listener and Live (while
//  it sleeps) load the same files from public/wakeword/<model-version>/
//  (see SOURCE.md there). Browser only (Vite's BASE_URL).
// ═══════════════════════════════════════════════════════════

/** Folder (under public/) of the wake-word model in use; the name carries its version. */
export const WAKE_MODEL_DIR = `${import.meta.env.BASE_URL}wakeword/hey_nandi-2026-11-26/`

let metaPromise = null
/** The model's own settings (threshold, patience, debounce_s), from its .json; {} if it can't be read. */
export function loadWakeModelMeta() {
  if (!metaPromise) {
    metaPromise = fetch(`${WAKE_MODEL_DIR}hey_nandi.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}))
  }
  return metaPromise
}
