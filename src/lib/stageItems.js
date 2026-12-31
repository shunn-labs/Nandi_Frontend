// ═══════════════════════════════════════════════════════════
//  stageItems.js  –  everything this page shows as a card, in one list
//
//  A box (useVisionBoxes), a message (ChatView), Dak and a key each become one
//  item. It says two things:
//
//    what the stage draws      id, at (when it appeared, ms), title, source, alert, aspect, data and
//                              type  vision | prompt | plan | jobPlan | memoryPlan | job |
//                                    notification | answer | dak | key
//                              kind  media | doc | panel | compact   (what it is for the layout: lib/stage/looks.ts)
//    what the desk decides by  rule    its row in the rule book (lib/stage/rules.ts)
//                              name    what Nandi and its chip call it (default: the title)
//                              media, file, own, words   what "the last picture" or "the camera" may
//                                      mean, and how long it takes to read
//                              waiting, doneAt, hold, life   its clock
//                              quiet   it opens behind the others (a question that waits on his other
//                                      screens too); breaks: it opens even over a full-screen card
//
//  How long a card stays, what a lock is and what "clear the screen" does is not said here: that is the
//  rule book, and the desk (lib/stage/desk.ts) that keeps to it.
//
//  Plain functions, no browser (tests: stageItems.test.js). hooks/useStageItems.js keeps an unchanged
//  item the same object.
// ═══════════════════════════════════════════════════════════

import { boxSource } from './dak.js'
import { viewerFor } from './fileKinds.js'
import { activityTitle, cardLabel, isOpenPrompt, needsPanel } from './messages.js'
import { shownCards } from './work.js'

// Shape of a picture's window until the picture has loaded.
const DEFAULT_ASPECT = 16 / 9
const PHOTO_ASPECT = 4 / 3

// Talk mode: a card Nandi is saying out loud somewhere keeps its window, with "Got it", until the talk is
// over (10 minutes at most, the brain's own limit, so an old one from the backlog never stays pinned);
// one that is only there for the talk then shows how it ended ("Answered on Phone") this long.
const TALK_MAX_MS = 10 * 60 * 1000
const TALK_DONE_S = 8

const NAME_MAX = 48

const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const wordsIn = (text) => String(text || '').trim().split(/\s+/).filter(Boolean).length

