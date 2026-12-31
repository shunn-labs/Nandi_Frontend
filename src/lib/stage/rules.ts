// ═══════════════════════════════════════════════════════════
//  stage/rules.ts  –  the rule book of the cards, and what it decides
//
//  Everything Nandi shows is a card of some type. One row per type says how
//  long it stays, whether it can be locked, and what "clear the screen" does
//  with it. The brain owns the table (Nandi_Brain_Server
//  manager/client_control/kinds.py, docs/client-control.md) and sends it when
//  this screen registers; the copy below is for the moment before that.
//
//  This file is plain logic: no browser, no clock of its own. Every time is
//  in seconds, on any clock the caller likes. The brain, this page and the
//  phone app are tested with the same list of cases (card-cases.json).
// ═══════════════════════════════════════════════════════════

export type OnClear = 'close' | 'stay' | 'chip' | 'fold'
export type Lock = 'open' | 'timed' | 'none'
/** open: in its place · min: a small pill · max: the whole stage · full: the whole screen · chip: waits for his answer, shrunk */
export type State = 'open' | 'min' | 'max' | 'full' | 'chip'
export type Do = 'close' | 'clear' | 'lock' | 'unlock' | 'minimise' | 'restore' | 'full' | 'max' | 'front' | 'back' | 'copy'
  | 'next' | 'prev' | 'bigger' | 'smaller' | 'left' | 'right' | 'arrange'
export type What = 'front' | 'last_video' | 'videos' | 'last_image' | 'images' | 'last_answer' | 'answers' | 'files'
  | 'notifications' | 'live' | 'key' | 'dak' | 'talk' | 'all'
/** Why a card was left as it is. "blocked" comes from the browser: it did not allow the copy. same: it cannot go
 *  further that way · alone: it is the only card · one: this screen shows one card at a time */
export type Why = 'live' | 'locked' | 'waits' | 'no lock' | 'no copy' | 'blocked' | 'secret' | 'done' | 'gone' | 'none'
  | 'same' | 'alone' | 'one'
/** His wishes for a card on the stage: how large, and on which side (layout.ts). */
export type Size = 'large' | 'small'
export type Side = 'left' | 'right'
/** What happened to a card: the act, or what the rule book makes of it (a question shrinks, Dak folds). */
export type Happened = Do | 'chip' | 'fold'

export interface Rule {
  life_s: number
  after: 'shown' | 'done'
  word_s: number
  life_max_s: number
  fail_s: number
  lock: Lock
  lock_max_s: number
  on_clear: OnClear
  back: boolean
  waits: boolean
  spread: boolean
  secret: boolean
  numbered: boolean
  weight: number
}

const BASE: Rule = {
  life_s: 0, after: 'shown', word_s: 0, life_max_s: 0, fail_s: 0, lock: 'open', lock_max_s: 0, on_clear: 'close',
  back: true, waits: false, spread: false, secret: false, numbered: true, weight: 1,
}

/** The rule book as this page was built with it (tested to be the brain's: card-cases.json). */
export const BOOK: Readonly<Record<string, Rule>> = {
  answer: { ...BASE, life_s: 20, word_s: 0.25, life_max_s: 120, weight: 1.2 },
  file: { ...BASE, life_s: 90, weight: 1.6 },
  live: { ...BASE, lock: 'none', on_clear: 'stay', weight: 1.6 },
  ask: { ...BASE, life_s: 4, after: 'done', lock: 'none', on_clear: 'chip', back: false, waits: true, spread: true, numbered: false },
  job: { ...BASE, life_s: 60, after: 'done' },
  task: { ...BASE, life_s: 10, after: 'done', fail_s: 15, lock: 'none', back: false, numbered: false, weight: 0.8 },
  note: { ...BASE, life_s: 20, word_s: 0.25, life_max_s: 120 },
  talk: { ...BASE, life_s: 12, after: 'done', lock: 'none', on_clear: 'fold', back: false, numbered: false },
  key: { ...BASE, life_s: 60, lock: 'timed', lock_max_s: 300, back: false, secret: true, weight: 0.6 },
  dak: { ...BASE, on_clear: 'fold', numbered: false, weight: 1.4 },
}

/** "Bring it back" works this long after the card was closed. */
export const BACK_S = 600

let book: Record<string, Rule> = { ...BOOK }

