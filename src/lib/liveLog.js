// ═══════════════════════════════════════════════════════════
//  liveLog.js  –  what Live heard and said, kept for the console's Transcript
//
//  Live's own state (lib/live.js) keeps only its last few lines. The screen
//  shows two lines at most (the captions); the whole conversation goes to the
//  console's Transcript tab, next to the chat. This keeps every line once, with
//  the time it was first seen:
//    {id, role: 'live', who: 'you' | 'nandi', text, to, ts}
//  `to` is how Live took a line of his: nandi (sent), skip, ignored (room
//  talk), error. Plain logic (tests: liveLog.test.js).
// ═══════════════════════════════════════════════════════════

export const KEEP = 300

export function initialLiveLog() {
  return { entries: [], seen: new Set(), said: '' }
}

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))

/** Live's state now → the log with what is new in it. The same log back when nothing is new. */
export function liveLogStep(log, s, now = Date.now()) {
  if (!s) return log
  const add = []
  const seen = log.seen
  for (const l of Array.isArray(s.lines) ? s.lines : []) {
    const id = asText(l && l.id)
    const text = asText(l && l.text).trim()
    if (!id || !text || seen.has(id)) continue
    add.push({ id: `live-heard-${id}`, role: 'live', who: 'you', text, to: asText(l.to) || 'ignored', ts: now })
    seen.add(id)
  }
  const said = asText(s.said).trim()
  let lastSaid = log.said
  if (said && said !== log.said) {
    add.push({ id: `live-said-${now}-${log.entries.length}`, role: 'live', who: 'nandi', text: said, to: '', ts: now })
    lastSaid = said
  }
  if (!add.length) return lastSaid === log.said ? log : { ...log, said: lastSaid }
  const entries = [...log.entries, ...add].slice(-KEEP)
  if (seen.size > KEEP * 2) {
    const keep = new Set(entries.map(e => e.id.replace(/^live-heard-/, '')))
    for (const id of [...seen]) if (!keep.has(id)) seen.delete(id)
  }
  return { entries, seen, said: lastSaid }
}

/** The chat's messages and Live's lines in one list, in time order (the Transcript). */
export function mergeTranscript(messages, entries) {
  if (!entries || !entries.length) return messages
  const out = [...messages, ...entries]
  return out
    .map((m, i) => ({ m, i, ts: Number(m.ts) || 0 }))
    .sort((a, b) => a.ts - b.ts || a.i - b.i)
    .map(x => x.m)
}

// Live's own status lines: on, off, the echo check's steps (Settings shows its result), the quick
// lines it made. Not worth a pop-up: the globe's light already says on, off, awake and asleep.
const ROUTINE_NOTICE = /^(Live is (on|off)\b|Echo check|Made \d+ of \d+ saved quick lines)/

/**
 * A notice from Live worth a short pop-up on the screen (the old Live panel's notice line): a
 * problem (the wake word, the speech detector, the brain's sign-in) or commands it dropped.
 */
export function noticeToShow(text) {
  const t = typeof text === 'string' ? text.trim() : ''
  return !!t && !ROUTINE_NOTICE.test(t)
}
