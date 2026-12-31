// ═══════════════════════════════════════════════════════════
//  stage/desk.ts  –  the cards on this screen, and where each one stands
//
//  One desk per page. The page tells it which cards there are (sync), and
//  everything that happens to a card goes through it: ✕, the buttons, the
//  clock, the keyboard, the brain's commands (act). So there is one routine
//  for closing, one lock, one list for "bring it back" and one truth to report.
//
//    facts    what the page has to show (hooks/useStageItems.js), and the
//             conversation box
//    place    what the desk knows about each: its number, open or small or
//             full, locked, and when its time is up (rules.ts decides)
//    onClosed the page takes these away (a box, a message, Dak…)
//    onBack   the page opens these again
//
//  A card that closes is `closing` for a moment, so the page can fade it out;
//  for the desk, and for what is reported to the brain, it is gone at once.
//
//  Plain logic: no browser, no clock of its own. Every time is in seconds.
// ═══════════════════════════════════════════════════════════

import { BACK_S, closesAt, decide, isBeside, isBig, isSmall, numbersAfter, ruleOf, waitsForSpeech } from './rules.ts'
import type { Act, CardNow, Closed, Happened, Side, Size, State, Why } from './rules.ts'

/** A card you were holding (the mouse on it, moved by hand, full) stays at least this long after you let go. */
export const GRACE_S = 10
/** A card that is brought back must be there again within this time (a camera takes a moment to start). */
const AWAITED_S = 8
const GROUPS_MAX = 12

/** Goes on time even while he holds it: a key, and a question he has just answered (the mouse is still on its button). */
const isFirm = (kind: string): boolean => { const r = ruleOf(kind); return r.secret || r.waits }

/** A card as the page knows it. */
export interface Fact {
  id: string
  /** its row in the rule book */
  kind: string
  title: string
  /** when it appeared */
  at: number
  media?: 'video' | 'image'
  /** the file it shows */
  file?: string
  /** this device's own camera */
  own?: boolean
  words?: number
  failed?: boolean
  /** a question: still waits for his answer */
  waiting?: boolean
  /** when it was answered or finished (types whose time runs from then) */
  doneAt?: number
  /** its time must not run now */
  hold?: boolean
  /** its own time, from its frame, instead of the rule book's (a key) */
  life?: number
  /** it opens without coming to the front (a question that waits on his other screens too) */
  quiet?: boolean
  /** it comes in front even of a full-screen card */
  breaks?: boolean
  /** what the page needs to open it again; dropped for a card with a secret */
  item?: unknown
}

/** Where a card stands. size and side: his wishes for the layout. */
export interface Seat { n: number, state: State, locked: boolean, size?: Size, side?: Side }

/** What the page draws from. A new object after every change. */
export interface View {
  seats: ReadonlyMap<string, Seat>
  /** from the back to the front */
  order: readonly string[]
  /** fading out: the seat each had, so it fades where it stood */
  closing: ReadonlyMap<string, Seat>
  /** the card on top ("this"), or '' */
  front: string
  /** cards in their place on the stage, and small ones (pills, chips) */
  open: number
  small: number
  /** two or more cards have a number: numbers show */
  numbered: boolean
  /** how often he had them put in order: what he moved by hand goes back into the layout */
  arranged: number
}

export interface Told { do: Happened, id: string, kind: string, title: string, n: number }
export interface Left { do: string, id: string, kind: string, title: string, n: number, why: Why }
export interface Outcome { done: Told[], left: Left[] }

/** One card in a report to the brain. */
export interface Line { id: string, kind: string, title: string, n: number, state: State, locked: boolean, left_s: number | null }

interface Place extends Seat {
  fact: Fact
  opened: number
  /** when Nandi had stopped speaking about it */
  shown: number
  lockedAt: number
  /** unlocked, shown again or brought back: its whole time counts from here */
  again: number | null
  smallAt: number
  heldUntil: number
  /** asked to go (a new command, newer pictures): as soon as nobody holds it */
  expired: boolean
  /** brought back, not there yet: until when it is waited for */
  awaited: number
  /** small only because the stage was full: its time runs on */
  put: boolean
}

interface Card extends CardNow { fact: Fact }

/** He made it small: it waits for him, and its time stands still. */
const isPut = (p: Place): boolean => p.state === 'min' && !p.put

