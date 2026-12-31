// ═══════════════════════════════════════════════════════════
//  messages.js  –  the conversation list and the cards in it
// ═══════════════════════════════════════════════════════════
//
// Pure helpers shared by ChatView (which owns the list), the transcript and
// the stage. Message roles:
//   user      what you sent
//   ai        Nandi's answer, or a `thinking` placeholder waiting for one
//   prompt    a capability needs your answer (approval or small form), or a
//             job's plan waits for approval (a prompt carrying `plan`)
//   activity  a job running somewhere (see ActivityCard.applyActivity)
//   event     something that happened on a device (missed call, …)
//   notification  Nandi telling you something on its own (a reminder, a
//                 scheduled task's result), possibly with files

// Server-supplied fields are coerced to strings before they reach JSX: an
// object there would throw during render and blank the whole screen.
export const asText = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v))

export const toProblem = (e) => (e && typeof e === 'object'
  ? { stage: asText(e.stage), source: asText(e.source), message: asText(e.message), hint: asText(e.hint) }
  : { stage: '', source: '', message: asText(e), hint: '' })

/** Index of the placeholder still waiting on `requestId`, or -1. */
export const findPending = (list, requestId) =>
  list.findIndex(m => m.thinking && m.requestId === requestId)

/**
 * His line turned out to be about the cards on the screen (the answer's `screen`: the brain's client control,
 * spec L-025). It is marked `cards`, so it stays in the transcript and never opens the conversation box. Its
 * placeholder goes, or becomes the one line Nandi had to say about it (`said`: "There is no card 5.").
 */
export function aboutCards(list, requestId, said = '') {
  const at = findPending(list, requestId)
  const out = []
  list.forEach((m, i) => {
    if (m.role === 'user' && m.requestId === requestId) out.push({ ...m, held: false, cards: true })
    else if (i !== at) out.push(m)
    else if (said) {
      out.push({ role: 'ai', id: `answer-${requestId}`, text: said, ts: Date.now(), fromServer: true, errors: [],
        spoken: said, cards: true })
    }
  })
  return out
}

/** A line that was held back (`held`: it may be about the cards) counts as part of the conversation after all. */
export function letGo(list, requestId) {
  const held = m => m.held && m.requestId === requestId
  return list.some(held) ? list.map(m => (held(m) ? { ...m, held: false } : m)) : list
}

/**
 * Adds a card before a pending "Thinking…" placeholder, so the reply still
 * replaces the placeholder and lands under the card.
 */
export function insertCard(list, card) {
  const last = list[list.length - 1]
  return (last && last.role === 'ai' && last.thinking)
    ? [...list.slice(0, -1), card, last]
    : [...list, card]
}

export function promptMessage(f) {
  return {
    role: 'prompt', id: asText(f.id), kind: f.kind === 'form' ? 'form' : 'confirm',
    source: asText(f.source), title: asText(f.title), message: asText(f.message), detail: asText(f.detail),
    device: asText(f.device), fields: Array.isArray(f.fields) ? f.fields : [],
    suggestions: Array.isArray(f.suggestions) ? f.suggestions.map(asText) : [],
    expiresAt: Number(f.expires_at) || Date.now() + 60000, status: 'open', ts: Date.now(),
    // The task it was asked for (a task card says it waits on this card: lib/work.js).
    requestId: asText(f.request_id),
    // A prompt with no expiry of its own gets the 60 s above; a plan card does
    // not count down on a guess (it waits for the brain to close it).
    hasExpiry: Number(f.expires_at) > 0,
    plan: planOf(f.plan),
    // "Remember this?" — the memory planner's plan (brain manager/memory/planner.py). Its own key:
    // `plan` above is a coding job's plan.
    memoryPlan: memoryPlanOf(f.memory_plan),
    // A long job's plan, waiting for his yes (brain claude_engine/longplan.py). Its own key too.
    jobPlan: jobPlanOf(f.job_plan),
    // How the brain's card door takes a spoken or typed answer (brain manager/interaction.py):
    // allow | yesno | pick | steps | text | tap ('' from an older brain); whether his words can change
    // it (a new card then comes); its short name ("M12", "C7").
    answers: ANSWER_KINDS.has(asText(f.answers)) ? asText(f.answers) : '',
    canChange: f.can_change === true,
    ref: asText(f.ref),
    // A key card this brain also opens by voice, when voice ID is sure it is him (Brain: manager/munshi).
    byVoice: f.by_voice === true,
    // It waited 20 seconds on the screen he asked from, so now it waits here too: it opens behind what he
    // has open and moves nothing (Brain: manager/client_control/router.py).
    quiet: f.quiet === true,
  }
}

