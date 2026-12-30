// ═══════════════════════════════════════════════════════════
//  turns.js  –  the conversation as turns, for the console's Transcript and the Nandi box
//
//  A turn is one exchange: what he said, what Nandi did for it (the task card
//  from lib/work.js, with each tool call, ✓ / ✗ and one line of what came back)
//  and what she said back. The pieces arrive separately and are joined by the
//  brain's request id, which all of them carry:
//    chat    the 'user' message ({requestId}) and the 'ai' reply after it ({requestId}
//            while it thinks, then id answer-<requestId>; cards may sit between the two)
//    Live    task.id (lib/live.js): his words (task.words) and her answer; the
//            line Live heard and the line she said (lib/liveLog.js) are matched
//            to them by their text, and give the turn its time
//    brain   card.id (lib/work.js); a prompt's requestId; a job's request_id;
//            Live's Answer card, id live-answer-<requestId>
//  What Live says while a command is with the brain ("On it", her answer said
//  sentence by sentence) belongs to that command's turn, not a turn above it.
//  An earlier visit's answers bring the tool calls the brain saved with them
//  (lib/conversationApi.js `steps` → lib/work.js cardFromSteps).
//  Anything that belongs to no request — a notification, room talk Live ignored,
//  a quick line of hers with no command open — is a turn of its own.
//  A command about the cards on the screen (`you.cards`, or a Live line's
//  `what: 'screen'`; spec L-025) is in the Transcript, and never in the box.
//
//  Plain logic, no browser (tests: turns.test.js). components/Transcript.jsx
//  draws the turns newest first; components/TalkWindow.jsx the recent ones,
//  newest first too (a new command goes on top, the earlier ones move down).
// ═══════════════════════════════════════════════════════════

import { cardFromSteps } from './work.js'

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const norm = (s) => asText(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** One line is part of the other (Live says an answer sentence by sentence; a heard line may be cut). */
const within = (a, b) => {
  const x = norm(a)
  const y = norm(b)
  return !!x && !!y && Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x))
}
/** When a Live command was made: its id is live-<seconds>-<n> (lib/live/tasks.js). 0 when not. */
export function liveTaskTime(id) {
  const hit = /^live-(\d{9,11})-/.exec(asText(id))
  return hit ? Number(hit[1]) * 1000 : 0
}
// Live's lines this long after a command still count as said for it, while it has no answer yet.
const LIVE_LINE_WINDOW_MS = 5 * 60 * 1000
// A Live task still with the brain, or waiting its turn (lib/live/tasks.js).
const LIVE_OPEN = new Set(['waiting', 'running', 'needs_you'])

/** The request id an 'ai' message is about: its placeholder's, or the one in its id. */
export function requestOf(m) {
  if (!m) return ''
  if (m.requestId) return asText(m.requestId)
  const hit = /^(?:live-)?answer-(.+)$/.exec(asText(m.id))
  return hit ? hit[1] : ''
}

function newTurn(id, ts) {
  return {
    id, ts,
    source: '',        // live | voice | chat | scheduled (lib/work.js sourceLabel)
    you: null,         // his line: a 'user' message, or {text, live: true, ts} from Live; `cards`: about the cards
    command: '',       // what Live took from his words and sent to the brain, when it differs from them
    nandi: null,       // her line: an 'ai' message, or {text, live: true, ts} from Live
    lines: [],         // what Live said while the command was with the brain ("On it…"), {text, ts}
    liveAt: 0,         // when Live made the command (its id), ms
    shown: null,       // what the brain wrote to be shown for a Live task (its Answer card)
    card: null,        // the task card (lib/work.js)
    prompts: [],       // the Allow / choice cards asked for it
    jobs: [],          // the device jobs it ran (role 'activity')
    pending: false,    // the brain is on it and no card has come yet
    single: null,      // a message that is a turn of its own (its role as is)
  }
}

/**
 * Everything known → the turns, newest first.
 *   messages   the chat (ChatView), liveLines lib/liveLog.js entries,
 *   cards      lib/work.js cards (any state), liveTasks lib/live.js state.tasks
 */
