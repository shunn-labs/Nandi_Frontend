// ═══════════════════════════════════════════════════════════
//  work.js  –  what Nandi's brain is doing, as task cards on this screen
//
//  The brain (manager/work.py) reports every task — a command said to Live,
//  typed in the chat, or a scheduled run — and every tool call in it (a step),
//  as it starts and as it ends, on the display channel (lib/clientControl.js):
//
//    {action: 'work', request_id, seq, state: 'running'|'done',
//     status: ''|'ok'|'partial'|'error'|'cancelled', title,
//     source: 'live'|'voice'|'chat'|'scheduled', device, started_at, ended_at,
//     can_stop, stopping,
//     steps: [{id, label, domain, title, call, result,
//              state: 'running'|'ok'|'failed'|'unknown'|'stopped',
//              started_at, ms, error, can_stop, stopping}]}
//
//  A step's `call` is the tool call as the brain made it, `tool(arguments)`, secrets already
//  masked there (the card shows it: how Nandi thinks); `result` is one line of what came back
//  (the transcript shows it, never the card). Both are at most 160 characters.
//
//  Always the task's whole state, so of two frames for one task the one with
//  the higher seq wins (order on the wire does not matter). ui_snapshot carries
//  `work`: the tasks running and those that ended in the last two minutes.
//  Stop sends {type: 'work_stop', request_id, step_id?}; {action:
//  'work_stop_ack', stopped} says whether anything could be stopped.
//
//  A finished card folds away by itself (FOLD_OK_MS, longer after a failure so
//  the reason can be read) into the console's Activity tab. A brain without
//  task cards never sends `work`: `known` stays false and the old job pill shows.
//
//  Plain logic with no browser in it (tests: work.test.js);
//  components/WorkStack.jsx draws the cards.
// ═══════════════════════════════════════════════════════════

import { roman } from './roman.js'

// How long a finished card stays on the screen (the owner's parameters: about ten seconds, longer
// after a failure so the reason can be read). The Nandi box has its own time (lib/talkBox.js).
export const FOLD_OK_MS = 10000         // a card that went well folds this long after it ended
export const FOLD_FAILED_MS = 15000     // one that failed or was cut short stays longer
export const LEAVE_MS = 450             // its fold animation (WorkStack.css .wcard--leaving)
export const MAX_SHOWN = 3              // full cards at once; older running ones become pills
export const KEEP_DONE = 300            // finished cards kept (the console's Transcript shows their steps)
const QUIET_MAX = 20
const TITLE_MAX = 120
const CALL_MAX = 200                    // a step's call and result lines (the brain clips them at 160)

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null)

const TASK_STATES = new Set(['running', 'done'])
const STEP_STATES = new Set(['running', 'ok', 'failed', 'unknown', 'stopped', 'kept'])
const SOURCES = new Set(['live', 'voice', 'chat', 'scheduled'])

/** Nothing known yet. */
export function initialWork() {
  return {
    known: false,         // this brain sends task cards (a `work` frame, or `work` in ui_snapshot)
    cards: {},            // request_id → card
    quiet: [],            // the commands that did something with the cards on the stage (quieten), the last few
  }
}

function stepOf(s) {
  const state = STEP_STATES.has(s && s.state) ? s.state : 'unknown'
  return {
    id: asText(s && s.id),
    label: asText(s && s.label),
    domain: asText(s && s.domain),
    title: asText(s && s.title).slice(0, TITLE_MAX) || asText(s && s.label),
    call: asText(s && s.call).slice(0, CALL_MAX),
    result: asText(s && s.result).slice(0, CALL_MAX),
    state,
    startedAt: num(s && s.started_at),
    ms: num(s && s.ms),
    error: asText(s && s.error),
    canStop: !!(s && s.can_stop) && state === 'running',
    stopping: !!(s && s.stopping) && state === 'running',
  }
}

