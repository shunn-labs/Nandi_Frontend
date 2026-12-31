// ═══════════════════════════════════════════════════════════
//  stage/layout.ts  –  which box each card gets on the stage
//
//  The stage is cut into parts, side by side or one above the other, and each
//  part again, until every card has its box. So the boxes always fill the
//  stage, its top and bottom too. Every way of cutting is tried, with the
//  cards in a few orders; each gets marks, and the best ones are fine-tuned:
//
//    what he sees   a picture counts by the picture itself, a page by its box,
//                   a text by how well it fills its box (its letters may grow)
//    fair shares    every card has a wish: its weight's share of the stage. A
//                   text never wishes for more than its letters can fill; what
//                   it leaves goes to the others
//    calm           pictures of one shape get one size, and cards that are
//                   there already stay about where they are
//    his wishes     "the camera to the left", "the answer larger"
//
//  The Nandi box may stand in the top right corner: the cards then use the
//  room beside it and under it.
//
//  Plain arithmetic, no browser. Only + − × ÷, comparing and rounding, so that
//  the app's copy in Kotlin gives the same boxes for the same cards (both are
//  tested with layout-cases.json).
// ═══════════════════════════════════════════════════════════

export interface Box { x: number, y: number, w: number, h: number }

/** What a text needs: at this width it is this high (px, letters at their normal size). `cols`: it was measured
 *  standing in so many columns; `h` is then all of them, one under the other. */
export interface Need { w: number, h: number, cols?: number }

export type Side = 'left' | 'right' | 'top' | 'bottom'

export interface Tile {
  id: string
  /** picture: keeps its shape · page: fills whatever it gets (a PDF) · text: its letters may grow */
  kind: 'picture' | 'page' | 'text'
  /** how much of the stage it is worth beside the others (the rule book's weight) */
  weight: number
  /** a picture's width / height */
  aspect?: number
  /** a text: its size at one or more widths */
  need?: readonly Need[]
  /** a text: the longest line that reads well, and the shortest (px, letters at their normal size) */
  line?: number
  narrow?: number
  /** a text: how much its letters may grow (1 = not at all), and in how many columns it may stand */
  grow?: number
  cols?: number
  /** a table: its height does not change with the width */
  rigid?: boolean
  /** a question: its buttons stand below, so all of it must show */
  whole?: boolean
  /** what of the box is not its content: title bar, padding, a row of buttons */
  trimW?: number
  trimH?: number
  /** his wishes */
  side?: Side
  size?: 'large' | 'small'
  /** he has his hand on it: it stays where it is, as far as possible */
  held?: boolean
}

export interface Room {
  w: number
  h: number
  /** the Nandi box, in the top right corner */
  corner?: { w: number, h: number } | null
}

export interface Sizes {
  /** between two boxes */
  gap: number
  /** the smallest box */
  minW: number
  minH: number
}

export interface Arrangement {
  boxes: Map<string, Box>
  /** there is a corner, and cards stand under it too */
  under: boolean
  /** what it was made for: the next one starts from it */
  room: Room
}

export const HEAD = 40                 // a card's title bar
export const LARGE: Sizes = { gap: 10, minW: 280, minH: 130 }

// ── how a text fits its box ──────────────────────────────────────────────────

export interface Letters {
  /** how much the letters are grown */
  s: number
  /** the width of its lines (px at normal letter size), and in how many columns they stand */
  col: number
  cols: number
  /** it is higher than its box: it scrolls */
  scrolls: boolean
}

const STEP = 0.05                      // letters grow in these steps
const FIXED = 0.3                      // this part of a text's height does not change with its width (headings, gaps, buttons)
const SCROLL_GROW = 1.25               // a text more than twice as high as its box still grows this much, while its lines get no shorter
export const COL_GAP = 36              // between two columns of a text
const COL_H = 150                      // a column lower than this is no column
export const UNEVEN = 1.06             // columns never come out quite the same height

