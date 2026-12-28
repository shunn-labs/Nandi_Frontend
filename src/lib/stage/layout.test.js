// Which box each card gets (layout.ts): the rules every arrangement keeps, whatever the cards, and the sets he
// really has on his screen. The exact boxes of a list of cases: layout-cases.json (scripts/layout-cases.mjs), the
// same list for the app's copy in Kotlin.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { COL_GAP, LARGE, UNEVEN, arrange, lettersIn, seenIn, sharesOf } from './layout.ts'
import { TILES, casesText, dice, randomTile } from './layoutCases.js'

const BIG = { w: 1888, h: 896 }                                  // the stage on a 21-inch screen (1920 × 1080)
const SMALL = { w: 1248, h: 616 }                                // on a laptop (1280 × 800)
const CORNER = { w: 420, h: 305 }                                // the Nandi box
const TABLET = { gap: 10, minW: 260, minH: 150 }

const tiles = (...kinds) => kinds.map((k, i) => ({ id: `${k}${i}`, ...TILES[k] }))
const area = (b) => b.w * b.h
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
const cornerOf = ({ w, corner }) => corner && { x: w - corner.w, y: 0, w: corner.w, h: corner.h }

/** What every arrangement keeps. → how much of the stage it fills */
function check(cards, room, sizes, plan, what) {
  const boxes = cards.map(t => plan.boxes.get(t.id))
  assert.ok(boxes.every(Boolean) && plan.boxes.size === cards.length, `${what}: every card has one box`)
  const corner = cornerOf(room)
  for (const [i, b] of boxes.entries()) {
    assert.ok([b.x, b.y, b.w, b.h].every(Number.isInteger), `${what}: whole pixels`)
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= room.w && b.y + b.h <= room.h && b.w > 0 && b.h > 0, `${what}: inside the stage ${JSON.stringify(b)}`)
    if (corner) assert.equal(overlap(b, corner), 0, `${what}: not under the Nandi box`)
    for (const other of boxes.slice(i + 1)) assert.equal(overlap(b, other), 0, `${what}: no card over another`)
  }
  // The Nandi box runs down the whole side when no card stands under it (hooks/useTalkCorner.js).
  const taken = corner ? corner.w * (plan.under ? corner.h : room.h) : 0
  return (boxes.reduce((a, b) => a + area(b), 0) + taken) / (room.w * room.h)
}

test('any cards on any stage: one box each, nothing over anything, the stage filled', () => {
  const roll = dice(7)
  for (let round = 0; round < 160; round++) {
    const n = 1 + roll(6)
    const cards = Array.from({ length: n }, (_, i) => randomTile(roll, `c${i}`))
    const tablet = roll(4) === 0
    const base = tablet ? [{ w: 1160, h: 660 }, { w: 780, h: 1000 }][roll(2)] : [BIG, SMALL, { w: 1600, h: 700 }][roll(3)]
    const room = roll(2) && !tablet ? { ...base, corner: CORNER } : base
    const sizes = tablet ? TABLET : LARGE
    const what = `round ${round}, ${n} cards`
    const plan = arrange(cards, room, sizes)
    const filled = check(cards, room, sizes, plan, what)
    assert.ok(filled >= (n > 1 ? 0.93 : 0.9), `${what}: ${Math.round(filled * 100)} % filled`)
    // Six cards have room on all of these: none is smaller than the smallest box.
    for (const b of plan.boxes.values()) assert.ok(b.w >= sizes.minW - 1 && b.h >= sizes.minH - 1, `${what}: ${b.w} × ${b.h} is too small`)
    assert.deepEqual(arrange(cards, room, sizes).boxes, plan.boxes, `${what}: the same cards, the same boxes`)
  }
})

test('eight cards, and more than have room: still one box each', () => {
  const roll = dice(11)
  for (const [n, room] of [[8, BIG], [8, { ...BIG, corner: CORNER }], [8, SMALL], [6, { w: 500, h: 380 }], [3, { w: 210, h: 150 }]]) {
    const cards = Array.from({ length: n }, (_, i) => randomTile(roll, `c${i}`))
    check(cards, room, LARGE, arrange(cards, room), `${n} cards on ${room.w} × ${room.h}`)
  }
})

test('nothing to lay out, or no stage yet: no boxes', () => {
  assert.equal(arrange([], BIG).boxes.size, 0)
  assert.equal(arrange(tiles('answer'), { w: 0, h: 0 }).boxes.size, 0)
})