function cardOf(f, prev, now, quiet) {
  const state = TASK_STATES.has(f.state) ? f.state : 'running'
  const steps = (Array.isArray(f.steps) ? f.steps : []).map(stepOf).filter(s => s.id)
  const endedAt = num(f.ended_at)
  const card = {
    id: asText(f.request_id),
    seq: num(f.seq) ?? 0,
    state,
    status: state === 'done' ? (asText(f.status) || 'error') : '',
    title: roman(asText(f.title).slice(0, TITLE_MAX)) || 'Working',
    // What he said himself, when the title is Live's English for it.
    words: roman(asText(f.words).slice(0, TITLE_MAX)),
    source: SOURCES.has(f.source) ? f.source : 'chat',
    device: asText(f.device),
    startedAt: num(f.started_at) ?? now,
    endedAt,
    canStop: !!f.can_stop && state === 'running',
    stopping: !!f.stopping && state === 'running',
    steps,
    // When it ended, by this screen's clock: when its fold is counted from. One that ended before
    // this screen heard of it (a snapshot) counts from its own end, so it does not pop up again.
    doneAt: prev && prev.doneAt ? prev.doneAt
      : state !== 'done' ? 0
        : prev ? now
          : Math.min(now, endedAt ?? now),
    // Stop pressed here, not yet confirmed by a frame (cleared by the next frame or a refused ack).
    asked: prev && state === 'running' ? prev.asked : null,
    // The Nandi box showed it finished and took it along when it folded (foldWithBox): it is not
    // shown again on its own, even within its fold time.
    boxed: !!(prev && prev.boxed) && state === 'done',
    // Put out of sight while it ran (tuckAway): no later step brings the card back.
    tucked: !!(prev && prev.tucked),
    // It did something with the cards on the stage (quieten): shown only when it does more than that.
    quiet: !!quiet,
    // By this screen's clock (the brain's started_at is its own clock): when this screen first saw
    // the card, and when it last changed. The Nandi box follows changedAt (lib/talkBox.js).
    seenAt: prev && prev.seenAt ? prev.seenAt : now,
    changedAt: now,
  }
  return card
}

function upsert(state, f, now) {
  const id = asText(f && f.request_id)
  if (!id) return state
  const prev = state.cards[id]
  const seq = num(f.seq) ?? 0
  if (prev && seq < prev.seq) return state                        // an older frame, late
  if (prev && prev.state === 'done' && f.state !== 'done') return state
  const card = cardOf(f, prev, now, state.quiet.includes(id))
  if (prev && prev.asked && (card.stopping || card.steps.some(s => s.stopping) || card.state === 'done')) {
    card.asked = null                                             // the brain took the Stop over
  }
  return prune({ ...state, known: true, cards: { ...state.cards, [id]: card } })
}

/** The finished cards beyond KEEP_DONE (the oldest) go. */
function prune(state) {
  const done = Object.values(state.cards).filter(c => c.state === 'done')
  if (done.length <= KEEP_DONE) return state
  const drop = new Set(done.sort((a, b) => b.doneAt - a.doneAt).slice(KEEP_DONE).map(c => c.id))
  const cards = {}
  for (const [id, c] of Object.entries(state.cards)) if (!drop.has(id)) cards[id] = c
  return { ...state, cards }
}

/**
 * One frame from the display channel → the next state. Frames this file does not know are ignored.
 *   work             a task's whole state
 *   ui_snapshot      `work`: what is running now (and what ended in the last two minutes); a card
 *                    still running here that it does not list ended while this screen was away
 *   work_stop_ack    stopped: false → the Stop pressed here could not stop anything
 */
export function workReduce(state, frame, now = Date.now()) {
  if (!frame || typeof frame !== 'object') return state
  switch (frame.action) {
    case 'work':
      return upsert(state, frame, now)
    case 'ui_snapshot': {
      if (!Array.isArray(frame.work)) return state
      let next = { ...state, known: true }
      const listed = new Set()
      for (const f of frame.work) {
        if (!f || typeof f !== 'object') continue
        listed.add(asText(f.request_id))
        next = upsert(next, f, now)
      }
      const cards = { ...next.cards }
      for (const [id, c] of Object.entries(cards)) {
        if (c.state === 'running' && !listed.has(id)) {
          cards[id] = { ...c, state: 'done', status: c.status || 'unknown', canStop: false, stopping: false,
            asked: null, doneAt: now, changedAt: now, steps: c.steps.map(s => (s.state === 'running' ? { ...s, state: 'unknown', canStop: false } : s)) }
        }
      }
      return prune({ ...next, cards })
    }
    case 'work_stop_ack': {
      if (frame.stopped !== false) return state
      const id = asText(frame.request_id)
      const c = state.cards[id]
      if (!c || !c.asked) return state
      return { ...state, cards: { ...state.cards, [id]: { ...c, asked: null } } }
    }
    default:
      return state
  }
}

/** Stop pressed on this screen (the whole task, or one step): shown at once as "Stopping…". */
export function markAsked(state, requestId, stepId = '') {
  const c = state.cards[asText(requestId)]
  if (!c || c.state !== 'running') return state
  return { ...state, cards: { ...state.cards, [c.id]: { ...c, asked: { step: asText(stepId), at: Date.now() } } } }
}

/** How long a finished card stays up. */
export function foldMs(card) {
  return card.status === 'ok' ? FOLD_OK_MS : FOLD_FAILED_MS
}