const ANSWER_KINDS = new Set(['allow', 'yesno', 'pick', 'steps', 'text', 'tap'])

// Where a memory step goes (the brain's planner.STORES). Anything else is shown as "other".
export const MEMORY_STORES = ['lesson', 'habit', 'fact', 'profile', 'name', 'mydata']
const MEMORY_STORE_SET = new Set(MEMORY_STORES)

/**
 * A memory plan from a prompt frame's `memory_plan`, or null:
 *   { ref: 'M12', revision, title, steps: [{n, store, line, replaces}], known: [], cant_do: [] }
 * A step without a line is dropped; numbers are the brain's (the card's answer names them).
 */
export function memoryPlanOf(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const steps = (Array.isArray(p.steps) ? p.steps : [])
    .filter(s => s && typeof s === 'object' && !Array.isArray(s))
    .map((s, i) => {
      const store = asText(s.store).trim().toLowerCase()
      return {
        n: Number.isInteger(Number(s.n)) && Number(s.n) > 0 ? Number(s.n) : i + 1,
        store: MEMORY_STORE_SET.has(store) ? store : 'other',
        line: asText(s.line).trim(),
        replaces: asText(s.replaces).trim(),
      }
    })
    .filter(s => s.line)
  return {
    ref: asText(p.ref).trim() || (Number(p.plan_no) > 0 ? `M${Number(p.plan_no)}` : ''),
    revision: Number.isInteger(Number(p.revision)) && Number(p.revision) > 0 ? Number(p.revision) : 1,
    title: asText(p.title).trim(),
    steps,
    known: textList(p.known),
    cant_do: textList(p.cant_do),
  }
}

/**
 * A long job's plan from a prompt frame's `job_plan`, or null:
 *   { job_id, revision, title, steps: [{n, line, uses, effort}], found: [], assumptions: [],
 *     left_out: [{text, why}], size: 'small'|'big', cost, limit }     (cost, limit: US dollars, 0 = unknown)
 * A step without a line is dropped; numbers are the brain's (the card's answer names them).
 */
export function jobPlanOf(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const things = (v) => (Array.isArray(v) ? v : []).filter(s => s && typeof s === 'object' && !Array.isArray(s))
  const dollars = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)
  return {
    job_id: asText(p.job_id),
    revision: Number.isInteger(Number(p.revision)) && Number(p.revision) > 0 ? Number(p.revision) : 1,
    title: asText(p.title).trim(),
    steps: things(p.steps)
      .map((s, i) => ({
        n: Number.isInteger(Number(s.n)) && Number(s.n) > 0 ? Number(s.n) : i + 1,
        line: asText(s.line).trim(),
        uses: asText(s.uses).trim(),
        effort: s.effort === 'high' ? 'high' : 'medium',
      }))
      .filter(s => s.line),
    found: textList(p.found),
    assumptions: textList(p.assumptions),
    left_out: things(p.left_out).map(l => ({ text: asText(l.text).trim(), why: asText(l.why).trim() })).filter(l => l.text),
    size: p.size === 'big' ? 'big' : 'small',
    cost: dollars(p.cost_usd),
    limit: dollars(p.limit_usd),
  }
}

/** A plan card's answer: the step numbers he unticked, as the brain's "leave out" field reads them. */
export function skipped(steps, kept) {
  return steps.filter(s => !kept.has(s.n)).map(s => s.n).join(',')
}

// Where a plan step runs (contract C4). Anything else is shown as "other".
const PLAN_DEVICES = new Set(['pc', 'phone', 'tablet', 'nandi', 'web', 'home', 'other'])
const PLAN_DEVICE_ALIAS = { tab: 'tablet', android: 'phone', ubuntu: 'pc', ubuntu_control: 'pc', pc2: 'pc' }

const textList = (v) => (Array.isArray(v) ? v.map(asText).map(s => s.trim()).filter(Boolean) : [])