test('the usual sets show something nearly everywhere, top and bottom too', () => {
  // The share of the stage that shows something (not only is covered by a box).
  const seen = (cards, room) => {
    const plan = arrange(cards, room)
    check(cards, room, LARGE, plan, cards.map(t => t.id).join(' '))
    return cards.reduce((a, t) => { const b = plan.boxes.get(t.id); return a + seenIn(t, b.w, b.h) }, 0) / (room.w * room.h)
  }
  for (const [least, ...set] of [
    [0.8, 'cam', 'answer'], [0.75, 'bigsheet', 'answer'], [0.8, 'cam', 'answer', 'job'], [0.8, 'cam', 'cam', 'answer'],
    [0.8, 'cam', 'sheet', 'answer', 'job'], [0.8, 'cam', 'sheet', 'answer', 'job', 'allow', 'photo'], [0.74, 'cam', 'cam', 'cam', 'cam'],
  ]) {
    const got = seen(tiles(...set), BIG)
    assert.ok(got >= least, `${set.join(' + ')}: ${Math.round(got * 100)} %`)
  }
})

test('pictures of one shape get one size; of three, two may stand beside a large one', () => {
  const alike = (a, b) => Math.max(a, b) / Math.min(a, b) < 1.06
  for (const [n, room] of [[2, BIG], [3, BIG], [3, SMALL], [4, BIG], [4, SMALL], [4, { ...BIG, corner: CORNER }]]) {
    const plan = arrange(tiles(...Array(n).fill('cam')), room)
    const sizes = [...plan.boxes.values()].map(area).sort((a, b) => a - b)
    const say = `${n} cameras on ${room.w}: ${[...plan.boxes.values()].map(b => `${b.w}×${b.h}`)}`
    if (n === 3) assert.ok(alike(sizes[0], sizes[1]), say)
    else assert.ok(alike(sizes[0], sizes[n - 1]), say)
  }
})

test('eight cards that came one after the other, their texts measured later: no camera ends in a strip', () => {
  const unread = { kind: 'page', weight: 1.6 }                    // a sheet before its text has been measured
  for (const seed of [46, 119, 125, 232, 254, 354]) {
    const roll = dice(seed * 977 + 5)
    const cams = 2 + roll(3)
    const kinds = Array.from({ length: 8 }, (_, i) => (i < cams ? 'cam' : ['sheet', 'sheet', 'sheet', 'answer', 'job'][roll(5)]))
    let stand = [], was = null, seen = null
    const waiting = []
    const go = (h, corner) => { was = arrange(stand, { w: BIG.w, h, corner }, LARGE, seen); if (roll(3)) seen = was }   // painted before the next change, or not
    const read = (id) => { stand = stand.map(t => (t.id === id ? { ...t, ...TILES.sheet } : t)) }
    kinds.forEach((kind, i) => {
      const id = `${kind}${i}`, corner = i > 1 ? CORNER : null
      stand = [...stand, { id, ...(kind === 'sheet' ? unread : TILES[kind]) }]
      if (kind === 'sheet') waiting.push(id)
      go(BIG.h, corner)
      while (waiting.length && roll(2)) { read(waiting.splice(roll(waiting.length), 1)[0]); go(BIG.h, corner) }
    })
    waiting.forEach(read)
    seen = was
    go(BIG.h - 44, CORNER)
    // Two more sheets: the two oldest cards that are no camera go to the row of small ones.
    for (const [i, old] of stand.filter(t => t.kind !== 'picture').slice(0, 2).entries()) {
      stand = [...stand.filter(t => t !== old), { id: `late${i}`, ...TILES.sheet }]
      seen = was
      go(BIG.h - 44, CORNER)
    }
    for (const t of stand.filter(x => x.kind === 'picture')) {
      const b = was.boxes.get(t.id)
      assert.ok(seenIn(t, b.w, b.h) > 0.5 * area(b), `seed ${seed}: ${t.id} stands in ${b.w} × ${b.h}`)
    }
  }
})