const ON_CLEAR: readonly string[] = ['close', 'stay', 'chip', 'fold']
const LOCKS: readonly string[] = ['open', 'timed', 'none']

function rowOf(raw: unknown, base: Rule): Rule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(raw)) {
    const was = (base as unknown as Record<string, unknown>)[key]
    if (was === undefined || typeof value !== typeof was) continue           // a newer brain's field, or nonsense
    if (typeof value === 'number' && !(Number.isFinite(value) && value >= 0)) continue
    if (key === 'on_clear' && !ON_CLEAR.includes(value as string)) continue
    if (key === 'lock' && !LOCKS.includes(value as string)) continue
    if (key === 'after' && value !== 'shown' && value !== 'done') continue
    out[key] = value
  }
  return out as unknown as Rule
}

/** The brain's table ("registered"): its rows take the place of this page's. Anything unreadable is left out. */
export function takeRules(table: unknown): void {
  const next: Record<string, Rule> = { ...BOOK }
  if (table && typeof table === 'object' && !Array.isArray(table)) {
    for (const [kind, raw] of Object.entries(table)) {
      const row = rowOf(raw, BOOK[kind] ?? BASE)
      if (row) next[kind] = row
    }
  }
  book = next
}

/** A type this page does not know yet behaves like an answer without a clock. */
export const ruleOf = (kind: string): Rule => book[kind] ?? BASE

// ── its clock ────────────────────────────────────────────────────────────────

/** How long a card stays by itself, from its `after` moment on; 0 = no clock. */
export function lifeOf(kind: string, words = 0, failed = false): number {
  const row = ruleOf(kind)
  if (!row.life_s) return 0
  if (failed && row.fail_s) return row.fail_s
  const seconds = row.life_s + row.word_s * Math.max(0, words)
  return row.life_max_s ? Math.min(seconds, row.life_max_s) : seconds
}

/** Nandi speaks about this card: it counts from the moment she has stopped. */
export const waitsForSpeech = (kind: string): boolean => ruleOf(kind).after === 'shown' && ruleOf(kind).word_s > 0

export interface Clock {
  kind: string
  opened: number
  /** when Nandi had stopped speaking (of a card she does not speak about: when it opened); null = not yet */
  shown: number | null
  /** when it was over (answered, finished); null = still going on */
  done?: number | null
  failed?: boolean
  words?: number
  locked?: number | null
  unlocked?: number | null
  /** the time its own frame said instead of the rule book's (a key) */
  life?: number
}

/** The moment it closes by itself, or null: no clock runs. */
export function closesAt(c: Clock): number | null {
  const row = ruleOf(c.kind)
  const life = c.life && c.life > 0 ? c.life : lifeOf(c.kind, c.words, c.failed)
  const latest = row.lock === 'timed' ? c.opened + row.lock_max_s : Infinity
  if (c.locked != null && c.unlocked == null) return Number.isFinite(latest) ? latest : null
  if (!life) return null
  const from = row.after === 'done' ? c.done ?? null : c.shown
  if (from === null) return null
  return Math.min(Math.max(from, c.unlocked ?? -Infinity) + life, latest)
}

// ── its number ───────────────────────────────────────────────────────────────

/** The numbers of these cards: each keeps the one it has; a new one gets the lowest that is free. */
export function numbersAfter(had: ReadonlyMap<string, number>, cards: readonly { id: string, kind: string }[]): Map<string, number> {
  const next = new Map<string, number>()
  for (const c of cards) {
    const n = had.get(c.id)
    if (n && ruleOf(c.kind).numbered) next.set(c.id, n)
  }
  const taken = new Set(next.values())
  for (const c of cards) {
    if (next.has(c.id) || !ruleOf(c.kind).numbered) continue
    let n = 1
    while (taken.has(n)) n++
    taken.add(n)
    next.set(c.id, n)
  }
  return next
}

// ── what an act does ─────────────────────────────────────────────────────────

/** A card as it stands. A list of them goes from the back to the front. */
export interface CardNow {
  id: string
  kind: string
  title?: string
  n?: number
  state: State
  locked: boolean
  /** still waits for his answer (kind ask) */
  waiting?: boolean
  /** when it opened: "the last picture" is the newest */
  at?: number
  /** when it was minimised: "bring it back" is the last one */
  smallAt?: number
  media?: 'video' | 'image'
  /** the file it shows */
  file?: string
  /** this device's own camera: it has its own switch */
  own?: boolean
  size?: Size
  side?: Side
}