/** A whole number of minutes in 1-120, or null. */
const minutes = (v) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n >= 1 && n <= 120 ? n : null
}

/**
 * The plan a job proposes, from a prompt frame's `plan` (contract C5), with
 * every field checked: a malformed one becomes null (the card then shows as an
 * ordinary prompt), and malformed parts become empty, so nothing the server
 * sends can break the render.
 */
export function planOf(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const steps = (Array.isArray(p.steps) ? p.steps : [])
    .filter(s => s && typeof s === 'object' && !Array.isArray(s))
    .map((s, i) => {
      const raw = asText(s.device).trim().toLowerCase()
      const device = PLAN_DEVICE_ALIAS[raw] || raw
      return {
        n: Number.isInteger(Number(s.n)) && Number(s.n) > 0 ? Number(s.n) : i + 1,
        device: PLAN_DEVICES.has(device) ? device : 'other',
        action: asText(s.action).trim(),
      }
    })
    .filter(s => s.action)
  return {
    job_id: asText(p.job_id),
    revision: Number.isInteger(Number(p.revision)) && Number(p.revision) > 0 ? Number(p.revision) : 1,
    title: asText(p.title).trim(),
    steps,
    cant_do: textList(p.cant_do),
    needs_from_user: textList(p.needs_from_user),
    assumptions: textList(p.assumptions),
    est_minutes: minutes(p.est_minutes),
    time_limit_min: minutes(p.time_limit_min),
  }
}

export function eventMessage(f) {
  const e = (f.event && typeof f.event === 'object') ? f.event : {}
  const title = asText(e.title || e.kind || 'Something happened')
  const text = asText(e.text)
  return { role: 'event', id: `ev-${asText(e.id) || Date.now()}`, source: asText(f.domain),
           device: asText(e.device), title, text: text ? `${title} — ${text}` : title, ts: Date.now() }
}

export function notificationMessage(n) {
  const item = (n && typeof n === 'object') ? n : {}
  const title = asText(item.title || 'Nandi')
  const body = asText(item.body)
  return {
    role: 'notification', id: `nt-${asText(item.id) || Date.now()}`, notificationId: asText(item.id),
    source: asText(item.source), level: asText(item.level) || 'info', title, body,
    text: body ? `${title} — ${body}` : title,
    fileIds: Array.isArray(item.file_ids) ? item.file_ids.map(asText) : [],
    ts: Date.parse(item.created_at) || Date.now(),
    // Talk mode: Nandi says this out loud on one device and waits for "Got it" or a reply.
    talkId: item.talk && typeof item.talk === 'object' ? asText(item.talk.id) : '',
    talkExpect: item.talk && typeof item.talk === 'object' ? asText(item.talk.expect) || 'ack' : '',
  }
}

/** A job's goal without the "On the phone:" prefix the brain adds to its title. */
export function activityTitle(a) {
  return (a.title || 'Job').replace(/^On the (phone|tablet|pc):\s*/i, '')
}

const OUTCOME = { ok: '✓', error: '✗', stopped: 'Stopped' }

/**
 * One short line for a job in the transcript: its goal and how it ended. The
 * brain's summary also carries step counts, cost and the action list
 * ("SUCCESS: … (4 steps, 15s, …) Actions: … Spent …"); those stay in the
 * Activity tab, where the full card is.
 */