/** How high it is with lines this wide: from what was measured nearest to it, with as many columns if there is any. */
function heightAt(t: Tile, col: number, cols = 1): number {
  let best = t.need![0], off = Infinity
  for (const n of t.need!) {
    const d = Math.abs(n.w - col) + ((n.cols ?? 1) === cols ? 0 : 1e6)
    if (d < off) { best = n; off = d }
  }
  return t.rigid ? best.h : best.h * (FIXED + (1 - FIXED) * best.w / col)
}

const lineOf = (t: Tile): number => t.line ?? t.need![0].w
const narrowOf = (t: Tile): number => Math.min(t.narrow ?? 240, lineOf(t))

/** The largest letters with which the whole text fits its box, in one column or in more. A longer one scrolls, in one column. */
export function lettersIn(t: Tile, w: number, h: number): Letters {
  const inner = w - (t.trimW ?? 0), room = h - (t.trimH ?? HEAD), line = lineOf(t), most = t.grow ?? 1
  let best: Letters | null = null
  for (let cols = 1; cols <= (t.cols ?? 1); cols++) {
    const colAt = (s: number) => Math.min((inner / s - COL_GAP * (cols - 1)) / cols, line)
    const fits = (s: number) => {
      const col = colAt(s)
      if (col <= 0 || ((s > 1 || cols > 1) && col < narrowOf(t))) return false
      const high = heightAt(t, col, cols) / cols
      return cols === 1 ? high * s <= room : high >= COL_H && high * UNEVEN * s <= room
    }
    if (!fits(1)) continue
    let lo = 0, hi = Math.round((most - 1) / STEP)
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2)
      if (fits(1 + mid * STEP)) lo = mid
      else hi = mid - 1
    }
    const s = 1 + lo * STEP
    if (!best || s > best.s) best = { s, col: colAt(s), cols, scrolls: false }
  }
  if (best) return best
  const s = heightAt(t, Math.min(inner, line)) > 2 * room ? Math.max(1, Math.min(SCROLL_GROW, most, inner / line)) : 1
  return { s, col: Math.max(1, Math.min(inner / s, line)), cols: 1, scrolls: true }
}

// ── the marks of one card in one box ─────────────────────────────────────────

const PAGE_W = 520, PAGE_H = 300       // a page smaller than this reads badly
const SCROLLS = 0.45                   // a text that scrolls is worth this part of its box, and more the more of it shows
const SCROLL_H = 240                   // and wants to show this much of itself at a time
const USUAL = 0.8                      // a text's usual width: this part of its longest line
const LARGER = 0.4                     // larger letters are better, but a picture gains more from the room
const EMPTY = 0.5                      // a picture that fills less of its box than this stands in the wrong box (a strip)

/** The part of a box that shows something: its size (px), how well it reads (1 = all of it), whether something of it
 *  does not show (a text that scrolls, a table squeezed), and whether it is a box for it at all (1 = yes; less for a
 *  text too low to be read, a table too narrow, a picture in a strip). */
function usedIn(t: Tile, w: number, h: number): { w: number, h: number, worth: number, cut: boolean, enough: number } {
  const trimW = t.trimW ?? 0, trimH = t.trimH ?? HEAD
  if (t.kind === 'picture') {
    const shape = t.aspect ?? 16 / 9
    const pw = Math.max(0, Math.min(w - trimW, (h - trimH) * shape)), ph = pw / shape + trimH
    return { w: pw, h: ph, worth: 1, cut: false, enough: Math.min(1, pw * ph / (w * h) / EMPTY) }
  }
  if (t.kind === 'page' || !t.need?.length) return { w, h, worth: Math.min(1, w / PAGE_W) * Math.min(1, h / PAGE_H), cut: false, enough: 1 }
  const { s, col, cols, scrolls } = lettersIn(t, w, h)
  const wide = Math.min(w, (col * cols + COL_GAP * (cols - 1)) * s + trimW)
  const high = heightAt(t, col, cols) / cols * (cols > 1 ? UNEVEN : 1) * s
  // A table in a box that is too narrow for it: its words break, and then its last columns do not show.
  const across = t.rigid ? Math.min(1, col / lineOf(t)) : 1
  if (scrolls) {
    const room = Math.max(0, h - trimH)
    return { w: wide, h, worth: (SCROLLS + 0.35 * room / high) * across, cut: true, enough: across * Math.min(1, room / SCROLL_H) }
  }
  return { w: wide, h: high + trimH, worth: (1 - LARGER * (s - 1)) * across * across, cut: across < 1, enough: across }
}