const EMPTY: View = { seats: new Map(), order: [], closing: new Map(), front: '', open: 0, small: 0, numbered: false, arranged: 0 }

export class Desk {
  onClosed: (facts: Fact[]) => void = () => {}
  onBack: (facts: Fact[]) => void = () => {}
  /** One card at a time is seen here (the narrow list): "larger" is full, and nothing stands left or right. */
  one = false

  #places = new Map<string, Place>()
  #order: string[] = []
  #closing = new Map<string, { fact: Fact, seat: Seat }>()
  #closed: Closed<Card>[] = []
  #view: View = EMPTY
  #listeners = new Set<() => void>()
  #room = Infinity
  #arranged = 0

  // ── for React (useSyncExternalStore) and the reporter ──────────────────
  subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn)
    return () => { this.#listeners.delete(fn) }
  }

  view = (): View => this.#view

  #changed(): void {
    const had = new Map([...this.#places].filter(([, p]) => p.n).map(([id, p]) => [id, p.n]))
    const byAge = [...this.#places.values()].map(p => p.fact).sort((a, b) => a.at - b.at)
    const numbers = numbersAfter(had, byAge)
    const seats = new Map<string, Seat>()
    let open = 0, small = 0, front = ''
    for (const id of this.#order) {
      const p = this.#places.get(id)!
      p.n = numbers.get(id) ?? 0
      seats.set(id, { n: p.n, state: p.state, locked: p.locked, size: p.size, side: p.side })
      if (isBeside(p.fact)) continue
      if (isSmall(p)) small++
      else { open++; front = id }
    }
    const closing = new Map([...this.#closing].map(([id, c]) => [id, c.seat]))
    this.#view = { seats, order: [...this.#order], closing, front, open, small, numbered: numbers.size > 1, arranged: this.#arranged }
    for (const fn of [...this.#listeners]) fn()
  }

  // ── which cards there are ──────────────────────────────────────────────
  /** Everything the page has to show now. New cards get their place, the ones that are gone lose it. */
  sync(facts: readonly Fact[], now: number): void {
    const here = new Set(facts.map(f => f.id))
    let changed = false
    for (const id of [...this.#closing.keys()]) if (!here.has(id)) { this.#closing.delete(id); changed = true }
    for (const [id, p] of [...this.#places]) {
      if (here.has(id) || p.awaited > now) continue
      this.#drop(id)
      changed = true
    }
    const fresh: Fact[] = []
    for (const fact of facts) {
      if (this.#closing.has(fact.id)) continue
      const p = this.#places.get(fact.id)
      if (!p) { fresh.push(fact); continue }
      if (p.fact.title !== fact.title || p.fact.kind !== fact.kind || p.fact.waiting !== fact.waiting) changed = true
      p.fact = fact
      p.awaited = 0
    }
    this.#open(fresh, now)
    if (changed || fresh.length) this.#changed()
  }

  /** This many cards have room on the stage. More: the ones he has not touched for the longest wait small. */
  setRoom(most: number, now: number): void {
    this.#room = most
    if (this.#putAside(now)) this.#changed()
  }

  #putAside(now: number): boolean {
    const open = this.#order.map(id => this.#places.get(id)!).filter(p => !isSmall(p) && !isBeside(p.fact))
    let over = open.length - this.#room
    if (over <= 0) return false
    // From the back to the front. A live view only when nothing else can go; the newest card never.
    const may = open.slice(0, -1).filter(p => p.state === 'open' && !p.locked && !p.fact.waiting && p.heldUntil <= now)
    const stays = (p: Place) => ruleOf(p.fact.kind).on_clear === 'stay'
    for (const p of [...may.filter(p => !stays(p)), ...may.filter(stays)]) {
      if (over-- <= 0) break
      p.state = 'min'
      p.smallAt = now
      p.put = true
    }
    return may.length > 0
  }

  #open(fresh: Fact[], now: number): void {
    const loud = fresh.filter(f => !f.quiet && !isBeside(f))
    const breaks = loud.some(f => f.breaks)
    // A new card is seen: one that filled the stage goes back to its place. Full screen stays, except for a
    // question that waits for him, and a key.
    if (loud.length) for (const p of this.#places.values()) if (p.state === 'max' || (breaks && p.state === 'full')) p.state = 'open'
    for (const f of fresh) this.#places.set(f.id, this.#seat(f, now))
    this.#order = [...fresh.filter(f => !loud.includes(f)).map(f => f.id), ...this.#order, ...loud.map(f => f.id)]
    if (fresh.length) this.#putAside(now)
  }

  #seat(fact: Fact, now: number): Place {
    return { fact, n: 0, state: 'open', locked: false, opened: now, shown: now, lockedAt: 0, again: null, smallAt: 0,
      heldUntil: 0, expired: false, awaited: 0, put: false }
  }

  #drop(id: string): void {
    this.#places.delete(id)
    this.#order = this.#order.filter(x => x !== id)
  }

  // ── what happens to them ───────────────────────────────────────────────
  /** Do this, by the rule book. → what really happened, and what was left and why. */
  act(acts: readonly Act[], now: number): Outcome {
    const out: Outcome = { done: [], left: [] }
    const closed: Fact[] = [], back: Fact[] = []
    for (const a of acts) this.#one(a, now, out, closed, back)
    this.#closed = this.#closed.filter(g => now - g.at <= BACK_S).slice(-GROUPS_MAX)
    if (out.done.length) {
      this.#putAside(now)
      this.#changed()
      for (const d of out.done) d.n = this.#places.get(d.id)?.n ?? d.n       // brought back: the number it has now
    }
    if (closed.length) this.onClosed(closed)
    if (back.length) this.onBack(back)
    return out
  }

  #card(id: string): Card {
    const p = this.#places.get(id)!
    const f = p.fact
    return { id, kind: f.kind, title: f.title, n: p.n, state: p.state, locked: p.locked, waiting: f.waiting, at: f.at,
      smallAt: p.smallAt, media: f.media, file: f.file, own: f.own, size: p.size, side: p.side, fact: f }
  }

  #one(a: Act, now: number, out: Outcome, closed: Fact[], back: Fact[]): void {
    const before = this.#order.map(id => this.#card(id))
    const got = decide(before, this.#closed, a, now, this.one)
    const after = new Map(got.cards.map(c => [c.id, c]))
    for (const c of before) {
      if (after.has(c.id)) continue
      this.#places.delete(c.id)
      this.#closing.set(c.id, { fact: c.fact, seat: { n: c.n ?? 0, state: c.state, locked: c.locked } })
      closed.push(c.fact)
    }
    const taken = new Set([...this.#places.values()].map(p => p.n))
    for (const c of got.cards) {
      let p = this.#places.get(c.id)
      if (!p) {                                          // brought back, with its old number while that is free
        p = this.#seat(c.fact, now)
        if (c.n && !taken.has(c.n)) { p.n = c.n; taken.add(c.n) }
        p.again = now
        p.awaited = now + AWAITED_S
        this.#places.set(c.id, p)
        this.#closing.delete(c.id)
        back.push(c.fact)
        continue
      }
      if (c.state !== p.state) p.put = false
      p.state = c.state
      p.smallAt = c.smallAt ?? 0
      p.size = c.size
      p.side = c.side
      if (c.locked !== p.locked) {
        p.locked = c.locked
        p.expired = false
        if (c.locked) p.lockedAt = now
        else p.again = now
      }
    }
    this.#order = got.cards.map(c => c.id)
    if (a.do === 'arrange') this.#arranged++
    // What may come back keeps what the page needs for it; a card with a secret leaves only its name.
    this.#closed = got.closed.map(g => ({ at: g.at, cards: g.cards.map(c => (ruleOf(c.kind).secret && c.fact.item !== undefined
      ? { ...c, fact: { id: c.id, kind: c.kind, title: c.fact.title, at: c.fact.at } } : c)) }))
    for (const d of got.done) out.done.push({ do: d.do, id: d.card.id, kind: d.card.kind, title: d.card.fact.title, n: d.card.n ?? 0 })
    for (const l of got.left) {
      out.left.push({ do: a.do, id: l.id, kind: l.card?.kind ?? '', title: l.card?.fact.title ?? '', n: l.card?.n ?? 0, why: l.why })
    }
  }

  /** He touched it: it comes to the front (its size stays as it is). */
  raise(id: string): void {
    if (!this.#places.has(id) || this.#order[this.#order.length - 1] === id) return
    this.#order = [...this.#order.filter(x => x !== id), id]
    this.#changed()
  }

  /** It is shown again, by the brain or by him: in front, not small, with its whole time. One that is just
   *  fading out stays. */
  shown(id: string, now: number): void {
    const fading = this.#closing.get(id)
    if (fading) {
      this.#closing.delete(id)
      this.#open([fading.fact], now)
      this.#changed()
      return
    }
    const p = this.#places.get(id)
    if (!p) return
    if (!ruleOf(p.fact.kind).secret) { p.again = p.shown = now; p.expired = false }
    if (this.#view.front !== id || isSmall(p)) this.act([{ do: 'front', ids: [id] }], now)
  }

  /** These may go now (a new command, newer pictures): as soon as nobody holds them. A locked one stays. */
  expire(ids: readonly string[]): void {
    for (const id of ids) {
      const p = this.#places.get(id)
      if (p && !p.locked) p.expired = true
    }
  }

  // ── their time ─────────────────────────────────────────────────────────
  #end(p: Place): number | null {
    const f = p.fact
    if (f.hold) return null
    return closesAt({ kind: f.kind, opened: p.opened, shown: p.shown, done: f.waiting ? null : f.doneAt ?? null, failed: f.failed,
      words: f.words, life: f.life, locked: p.locked ? p.lockedAt : null, unlocked: p.locked ? null : p.again })
  }

  /** Seconds until it closes by itself, or null: no clock runs. */
  leftOf(id: string, now: number): number | null {
    const p = this.#places.get(id)
    if (!p) return null
    const firm = isFirm(p.fact.kind)
    if (!firm && (isBig(p) || isPut(p))) return null
    const end = this.#end(p)
    return end === null ? null : Math.max(0, Math.round((firm ? end : Math.max(end, p.heldUntil)) - now))
  }

  /**
   * Look at the clocks: what is due closes, in one go.
   *   speaking   Nandi is talking: what she talks about counts from when she has stopped
   *   held(id)   he has his hand on it (the mouse, the keyboard, moved by hand)
   */
  tick(now: number, { speaking = false, held = () => false }: { speaking?: boolean, held?: (id: string) => boolean } = {}): Outcome | null {
    const due: string[] = []
    let lost = false
    for (const id of [...this.#order]) {
      const p = this.#places.get(id)!
      if (p.awaited && p.awaited <= now) { this.#drop(id); lost = true; continue }       // it did not come back
      if (p.fact.hold) { p.shown = now; continue }
      if (speaking && !p.expired && waitsForSpeech(p.fact.kind)) p.shown = now
      const firm = isFirm(p.fact.kind)
      if (!firm && (isBig(p) || isPut(p) || held(id))) { p.heldUntil = now + GRACE_S; continue }
      if (!firm && now < p.heldUntil) continue
      const end = this.#end(p)
      if ((p.expired && !p.locked) || (end !== null && now >= end)) due.push(id)
    }
    if (lost && !due.length) this.#changed()
    return due.length ? this.act([{ do: 'close', ids: due }], now) : null
  }

  // ── for the page and the brain ─────────────────────────────────────────
  has = (id: string): boolean => this.#places.has(id)

  isClosing = (id: string): boolean => this.#closing.has(id)

  isLocked = (id: string): boolean => this.#places.get(id)?.locked === true

  /** The card that fills the screen, or ''. Esc leaves it. */
  full = (): string => this.#order.find(id => this.#places.get(id)!.state === 'full') ?? ''

  /** What Esc closes: the card in front that is neither locked nor a live view, or ''. */
  top = (): string => [...this.#order].reverse().find(id => {
    const p = this.#places.get(id)!
    return !isSmall(p) && !isBeside(p.fact) && !p.locked && ruleOf(p.fact.kind).on_clear !== 'stay'
  }) ?? ''

  /** What is open, for the report: numbered cards first, by number. */
  lines(now: number): Line[] {
    return this.#order.map(id => {
      const p = this.#places.get(id)!
      return { id, kind: p.fact.kind, title: p.fact.title, n: p.n, state: p.state, locked: p.locked, left_s: this.leftOf(id, now) }
    }).sort((a, b) => (a.n || 999) - (b.n || 999))
  }
}