export function activityLine(a) {
  const goal = activityTitle(a).replace(/\.$/, '')
  if (a.state !== 'done') return `${goal} · running`
  const result = (a.summary || '')
    .replace(/^(SUCCESS|FAILED|STOPPED|ERROR)\s*:\s*/i, '')
    .split(/\s\(\d+ steps?\b|\sActions:|\sSpent \$/)[0]
    .trim()
  const mark = OUTCOME[a.status] || ''
  if (!result || /^stopped\.?$/i.test(result)) return `${goal} · ${mark || a.status || 'finished'}`
  return `${goal} · ${mark === 'Stopped' ? 'Stopped: ' : mark ? `${mark} ` : ''}${result}`
}

/**
 * How to answer a card with words, said to Nandi or typed in the chat, on any of his devices.
 * `munshi`: the brain's card manager (manager/munshi) understands his own words and asks back when it is
 * not sure, so there is nothing to learn by heart. An older brain wants the fixed ones, and says so.
 * A card that shows a secret is answered by a tap, or (`byVoice`) by a sentence long enough to know his
 * voice. A card his words can change says so (a new card then comes).
 */
export function voiceHint(msg, munshi = false) {
  const how = answerKind(msg)
  if (munshi) {
    if (how === 'tap' && msg.byVoice) return 'Say it in a full sentence, so I know your voice, or tap'
    if (how === 'text') return 'Say or type your answer'
    if (how !== 'tap') return msg.canChange ? 'Answer in your own words, say what to change, or tap' : 'Answer in your own words, or tap'
  }
  const change = msg.canChange ? ' · or say what to change' : ''
  switch (how) {
    case 'tap': return 'Tap to answer: this one is not answered by voice'
    case 'allow': return `Say or type “allow” or “deny”${change}`
    case 'yesno': return `Say or type “yes” or “no”${change}`
    case 'pick': return `Say or type an option, or “the first one”${change}`
    case 'steps': return `Say or type “yes”, “no” or “leave out 2”${change}`
    default: return `Answer in the box, or say it${change}`
  }
}

/** How a card is answered: allow | yesno | pick | steps | text | tap. */
export const answerKind = (msg) => msg.answers || answersOf(msg)

/** The answer kind from the card's shape, for a frame from a brain that does not send `answers`. */
function answersOf(msg) {
  const fields = Array.isArray(msg.fields) ? msg.fields : []
  if (msg.source === 'vault') return 'tap'
  if (msg.memoryPlan || msg.jobPlan) return 'steps'
  if (!fields.length) return 'allow'
  const f = fields.length === 1 && fields[0] ? fields[0] : null
  if (f && f.type === 'boolean') return 'yesno'
  const options = f && ((Array.isArray(f.enum) && f.enum.length)
    || ((f.type || 'string') === 'string' && Array.isArray(msg.suggestions) && msg.suggestions.length))
  return options ? 'pick' : 'text'
}

/** A prompt still waiting for the user (or for the device to take the answer). */
export const isOpenPrompt = (m) => m.role === 'prompt' && ['open', 'sent', 'invalid'].includes(m.status)

const DEVICE_NAME = { tab: 'Tablet', tablet: 'Tablet', pc: 'PC', pc2: 'Lab PC' }
const SOURCE_LABEL = { android: 'Phone', ubuntu_control: 'PC', scheduler: 'Scheduled', system: 'Nandi' }
const capitalise = (s) => s.replace(/^./, c => c.toUpperCase())

/** Who a card is from, for its label: "Phone", "PC", "Tablet", … */
export function cardLabel(m) {
  if (m.device) return DEVICE_NAME[m.device] || capitalise(m.device)
  return SOURCE_LABEL[m.source] || (m.source ? capitalise(m.source) : 'Nandi')
}

/**
 * Whether an answer is too long or too structured for subtitles: it then opens
 * as a panel on the stage, and the subtitles show only its first sentence.
 */
export function needsPanel(text, errors) {
  if (errors?.length) return true
  if (text.length > 260) return true
  return /```|^\s*([-*+]|\d+\.)\s|^\s*\|.*\||^#{1,4}\s/m.test(text)
}

const SPEAK_BLOCK = /<speak>([\s\S]*?)(?:<\/speak>|$)/gi

/**
 * A reply may carry its spoken line as `<speak>…</speak>`. The brain takes it
 * out and sends it as `speech`, but an older or odd reply can still have it in
 * the text: it is never shown, and it is used as the speech when the frame
 * has none. → { display, speech } (speech '' when there was no block).
 */
export function splitSpeak(text) {
  const s = typeof text === 'string' ? text : ''
  if (!/<speak>/i.test(s)) return { display: s, speech: '' }
  const said = []
  const display = s.replace(SPEAK_BLOCK, (_, inner) => { said.push(inner.trim()); return '' })
    .replace(/<\/?speak>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { display, speech: said.filter(Boolean).join(' ') }
}

/** The first sentence of a reply, without markdown symbols, for subtitles. */
export function firstSentence(text, max = 140) {
  const plain = text
    .replace(/^\s*([-*+]|\d+\.)\s+/gm, '')   // list markers
    .replace(/[*_`#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const end = plain.search(/[.!?](\s|$)/)
  const sentence = end > 0 ? plain.slice(0, end + 1) : plain
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence
}