export interface Act {
  do: Do
  ids?: string[]
  numbers?: number[]
  file_ids?: string[]
  what?: What
}

const DO: readonly string[] = ['close', 'clear', 'lock', 'unlock', 'minimise', 'restore', 'full', 'max', 'front', 'back', 'copy',
  'next', 'prev', 'bigger', 'smaller', 'left', 'right', 'arrange']
/** These name no card. */
const NO_CARDS: readonly string[] = ['clear', 'back', 'next', 'prev', 'arrange']
const WHAT: readonly string[] = ['front', 'last_video', 'videos', 'last_image', 'images', 'last_answer', 'answers', 'files',
  'notifications', 'live', 'key', 'dak', 'talk', 'all']

/** The acts of a frame from the brain, as far as this page knows them (a newer brain may send others). */
export function actsOf(raw: unknown): Act[] {
  const acts: Act[] = []
  for (const a of Array.isArray(raw) ? raw.slice(0, 20) : []) {
    if (!a || typeof a !== 'object' || !DO.includes(a.do)) continue
    const act: Act = { do: a.do }
    const words = (v: unknown) => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) as string[] : [])
    const ids = words(a.ids), files = words(a.file_ids)
    const numbers = Array.isArray(a.numbers) ? a.numbers.filter((n: unknown) => Number.isInteger(n)) as number[] : []
    if (ids.length) act.ids = ids
    if (files.length) act.file_ids = files
    if (numbers.length) act.numbers = numbers
    if (WHAT.includes(a.what)) act.what = a.what
    const names = act.ids || act.file_ids || act.numbers || act.what
    if (names || NO_CARDS.includes(act.do)) acts.push(act)
  }
  return acts
}

/** Dak's board (lib/dak.js): what this screen shows of it. What is in Dak the brain changes itself. */
export type DakDo = 'dak_open' | 'dak_list' | 'dak_next' | 'dak_prev'
export interface DakAct { do: DakDo, ids?: string[], numbers?: number[] }
const DAK_DO: readonly string[] = ['dak_open', 'dak_list', 'dak_next', 'dak_prev']

/** The acts of a `card_do` for Dak's board, in their order; actsOf() leaves them out. */
export function dakActsOf(raw: unknown): DakAct[] {
  const acts: DakAct[] = []
  for (const a of Array.isArray(raw) ? raw.slice(0, 20) : []) {
    if (!a || typeof a !== 'object' || !DAK_DO.includes(a.do)) continue
    const act: DakAct = { do: a.do }
    const ids = Array.isArray(a.ids) ? a.ids.filter((x: unknown) => typeof x === 'string' && x) as string[] : []
    const numbers = Array.isArray(a.numbers) ? a.numbers.filter((n: unknown) => Number.isInteger(n)) as number[] : []
    if (ids.length) act.ids = ids
    if (numbers.length) act.numbers = numbers
    acts.push(act)
  }
  return acts
}

const OLD_DO: Readonly<Record<string, Do>> = { minimise: 'minimise', maximise: 'max', fullscreen: 'full', restore: 'restore' }

/** What the brain asks of the cards here: a `card_do`, or the same from a brain before it (`close_cards`, `window`). */
export function actsIn(frame: Readonly<Record<string, unknown>>): Act[] {
  if (frame.action === 'card_do') return actsOf(frame.acts)
  const { file_ids, what } = frame
  if (frame.action === 'close_cards') return actsOf([{ do: 'close', file_ids, what }])
  const files = Array.isArray(file_ids) && file_ids.length > 0
  return actsOf([{ do: OLD_DO[String(frame.do)], file_ids, what: what || (files ? undefined : 'front') }])
}

/** "Clear the screen": said so, or "close all". */
export const isClear = (a: Act): boolean =>
  a.do === 'clear' || (a.do === 'close' && a.what === 'all' && !a.ids && !a.numbers && !a.file_ids)

/** Cards that closed together (one act, or one clock), oldest first. */
export interface Closed<C extends CardNow = CardNow> { at: number, cards: C[] }

export interface Decision<C extends CardNow = CardNow> {
  done: { do: Happened, card: C }[]
  left: { why: Why, id: string, card?: C }[]
  cards: C[]
  closed: Closed<C>[]
  /** the card in front afterwards, when the act changes it */
  top?: string
}