/** How much of the box shows something (px²). */
export function seenIn(t: Tile, w: number, h: number): number {
  const used = usedIn(t, w, h)
  return used.w * used.h
}

/** The room a text takes with its letters grown this much, at its usual width. */
function roomOf(t: Tile, grown: number): number {
  const col = t.rigid ? lineOf(t) : lineOf(t) * USUAL
  return (col * grown + (t.trimW ?? 0)) * (heightAt(t, col) * grown + (t.trimH ?? HEAD))
}

/** The most room a card can use in this stage: a text with its letters fully grown, a picture as large as fits. A page: all of it. */
function mostOf(t: Tile, room: Room): number {
  if (t.kind === 'picture') {
    const used = usedIn(t, room.w - (room.corner?.w ?? 0), room.h)
    return used.w * used.h
  }
  return t.kind === 'page' || !t.need?.length ? Infinity : roomOf(t, t.grow ?? 1)
}

// By his wish a large card has half of the stage (of two cards: two thirds), a small one no more than an eighth.
const largePart = (cards: number): number => (cards === 2 ? 0.66 : 0.5)
const SMALL_PART = 0.125

/** Every card's share of the stage (px²): by his wish, else by weight. What one cannot use goes to the others. */
export function sharesOf(tiles: readonly Tile[], room: Room, area: number): number[] {
  const got = tiles.map(() => 0)
  const most = tiles.map(t => mostOf(t, room))
  const larges = tiles.filter(t => t.size === 'large').length
  tiles.forEach((t, i) => { if (t.size) got[i] = area * (t.size === 'large' ? largePart(tiles.length) / larges : SMALL_PART) })
  let open = tiles.map((_, i) => i).filter(i => !tiles[i].size)
  let left = area - got.reduce((a, b) => a + b, 0)
  const sum = (list: readonly number[]) => list.reduce((a, i) => a + tiles[i].weight, 0)
  while (open.length) {
    const each = left / sum(open)
    const full = open.filter(i => most[i] <= each * tiles[i].weight)
    if (!full.length) {
      for (const i of open) got[i] = each * tiles[i].weight
      return got
    }
    for (const i of full) { got[i] = most[i]; left -= most[i] }
    open = open.filter(i => !full.includes(i))
  }
  // Everyone has what he can use and there is room left. White space stands better around a text than around a picture.
  const free = tiles.map((_, i) => i).filter(i => tiles[i].size !== 'small')
  const texts = free.filter(i => tiles[i].kind !== 'picture')
  const rest = texts.length ? texts : free.length ? free : tiles.map((_, i) => i)
  for (const i of rest) got[i] += left * tiles[i].weight / sum(rest)
  return got
}

// ── every way of cutting ─────────────────────────────────────────────────────

const SIDE_BY_SIDE = 0, STACKED = 1

/** A cut part of the stage: the cards from `a` to before `b` of the order; no kids = one card. So many boxes stand
 *  side by side in it at most (`across`), and one above the other (`down`). */
interface Cut { a: number, b: number, dir: number, kids: Cut[], across: number, down: number }

function cutOf(a: number, b: number, dir: number, kids: Cut[]): Cut {
  if (!kids.length) return { a, b, dir, kids, across: 1, down: 1 }
  const across = kids.map(k => k.across), down = kids.map(k => k.down)
  const sum = (list: number[]) => list.reduce((x, y) => x + y, 0)
  return dir === SIDE_BY_SIDE ? { a, b, dir, kids, across: sum(across), down: Math.max(...down) }
    : { a, b, dir, kids, across: Math.max(...across), down: sum(down) }
}

const shapes = new Map<number, Cut[]>()

