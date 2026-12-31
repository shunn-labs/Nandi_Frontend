// ═══════════════════════════════════════════════════════════
//  types.js  –  the shapes Live passes around (Kotlin LiveTypes.kt)
//
//    HeardLine     one committed sentence from the transcriber
//    Verdict       the judge's answer for one line (who for, what kind, reply)
//    JudgeContext  what the judge is told about one line; render() must give
//                  the Python text exactly (rule-cases.json "context")
//
//  Plus the lenient JSON readers the Kotlin core uses (str, num, bool, arr …),
//  liveData() (an event body: null values left out, like the agent's dicts),
//  and the judge's requests built from the pack, so a browser adapter only has
//  to make the HTTP call (see README.md).
// ═══════════════════════════════════════════════════════════

import { cpTake, fmt0, pyStrip } from './pyfmt.js'

// ── lenient JSON helpers (Kotlin proto/Json.kt) ─────────────────────────

/** The JSON object in `text`, or null (not JSON, or not an object). */
export function jsonObj(text) {
  try {
    const v = JSON.parse(text)
    return v != null && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

/** Kotlin's asText: strings as they are, null → "", others as JSON text. */
export function asText(v) {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** o[key] as text; `def` when it is missing or null. */
export function str(o, key, def = '') {
  if (o == null) return def
  const v = o[key]
  return v == null ? def : asText(v)
}

/** o[key] as a number (numbers or numeric text); `def` otherwise. */
export function num(o, key, def = 0) {
  if (o == null) return def
  const v = o[key]
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    if (!Number.isNaN(n)) return n
  }
  return def
}

/** o[key] as a flag (true, or the text "true" in any case). */
export function bool(o, key, def = false) {
  if (o == null) return def
  const v = o[key]
  if (typeof v === 'boolean') return v
  if (v == null || typeof v === 'object') return def
  return String(v).toLowerCase() === 'true'
}

/** o[key] when it is a list, else []. */
export function arr(o, key) {
  const v = o == null ? undefined : o[key]
  return Array.isArray(v) ? v : []
}

/** A value made JSON-safe (Kotlin toElement): maps without null values, lists kept whole. */
export function toJson(v) {
  if (v === undefined || v === null) return null
  if (typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return v
  if (typeof v === 'bigint') return Number(v)
  if (Array.isArray(v)) return v.map(toJson)
  if (v instanceof Set) return [...v].map(toJson)
  if (v instanceof Map) {
    const o = {}
    for (const [k, x] of v) if (x != null) o[String(k)] = toJson(x)
    return o
  }
  if (typeof v === 'object') {
    const o = {}
    for (const [k, x] of Object.entries(v)) if (x != null) o[k] = toJson(x)
    return o
  }
  return String(v)
}

/** An event body from an object: null/undefined values left out, a fresh copy (the agent's dicts). */
export function liveData(fields = {}) {
  return toJson(fields)
}

// ── the shapes ──────────────────────────────────────────────────────────

/**
 * One committed sentence from the transcriber. Times are the Live clock's seconds. audio: the
 * stretch's 16 kHz PCM (Int16Array) when the ears keep it for voice ID (spec L-011), else null.
 */
export class HeardLine {
  constructor(text, lang, started, ended, sttMs, audio = null) {
    this.text = text
    this.lang = lang
    this.started = started
    this.ended = ended
    this.sttMs = sttMs
    this.audio = audio
    // how it was heard (spec L-028); null = not measured (no levelling, no word times, an older pack)
    /** The same sound as the device sent it, before the automatic volume (kept only where recordings are kept). */
    this.raw = null
    /** Loudness of the loud part as the mic gave it (dBFS), and what the automatic volume added (dB). */
    this.db = null
    this.gainDb = null
    /** How sure the transcriber was: the mean over the words of ln(probability); 0 = certain. And its doubtful words. */
    this.sure = null
    this.unclear = null
    /** How many cut pieces it was put together from (joiner.js). */
    this.pieces = 1
  }
}

/** The judge's answer for one line: who it was for, what kind, the reply. */
export class Verdict {
  constructor(to, kind, confidence, say, command, lang, ms = 0, tokens = {}, thenSleep = false, risk = '', action = null, effort = '', covers = '',
    harmless = false, more = []) {
    this.to = to
    this.kind = kind
    this.confidence = confidence
    this.say = say
    this.command = command
    this.lang = lang
    this.ms = ms
    this.tokens = tokens
    /**
     * v25 (spec L-029): what the same line asks for besides, in his order: further commands { do: 'command', after,
     * ask, command, risk, harmless, action, effort, covers } (each its own task; `after`: only once the one before it
     * is done; `ask`: he wants to hear the answer), then Nandi's own states { do: 'sleep' | 'pc_on' | 'pc_off' }
     * unless the line's kind says that already. `thenSleep` is how an older pack, and the test build's, says "… and
     * then sleep".
     */
    this.more = (more.length || !thenSleep ? more : [{ do: 'sleep' }]).filter(x => x.do !== kind)
    /** v4, brain mode: "low" (lights, a question) goes at once; "high" or missing is held. */
    this.risk = risk
    /**
     * v17, brain mode (spec L-020): the one listed quick action that does the whole command, { tool, device, args }
     * (tool as listed, "domain.tool"; args an object name → text value), or null. Only a low-risk quick_command carries
     * it on to the brain (Conductor.addTask), which checks it again before running it by rule.
     */
    this.action = action
    /**
     * v18, brain mode (spec L-021): how hard the brain should work on this command, from his words: "quick" (jaldi,
     * quickly), "deep" (think deeply, achhe se socho, a big job) or "auto"; '' = not said (an older pack) = auto. It rides
     * in the query frame as `effort` (the brain's roads: quick = low effort and few steps, deep = the long road).
     */
    this.effort = effort
    /**
     * v19, brain mode (spec L-022): the judge's second look at its own `action`, written after it: "all" (this one action
     * does everything the line says, nothing guessed), "part" or "none"; '' = not said (an older pack). A pick rides to
     * the brain only on "all" or ''.
     */
    this.covers = covers
    /**
     * v24, brain mode (spec L-028): the whole command is harmless (lights, volume and play / pause, Nandi's own screen, a
     * camera's view), so it is done even when it is not sure that this is his voice. Missing (an older pack) = false.
     */
    this.harmless = harmless
    /**
     * spec L-025: the brain, which runs the judge for us, says that his words are about the cards on his screen and that
     * it knows what to do with them. Not from the judge's JSON: web/judge.js sets it from the answer around it.
     */
    this.screen = false
  }

  /** The judge's JSON (agent: judge.py), or null when it isn't a JSON object. */
  static parse(text, ms = 0, tokens = {}) {
    const d = jsonObj(text)
    if (!d) return null
    const s = (k, def) => (d[k] == null ? def : asText(d[k]))
    const c = d.confidence
    const primitive = c !== undefined && (c === null || typeof c !== 'object')
    return new Verdict(s('to', 'unclear'), s('kind', 'none'), primitive ? num(d, 'confidence') : 0,
      s('say', ''), s('command', ''), s('lang', 'en'), ms, tokens, flag(d.then_sleep), s('risk', ''), action(d.action), effort(d.effort), covers(d.covers),
      flag(d.harmless), more(d.more, d.then))
  }

  /** Does the line also ask for this state of Nandi's own: 'sleep', 'pc_on' or 'pc_off'? */
  wants(state) {
    return this.more.some(x => x.do === state)
  }

  /** The further commands of the line (without its first one). */
  get commands() {
    return this.more.filter(x => x.do === 'command')
  }

  /**
   * spec L-042: a command that waits ("When the copy is finished, mute the PC") never goes the quick road, which acts at
   * once. And what follows it in the line ("Lock the PC") belongs to it: as a task of its own it would be done at once
   * too. So it is joined to it, and the brain, which gets his exact words as well, does the whole. waits(command): does it
   * begin with what it waits for, or with a time (LiveRules.waits)?
   */
  joinWaiting(waits) {
    const all = [this, ...this.commands]
    const first = all.findIndex(p => waits(p.command))
    if (first < 0) return this
    const p = all[first]
    const rest = all.slice(first + 1)
    Object.assign(p, { action: null, covers: 'none' })
    if (!rest.length) return this
    p.command = [p.command, ...rest.map(r => `${r.after ? 'then' : 'and'} ${r.command.charAt(0).toLowerCase()}${r.command.slice(1)}`)]
      .map(x => x.replace(/[\s.]+$/u, '')).join(', ')
    if (rest.some(r => r.risk !== 'low')) p.risk = 'high'
    p.harmless = false
    this.more = this.more.filter(x => !rest.includes(x))
    return this
  }
}

/** Further commands one line may hold (spec L-029); more than that is one big task for the brain. */
export const MORE_MAX = 3
const STATES = new Set(['sleep', 'pc_on', 'pc_off'])

/**
 * The judge's `more` (at most MORE_MAX further commands, in his order; a "question" is one whose answer he wants to hear)
 * and its `then` (Nandi's own states, each once). What is not one of these is left out.
 */
function more(list, then) {
  const out = []
  for (const m of Array.isArray(list) ? list : []) {
    if (m == null || typeof m !== 'object' || Array.isArray(m) || out.length >= MORE_MAX) continue
    const command = pyStrip(asText(m.command))
    if (command === '' || !['command', 'question'].includes(m.do)) continue
    out.push({ do: 'command', after: flag(m.after), ask: m.do === 'question', command, risk: asText(m.risk), harmless: flag(m.harmless),
      action: action(m.action), effort: effort(m.effort), covers: covers(m.covers) })
  }
  for (const x of new Set(Array.isArray(then) ? then : [])) if (STATES.has(x)) out.push({ do: x })
  return out
}

/** The pack's effort levels (spec L-021); anything else, or nothing, is '' (auto). */
export const EFFORTS = new Set(['quick', 'auto', 'deep'])

/** The judge's `effort`, lower-cased: one of EFFORTS, else '' (a missing field in an older pack, or an invented word). */
function effort(v) {
  const e = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return EFFORTS.has(e) ? e : ''
}

/** The judge's `covers` (spec L-022): 'all', 'none', '' when the pack is older; any other word counts as 'part' (no pick). */
function covers(v) {
  if (v == null) return ''
  const c = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return c === 'all' || c === 'none' ? c : 'part'
}

/**
 * The judge's `action` (spec L-020) as the core carries it: { tool, device, args } with args an object name → text, or
 * null when there is none, it is not an object, or it names no tool. The pack's schema sends args as [{ name, value }]
 * pairs (structured outputs allow no free-form object); an object is taken too, its plain values as text.
 */
function action(a) {
  if (a == null || typeof a !== 'object' || Array.isArray(a) || typeof a.tool !== 'string' || !a.tool) return null
  const args = {}
  if (Array.isArray(a.args)) {
    for (const p of a.args) {
      if (p != null && typeof p === 'object' && !Array.isArray(p) && typeof p.name === 'string' && p.name) args[p.name] = asText(p.value ?? '')
    }
  } else if (a.args != null && typeof a.args === 'object') {
    for (const [k, v] of Object.entries(a.args)) if (v != null && typeof v !== 'object') args[k] = asText(v)
  }
  return { tool: a.tool, device: asText(a.device ?? ''), args }
}

/** Kotlin `(d["then_sleep"] as? JsonPrimitive)?.booleanOrNull ?: false`: true, or the text "true" in any case. */
function flag(v) {
  if (typeof v === 'boolean') return v
  return typeof v === 'string' && v.toLowerCase() === 'true'
}

/** What the judge is told about one line (agent: judge.Context). render() must match the Python text exactly. */
export class JudgeContext {
  constructor({ mode, sinceNandiSpoke = null, nandiLastSaid = '', commandRunning = false, recent = [], line, tasks = null, canSleep = false,
    ownerName = '', earlier = [], quickActions = '', read = '' }) {
    this.mode = mode
    /** Seconds since Nandi last spoke; null = not recently. */
    this.sinceNandiSpoke = sinceNandiSpoke
    this.nandiLastSaid = nandiLastSaid
    this.commandRunning = commandRunning
    /** Already formatted lines, oldest first. */
    this.recent = recent
    this.line = line
    /** Brain mode: the task list in a few words (TaskList.summary); null = the test build. */
    this.tasks = tasks
    /** A device that can sleep: the judge gets the sleep instructions (not part of render()). */
    this.canSleep = canSleep
    /** v5: what Nandi calls the owner ('' = not set), and the chat with the brain before this conversation. */
    this.ownerName = ownerName
    this.earlier = earlier
    /**
     * v17 (spec L-020): the brain's QUICK ACTIONS list as it renders it for the prompt ('' = none known: no brain, signed
     * out, or a brain without a quick road). In the user context, not the cached system text: the list changes.
     */
    this.quickActions = String(quickActions ?? '')
    /** spec L-031: the line as the judge reads it, its known mishearings put right (WordsFeed.correct); '' = as it was heard. */
    this.read = String(read ?? '')
  }

  /** Nandi's brain is connected: the judge gets the brain-mode instructions and may answer "status". */
  get brain() {
    return this.tasks != null
  }

  render() {
    const spoke = this.sinceNandiSpoke == null ? 'never'
      : `${fmt0(this.sinceNandiSpoke)}s ago ("${cpTake(this.nandiLastSaid, 120)}")`
    const recentText = this.recent.slice(-12).join('\n') || '(nothing)'
    const brainText = this.tasks != null ? `brain: connected\ntasks: ${this.tasks}\n` : ''
    const name = String(this.ownerName || '').trim()
    const nameText = name ? `his_name: ${cpTake(name, 40)}\n` : ''
    const earlierText = this.earlier && this.earlier.length
      ? `earlier_in_chat (before this conversation, oldest first):\n${this.earlier.map(x => cpTake(x, 200)).join('\n')}\n` : ''
    const quickText = this.quickActions.trim() ? `quick_actions:\n${cpTake(this.quickActions, 6000)}\n` : ''
    return `mode: ${this.mode}\nnandi_last_spoke: ${spoke}\ncommand_running: ${this.commandRunning ? 'yes' : 'no'}\n` +
      `${nameText}${brainText}${earlierText}${quickText}recent:\n${recentText}\nNEW LINE: "${this.read || this.line}"`
  }
}

// ── the judge's requests, from the pack (agent: mind/judge.py) ──────────
//
// Each is { model, maxTokens, system, user, schema, effort, thinking }: send it
// as one Claude Messages call with the system text cached, thinking off, low
// effort and the schema as the JSON output format, then hand the text back to
// Verdict.parse / parseFound / parseLong / parseReportSay.

function request(pack, system, user, schema, maxTokens) {
  return { model: pack.models.judge, maxTokens, system, user, schema, effort: pack.judge.effort, thinking: pack.judge.thinking }
}

/**
 * One line to judge: the brain-mode instructions when the brain is connected; on a device that can
 * sleep, the sleep versions (with the kind "sleep") of either (phone: LiveNet ClaudeJudge).
 * `line` (v16, spec L-019) is the judged text itself (the joined text when two pieces merged): not part of
 * the Messages call, but a judge that goes through the brain hands it over, so the brain can prepare his
 * memory for these words while Haiku decides.
 */
export function judgeRequest(pack, ctx) {
  const sl = pack.sleep
  const [system, schema] = ctx.canSleep && sl != null
    ? (ctx.brain ? [sl.brainSystem, sl.brainVerdictSchema] : [sl.system, sl.verdictSchema])
    : ctx.brain ? [pack.brain.system, pack.brain.verdictSchema] : [pack.judge.system, pack.judge.verdictSchema]
  return { ...request(pack, system, ctx.render(), schema, pack.judge.maxTokens), line: ctx.line }
}

/** How long ago, as the finder reads it: "just now", "40 s ago", "12 min ago". */
function agoText(s) {
  return s < 10 ? 'just now' : s < 90 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`
}

/**
 * Which of the lines Nandi left out does he mean (spec L-037)? lines: [{ text, ago (seconds), other (perhaps not his voice) }],
 * oldest first; words: what he says now. null with a pack that has no such instructions.
 */
export function findRequest(pack, lines, words) {
  const f = pack.judge.find
  if (f == null) return null
  const list = lines.map((x, i) => `${i + 1}. [${agoText(x.ago)}${x.other ? ', maybe not his voice' : ''}] "${x.text}"`)
  return request(pack, f.system, `Lines that were left out:\n${list.join('\n')}\n\nHe says now: "${words}"`, f.schema, f.maxTokens)
}

/** The finder's answer → the lines' places in the list (0 = the first), each once, in their order; null when it is unreadable. */
export function parseFound(text, count) {
  const d = jsonObj(text)
  if (d == null || !Array.isArray(d.lines)) return null
  return [...new Set(d.lines.filter(n => Number.isInteger(n) && n >= 1 && n <= count).map(n => n - 1))].sort((a, b) => a - b)
}

/** What a new piece of something long is (spec L-038). now: 'not begun' | 'telling' | 'asked'; before: the piece before it. */
export function longRequest(pack, { now, before = '', piece }) {
  const l = pack.judge.long
  if (l == null) return null
  return request(pack, l.system, `now: ${now}\n${before ? `before: "${before}"\n` : ''}new piece: "${piece}"`, l.schema, l.maxTokens)
}

/** Its answer → { is: announces | task | done | more | drop, ending }, or null when it is unreadable. */
export function parseLong(text) {
  const d = jsonObj(text)
  return d != null && ['announces', 'task', 'done', 'more', 'drop'].includes(d.is) ? { is: d.is, ending: asText(d.ending) } : null
}

/**
 * The report's facts as the agent sends them: json.dumps(facts, ensure_ascii=False, indent=1).
 * JSON.stringify(…, null, 1) gives the same text because the facts hold only strings, booleans
 * and lists (no floats, no integer-like keys); ReporterTest checks it.
 */
export function factsText(facts) {
  return JSON.stringify(facts, null, 1)
}

/** Brain mode: one spoken line for several finished tasks (or for "status?"). */
export function reportRequest(pack, facts) {
  return request(pack, pack.brain.reportSystem, factsText(facts), pack.brain.reportSchema, pack.brain.reportMaxTokens)
}

/** The report's answer → the line to say, or null (judge.py report: `str(d.get("say") or "").strip() or None`). */
export function parseReportSay(text) {
  const d = jsonObj(text)
  if (!d) return null
  return pyStrip(asText(d.say || '')) || null
}