test('a question shows all of itself, its buttons too, whatever stands beside it', () => {
  for (const room of [BIG, SMALL, { ...BIG, corner: CORNER }, { ...SMALL, corner: { w: 400, h: 300 } }]) {
    for (const set of [['allow'], ['allow', 'cam'], ['long', 'allow'], ['cam', 'answer', 'allow'], ['cam', 'sheet', 'answer', 'allow']]) {
      const cards = tiles(...set)
      const t = cards.find(c => c.whole)
      const b = arrange(cards, room).boxes.get(t.id)
      assert.equal(lettersIn(t, b.w, b.h).scrolls, false, `${set.join(' + ')} on ${room.w} × ${room.h}: ${b.w} × ${b.h}`)
    }
  }
})

test('a table is not squeezed while there is room for it', () => {
  for (const set of [['sheet', 'answer'], ['cam', 'sheet'], ['bigsheet', 'cam'], ['bigsheet', 'answer'], ['cam', 'sheet', 'answer', 'job'], ['cam', 'sheet', 'answer', 'job', 'allow', 'photo']]) {
    const cards = tiles(...set)
    const t = cards.find(c => c.rigid)
    const b = arrange(cards, BIG).boxes.get(t.id)
    assert.ok(b.w - t.trimW >= t.line, `${set.join(' + ')}: ${b.w} px for a table of ${t.line}`)
  }
})

test('calm: the same cards keep their boxes; a changed text moves nothing by itself', () => {
  const cards = tiles('cam', 'sheet', 'answer')
  const first = arrange(cards, BIG)
  assert.equal(arrange(cards, BIG, LARGE, first), first, 'the very same arrangement')
  const longer = cards.map(t => (t.id === 'answer2' ? { ...t, need: [{ w: 600, h: 200 }] } : t))
  assert.equal(arrange(longer, BIG, LARGE, first), first, 'ten pixels more text')
  assert.notEqual(arrange(cards, { ...BIG, h: 700 }, LARGE, first), first, 'another stage: laid out again')
})

test('calm: a new card leaves the others about where they are', () => {
  let was = null
  const set = tiles('cam', 'answer', 'sheet', 'job', 'photo')
  for (let n = 1; n <= set.length; n++) {
    const now = arrange(set.slice(0, n), BIG, LARGE, was)
    if (was && n > 2) {
      let off = 0
      for (const [id, b] of was.boxes) {
        const a = now.boxes.get(id)
        off += Math.abs(a.x + a.w / 2 - b.x - b.w / 2) / BIG.w + Math.abs(a.y + a.h / 2 - b.y - b.h / 2) / BIG.h
      }
      assert.ok(off / was.boxes.size < 0.3, `card ${n}: the others moved ${Math.round(off / was.boxes.size * 100)} % of the stage on average`)
    }
    was = now
  }
})

test('the card he has his hand on moves the least', () => {
  const set = tiles('cam', 'answer', 'sheet')
  const was = arrange(set, BIG)
  const more = [...set, { id: 'new', ...TILES.photo }]
  const middle = (b) => [b.x + b.w / 2, b.y + b.h / 2]
  const away = (plan, id) => { const [ax, ay] = middle(plan.boxes.get(id)), [bx, by] = middle(was.boxes.get(id)); return Math.abs(ax - bx) / BIG.w + Math.abs(ay - by) / BIG.h }
  for (const id of ['cam0', 'answer1', 'sheet2']) {
    const free = away(arrange(more, BIG, LARGE, was), id)
    const held = away(arrange(more.map(t => (t.id === id ? { ...t, held: true } : t)), BIG, LARGE, was), id)
    assert.ok(held <= free + 1e-9 && held < 0.2, `${id}: ${held.toFixed(2)} held, ${free.toFixed(2)} not`)
  }
})