/** All ways to cut a stage for n cards in their order. A part cut side by side has parts that are stacked, and so on. */
function cutsFor(n: number): Cut[] {
  const have = shapes.get(n)
  if (have) return have
  const memo = new Map<number, Cut[]>()
  const cuts = (a: number, b: number, dir: number): Cut[] => {
    if (b - a === 1) return [cutOf(a, b, dir, [])]
    const key = (a * 20 + b) * 2 + dir
    const known = memo.get(key)
    if (known) return known
    const out: Cut[] = []
    const rows = (from: number, kids: Cut[]): void => {
      if (from === b) { if (kids.length > 1) out.push(cutOf(a, b, dir, kids)); return }
      for (let to = from + 1; to <= b; to++) {
        if (from === a && to === b) continue
        for (const kid of cuts(from, to, 1 - dir)) rows(to, [...kids, kid])
      }
    }
    rows(a, [])
    memo.set(key, out)
    return out
  }
  const all = n === 1 ? cuts(0, 1, SIDE_BY_SIDE) : [...cuts(0, n, SIDE_BY_SIDE), ...cuts(0, n, STACKED)]
  shapes.set(n, all)
  return all
}

/** `free` px for parts with these shares, none below what it needs at least. (There is room for all of that.) */
function divide(free: number, shares: readonly number[], least: readonly number[]): number[] {
  const got = shares.map(() => 0)
  let open = shares.map((_, i) => i), left = free
  for (;;) {
    let sum = 0
    for (const i of open) sum += shares[i]
    const low = open.filter(i => left * shares[i] < least[i] * sum)
    if (!low.length || low.length === open.length) {
      for (const i of open) got[i] = left * shares[i] / sum
      return got
    }
    for (const i of low) { got[i] = least[i]; left -= least[i] }
    open = open.filter(i => !low.includes(i))
  }
}

/** A cut whose parts have their sizes: `f` is each kid's part of the whole. A leaf names its card. */
interface Tree { card: number, dir: number, f: number[], kids: Tree[] }

function place(t: Tree, x: number, y: number, w: number, h: number, gap: number, out: Box[]): void {
  if (!t.kids.length) { out[t.card] = { x, y, w, h }; return }
  const free = (t.dir === SIDE_BY_SIDE ? w : h) - gap * (t.kids.length - 1)
  let at = t.dir === SIDE_BY_SIDE ? x : y
  for (let k = 0; k < t.kids.length; k++) {
    const size = free * t.f[k]
    if (t.dir === SIDE_BY_SIDE) place(t.kids[k], at, y, size, h, gap, out)
    else place(t.kids[k], x, at, w, size, gap, out)
    at += size + gap
  }
}

// ── the arrangement ──────────────────────────────────────────────────────────

// What a mark is worth, beside the 1 for a stage that shows something everywhere.
const COVER = 0.5                      // the boxes cover the stage, also the room under the corner
const FAIR = 0.35                      // each card about its share
const EVEN = 0.2                       // the white around a card the same on all sides
const EQUAL = 0.3                      // pictures of one shape: one size
const CALM = 0.5, HELD = 4             // cards stay where they are; the one he has his hand on much more so
const SIDE = 0.5, WRONG = 3            // his wish: where; a card that is not on that side at all
const MIDDLE = 0.05                    // so near to the middle is on no side
const SIZE = 2                         // and how large (largePart, SMALL_PART)
const SCROLLED = 0.2, HIDDEN = 0.6     // a short text that does not show whole; a question whose buttons do not show
const SQUEEZED = 0.5                   // a table as far as it is narrower than it likes, a long text in a low box, a picture in a strip
const KEEP = 0.08                      // the same cards change their boxes only for one that is better by this
const FIRST = [80, 80, 80, 80, 80, 48, 24, 12]    // so many of the best are fine-tuned: with few cards there is time for more
const EACH = 6                         // so many of the best of each part of the stage are tried together
const TUNE = [0.1, 0.05, 0.025, 0.0125]
const EASIER = [1, 0.75, 0.5, 0]       // too many cards for the smallest box: the smallest gets smaller

const ALIKE = 0.05                     // pictures of one shape
const OTHER_SIZE = 0.25                // from here on it is another size
const alike = (a: Tile, b: Tile): boolean =>
  a.kind === 'picture' && b.kind === 'picture' && !a.size && !b.size && Math.abs((a.aspect ?? 0) - (b.aspect ?? 0)) <= ALIKE * (a.aspect ?? 1)
