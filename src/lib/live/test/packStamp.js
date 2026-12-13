// The pack stamp (the "hash" field), the same rule in every copy of Live (the reference repo's
// nandi_live/spec.py, the Android pack test, here):
//   1. take the pack file's exact UTF-8 text;
//   2. in the first `"hash": "<12 hex>"`, replace only the 12 hex characters with `000000000000`;
//   3. sha256 of that text, lowercase hex; the stamp is its first 12 characters.
// A pack edited without re-stamping fails pack.test.js. `node scripts/live-pack-stamp.mjs` re-stamps it.
import crypto from 'node:crypto'

const HASH_RE = /"hash"\s*:\s*"([0-9a-f]{12})"/

function find(text) {
  const m = HASH_RE.exec(text)
  if (!m) throw new Error('no "hash": "<12 hex>" field in the pack')
  const start = m.index + m[0].indexOf(m[1])
  return { start, end: start + 12, stored: m[1] }
}

/** The stamp the pack text should carry. */
export function stamp(text) {
  const { start, end } = find(text)
  const zeroed = text.slice(0, start) + '0'.repeat(12) + text.slice(end)
  return crypto.createHash('sha256').update(zeroed, 'utf8').digest('hex').slice(0, 12)
}

/** The stamp the pack text carries now. */
export function storedStamp(text) {
  return find(text).stored
}

/** The pack text with the right stamp written in (nothing else changes). */
export function restamped(text) {
  const { start, end } = find(text)
  return text.slice(0, start) + stamp(text) + text.slice(end)
}