/** One short line: cut at a word, without markdown signs. */
function short(text, max = NAME_MAX) {
  const line = String(text || '').replace(/[*_`#>|]/g, ' ').replace(/\s+/g, ' ').trim()
  if (line.length <= max) return line
  const cut = line.slice(0, max)
  const end = cut.lastIndexOf(' ')
  return `${(end > max / 2 ? cut.slice(0, end) : cut).replace(/[\s,;:.–-]+$/, '')}…`
}

/** What an answer is called: its first heading, else its first words. */
export function answerTitle(text) {
  const lines = String(text || '').replace(/```[\s\S]*?(```|$)/g, '\n').split('\n').map(l => l.trim()).filter(Boolean)
  const line = lines.find(l => /^#{1,6}\s+\S/.test(l)) || lines.find(l => !/^[|>]|^[-=*_\s]+$/.test(l)) || ''
  return short(line.replace(/^([-*+]|\d{1,3}[.)])\s+/, '')) || 'Answer'
}

/** A live view: a camera, a stream, a live mic. */
export const isLiveBox = (b) => b.type === 'stream' || b.type === 'camera' || b.type === 'audio_stream'

// What a vision card shows under its title: what it is and where it comes from (the stream id, or the
// camera a snapshot was taken from).
function boxSourceLine(b) {
  if (b.type === 'frame') return b.camera ? `snapshot · ${b.camera}` : 'snapshot'
  if (b.type === 'file') return `file · ${viewerFor(b.file || {}).label}`
  if (b.type === 'audio') return 'audio clip'
  if (b.type === 'audio_stream') return `live audio · ${b.streamId}`
  return `${b.type === 'camera' ? 'this device' : 'live'} · ${b.streamId}`
}

function boxItem(b, aspects) {
  const viewer = b.type === 'file' ? viewerFor(b.file || {}).viewer : ''
  const live = isLiveBox(b)
  const image = b.type === 'frame' || viewer === 'image'
  const video = b.type === 'stream' || b.type === 'camera' || viewer === 'video'
  const kind = image || video ? 'media'
    : live || b.type === 'audio' || viewer === 'audio' || viewer === 'none' ? 'compact' : 'doc'
  return {
    id: b.id, at: b.at, type: 'vision', kind, title: b.label, source: boxSourceLine(b), alert: false, data: b,
    aspect: kind === 'media' ? (aspects[b.id] || (viewer === 'image' ? PHOTO_ASPECT : DEFAULT_ASPECT)) : undefined,
    rule: live ? 'live' : 'file', media: image ? 'image' : video ? 'video' : undefined,
    file: b.fileId || b.file?.file_id || undefined, own: b.type === 'camera',
  }
}

function promptItem(m, promptDone, now) {
  const open = isOpenPrompt(m)
  if (!open && !promptDone.has(m.id)) promptDone.set(m.id, now)
  return {
    id: m.id, at: m.ts, type: m.plan ? 'plan' : m.jobPlan ? 'jobPlan' : m.memoryPlan ? 'memoryPlan' : 'prompt', kind: 'panel',
    title: m.plan || m.jobPlan ? 'Plan' : m.memoryPlan ? (m.title || 'Remember this?') : cardLabel(m),
    source: open ? 'needs your answer' : 'done', alert: open, data: m,
    rule: 'ask', name: short(m.title || m.message) || cardLabel(m), waiting: open,
    doneAt: open ? undefined : promptDone.get(m.id), quiet: m.quiet === true, breaks: open && !m.quiet,
  }
}

// A job's live card. Other activities stay in the console's Activity tab and the pill by the core.
function jobItem(m) {
  const running = m.state !== 'done'
  return {
    id: m.id, at: m.ts, type: 'job', kind: 'panel', title: 'Job', alert: false, data: m,
    source: !running ? 'finished' : m.total > 0 ? `working · ${m.progress || 0} of ${m.total}` : 'working',
    rule: 'job', name: short(activityTitle(m)), doneAt: running ? undefined : (m.doneAt || undefined),
  }
}

/** A notification whose talk is still going on (talk mode): no answer, no fallback yet. */
const talking = (m, now) => !!m.talkId && !m.talkOutcome && now - m.ts < TALK_MAX_MS

function noteItem(m, now) {
  // A short one only toasts; opened again from the transcript, it gets its card too.
  const long = m.fileIds.length > 0 || needsPanel(m.body, []) || !!m.reopenedAt
  const open = talking(m, now)
  if (!long && !open && !(m.talkId && m.talkOutcome)) return null
  return {
    id: m.id, at: m.reopenedAt || m.ts, type: 'notification', kind: 'panel', title: m.title, alert: m.level === 'error', data: m,
    source: `${cardLabel(m).toLowerCase()} · ${clock(m.ts)}`,
    rule: 'note', words: wordsIn(`${m.title} ${m.body}`), hold: open, life: long ? undefined : TALK_DONE_S,
    breaks: m.level === 'error',
  }
}

const answerItem = (m) => ({
  id: m.id, at: m.reopenedAt || m.ts, type: 'answer', kind: 'doc', title: answerTitle(m.text), alert: false, data: m,
  source: `${m.history ? 'earlier answer' : 'answer'} · ${clock(m.ts)}`, rule: 'answer', words: wordsIn(m.text),
})

/** His Dak, opened at `at`. */
export const dakCard = (dak, at) => ({
  id: 'dak', at, type: 'dak', kind: 'doc', title: 'Dak', source: boxSource(dak), alert: false, data: dak, rule: 'dak',
})

/** A key (lib/secretItem.js). The value is in `data`, for its card's Copy; the desk never gets it. */
export const keyCard = (s) => ({
  id: s.id, at: s.at, type: 'key', kind: 'compact', title: s.name, source: s.where ? `from ${s.where}` : 'key', alert: false, data: s,
  rule: 'key', life: s.life, breaks: true,
})

/**
 * Everything on the stage, in the order it appeared.
 *   boxes       useVisionBoxes; aspects: box id → its picture's shape, once loaded
 *   messages    the chat's messages; hidden: the ids of the cards that were closed
 *   extra       cards made elsewhere, as items already (Dak, a key)
 *   promptDone  id → when this screen first saw that question answered (kept between calls: its seconds
 *               count from then, not from the last message that happened to arrive)
 */
export function stageItems({ boxes = [], aspects = {}, messages = [], hidden = new Set(), extra = [], promptDone = new Map(), now = Date.now() }) {
  const list = boxes.map(b => boxItem(b, aspects))
  for (const m of messages) {
    if (hidden.has(m.id)) continue
    if (m.role === 'prompt') list.push(promptItem(m, promptDone, now))
    else if (m.role === 'activity' && m.source === 'job') list.push(jobItem(m))
    else if (m.role === 'notification') { const it = noteItem(m, now); if (it) list.push(it) }
    else if (m.role === 'ai' && !m.thinking && (m.panel || m.reopenedAt)) list.push(answerItem(m))
  }
  return [...list, ...extra].sort((a, b) => a.at - b.at)
}

// ── for the desk ─────────────────────────────────────────────────────────────

/** What the desk knows about an item (lib/stage/desk.ts Fact; its times are in seconds). */
export const factOf = (i) => ({
  id: i.id, kind: i.rule, title: i.name || i.title, at: i.at / 1000, media: i.media, file: i.file, own: i.own, words: i.words,
  waiting: i.waiting, doneAt: i.doneAt ? i.doneAt / 1000 : undefined, hold: i.hold, life: i.life, quiet: i.quiet, breaks: i.breaks,
  // What "bring it back" needs. A message is still in the conversation: its id is enough.
  item: i.type === 'vision' ? i.data : undefined,
})

/** The conversation box: it has a clock of its own (lib/talkBox.js). */
export const talkFact = (at) => ({ id: 'talk', kind: 'talk', title: 'Conversation', at: at / 1000, hold: true })

/** The task cards beside the core, which have a clock of their own too (lib/work.js). */
export function taskFacts(work, now = Date.now()) {
  const { cards, more } = shownCards(work, now)
  return [...cards, ...more].map(c => ({ id: `task:${c.id}`, kind: 'task', title: short(c.title), at: c.seenAt / 1000, hold: true }))
}
export const taskOf = (id) => (id.startsWith('task:') ? id.slice(5) : '')