const apart = (a: number, b: number): number => 1 - Math.min(a, b) / Math.max(a, b)

/** The parts of the stage the cards may use: all of it, or what the corner leaves (two ways). */
function regionsOf(room: Room, gap: number): Box[][] {
  const { w, h, corner } = room
  if (!corner || corner.w <= 0 || corner.h <= 0) return [[{ x: 0, y: 0, w, h }]]
  const left = w - corner.w - gap, below = corner.h + gap
  return [
    [{ x: 0, y: 0, w: left, h }],
    [{ x: 0, y: 0, w: left, h }, { x: w - corner.w, y: below, w: corner.w, h: h - below }],
    [{ x: 0, y: 0, w: left, h: corner.h }, { x: 0, y: below, w, h: h - below }],
  ].map(list => list.filter(r => r.w > 0 && r.h > 0))
}

interface Part { region: Box, cards: number[] }
interface Trial { parts: { region: Box, tree: Tree }[], marks: number }

class Table {
  tiles: readonly Tile[]
  room: Room
  sizes: Sizes
  was: Arrangement | null
  area: number
  shares: number[]
  /** a text whose share holds all of it, at least with its normal letters */
  short: boolean[]
  /** the pictures of one shape, where there are two or more */
  groups: number[][]
  easier = 1

  constructor(tiles: readonly Tile[], room: Room, sizes: Sizes, was: Arrangement | null) {
    this.tiles = tiles
    this.room = room
    this.sizes = sizes
    this.was = was
    this.area = Math.max(1, room.w * room.h - (room.corner ? room.corner.w * room.corner.h : 0))
    this.shares = sharesOf(tiles, room, this.area)
    this.short = tiles.map((t, i) => t.kind === 'text' && !!t.need?.length && roomOf(t, 1) <= this.shares[i])
    this.groups = tiles.map((t, i) => (tiles.findIndex(o => alike(o, t)) === i ? tiles.map((_, j) => j).filter(j => alike(t, tiles[j])) : []))
      .filter(g => g.length > 1)
  }

  /** One card's marks in this box; null when the box is too small. */
  marks(i: number, b: Box): number | null {
    const t = this.tiles[i], { w: W, h: H } = this.room
    if (b.w < this.sizes.minW * this.easier || b.h < this.sizes.minH * this.easier || b.w <= 0 || b.h <= 0) return null
    const used = usedIn(t, b.w, b.h), wide = used.w / b.w, high = used.h / b.h
    const part = this.shares[i] / this.area
    const r = (t.kind === 'picture' ? used.w * used.h : b.w * b.h) / this.shares[i]
    let m = (used.w * used.h * used.worth + COVER * b.w * b.h) / this.area
      + part * (FAIR * Math.min(r, 1 / r) + EVEN * Math.min(wide, high) / Math.max(wide, high))
    if (used.cut && (t.whole || this.short[i])) m -= t.whole ? HIDDEN : SCROLLED
    m -= SQUEEZED * (1 - used.enough)
    const cx = (b.x + b.w / 2) / W, cy = (b.y + b.h / 2) / H
    const old = this.was?.boxes.get(t.id)
    if (old) {
      const then = this.was!.room
      const away = Math.abs(cx - (old.x + old.w / 2) / then.w) + Math.abs(cy - (old.y + old.h / 2) / then.h)
      m -= CALM * part * away * (t.held ? HELD : 1)
    }
    if (t.side) {
      const off = t.side === 'left' ? cx : t.side === 'right' ? 1 - cx : t.side === 'top' ? cy : 1 - cy      // 0.5 = the middle
      m -= SIDE * off + (off > 0.5 - MIDDLE ? WRONG : 0)
    }
    const has = b.w * b.h / this.area
    if (t.size === 'large') m -= SIZE * Math.max(0, 1 - has / largePart(this.tiles.length))
    // From a very large box the way down counts too, or "smaller" would change nothing there.
    else if (t.size === 'small') m -= SIZE * (Math.max(0, 1 - SMALL_PART / has) + Math.max(0, has - 2 * SMALL_PART))
    return m
  }

