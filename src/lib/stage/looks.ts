// ═══════════════════════════════════════════════════════════
//  stage/looks.ts  –  what each type of card is for the layout
//
//  A picture or a video keeps its shape. A PDF fills what it gets. Everything
//  else is a text: how long its lines may be, how much its letters may grow,
//  whether it may stand in columns, and whether all of it must show. How high
//  a text is, the page measures (components/Fit.jsx) at the widths it had.
// ═══════════════════════════════════════════════════════════

import { HEAD } from './layout.ts'
import type { Need, Tile } from './layout.ts'

/** What the page measured of a text in its card. */
export interface Measured {
  /** its size at the widths it had, the latest last */
  need: readonly Need[]
  /** a table: `line` is its own width, and its letters grow only when all of that fits */
  rigid: boolean
  /** its longest line, and in how many columns it may stand; 0: its card's type says */
  line: number
  cols: number
  /** what of the box is not the text (px): title bar, padding, a row of buttons */
  trimW: number
  trimH: number
}

interface Look { line: number, narrow: number, grow: number, cols?: number, whole?: boolean }

/** Sizes are px at normal letter size. Keys: an item's type (lib/stageItems.js), and two kinds of files. */
const LOOKS: Readonly<Record<string, Look>> = {
  answer: { line: 760, narrow: 280, grow: 1.6, cols: 3 },
  notification: { line: 700, narrow: 280, grow: 1.6, cols: 2 },
  prompt: { line: 560, narrow: 280, grow: 1.5, whole: true },
  plan: { line: 640, narrow: 320, grow: 1.4, whole: true },
  memoryPlan: { line: 640, narrow: 320, grow: 1.4, whole: true },
  jobPlan: { line: 700, narrow: 340, grow: 1.4, whole: true },
  job: { line: 640, narrow: 280, grow: 1.4 },
  key: { line: 480, narrow: 300, grow: 1.4, whole: true },
  audio: { line: 560, narrow: 260, grow: 1.3 },
  file: { line: 900, narrow: 320, grow: 1.6 },
}

const TRIM_W = 34, TRIM_H = HEAD + 18           // a card of its own: 16 px around, a line at the edge
const FRAME = 2                                 // a picture: only the line at the edge

interface Item { id: string, type: string, kind: string, aspect?: number }

/** Only a file has to tell that it is a text; until it does, it is a page. */
function lookOf(item: Item, m?: Measured): Look | null {
  if (item.type !== 'vision') return LOOKS[item.type] ?? null
  if (item.kind === 'compact') return LOOKS.audio
  return m ? LOOKS.file : null
}

/** The card for the layout. `m`: what is measured of it so far; `words`: how long it is, before that. */
export function tileOf(item: Item, m: Measured | undefined, weight: number, more: Pick<Tile, 'held' | 'side' | 'size'> & { words?: number } = {}): Tile {
  const { words = 0, ...rest } = more
  const base = { id: item.id, weight, ...rest }
  if (item.kind === 'media') return { ...base, kind: 'picture', aspect: item.aspect, trimW: FRAME, trimH: HEAD + FRAME }
  const look = lookOf(item, m)
  if (!look) return { ...base, kind: 'page' }
  const line = m?.line || look.line
  const w = Math.min(line, look.line) * 0.8
  return {
    ...base, ...look, kind: 'text', line, narrow: m?.rigid ? line : Math.min(look.narrow, line), rigid: m?.rigid,
    cols: m?.cols || look.cols,
    need: m?.need.length ? m.need : [{ w, h: Math.max(120, 60 + words * 1100 / w) }],
    trimW: m?.trimW ?? TRIM_W, trimH: m?.trimH ?? TRIM_H,
  }
}

const SAMPLES = 8

/**
 * One more measurement.
 *   fresh   the text itself changed: the older ones say nothing any more
 * Grown letters do not break their lines quite like small ones, so the same width can be a little higher: the
 * highest counts, and it always fits. Nothing new: the same object.
 */
export function withNeed(m: Measured | undefined, one: Need, about: Omit<Measured, 'need'>, fresh = false): Measured {
  if (!m || fresh || m.rigid !== about.rigid || m.line !== about.line || m.cols !== about.cols) return { ...about, need: [one] }
  const framed = Math.abs(m.trimW - about.trimW) < 1 && Math.abs(m.trimH - about.trimH) < 1
  const known = m.need.find(n => Math.abs(n.w - one.w) < 1 && (n.cols ?? 1) === (one.cols ?? 1))
  if (known && one.h < known.h + 1) return framed ? m : { ...about, need: m.need }
  const others = m.need.filter(n => n !== known)
  return { ...about, need: [...others.slice(1 - SAMPLES), one] }
}

/** How much of the stage's height the Nandi box takes when cards stand under it: the first that holds what is in it. */
const CORNERS = [0.34, 0.44, 0.54]

/** The corner for a box that needs `need` px on a stage of height `h`. It only grows while the box is up (`was`: its step). */
export function cornerStep(need: number, h: number, was = 0): number {
  const fits = CORNERS.findIndex(part => need <= Math.round(h * part))
  return Math.max(was, fits < 0 ? CORNERS.length - 1 : fits)
}
export const cornerHeight = (step: number, h: number): number => Math.round(h * CORNERS[step])

/** This many cards stand on a stage of this size at most; the others wait small, below. */
export const CARDS_MAX = 8
export const cardsFor = (w: number, h: number): number =>
  Math.max(1, Math.min(CARDS_MAX, Math.floor((w + 10) / 310) * Math.floor((h + 10) / 200)))