test('his wishes: a side, and a size', () => {
  const set = tiles('cam', 'answer', 'sheet')
  for (const t of set) {
    const at = (side) => { const b = arrange(set.map(o => (o.id === t.id ? { ...o, side } : o)), BIG).boxes.get(t.id); return [(b.x + b.w / 2) / BIG.w, (b.y + b.h / 2) / BIG.h] }
    assert.ok(at('left')[0] < 0.5, `${t.id} to the left`)
    assert.ok(at('right')[0] > 0.5, `${t.id} to the right`)
    assert.ok(at('top')[1] <= 0.5, `${t.id} on top`)
    assert.ok(at('bottom')[1] >= 0.5, `${t.id} below`)
  }
  // The others keep room enough to show what they are.
  const total = BIG.w * BIG.h
  for (const t of [...set, ...tiles('cam', 'sheet', 'answer', 'job').slice(1)]) {
    const all = set.includes(t) ? set : tiles('cam', 'sheet', 'answer', 'job')
    const sized = (size) => arrange(all.map(o => (o.id === t.id ? { ...o, size } : o)), BIG, LARGE, arrange(all, BIG))
    const large = sized('large'), small = sized('small')
    assert.ok(area(large.boxes.get(t.id)) > total * 0.42, `${t.id} large: ${Math.round(area(large.boxes.get(t.id)) / total * 100)} % of the stage`)
    assert.ok(area(small.boxes.get(t.id)) < total * 0.2, `${t.id} small: ${Math.round(area(small.boxes.get(t.id)) / total * 100)} % of the stage`)
    for (const plan of [large, small]) check(all, BIG, LARGE, plan, `${t.id} by his wish`)
  }
})

test('his wishes are always to be seen, whatever stands on the stage: "to the left", "smaller", "larger"', () => {
  const roll = dice(23)
  const rooms = [[BIG, LARGE], [SMALL, LARGE], [{ ...BIG, corner: CORNER }, LARGE], [{ w: 1160, h: 660 }, TABLET], [{ w: 780, h: 1000 }, TABLET]]
  let larger = 0, asked = 0
  for (let round = 0; round < 40; round++) {
    const [room, sizes] = rooms[round % rooms.length]
    const n = 2 + roll(4)
    const cards = Array.from({ length: n }, (_, i) => randomTile(roll, `c${i}`)).map(t => (sizes === TABLET ? { ...t, cols: undefined } : t))
    const was = arrange(cards, room, sizes)
    const all = room.w * room.h - (room.corner ? room.corner.w * room.corner.h : 0)
    const wish = (t, more) => arrange(cards.map(o => (o.id === t.id ? { ...o, ...more } : o)), room, sizes, was).boxes.get(t.id)
    for (const t of cards) {
      const what = `round ${round}, ${t.id} of ${n} on ${room.w} × ${room.h}`
      const left = wish(t, { side: 'left' }), right = wish(t, { side: 'right' })
      assert.ok(left.x + left.w / 2 < room.w / 2, `${what}: to the left ${JSON.stringify(left)}`)
      assert.ok(right.x + right.w / 2 > room.w / 2, `${what}: to the right ${JSON.stringify(right)}`)
      // From a box that has more than a quarter of the stage there is always a way down.
      const had = area(was.boxes.get(t.id)) / all
      if (had > 0.3) assert.ok(area(wish(t, { size: 'small' })) < 0.9 * had * all, `${what}: smaller, from ${Math.round(had * 100)} %`)
      // Larger: not where a picture fills the height already, or the others have no smaller boxes left.
      if (had < 0.45) { asked++; if (area(wish(t, { size: 'large' })) > 1.12 * had * all) larger++ }
    }
  }
  assert.ok(larger >= 0.95 * asked, `larger: ${larger} of ${asked}`)
})

test('his wish, of two cards: the large one has clearly more than half', () => {
  const total = BIG.w * BIG.h
  for (const names of [['cam', 'answer'], ['sheet', 'answer'], ['cam', 'cam'], ['pdf', 'sheet']]) {
    const set = tiles(...names)
    for (const t of set) {
      const plan = arrange(set.map(o => (o.id === t.id ? { ...o, size: 'large' } : o)), BIG, LARGE, arrange(set, BIG))
      const part = area(plan.boxes.get(t.id)) / total
      assert.ok(part > 0.56 && part < 0.86, `${names.join(' + ')}, ${t.id} large: ${Math.round(part * 100)} % of the stage`)
      check(set, BIG, LARGE, plan, `${t.id} of two`)
    }
  }
})

test('shares: by weight, and what a short text cannot use goes to the others', () => {
  const total = BIG.w * BIG.h
  const sum = (list) => list.reduce((a, b) => a + b, 0)
  for (const set of [['pdf', 'pdf'], ['cam', 'note'], ['note', 'note'], ['cam', 'answer', 'job', 'pdf'], ['cam']]) {
    const got = sharesOf(tiles(...set), BIG, total)
    assert.ok(Math.abs(sum(got) - total) < 1, `${set.join(' + ')}: all of the stage is given away`)
  }
  assert.deepEqual(sharesOf(tiles('pdf', 'pdf'), BIG, total), [total / 2, total / 2])
  const [cam, note] = sharesOf(tiles('cam', 'note'), BIG, total)
  assert.ok(cam > note * 2, 'a note leaves its room to the camera')
})

