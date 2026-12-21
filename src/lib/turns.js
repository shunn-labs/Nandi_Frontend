// ═══════════════════════════════════════════════════════════
//  turns.js  –  the conversation as turns, for the console's Transcript and the Nandi box
//
//  A turn is one exchange: what he said, what Nandi did for it (the task card
//  from lib/work.js, with each tool call, ✓ / ✗ and one line of what came back)
//  and what she said back. The pieces arrive separately and are joined by the
//  brain's request id, which all of them carry:
//    chat    the 'user' message and the 'ai' reply after it ({requestId} while it
//            thinks, then id answer-<requestId>; cards may sit between the two)
//    Live    task.id (lib/live.js): his words (task.words) and her answer; the
//            line Live heard and the line she said (lib/liveLog.js) are matched
//            to them by their text, and give the turn its time
//    brain   card.id (lib/work.js); a prompt's requestId; a job's request_id;
//            Live's Answer card, id live-answer-<requestId>
//  Anything that belongs to no request — a notification, room talk Live ignored,
//  a quick line of hers, an earlier visit's lines — is a turn of its own.
//
//  Plain logic, no browser (tests: turns.test.js). components/Transcript.jsx
//  draws the turns newest first; components/TalkWindow.jsx the recent ones,
//  newest first too (a new command goes on top, the earlier ones move down).
// ═══════════════════════════════════════════════════════════

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const norm = (s) => asText(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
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
    you: null,         // his line: a 'user' message, or {text, live: true, ts} from Live
    command: '',       // what Live took from his words and sent to the brain, when it differs from them
    nandi: null,       // her line: an 'ai' message, or {text, live: true, ts} from Live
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
    const ai = j < messages.length && messages[j] && messages[j].role === 'ai' ? messages[j] : null
    const rid = ai ? requestOf(ai) : ''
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
    if (!t.you && words) t.you = { role: 'user', text: words, live: true, ts: 0 }
    // The command Live pulled out of his words (its judge): shown under them when it says something else.
    const command = asText(task.text).trim()
    if (command && t.you && norm(command) !== norm(t.you.text)) t.command = command
    t.source = 'live'
    const said = asText(task.answer).trim()
    if (!t.nandi && said) t.nandi = { role: 'ai', text: said, live: true, ts: 0 }
    if (!t.card && LIVE_OPEN.has(task.status)) t.pending = true
  }
  // 5. Live's lines, with their times: the line heard that became a task dates the turn; the line
  //    she said that is a task's answer dates that. The rest stand alone (room talk, quick lines).
  const list = [...turns.values()]
  for (const l of liveLines) {
    if (!l) continue
    if (l.who === 'you' && l.to === 'merged') continue          // its words are in the next line, joined (spec L-015)
    const ts = Number(l.ts) || now
    const key = norm(l.text)
    let hit = null
    if (l.who === 'you' && l.to === 'nandi') {
      hit = list.find(t => t.you && t.you.live && !t.you.ts && norm(t.you.text) === key)
      if (hit) { hit.you = { ...hit.you, ts }; if (!hit.ts || ts < hit.ts) hit.ts = ts; continue }
    } else if (l.who === 'nandi') {
      hit = list.find(t => t.nandi && t.nandi.live && !t.nandi.ts && norm(t.nandi.text) === key)
      if (hit) { hit.nandi = { ...hit.nandi, ts }; continue }
    }
    single(l, asText(l.id) || `live:${ts}`, ts)
  }
  // 6. A turn still without a time (its line is gone, or the card came first) takes what it has.
  for (const t of list) {
    if (!t.ts) t.ts = (t.you && t.you.ts) || (t.card && t.card.seenAt) || (t.prompts[0] && t.prompts[0].ts) || now
    if (t.card) t.pending = false
  }
  return [...list, ...singles].sort((a, b) => b.ts - a.ts)
}

/**
 * The turns the Nandi box shows, newest first (as buildTurns gives them): those since the box came
 * up (`since`), and any still moving. Of the lines that stand alone, only Live's own conversation —
 * what she said, what it heard for her — belongs in the box; notifications and room talk have
 * their own places.
 */
export function boxTurns(turns, since) {
  return turns.filter(t => {
    if (t.single) return t.ts >= since && t.single.role === 'live' && (t.single.who === 'nandi' || t.single.to === 'nandi')
    return t.ts >= since || t.pending || (t.card && t.card.state === 'running')
  })
}