  /** Pictures of one shape: the part of their pairs that has two sizes. 0 = all the same, box and picture; one large
   *  and two small ones are better than three sizes. */
  unequal(boxes: readonly Box[], cards: readonly number[]): number {
    let off = 0
    for (const group of this.groups) {
      const here = group.filter(i => cards.includes(i))
      if (here.length < 2) continue
      const box = here.map(i => boxes[i].w * boxes[i].h)
      const seen = here.map((i) => { const used = usedIn(this.tiles[i], boxes[i].w, boxes[i].h); return used.w * used.h })
      let pairs = 0, differ = 0
      for (let a = 0; a < here.length; a++) {
        for (let b = a + 1; b < here.length; b++) {
          pairs++
          differ += Math.min(1, Math.max(apart(box[a], box[b]), apart(seen[a], seen[b])) / OTHER_SIZE)
        }
      }
      off += differ / pairs
    }
    return off
  }

  /** The marks of a whole trial; null when a box is too small. */
  total(parts: Trial['parts'], cards: readonly number[]): { marks: number, boxes: Box[] } | null {
    const boxes: Box[] = []
    for (const { region: r, tree } of parts) place(tree, r.x, r.y, r.w, r.h, this.sizes.gap, boxes)
    return this.of(boxes, cards)
  }

  of(boxes: Box[], cards: readonly number[]): { marks: number, boxes: Box[] } | null {
    let marks = 0
    for (const i of cards) {
      const m = this.marks(i, boxes[i])
      if (m === null) return null
      marks += m
    }
    return { marks: marks - EQUAL * this.unequal(boxes, cards), boxes }
  }

  /** The best cuts of one region for these cards, each part as big as its cards' shares, as far as their smallest boxes allow. */
  cuts(part: Part, keep: number): { tree: Tree, marks: number }[] {
    const { region: r, cards } = part
    const upTo = [0]
    for (const i of cards) upTo.push(upTo[upTo.length - 1] + this.shares[i])
    const boxes: Box[] = []
    const { gap, minW, minH } = this.sizes
    // So wide, or so high, is a part at least.
    const least = (n: number, dir: number) => n * (dir === SIDE_BY_SIDE ? minW : minH) * this.easier + (n - 1) * gap
    const fits = (c: Cut) => least(c.across, SIDE_BY_SIDE) <= r.w && least(c.down, STACKED) <= r.h
    /** The parts of a cut in this room: as wide, or as high, as this. */
    const sizesOf = (c: Cut, w: number, h: number): number[] => {
      const side = c.dir === SIDE_BY_SIDE
      const free = (side ? w : h) - gap * (c.kids.length - 1), all = upTo[c.b] - upTo[c.a]
      const size = c.kids.map(k => free * (upTo[k.b] - upTo[k.a]) / all)
      const low = c.kids.map(k => least(side ? k.across : k.down, c.dir))
      return size.some((x, i) => x < low[i]) ? divide(free, size, low) : size
    }
    // The most the cards from here on can still add to the marks beside what their boxes show.
    const more = [0]
    for (let k = cards.length - 1; k >= 0; k--) more.unshift(more[0] + (FAIR + EVEN) * this.shares[cards[k]] / this.area)
    const top: { cut: Cut, marks: number }[] = []
    // As `place`, without building the tree; false as soon as a card's box is too small, or this cut can no longer
    // be one of the best: not even if all the room that is left were filled.
    let marks = 0, left = 0
    const walk = (c: Cut, x: number, y: number, w: number, h: number): boolean => {
      if (!c.kids.length) {
        const i = cards[c.a]
        const b = { x, y, w, h }
        const m = this.marks(i, b)
        if (m === null) return false
        boxes[i] = b
        marks += m
        left -= w * h
        return top.length < keep || marks + (1 + COVER) * left / this.area + more[c.a + 1] > top[keep - 1].marks
      }
      const side = c.dir === SIDE_BY_SIDE, size = sizesOf(c, w, h)
      let at = side ? x : y
      for (let k = 0; k < size.length; k++) {
        if (!(side ? walk(c.kids[k], at, y, size[k], h) : walk(c.kids[k], x, at, w, size[k]))) return false
        at += size[k] + gap
      }
      return true
    }
    for (const cut of cutsFor(cards.length)) {
      marks = 0
      left = r.w * r.h
      if (!fits(cut) || !walk(cut, r.x, r.y, r.w, r.h)) continue
      marks -= EQUAL * this.unequal(boxes, cards)
      insert(top, { cut, marks }, keep)
    }
    const treeOf = (c: Cut, w: number, h: number): Tree => {
      if (!c.kids.length) return { card: cards[c.a], dir: c.dir, f: [], kids: [] }
      const side = c.dir === SIDE_BY_SIDE, size = sizesOf(c, w, h)
      const free = (side ? w : h) - gap * (size.length - 1)
      return { card: -1, dir: c.dir, f: size.map(x => x / free), kids: c.kids.map((k, i) => (side ? treeOf(k, size[i], h) : treeOf(k, w, size[i]))) }
    }
    return top.map(t => ({ tree: treeOf(t.cut, r.w, r.h), marks: t.marks }))
  }

