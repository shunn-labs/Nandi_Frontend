// ═══════════════════════════════════════════════════════════
//  talkBox.js  –  when the Nandi box is up
//
//  The Nandi box (components/TalkWindow.jsx) holds one conversation: the globe,
//  his words, Nandi's words and the task cards between them, in one window
//  that tiles with whatever else is on the stage. It comes up when the
//  conversation moves and folds TALK_LINGER_MS after it last moved — unless
//  something is still going on (a task running, a reply pending, a card open,
//  someone talking), when it stays. Closing it by hand keeps it down until
//  something newer happens.
//
//  Every time here is this screen's own clock (a card's changedAt and doneAt,
//  a message's ts, a Live line's ts), never the brain's started_at: the two
//  clocks need not agree. Plain logic (tests: talkBox.test.js).
// ═══════════════════════════════════════════════════════════

import { isOpenPrompt } from './messages.js'

/** The owner's parameter: how long the box stays after the conversation last moved. */
export const TALK_LINGER_MS = 12000

/**
 * When the conversation last moved, and whether something is still going on.
 *   cards      lib/work.js cards (a frame arriving is a move; running = going on)
 *   messages   the chat (his and her lines; a pending reply or an open card = going on;
 *              lines from an earlier visit do not count)
 *   liveLines  lib/liveLog.js entries (a line heard for Nandi, or said by her)
 *   busy       Nandi or he is talking now; busyAt: when that last started
 * → { at: ms since epoch of the latest move (0 = nothing yet), ongoing }
 */
export function talkActivity({ cards = [], messages = [], liveLines = [], busy = false, busyAt = 0 }) {
  let at = Number(busyAt) || 0
  let ongoing = !!busy
  for (const c of cards) {
    if (!c) continue
    at = Math.max(at, c.changedAt || 0, c.doneAt || 0)
    if (c.state === 'running') ongoing = true
  }
  for (const m of messages) {
    if (!m || m.history) continue
    if (m.role === 'user' || m.role === 'ai') {
      at = Math.max(at, Number(m.ts) || 0)
      if (m.thinking) ongoing = true
    } else if (m.role === 'prompt') {
      at = Math.max(at, Number(m.ts) || 0)
      if (isOpenPrompt(m)) ongoing = true
    }
  }
  for (const l of liveLines) {
    if (l && (l.who === 'nandi' || l.to === 'nandi')) at = Math.max(at, Number(l.ts) || 0)
  }
  return { at, ongoing }
}

/**
 * Is the box up: the conversation moved less than `linger` ago or is still going on — and that is
 * newer than the moment he closed the box (dismissedAt), if he did.
 */
export function talkIsUp(activity, now, dismissedAt = 0, linger = TALK_LINGER_MS) {
  const { at, ongoing } = activity || {}
  if (!at || at <= dismissedAt) return false
  return !!ongoing || now - at < linger
}

/** When an up box folds by itself (ms since epoch), or 0 while something is still going on. */
export function talkFoldsAt(activity, linger = TALK_LINGER_MS) {
  const { at, ongoing } = activity || {}
  return !at || ongoing ? 0 : at + linger
}
