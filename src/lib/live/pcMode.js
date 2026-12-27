// ═══════════════════════════════════════════════════════════
//  pcMode.js  –  the PC agent mode, Live's side (spec L-024, pack v21)
//
//  "Activate my PC agent" puts Live in a mode where every sentence of the owner goes to the brain as it
//  was heard, marked `pc`: no judge call, no "hey Nandi", no hold. A small AI in the brain turns it into
//  PC buttons (claude_engine/pcmode.py there) and says what became of it: done | no | answer | ignored |
//  nandi (Nandi's normal road took it).
//
//  This file: whether the mode is on, and the words that switch it. The conductor does the rest.
//
//  The words are fixed, no AI: a line switches the mode only when it names the PC and "agent" or "mode",
//  has a start or a stop word, and NOTHING else but small words ("Nandi, please activate my PC agent",
//  "PC agent बंद कर दो"). "Turn on dark mode on my PC" has "dark" left over, so it is a command.
// ═══════════════════════════════════════════════════════════

import { LiveRules } from './rules.js'

export class PcMode {
  /** cfg: pack.brain.pcMode; rules: the conductor's LiveRules (the name and its prefixes are taken off). */
  constructor(cfg, rules) {
    this.cfg = cfg
    this.rules = rules
    const words = list => new Set(list.map(x => LiveRules.norm(x)))
    this.device = words(cfg.device)
    this.agent = words(cfg.agent)
    this.start = words(cfg.start)
    this.stop = words(cfg.stop)
    this.small = words(cfg.small)
    this.on = false
    /** When it was switched on or last took a sentence (the clock of the conductor). */
    this.usedAt = -1e9
    /** Sentences at the brain: task id → the line's record, until the brain says what became of it. */
    this.lines = new Map()
    /** The half sentence the brain already got to start on. */
    this.prepared = ''
  }

  /** 'on' | 'off' | '' (not a line about the mode). */
  wants(text) {
    const ws = ` ${this.rules.withoutName(text).join(' ')} `.replaceAll(' p c ', ' pc ').replaceAll(' पी सी ', ' पीसी ')
      .trim().split(' ')
    let device = false
    let agent = false
    let start = false
    let stop = false
    for (const w of ws) {
      if (this.device.has(w)) device = true
      else if (this.agent.has(w)) agent = true
      else if (this.start.has(w)) start = true
      else if (this.stop.has(w)) stop = true
      else if (!this.small.has(w)) return ''
    }
    if (!device || !agent || start === stop) return ''
    return start ? 'on' : 'off'
  }

  /** The record of a sentence whose outcome came (null: it was not kept). */
  take(taskId) {
    const rec = this.lines.get(taskId) ?? null
    this.lines.delete(taskId)
    return rec
  }
}
