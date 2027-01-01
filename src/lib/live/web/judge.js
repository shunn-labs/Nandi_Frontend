// ═══════════════════════════════════════════════════════════
//  judge.js  –  Claude as Live's judge and reporter (the app's ClaudeJudge)
//
//  One Messages call per line the free rules can't settle (who was it for,
//  what kind, the reply) and per spoken report of finished tasks; and a small
//  one where a word list is not enough: which skipped line he means (find, spec
//  L-037), what a piece of a long command is (long, spec L-038). The core builds
//  each request from the pack (types.js: judgeRequest, findRequest, longRequest,
//  reportRequest → { model, maxTokens, system, user, schema, effort,
//  thinking }); this sends it with the official SDK
//  (@anthropic-ai/sdk, loaded only when Live first needs it):
//
//    system  the pack's instructions, cached (cache_control ephemeral: after
//            the first call they cost about a tenth)
//    thinking {type: "disabled"}, output_config {effort: "low",
//            format: {type: "json_schema", schema}}: a short JSON answer
//
//  The key is the owner's own, pasted in Settings and kept in this browser
//  (hence dangerouslyAllowBrowser). 15 s timeout, 1 retry, cancellable.
//
//  A client that declares `takesLine` (Chetana's brain look-alike, which posts
//  to the brain instead of Anthropic) gets the judged words in the request
//  OPTIONS of a judge call, never in the Messages body: the brain prepares his
//  memory for them meanwhile (spec L-019), and looks whether they are about the
//  cards on his screen: its answer then has `screen: true` beside the message
//  (spec L-025, Verdict.screen). The SDK path gets neither. One that declares
//  `warms` gets a tiny call at a wake after a quiet while (warm(), spec L-031).
// ═══════════════════════════════════════════════════════════

import { cancelReason, errMessage, guard, isCancel, monotonicNow } from '../scheduler.js'
import { Verdict, findRequest, judgeRequest, longRequest, parseFound, parseLong, parseReportSay, reportRequest } from '../types.js'

export const TIMEOUT_MS = 15000
export const MAX_RETRIES = 1
/** After this long without a call the first one is slower: worth loading the instructions at a wake (spec L-031). */
export const WARM_AFTER_S = 240

/** The SDK's own constructor, loaded on first use (a separate chunk of the page). */
export async function loadAnthropic() {
  const mod = await import('@anthropic-ai/sdk')
  return mod.default || mod.Anthropic
}

/** A core request object → the Messages API body. */
export function messageParams(req) {
  return {
    model: req.model,
    max_tokens: req.maxTokens,
    system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: req.user }],
    thinking: { type: req.thinking },
    output_config: { effort: req.effort, format: { type: 'json_schema', schema: req.schema } },
  }
}

/** The answer's first text block (Kotlin: the first content block that has text). */
export function textOf(m) {
  const blocks = (m && Array.isArray(m.content)) ? m.content : []
  for (const b of blocks) if (b && b.type === 'text' && typeof b.text === 'string') return b.text
  return ''
}

/** Usage as the meter counts it. */
export function usageOf(m) {
  const u = (m && m.usage) || {}
  return { in: u.input_tokens ?? 0, out: u.output_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0,
    cache_write: u.cache_creation_input_tokens ?? 0 }
}

/** "AuthenticationError: 401 …" (Kotlin: the exception's class name and message). The SDK names its errors. */
export function errorText(e) {
  const name = (e && typeof e.name === 'string' && e.name) || 'Error'
  return `${name}: ${errMessage(e)}`
}

export class ClaudeJudge {
  /**
   * client: an Anthropic client (tests pass a fake with messages.create); otherwise one is made
   * from apiKey on first use with the SDK that loadSdk() gives.
   */
  constructor({ apiKey, pack, meter, client = null, loadSdk = loadAnthropic, now = monotonicNow }) {
    this.apiKey = apiKey
    this.pack = pack
    this.meter = meter
    this.client = client
    this.loadSdk = loadSdk
    this.now = now
    this.lastError = ''
    /** The last judge call got no answer at all (spec L-043): he was heard, but no AI is there to think about it. */
    this.down = false
    /** When a line was judged last, or warm() called: the instructions are still loaded for a while. */
    this.lastJudged = -1e9
  }

