// ═══════════════════════════════════════════════════════════
//  quickActions.js  –  the brain's quick actions, for the judge (spec L-020)
//
//  Nandi's brain keeps a short list of one-step device commands it runs at
//  once, by rule, without a model call (its quick road: open an app, the
//  volume, media, a timer, a light). Chetana's judge reads that list in its
//  user context (JudgeContext.quickActions) and, when exactly one listed
//  action does the whole command, names it in the verdict's `action`; a
//  low-risk quick_command carries it to the brain as `quick` (tasks.js,
//  brainLink.js), and the brain checks it all again before it runs.
//
//    GET <httpUrl>/api/live/quick-actions → { text, count, version }
//  the list as the brain renders it for the prompt; when and how it is
//  fetched: feed.js. A list that is out of date only means the judge may name
//  an action the brain then refuses, which costs nothing.
// ═══════════════════════════════════════════════════════════

import { BrainFeed, REFRESH_MS } from './feed.js'

export const QUICK_REFRESH_MS = REFRESH_MS
/** The longest text kept (the judge's context cuts it further). */
export const QUICK_MAX_CHARS = 20000

export class QuickActionsFeed extends BrainFeed {
  constructor(options) {
    super({ ...options, path: '/api/live/quick-actions' })
    /** The list as prompt text; '' = none (signed out, not fetched yet, or a brain without a quick road). */
    this.text = ''
    /** How many actions it lists. */
    this.count = 0
  }

  take(body) {
    this.text = typeof body.text === 'string' ? body.text.slice(0, QUICK_MAX_CHARS) : ''
    this.count = Number.isFinite(Number(body.count)) ? Number(body.count) : 0
  }

  clear() {
    super.clear()
    this.text = ''
    this.count = 0
  }
}