/** running | leaving (its fold animation) | gone (in the console only). */
export function cardPhase(card, now) {
  if (card.tucked || (card.quiet && onlyCards(card))) return 'gone'
  if (card.state !== 'done') return 'running'
  if (card.boxed) return 'gone'
  const left = card.doneAt + foldMs(card) - now
  if (left > 0) return 'up'
  return left > -LEAVE_MS ? 'leaving' : 'gone'
}

/**
 * The cards on the screen now: { cards: the newest MAX_SHOWN (newest first), more: the older
 * ones still running or up, as pills }.
 */
export function shownCards(state, now = Date.now()) {
  const up = Object.values(state.cards)
    .filter(c => cardPhase(c, now) !== 'gone')
    .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  return { cards: up.slice(0, MAX_SHOWN), more: up.slice(MAX_SHOWN) }
}

/** When the next card on the screen starts or ends its fold (ms since epoch), or 0: the screen's timer. */
export function nextChangeAt(state, now = Date.now()) {
  let next = 0
  for (const c of Object.values(state.cards)) {
    if (c.state !== 'done' || cardPhase(c, now) === 'gone') continue
    for (const t of [c.doneAt + foldMs(c), c.doneAt + foldMs(c) + LEAVE_MS]) {
      if (t > now && (!next || t < next)) next = t
    }
  }
  return next
}

/**
 * The Nandi box folded at `at` (by itself, or by its ✕). The finished cards it showed leave with it:
 * they do not come back in the middle of the screen for the rest of their own fold time, because the
 * box clears completely. A card still running stays as it is (the box does not fold while one runs,
 * but its ✕ can close it). The console's Activity tab keeps them all.
 */
export function foldWithBox(state, at) {
  let changed = false
  const cards = {}
  for (const [id, c] of Object.entries(state.cards)) {
    const take = c.state === 'done' && !c.boxed && c.doneAt && c.doneAt <= at && cardPhase(c, at) !== 'gone'
    cards[id] = take ? { ...c, boxed: true } : c
    if (take) changed = true
  }
  return changed ? { ...state, cards } : state
}

/**
 * "Clear the screen", or one task card closed (`ids`): out of sight. A finished card leaves as it does with
 * the box; a running one is tucked away: the work goes on, and the core and the Activity tab still say so.
 */
export function tuckAway(state, at, ids = null) {
  let changed = false
  const cards = {}
  for (const [id, c] of Object.entries(state.cards)) {
    const take = (!ids || ids.includes(id)) && cardPhase(c, at) !== 'gone'
    cards[id] = !take ? c : c.state === 'done' ? { ...c, boxed: true } : { ...c, tucked: true }
    if (take) changed = true
  }
  return changed ? { ...state, cards } : state
}

const isCardStep = (s) => s.domain === 'screen' || (s.domain === 'files' && s.call.startsWith('hide'))
/** Every step of it so far was about the cards on the stage: closed one, locked one, made one large. */
export const onlyCards = (card) => (card.steps || []).every(isCardStep)

/**
 * The command `id` did something with the cards on the stage. That is seen there: it gets no task card, unless
 * it does more than that. (The act comes before the task's own frame, so the id is kept.)
 */
export function quieten(state, id) {
  if (!id || state.quiet.includes(id)) return state
  const card = state.cards[id]
  return { ...state, quiet: [...state.quiet, id].slice(-QUIET_MAX), cards: card ? { ...state.cards, [id]: { ...card, quiet: true } } : state.cards }
}

/** The finished cards, newest first: the console's Activity tab. */
export function historyCards(state) {
  return Object.values(state.cards)
    .filter(c => c.state === 'done')
    .sort((a, b) => b.doneAt - a.doneAt || b.startedAt - a.startedAt)
}