  async getClient() {
    if (!this.client) {
      const Anthropic = await this.loadSdk()
      this.client = new Anthropic({ apiKey: this.apiKey, dangerouslyAllowBrowser: true, timeout: TIMEOUT_MS, maxRetries: MAX_RETRIES })
    }
    return this.client
  }

  /**
   * One Messages call; a cancelled signal rejects with CancelledError (the request is aborted). `line`: the
   * judged words, handed over in the options only to a client that takes them (takesLine === true).
   */
  async call(params, signal, line = '') {
    const client = await guard(this.getClient(), signal)
    const opts = {}
    if (signal) opts.signal = signal
    if (line && client.takesLine === true) opts.line = line
    try {
      return await guard(client.messages.create(params, Object.keys(opts).length ? opts : undefined), signal)
    } catch (e) {
      if (isCancel(e) || (signal && signal.aborted)) throw (signal && signal.aborted ? cancelReason(signal) : e)
      throw e
    }
  }

  /**
   * At a wake (spec L-031): the call a line would make, with an answer of one token, so that the instructions are
   * loaded when his first command comes. Only for a client that wants it, and only after a quiet while. → sent
   */
  async warm(ctx, signal) {
    const t = this.now()
    if (t - this.lastJudged < WARM_AFTER_S || (await guard(this.getClient(), signal)).warms !== true) return false
    this.lastJudged = t
    try {
      this.meter.llm(usageOf(await this.call({ ...messageParams(judgeRequest(this.pack, ctx)), max_tokens: 1 }, signal)), 0)
    } catch (e) {
      if (isCancel(e)) throw e
    }
    return true
  }

  /** One unclear line → a Verdict, or null (lastError says why). */
  async judge(ctx, signal) {
    const t0 = this.now()
    this.lastJudged = t0
    let m
    try {
      const req = judgeRequest(this.pack, ctx)
      m = await this.call(messageParams(req), signal, req.line)
    } catch (e) {
      if (isCancel(e)) throw e
      this.lastError = errorText(e)
      this.down = true
      return null
    }
    this.down = false
    const ms = (this.now() - t0) * 1000
    const u = usageOf(m)
    this.meter.llm(u, ms)
    if (m.stop_reason === 'refusal') {
      this.lastError = 'refusal'
      return null
    }
    const v = Verdict.parse(textOf(m), ms, u)
    if (!v) this.lastError = 'bad JSON from the judge'
    else v.screen = m.screen === true                            // spec L-025 (only a client that asks the brain)
    return v
  }

  /** Which of the lines that were left out he means (spec L-037): their places in `lines`, [] = none; null when the call fails. */
  async find(lines, words, signal) {
    return this.ask(findRequest(this.pack, lines, words), text => parseFound(text, lines.length), signal)
  }

  /** What a new piece of something long is (spec L-038; types.js longRequest): { is, ending }, or null when the call fails. */
  async long(piece, signal) {
    return this.ask(longRequest(this.pack, piece), parseLong, signal)
  }

  /** One small question: its answer read by `parse`; null without such instructions, or when the call fails. */
  async ask(req, parse, signal) {
    if (req == null) return null
    let m
    try {
      m = await this.call(messageParams(req), signal)
    } catch (e) {
      if (isCancel(e)) throw e
      this.lastError = errorText(e)
      return null
    }
    this.meter.llm(usageOf(m), 0)                                // (no part of the judge's speed)
    return parse(textOf(m))
  }

  /** Brain mode: one spoken line for several finished tasks (or for "status?"); null when the call fails. */
  async report(facts, signal) {
    let m
    try {
      m = await this.call(messageParams(reportRequest(this.pack, facts)), signal)
    } catch (e) {
      if (isCancel(e)) throw e
      this.lastError = errorText(e)
      return null
    }
    this.meter.llm(usageOf(m), 0)                       // not mixed into the judge's speed figure
    return parseReportSay(textOf(m))
  }

  /** For "Test keys": "Reply with: OK" in at most 8 tokens → [ok, text or why]. */
  async ping(signal) {
    try {
      const m = await this.call({
        model: this.pack.models.judge,
        max_tokens: 8,
        thinking: { type: this.pack.judge.thinking },
        output_config: { effort: this.pack.judge.effort },
        messages: [{ role: 'user', content: 'Reply with: OK' }],
      }, signal)
      this.meter.llm(usageOf(m), 0)
      return [true, textOf(m).trim()]
    } catch (e) {
      if (isCancel(e)) throw e
      return [false, errorText(e)]
    }
  }
}