export const isSmall = (c: { state: State }): boolean => c.state === 'min' || c.state === 'chip'
export const isBig = (c: { state: State }): boolean => c.state === 'max' || c.state === 'full'
/** These lie beside the cards, not on top of them: "this" never means them while a card is open. */
export const isBeside = (c: { kind: string }): boolean => c.kind === 'talk' || c.kind === 'task'
const waits = (c: CardNow): boolean => ruleOf(c.kind).waits && c.waiting !== false

const newest = <C extends CardNow>(cards: C[]): C[] =>
  (cards.length ? [cards.reduce((a, b) => ((b.at ?? 0) >= (a.at ?? 0) ? b : a))] : [])

function frontOf<C extends CardNow>(cards: C[], act: Do): C[] {
  if (act === 'restore') {
    const big = cards.filter(isBig)
    if (big.length) return [big[big.length - 1]]
    const small = cards.filter(isSmall)
    if (small.length) return [small.reduce((a, b) => ((b.smallAt ?? b.at ?? 0) >= (a.smallAt ?? a.at ?? 0) ? b : a))]
    return cards.filter(c => c.size).slice(-1)
  }
  const open = cards.filter(c => !isSmall(c))
  const seen = open.some(c => !isBeside(c)) ? open.filter(c => !isBeside(c)) : open
  // "Close this" is not said of a live camera while something else is open.
  const named = act === 'close' && seen.some(c => ruleOf(c.kind).on_clear !== 'stay')
    ? seen.filter(c => ruleOf(c.kind).on_clear !== 'stay') : seen
  return named.slice(-1)
}

function byWhat<C extends CardNow>(cards: C[], what: What, act: Do): C[] {
  const file = (c: CardNow) => c.kind === 'file'
  switch (what) {
    case 'front': return frontOf(cards, act)
    case 'last_video': return newest(cards.filter(c => c.media === 'video'))
    case 'videos': return cards.filter(c => c.media === 'video')
    case 'last_image': return newest(cards.filter(c => file(c) && c.media === 'image'))
    case 'images': return cards.filter(c => file(c) && c.media === 'image')
    case 'last_answer': return newest(cards.filter(c => c.kind === 'answer'))
    case 'answers': return cards.filter(c => c.kind === 'answer')
    case 'files': return cards.filter(file)
    case 'notifications': return cards.filter(c => c.kind === 'note')
    case 'live': return cards.filter(c => c.kind === 'live' && !c.own)
    case 'key': return newest(cards.filter(c => c.kind === 'key'))
    case 'dak':
    case 'talk': return cards.filter(c => c.kind === what)
    case 'all': return [...cards]
    default: return []
  }
}

/** Which cards an act means, and what it named that is not there. */
function pick<C extends CardNow>(cards: C[], act: Act): { picked: C[], missing: { why: Why, id: string }[] } {
  const picked: C[] = []
  const missing: { why: Why, id: string }[] = []
  const add = (list: C[]) => { for (const c of list) if (!picked.includes(c)) picked.push(c) }
  for (const id of act.ids ?? []) {
    const card = cards.find(c => c.id === id)
    if (card) add([card]); else missing.push({ why: 'gone', id })
  }
  for (const n of act.numbers ?? []) {
    const card = cards.find(c => c.n === n)
    if (card) add([card]); else missing.push({ why: 'none', id: `#${n}` })
  }
  if (act.file_ids?.length) add(cards.filter(c => !!c.file && act.file_ids!.includes(c.file)))
  if (act.what) add(byWhat(cards, act.what, act.do))
  if (act.do === 'restore' && act.what && !act.ids?.length && !act.numbers?.length) {
    // "Leave full screen", said of another card than the one that is full: what is not in its place, else that one.
    const changed = picked.filter(c => c.state !== 'open' || c.size)
    const use = changed.length ? changed : frontOf(cards, 'restore')
    picked.length = 0
    add(use)
  }
  if (!picked.length && !missing.length) missing.push({ why: 'none', id: '' })
  return { picked, missing }
}

/** The cards "next" and "previous" go along: those on the stage, by their numbers. A question is no such card, and a
 *  live view is one only while it is in front itself (`one`: only when nothing else is open). */