// ── the letters of a text ──────────────────────────────────────────────────
const text = (more) => ({ id: 't', kind: 'text', weight: 1, need: [{ w: 600, h: 200 }], line: 760, narrow: 280, grow: 1.6, trimW: 34, trimH: 58, ...more })
/** How high it stands in the box, in px, as the page would draw it. */
const high = (t, l) => { const n = t.need[0]; return t.rigid ? n.h * l.s : n.h * (0.3 + 0.7 * n.w / l.col) / l.cols * (l.cols > 1 ? UNEVEN : 1) * l.s }

test('letters grow with the box, in steps, up to the largest', () => {
  const t = text()
  let was = 0
  for (const h of [260, 300, 400, 500, 700, 900]) {
    const l = lettersIn(t, 900, h)
    assert.ok(l.s >= was && l.s <= 1.6 + 1e-9, `${h} px high: × ${l.s}`)
    assert.ok(Math.abs(l.s * 20 - Math.round(l.s * 20)) < 1e-9, 'steps of 0.05')
    assert.ok(!l.scrolls && high(t, l) <= h - 58 + 1, 'and it fits')
    was = l.s
  }
  assert.equal(lettersIn(t, 1800, 900).s, 1.6)
  assert.ok(lettersIn(t, 1800, 900).col <= 760, 'its lines get no longer than reads well')
})

test('a longer text scrolls, in one column, with lines no shorter than they need be', () => {
  const l = lettersIn(text({ need: [{ w: 600, h: 3000 }] }), 700, 500)
  assert.deepEqual([l.scrolls, l.cols], [true, 1])
  assert.ok(l.col * l.s <= 700 - 34 + 1e-9)
  // Room beside it: a little larger letters while it scrolls anyway.
  assert.equal(lettersIn(text({ need: [{ w: 600, h: 9000 }] }), 1800, 500).s, 1.25)
  // One that nearly fits shows as much of itself as it can.
  assert.equal(lettersIn(text({ need: [{ w: 600, h: 600 }] }), 1800, 500).s, 1)
})

test('columns: only for a text that is long enough, and only where its lines stay wide enough', () => {
  const long = text({ need: [{ w: 700, h: 1100 }], cols: 3 })
  const wide = lettersIn(long, 1800, 640)
  assert.ok(wide.cols >= 2 && !wide.scrolls, `${wide.cols} columns`)
  assert.ok(wide.col >= long.narrow && (wide.col * wide.cols + COL_GAP * (wide.cols - 1)) * wide.s <= 1800 - 34 + 1e-6, 'they fit side by side')
  assert.equal(lettersIn(text({ cols: 3 }), 1800, 640).cols, 1, 'a short text stays in one')
  assert.equal(lettersIn(long, 640, 640).cols, 1, 'no room for two')
  // What was measured in two columns says more about two columns than what was measured in one.
  const measured = text({ cols: 2, need: [{ w: 700, h: 1100 }, { w: 700, h: 1500, cols: 2 }] })
  assert.ok(lettersIn(measured, 1600, 900).s <= lettersIn(text({ cols: 2, need: [{ w: 700, h: 1100 }] }), 1600, 900).s)
})

test('a table: its letters grow only while all of its own width fits', () => {
  const t = { ...TILES.sheet, id: 's' }
  const l = lettersIn(t, 34 + t.line * 1.3, 2000)
  assert.ok(Math.abs(l.s - 1.3) < 1e-9 && Math.abs(l.col - t.line) < 1e-6, `× ${l.s}`)
  const squeezed = lettersIn(t, 34 + t.line * 0.8, 2000)
  assert.deepEqual([squeezed.s, squeezed.cols], [1, 1])
})

// ── the shared list ────────────────────────────────────────────────────────
test('the boxes of the shared cases are these (npm run layout-cases writes them anew)', () => {
  const saved = readFileSync(new URL('./layout-cases.json', import.meta.url), 'utf8')
  assert.equal(casesText(), saved, 'layout.ts gives other boxes than layout-cases.json: look at the pictures, then write it anew')
  assert.ok(JSON.parse(saved).cases.length >= 30)
})
