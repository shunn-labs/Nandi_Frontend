// ═══════════════════════════════════════════════════════════
//  talkBox.js  –  when the Nandi box is up
//
//  The Nandi box (components/TalkWindow.jsx) holds one conversation, pinned to
//  the top right of the screen, newest exchange on top: his words, the command
//  Nandi took from them, the task card with its tool calls, and her answer.
//
//  It opens when the conversation moves — a command sent, a reply, a step of a
//  task — never because someone merely started talking. It folds after the
//  owner's quiet time (Settings → "Conversation box closes after", default
//  12 s; lib/uiPrefs.js), counted only while everything is still: a task
//  running, a reply pending, a card waiting for him, or someone talking (Nandi,
//  or he) keeps an open box up, and the quiet time counts from the moment the
//  talking ended. Closing it by hand keeps it down until something newer happens.
//
//  "Clear the screen" folds it too. What that command itself still brings (its
//  steps, its reply, Nandi's "Cleared, the camera stays") does not open it again
//  (`hush`), nor does a task that was running and went out of sight with it.
//
//  Every time here is this screen's own clock (a card's changedAt and doneAt,
//  a message's ts, a Live line's ts, busyAt), never the brain's started_at: the
//  two clocks need not agree. Plain logic (tests: talkBox.test.js).
// ═══════════════════════════════════════════════════════════

import { isOpenPrompt } from './messages.js'
import { requestOf } from './turns.js'

/** The default quiet time before the box folds (the owner can change it in Settings). */
export const TALK_LINGER_MS = 12000
/** What Nandi says about the command that cleared the screen comes within this time. */
export const HUSH_MS = 20000

/**
 * When the conversation last moved, and whether something is still going on.
 *   cards      lib/work.js cards (a frame arriving is a move; running = going on)
 *   messages   the chat (his and her lines; a pending reply or an open card = going on;
 *              lines from an earlier visit do not count)
 *   liveLines  lib/liveLog.js entries (a line heard for Nandi, or said by her)
 *   busy       Nandi or he is talking right now; busyAt: when that last started or ended
 *   hush       { id, from, until }: the command (its request id) that folded the box. Its card and its reply
 *              are no move, and neither is a line of hers before `until`, or his next line to her
 *   small      the ids of the questions that wait as a chip: they do not hold the box
 * → { at: ms since epoch of the latest move (0 = nothing yet), ongoing, busy, busyAt }
 *   Talking is kept apart from the moves: it keeps an open box up, but never opens one.
 */
export function talkActivity({ cards = [], messages = [], liveLines = [], busy = false, busyAt = 0, hush = null, small = null }) {
  const hushed = (id) => !!hush && !!hush.id && id === hush.id
  let at = 0
  let ongoing = false
  for (const c of cards) {
    if (!c || c.tucked || hushed(c.id)) continue
    at = Math.max(at, c.changedAt || 0, c.doneAt || 0)
    if (c.state === 'running') ongoing = true
  }
  for (const m of messages) {
    if (!m || m.history || hushed(requestOf(m))) continue
    if (m.role === 'user' || m.role === 'ai') {
      at = Math.max(at, Number(m.ts) || 0)
      if (m.thinking) ongoing = true
    } else if (m.role === 'prompt' && !m.quiet) {
      at = Math.max(at, Number(m.ts) || 0)
      if (isOpenPrompt(m) && !(small && small.has(m.id))) ongoing = true
    }
  }
  let spoke = false                                             // his next line after the hush began
  for (const l of liveLines) {
    if (!l || (l.who !== 'nandi' && l.to !== 'nandi')) continue
    const ts = Number(l.ts) || 0
    if (hush && ts >= hush.from) {
      if (l.who !== 'nandi') spoke = true
      else if (!spoke && ts < hush.until) continue
    }
    at = Math.max(at, ts)
  }
  return { at, ongoing, busy: !!busy, busyAt: Number(busyAt) || 0 }
}

/** The moment the quiet time counts from: the last move, or (for an open box) the end of the talking. */
function stillSince(activity, wasUp) {
  const { at = 0, busyAt = 0 } = activity || {}
  return wasUp ? Math.max(at, busyAt) : at
}

/**
 * Is the box up: the conversation moved less than `linger` ago or is still going on — and that is
 * newer than the moment he closed the box (dismissedAt), if he did. `wasUp`: the box is up now, so
 * someone talking keeps it up, and the quiet time counts from when the talking ended.
 */
export function talkIsUp(activity, now, dismissedAt = 0, linger = TALK_LINGER_MS, wasUp = false) {
  const { at, ongoing, busy } = activity || {}
  if (!at || at <= dismissedAt) return false
  if (ongoing) return true
  if (wasUp && busy) return true
  return now - stillSince(activity, wasUp) < linger
}

/** When an up box folds by itself (ms since epoch), or 0 while something is still going on. */
export function talkFoldsAt(activity, linger = TALK_LINGER_MS) {
  const { at, ongoing, busy } = activity || {}
  if (!at || ongoing || busy) return 0
  return stillSince(activity, true) + linger
}