function inRow<C extends CardNow>(cards: C[], one: boolean): C[] {
  const open = cards.filter(c => !isSmall(c) && !isBeside(c) && !waits(c))
  const others = open.filter(c => ruleOf(c.kind).on_clear !== 'stay')
  const row = others.length && (one || others.includes(open[open.length - 1])) ? others : open
  return [...row].sort((a, b) => (a.n || 999) - (b.n || 999))
}

type Step = { state?: State, size?: Size } | null

/** One step larger; null: it cannot. `one`: this screen shows one card at a time. */
function larger(c: CardNow, one: boolean, alone: boolean): Step {
  if (isBeside(c) || c.state === 'full' || (one && c.state === 'max')) return null
  if (isSmall(c)) return { state: 'open' }
  if (one || c.state === 'max') return { state: 'full' }
  if (c.size === 'small') return { state: 'open' }
  return c.size === 'large' || alone ? { state: 'max' } : { state: 'open', size: 'large' }
}

/** One step smaller; null: it cannot. */
function lesser(c: CardNow, one: boolean, alone: boolean): Step {
  if (isBeside(c) || isSmall(c)) return null
  if (isBig(c)) return { state: 'open' }
  if (one || c.size === 'small') return { state: waits(c) ? 'chip' : 'min' }
  if (c.size === 'large') return { state: 'open' }
  return alone ? null : { state: 'open', size: 'small' }
}

/**
 * What one act does to these cards (from the back to the front), by the rule book. Changes nothing itself: the
 * caller gets what happened, what was left and why, and how everything stands afterwards.
 *   closed   what closed before (for "bring it back"); now: the same clock, in seconds
 *   one      this screen shows one card at a time (a phone): larger is full, and nothing stands left or right
 */