  /** Moves the lines between the boxes, as long as it helps. */
  tune(trial: Trial, cards: readonly number[]): { marks: number, boxes: Box[] } | null {
    let now = this.total(trial.parts, cards)
    const nodes: Tree[] = []
    const walk = (t: Tree): void => { if (t.kids.length) { nodes.push(t); t.kids.forEach(walk) } }
    trial.parts.forEach(p => walk(p.tree))
    for (const step of TUNE) {
      for (let round = 0; round < 3; round++) {
        let better = false
        for (const node of nodes) {
          for (let k = 0; k + 1 < node.f.length; k++) {
            for (const d of [step, -step]) {
              const a = node.f[k], b = node.f[k + 1]
              if (a + d <= 0 || b - d <= 0) continue
              node.f[k] = a + d
              node.f[k + 1] = b - d
              const next = this.total(trial.parts, cards)
              if (next && (!now || next.marks > now.marks + 1e-6)) { now = next; better = true } else { node.f[k] = a; node.f[k + 1] = b }
            }
          }
        }
        if (!better) break
      }
    }
    return now
  }
}

/** Keeps the best `keep`, best first; of two equal ones the first stays first. */
function insert<T extends { marks: number }>(top: T[], one: T, keep: number): void {
  if (top.length === keep && one.marks <= top[keep - 1].marks) return
  let at = top.length
  while (at > 0 && one.marks > top[at - 1].marks) at--
  top.splice(at, 0, one)
  if (top.length > keep) top.pop()
}

const SLOTS = 6                        // up to so many cards a new one is tried between all the others

/** The orders worth trying: as they stand, with a new card at any place between them; as they appeared; and the
 *  heavy ones first. */
function ordersOf(tiles: readonly Tile[], was: Arrangement | null): number[][] {
  const all = tiles.map((_, i) => i)
  const kind = (i: number) => (tiles[i].kind === 'picture' ? 0 : tiles[i].kind === 'page' ? 1 : 2)
  const at = (i: number) => was?.boxes.get(tiles[i].id)
  const byRow = (i: number) => at(i)!.y + at(i)!.x / 10000, byColumn = (i: number) => at(i)!.x + at(i)!.y / 10000
  const here = all.filter(at), fresh = all.filter(i => !at(i))
  const lists: number[][] = []
  if (here.length) {
    const columns = [...here].sort((a, b) => byColumn(a) - byColumn(b)), rows = [...here].sort((a, b) => byRow(a) - byRow(b))
    lists.push([...columns, ...fresh], [...rows, ...fresh])
    if (fresh.length && tiles.length <= SLOTS) {
      for (let k = 0; k < here.length; k++) lists.push([...columns.slice(0, k), ...fresh, ...columns.slice(k)])
    }
  }
  // With so many cards every order takes its time, and there is one they stand in.
  if (!here.length || tiles.length <= SLOTS + 1) lists.push(all, [...all].sort((a, b) => kind(a) - kind(b) || tiles[b].weight - tiles[a].weight || a - b))
  // To bring one card to a side the others may have to change places.
  if (tiles.length <= SLOTS && tiles.some(t => t.side)) lists.push(...lists.slice(0, here.length ? 2 : 1).map(l => [...l].reverse()))
  // "To the left" and "on top" come first in every order, "to the right" and "below" last.
  const side = (i: number) => (!tiles[i].side ? 1 : tiles[i].side === 'left' || tiles[i].side === 'top' ? 0 : 2)
  const out: number[][] = []
  for (const list of lists) {
    const order = list.map((i, k) => ({ i, k })).sort((a, b) => side(a.i) - side(b.i) || a.k - b.k).map(o => o.i)
    if (!out.some(o => o.join() === order.join())) out.push(order)
  }
  return out
}

