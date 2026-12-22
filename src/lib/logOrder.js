// ═══════════════════════════════════════════════════════════
//  logOrder.js  –  the console's Logs, newest first
//
//  The brain's live log arrives oldest first, and "Earlier" brings what came
//  before it, also oldest first. The Logs tab shows them newest on top, so the
//  tab always opens on what just happened: the live lines from the newest down,
//  then the earlier ones below them. Plain logic (tests: logOrder.test.js).
// ═══════════════════════════════════════════════════════════

/**
 * live     the lines streamed since the page opened, oldest first
 * earlier  the lines loaded with "Earlier" (all older than `live`), oldest first
 * → one list, newest first
 */
export function logRows(live = [], earlier = []) {
  const rows = []
  for (let i = live.length - 1; i >= 0; i--) rows.push(live[i])
  for (let i = earlier.length - 1; i >= 0; i--) rows.push(earlier[i])
  return rows
}

/** Close enough to the top to count as watching the newest lines (they arrive there). */
export const FOLLOW_TOP_PX = 80

export function followsTop(scrollTop) {
  return (Number(scrollTop) || 0) < FOLLOW_TOP_PX
}