export function decide<C extends CardNow>(before: readonly C[], closedBefore: readonly Closed<C>[], asked: Act, now: number,
  one = false): Decision<C> {
  const act: Act = isClear(asked) ? { do: 'clear' } : asked
  let cards: C[] = before.map(c => ({ ...c }))
  let closed: Closed<C>[] = [...closedBefore]
  const done: Decision<C>['done'] = []
  const left: Decision<C>['left'] = []
  const went: C[] = []
  let top: string | undefined

  const inPlace = (except?: C) => { for (const c of cards) if (c !== except && isBig(c)) c.state = 'open' }
  const toFront = (c: C) => { cards = [...cards.filter(x => x !== c), c]; top = c.id }
  const remove = (c: C, as: 'close' | 'fold') => {
    cards = cards.filter(x => x !== c)
    done.push({ do: as, card: c })
    const row = ruleOf(c.kind)
    if (!row.back && !row.secret) return                                               // of a key: only that it was there
    const kept: C = { ...c, state: 'open', locked: false }
    delete kept.size
    delete kept.side
    went.push(kept)
  }
  const shut = (c: C, clearing: boolean) => {
    if (waits(c)) {
      if (c.state !== 'chip') { c.state = 'chip'; c.smallAt = now; done.push({ do: 'chip', card: c }) }
      else if (!clearing) left.push({ why: 'waits', id: c.id, card: c })
      return
    }
    remove(c, ruleOf(c.kind).on_clear === 'fold' ? 'fold' : 'close')
  }

  const alone = cards.filter(c => !isSmall(c) && !isBeside(c)).length < 2

  if (act.do === 'clear') {
    for (const c of [...cards]) {
      const row = ruleOf(c.kind)
      if (row.on_clear === 'stay') left.push({ why: 'live', id: c.id, card: c })
      else if (c.locked && row.lock !== 'none') left.push({ why: 'locked', id: c.id, card: c })
      else shut(c, true)
    }
  } else if (act.do === 'back') {
    const open = new Set(cards.map(c => c.id))
    for (let i = closed.length - 1; i >= 0 && !done.length && !left.length; i--) {
      const group = closed[i]
      if (now - group.at > BACK_S) break
      const again = group.cards.filter(c => !open.has(c.id))
      closed = closed.filter(g => g !== group)
      if (!again.length) continue
      inPlace()
      for (const c of again) {
        const row = ruleOf(c.kind)
        if (!row.back) { left.push({ why: row.secret ? 'secret' : 'done', id: c.id, card: c }); continue }
        const card: C = { ...c, state: 'open', locked: false }
        cards.push(card)
        done.push({ do: 'back', card })
        top = card.id
      }
    }
    if (!done.length && !left.length) left.push({ why: 'none', id: '' })
  } else if (act.do === 'next' || act.do === 'prev') {
    const row = inRow(cards, one)
    const top = cards.filter(c => row.includes(c)).pop()
    if (top && row.length > 1) {
      const c = row[(row.indexOf(top) + (act.do === 'next' ? 1 : row.length - 1)) % row.length]
      const state = top.state                            // a full one: the next is full too
      inPlace()
      c.state = state
      toFront(c)
      done.push({ do: act.do, card: c })
    } else left.push({ why: 'none', id: '' })
  } else if (act.do === 'arrange') {
    inPlace()
    for (const c of cards) {
      if (isSmall(c) || isBeside(c)) continue
      c.size = c.side = undefined
      done.push({ do: 'arrange', card: c })
    }
    if (!done.length) left.push({ why: 'none', id: '' })
  } else {
    const { picked, missing } = pick(cards, act)
    left.push(...missing)
    switch (act.do) {
      case 'close':
        for (const c of picked) shut(c, false)
        break
      case 'lock':
      case 'unlock':
        for (const c of picked) {
          if (ruleOf(c.kind).lock === 'none') { left.push({ why: 'no lock', id: c.id, card: c }); continue }
          c.locked = act.do === 'lock'
          done.push({ do: act.do, card: c })
        }
        break
      case 'minimise':
        for (const c of picked) {
          if (ruleOf(c.kind).on_clear === 'fold') { remove(c, 'fold'); continue }
          c.state = waits(c) ? 'chip' : 'min'
          c.smallAt = now
          done.push({ do: waits(c) ? 'chip' : 'minimise', card: c })
        }
        break
      case 'restore':
        for (const c of picked) {
          if (isSmall(c)) { inPlace(c); c.state = 'open'; toFront(c) } else c.state = 'open'
          c.size = undefined
          done.push({ do: 'restore', card: c })
        }
        break
      case 'full':
      case 'max': {
        const [c] = newest(picked)                       // of several, the newest
        if (!c) break
        inPlace(c)
        c.state = act.do
        toFront(c)
        done.push({ do: act.do, card: c })
        break
      }
      case 'front':
        for (const c of picked) {
          inPlace(c)
          if (isSmall(c)) c.state = 'open'
          toFront(c)
          done.push({ do: 'front', card: c })
        }
        break
      case 'bigger':
      case 'smaller':
        for (const c of picked) {
          const step = act.do === 'bigger' ? larger(c, one, alone) : lesser(c, one, alone)
          if (!step) {
            left.push({ why: act.do === 'smaller' && c.state === 'open' && !isBeside(c) ? 'alone' : 'same', id: c.id, card: c })
            continue
          }
          const was = c.state
          if (step.state === 'min' || step.state === 'chip') c.smallAt = now
          else inPlace(c)
          c.state = step.state ?? c.state
          c.size = step.size
          // One card at a time has the largest part of the stage.
          if (c.size === 'large') for (const x of cards) if (x.size === 'large' && !picked.includes(x)) x.size = undefined
          if (isBig(c) || was === 'min' || was === 'chip') toFront(c)
          done.push({ do: act.do, card: c })
        }
        break
      case 'left':
      case 'right':
        for (const c of picked) {
          const others = cards.filter(x => x !== c && !isSmall(x) && !isBeside(x))
          if (one || isBeside(c) || !others.length) {
            left.push({ why: one ? 'one' : isBeside(c) ? 'same' : 'alone', id: c.id, card: c })
            continue
          }
          for (const x of others) if (x.side === act.do && !picked.includes(x)) x.side = undefined
          inPlace()
          if (isSmall(c)) { c.state = 'open'; toFront(c) }
          c.side = act.do
          done.push({ do: act.do, card: c })
        }
        break
      case 'copy':                                       // the page copies; "done" is said only when it worked
        for (const c of picked) {
          if (ruleOf(c.kind).secret) done.push({ do: 'copy', card: c })
          else left.push({ why: 'no copy', id: c.id, card: c })
        }
        break
      default:
    }
  }
  if (went.length) closed = [...closed, { at: now, cards: went }]
  return { done, left, cards, closed, ...(top === undefined ? {} : { top }) }
}