/** Whole pixels: the edges are rounded, so two boxes never overlap and no line opens between them. */
const whole = (b: Box): Box => {
  const x = Math.round(b.x), y = Math.round(b.y)
  return { x, y, w: Math.round(b.x + b.w) - x, h: Math.round(b.y + b.h) - y }
}

const sameRoom = (a: Room, b: Room): boolean =>
  a.w === b.w && a.h === b.h && (a.corner?.w ?? 0) === (b.corner?.w ?? 0) && (a.corner?.h ?? 0) === (b.corner?.h ?? 0)

/**
 * The boxes of these cards.
 *   tiles   in the order they appeared
 *   was     how they stand now (null: nothing yet)
 */
export function arrange(tiles: readonly Tile[], room: Room, sizes: Sizes = LARGE, was: Arrangement | null = null): Arrangement {
  const boxes = new Map<string, Box>()
  if (!tiles.length || room.w <= 0 || room.h <= 0) return { boxes, under: false, room }
  const table = new Table(tiles, room, sizes, was)
  const cards = tiles.map((_, i) => i)
  const orders = ordersOf(tiles, was)
  const regions = regionsOf(room, sizes.gap)
  const first = FIRST[Math.min(tiles.length, FIRST.length - 1)]

  let best: { marks: number, boxes: Box[], under: boolean } | null = null
  for (const easier of EASIER) {
    table.easier = easier
    const top: (Trial & { under: boolean })[] = []
    const known = new Map<string, { tree: Tree, marks: number }[]>()
    const cutsOf = (region: Box, list: number[], name: string, parts: number) => {
      const key = `${name}|${list.join()}`
      let got = known.get(key)
      if (!got) { got = table.cuts({ region, cards: list }, parts === 1 ? first : EACH); known.set(key, got) }
      return got
    }
    regions.forEach((parts, r) => {
      for (const order of orders) {
        if (parts.length === 1) {
          for (const c of cutsOf(parts[0], order, `${r}0`, 1)) {
            insert(top, { parts: [{ region: parts[0], tree: c.tree }], marks: c.marks, under: false }, first)
          }
          continue
        }
        for (let k = 1; k < order.length; k++) {
          for (const a of cutsOf(parts[0], order.slice(0, k), `${r}0`, 2)) {
            for (const b of cutsOf(parts[1], order.slice(k), `${r}1`, 2)) {
              insert(top, { parts: [{ region: parts[0], tree: a.tree }, { region: parts[1], tree: b.tree }], marks: a.marks + b.marks, under: true }, first)
            }
          }
        }
      }
    })
    for (const trial of top) {
      const copy = (t: Tree): Tree => ({ ...t, f: [...t.f], kids: t.kids.map(copy) })
      const got = table.tune({ marks: 0, parts: trial.parts.map(p => ({ region: p.region, tree: copy(p.tree) })) }, cards)
      if (got && (!best || got.marks > best.marks + 1e-9)) best = { ...got, under: trial.under }
    }
    if (best) break
  }
  if (!best) return { boxes, under: false, room }
  // The same cards in the same room: they stay, unless this is clearly better.
  if (was && was.boxes.size === tiles.length && sameRoom(was.room, room) && tiles.every(t => was.boxes.has(t.id))) {
    table.easier = 1
    const stay = table.of(tiles.map(t => was.boxes.get(t.id)!), cards)
    if (stay && best.marks <= stay.marks + KEEP) return was
  }
  tiles.forEach((t, i) => boxes.set(t.id, whole(best.boxes[i])))
  return { boxes, under: best.under, room }
}