export function buildTurns({ messages = [], liveLines = [], cards = [], liveTasks = [] }, now = Date.now()) {
  const turns = new Map()                           // in the order first seen
  const singles = []
  const turnFor = (rid, ts = 0) => {
    const key = `req:${rid}`
    let t = turns.get(key)
    if (!t) { t = newTurn(key, ts); turns.set(key, t) }
    else if (ts && (!t.ts || ts < t.ts)) t.ts = ts
    return t
  }
  const single = (m, id, ts) => { singles.push({ ...newTurn(id, ts), single: m }) }

  // 1. The chat: his message and the reply that follows it (cards may sit between).
  const used = new Set()
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (!m || m.role !== 'user') continue
    let j = i + 1
    while (j < messages.length && messages[j] && messages[j].role !== 'ai' && messages[j].role !== 'user') j++
    const next = j < messages.length && messages[j] && messages[j].role === 'ai' ? messages[j] : null
    // A command about the cards may have no reply at all: then the next one is another command's.
    const own = asText(m.requestId)
    const ai = next && (!own || !requestOf(next) || requestOf(next) === own) ? next : null
    const rid = own || (ai ? requestOf(ai) : '')
    const ts = Number(m.ts) || now
    let t
    if (rid) t = turnFor(rid, ts)
    else { t = newTurn(`msg:${asText(m.id) || i}`, ts); turns.set(t.id, t) }
    t.you = m
    t.source = m.voice ? 'voice' : 'chat'
    used.add(i)
    if (ai) {
      used.add(j)
      if (ai.thinking) t.pending = true
      else t.nandi = ai
    }
  }
  // 2. The rest of the chat.
  for (let i = 0; i < messages.length; i++) {
    if (used.has(i)) continue
    const m = messages[i]
    if (!m) continue
    const ts = Number(m.ts) || now
    const id = asText(m.id) || `${m.role}:${i}`
    if (m.role === 'ai') {
      const rid = requestOf(m)
      if (rid && /^live-answer-/.test(asText(m.id))) { turnFor(rid).shown = m; continue }
      if (rid) { const t = turnFor(rid, ts); if (m.thinking) t.pending = true; else t.nandi = m; continue }
      single(m, id, ts); continue
    }
    if (m.role === 'prompt' && m.requestId) { turnFor(asText(m.requestId), ts).prompts.push(m); continue }
    if (m.role === 'activity' && m.request_id) { turnFor(asText(m.request_id), ts).jobs.push(m); continue }
    single(m, id, ts)
  }
  // 3. The brain's task cards.
  for (const c of cards) {
    if (!c || !c.id) continue
    const t = turnFor(c.id)
    t.card = c
    if (!t.source) t.source = c.source || 'chat'
  }
  // 4. Live's tasks: his words and her answer, by the request id.
  for (const task of liveTasks) {
    if (!task || !task.id) continue
    const t = turnFor(task.id)
    const words = asText(task.words).trim() || asText(task.text).trim()
    // His own words, rather than the command the brain kept (an earlier visit's line).
    if (words && (!t.you || t.you.history)) {
      t.you = { role: 'user', text: words, live: true, ts: (t.you && t.you.ts) || 0, ...(task.screen ? { cards: true } : {}) }
    }
    t.liveAt = liveTaskTime(task.id)
    // The command Live pulled out of his words (its judge): shown under them when it says something else.
    const command = asText(task.text).trim()
    if (command && t.you && norm(command) !== norm(t.you.text)) t.command = command
    t.source = 'live'
    const said = asText(task.answer).trim()
    if (!t.nandi && said) t.nandi = { role: 'ai', text: said, live: true, ts: 0 }
    if (!t.card && LIVE_OPEN.has(task.status)) t.pending = true
  }
  // 5. Live's lines, with their times: the line heard that became a task dates the turn; the line
  //    she said that is (part of) a task's answer dates that; a line she said while a command was
  //    with the brain is that command's. The rest stand alone (room talk, quick lines).
  const list = [...turns.values()]
  const live = list.filter(t => t.source === 'live')
  const madeAt = (t) => t.ts || t.liveAt || (t.card && t.card.seenAt) || 0
  // The command a line she said at `ts` belongs to: the newest one made before it, still without its
  // answer then.
  // A command that already existed when the line was said wins; one made up to 2 s later (Live can
  // speak a beat before its task is filed) is only the fallback, so a quick next command never takes
  // the previous one's "On it".
  const ownerAt = (ts) => {
    let best = null
    let late = null
    for (const t of live) {
      const at = madeAt(t)
      if (!at || at > ts + 2000 || ts - at > LIVE_LINE_WINDOW_MS) continue
      if (at > ts) { if (!late || at < madeAt(late)) late = t; continue }
      if (!best || at > madeAt(best)) best = t
    }
    best = best || late
    if (!best) return null
    return !best.nandi || !best.nandi.ts || ts <= best.nandi.ts + 1500 ? best : null
  }
  for (const l of liveLines) {
    if (!l) continue
    if (l.who === 'you' && l.to === 'merged') continue          // its words are in the next line, joined (spec L-015)
    const ts = Number(l.ts) || now
    if (l.what === 'long') { single(l, asText(l.id) || `live:${ts}`, ts); continue }      // a piece of something long (spec L-038)
    const key = norm(l.text)
    let hit = null
    if (l.who === 'you' && l.to === 'nandi') {
      hit = live.find(t => t.you && t.you.live && !t.you.ts && norm(t.you.text) === key)
        || live.find(t => t.you && t.you.live && !t.you.ts && within(t.you.text, l.text))
      if (hit) { hit.you = { ...hit.you, ts }; if (!hit.ts || ts < hit.ts) hit.ts = ts; continue }
    } else if (l.who === 'nandi') {
      hit = live.find(t => t.nandi && t.nandi.live && !t.nandi.ts && norm(t.nandi.text) === key)
        || live.find(t => t.nandi && t.nandi.live && within(t.nandi.text, l.text) && madeAt(t) <= ts + 2000)
      if (hit) { if (!hit.nandi.ts) hit.nandi = { ...hit.nandi, ts }; continue }
      hit = ownerAt(ts)
      if (hit) { hit.lines.push({ text: asText(l.text).trim(), ts }); continue }
    }
    single(l, asText(l.id) || `live:${ts}`, ts)
  }
  // 5b. An earlier visit's answer brings the tool calls the brain saved with it.
  for (const t of list) {
    if (t.card || !t.nandi || !Array.isArray(t.nandi.steps)) continue
    t.card = cardFromSteps(t.id.replace(/^(req|msg):/, ''), t.nandi.steps, Number(t.nandi.ts) || 0,
      t.source === 'live' ? 'live' : 'chat')
  }
  // 6. A turn still without a time (its line is gone, or the card came first) takes what it has.
  for (const t of list) {
    if (!t.ts) t.ts = (t.you && t.you.ts) || t.liveAt || (t.card && t.card.seenAt) || (t.prompts[0] && t.prompts[0].ts) || now
    if (t.card) t.pending = false
  }
  return [...list, ...singles].sort((a, b) => b.ts - a.ts)
}

/**
 * The turns the Nandi box shows, newest first (as buildTurns gives them): those that began, or were
 * answered, since the box came up (`since`), and any still moving. Of the lines that stand alone, only
 * Live's own conversation — what she said, what it heard for her — belongs in the box; notifications
 * and room talk have their own places. Something long (spec L-038) is here as one command, once it is
 * started, not piece by piece. What was about the cards is seen on the stage, not here; a
 * line that may be (`held`) waits until the brain has said so.
 */
export function boxTurns(turns, since) {
  return turns.filter(t => {
    const { single, you, card } = t
    if (single) {
      return t.ts >= since && single.role === 'live' && single.what !== 'screen' && single.what !== 'long'
        && (single.who === 'nandi' || single.to === 'nandi')
    }
    if (you && (you.cards || (you.held && t.pending && !card))) return false
    return t.ts >= since || t.pending || (card && card.state === 'running') || (!!t.nandi && t.nandi.ts >= since)
  })
}