/** The cards still running, newest first: the console's Activity tab while it shows what runs now. */
export function runningCards(state) {
  return Object.values(state.cards)
    .filter(c => c.state === 'running')
    .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

/** Any task still running. */
export function anyRunning(state) {
  return Object.values(state.cards).some(c => c.state === 'running')
}

/** The card's look: running | stopping | ok | partial | failed | stopped | unknown. */
export function cardTone(card) {
  if (card.state !== 'done') return card.stopping || card.asked ? 'stopping' : 'running'
  switch (card.status) {
    case 'ok': return card.steps.some(s => s.state === 'failed') ? 'partial' : 'ok'
    case 'partial': return 'partial'
    case 'cancelled': return 'stopped'
    case 'error': return 'failed'
    default: return 'unknown'
  }
}

/** Is this step being stopped (by the brain's word, or a Stop pressed here)? */
export function stepStopping(card, step) {
  return step.state === 'running' && (step.stopping || card.stopping
    || !!(card.asked && (!card.asked.step || card.asked.step === step.id)))
}

/** 0.8 s · 12 s · 1 min 5 s */
export function duration(ms) {
  const n = num(ms)
  if (n == null || n < 0) return ''
  if (n < 1000) return `${(n / 1000).toFixed(1)} s`
  const s = Math.round(n / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`
}

const SOURCE_LABEL = { live: 'Said to Live', voice: 'Spoken', chat: 'Typed', scheduled: 'Scheduled' }
export const sourceLabel = (source) => SOURCE_LABEL[source] || 'Typed'

/**
 * A finished card rebuilt from the steps the brain saved with an answer (GET /api/conversation/recent:
 * [{label, call, ok: true | false | null, result, ms?}]), so the Transcript shows what Nandi did after
 * a reload too. A step saved before ✓ / ✗ were kept is 'kept' (shown without a mark). null when none.
 */
export function cardFromSteps(id, steps, ts = 0, source = 'chat') {
  const list = Array.isArray(steps) ? steps.filter(x => x && (x.call || x.label)) : []
  if (!id || !list.length) return null
  const out = list.map((x, i) => {
    const state = x.ok === true ? 'ok' : x.ok === false ? 'failed' : 'kept'
    const result = asText(x.result).slice(0, CALL_MAX)
    return {
      id: `${id}-s${i}`, label: asText(x.label), domain: '', title: asText(x.label) || asText(x.call),
      call: asText(x.call || x.label).slice(0, CALL_MAX), result, state,
      startedAt: null, ms: num(x.ms), error: state === 'failed' ? result : '', canStop: false, stopping: false,
    }
  })
  const at = num(ts) ?? 0
  return {
    id: asText(id), seq: 0, state: 'done',
    status: out.some(x => x.state === 'failed') ? (out.every(x => x.state === 'failed') ? 'error' : 'partial') : 'ok',
    title: 'Earlier', source: SOURCES.has(source) ? source : 'chat', device: '',
    startedAt: at, endedAt: null, canStop: false, stopping: false, steps: out,
    doneAt: at, asked: null, boxed: true, seenAt: at, changedAt: at, saved: true,
  }
}

/** The line under a finished card. */
export function cardEnd(card) {
  const steps = card.steps.length
  const took = card.endedAt && card.startedAt ? duration(card.endedAt - card.startedAt) : ''
  const failed = card.steps.filter(s => s.state === 'failed')
  const what = steps === 0 ? '' : steps === 1 ? '1 step' : `${steps} steps`
  const tail = [what, took].filter(Boolean).join(' · ')
  switch (cardTone(card)) {
    case 'ok': return tail ? `Done · ${tail}` : 'Done'
    case 'partial': return `Partly done · ${failed.length} of ${steps} failed${took ? ` · ${took}` : ''}`
    case 'stopped': return 'Stopped by you'
    case 'failed': return failed.length && failed[failed.length - 1].error
      ? `Failed · ${failed[failed.length - 1].error}` : 'Failed'
    default: return 'Ended · the result is not known'
  }
}

/**
 * The desktop Live card's one line about the work (lib/livePopup.js shows it): the newest running
 * task and its step running now, or '' when nothing runs.
 */
export function workLine(state) {
  const running = Object.values(state.cards).filter(c => c.state === 'running')
    .sort((a, b) => b.startedAt - a.startedAt)
  const c = running[0]
  if (!c) return ''
  const step = [...c.steps].reverse().find(s => s.state === 'running')
  const done = c.steps.filter(s => s.state === 'ok').length
  const tail = step ? step.title : done ? `${done} done` : ''
  return tail ? `${c.title} · ${tail}` : c.title
}

/** An open card (Allow, a question) that this task waits for, from the screen's prompt messages. */
export function waitingPrompt(card, prompts) {
  if (!card || card.state !== 'running') return null
  return (prompts || []).find(p => p && p.requestId === card.id
    && (p.status === 'open' || p.status === 'invalid')) || null
}

/** The latest progress line of a job card (an MCP activity) of this task, for its running step. */
export function progressLine(card, activities) {
  if (!card || card.state !== 'running') return ''
  const job = [...(activities || [])].reverse()
    .find(a => a && a.request_id === card.id && a.state !== 'done')
  const lines = job && Array.isArray(job.lines) ? job.lines : []
  const last = [...lines].reverse().find(l => l && l.text && !/^(New plan|Plan):/.test(l.text))
  return last ? asText(last.text).slice(0, 160) : ''
}
