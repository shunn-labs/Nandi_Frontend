// ═══════════════════════════════════════════════════════════
//  stage/layoutCases.js  –  the shared cases of the layout (tests only)
//
//  layout-cases.json says which boxes must come out for some thirty sets of
//  cards. The app's copy of layout.ts in Kotlin is tested with the same file, so
//  a tablet lays its cards out like the web page.
//
//    npm run layout-cases               writes src/lib/stage/layout-cases.json anew
//    npm run layout-cases -- <app>      and its copy in the app's working copy
//
//  A case is a row of steps; each step is laid out from the one before it.
//
//  Plain logic, no browser and no files.
// ═══════════════════════════════════════════════════════════

import { LARGE, arrange, lettersIn } from './layout.ts'

/** The usual cards, as components/Fit.jsx measures them. */
export const TILES = {
  answer: { kind: 'text', weight: 1.2, cols: 3, need: [{ w: 600, h: 190 }], line: 760, narrow: 280, grow: 1.6, trimW: 34, trimH: 58 },
  long: { kind: 'text', weight: 1.2, cols: 3, need: [{ w: 600, h: 900 }], line: 760, narrow: 280, grow: 1.6, trimW: 34, trimH: 58 },
  allow: { kind: 'text', whole: true, weight: 1, need: [{ w: 446, h: 190 }], line: 560, narrow: 280, grow: 1.5, trimW: 34, trimH: 58 },
  job: { kind: 'text', weight: 1, need: [{ w: 446, h: 130 }], line: 640, narrow: 280, grow: 1.4, trimW: 34, trimH: 58 },
  note: { kind: 'text', weight: 1, cols: 2, need: [{ w: 426, h: 110 }], line: 700, narrow: 280, grow: 1.6, trimW: 34, trimH: 58 },
  key: { kind: 'text', whole: true, weight: 0.6, need: [{ w: 406, h: 120 }], line: 480, narrow: 300, grow: 1.4, trimW: 34, trimH: 58 },
  sheet: { kind: 'text', weight: 1.6, need: [{ w: 352, h: 300 }], line: 352, narrow: 352, grow: 1.6, rigid: true, trimW: 34, trimH: 70 },
  bigsheet: { kind: 'text', weight: 1.6, need: [{ w: 900, h: 2400 }], line: 900, narrow: 900, grow: 1.6, rigid: true, trimW: 34, trimH: 70 },
  pdf: { kind: 'page', weight: 1.6 },
  dak: { kind: 'page', weight: 1.4 },
  photo: { kind: 'picture', weight: 1.6, aspect: 1.3333, trimW: 2, trimH: 42 },
  tall: { kind: 'picture', weight: 1.6, aspect: 0.5625, trimW: 2, trimH: 42 },
  cam: { kind: 'picture', weight: 1.6, aspect: 1.7778, trimW: 2, trimH: 42 },
}

/** A die that falls the same way every time: roll(n) → 0 … n − 1. */
export function dice(seed) {
  let x = seed
  return (n) => { x = (x * 1103 + 12345) % 65521; return x % n }
}

/** Some card: a usual one, of another size. */
export function randomTile(roll, id) {
  const kinds = Object.keys(TILES)
  const t = { id, ...TILES[kinds[roll(kinds.length)]] }
  if (t.kind === 'picture') return { ...t, aspect: [0.5625, 0.75, 1, 1.3333, 1.7778, 2.4][roll(6)] }
  if (t.kind === 'page') return t
  return { ...t, need: [{ w: t.need[0].w, h: Math.round(t.need[0].h * (4 + roll(16)) / 8) }] }
}

const BIG = { w: 1888, h: 896 }, LAPTOP = { w: 1248, h: 616 }
const CORNER = { w: 420, h: 305 }
const TABLET = { gap: 10, minW: 260, minH: 150 }                   // dp: larger buttons, no columns
const SIDEWAYS = { w: 1160, h: 660 }, UPRIGHT = { w: 780, h: 1000 }

const some = (...kinds) => kinds.map((k, i) => ({ id: `${k}${i + 1}`, ...TILES[k] }))
const oneColumn = (tiles) => tiles.map(({ cols: _, ...t }) => t)
const step = (room, tiles) => ({ room, tiles })
const change = (tiles, id, more) => tiles.map(t => (t.id === id ? { ...t, ...more } : t))

function cases() {
  const out = []
  const add = (name, steps, sizes = LARGE) => out.push({ name, sizes, steps })
  const SETS = [
    ['answer'], ['cam'], ['sheet'], ['cam', 'answer'], ['sheet', 'answer'], ['tall', 'answer'], ['bigsheet', 'cam'], ['long', 'note'],
    ['answer', 'allow'], ['cam', 'answer', 'job'], ['cam', 'cam', 'answer'], ['pdf', 'answer', 'allow'], ['cam', 'cam', 'cam', 'cam'],
    ['cam', 'sheet', 'answer', 'job'], ['photo', 'tall', 'note', 'key'], ['cam', 'sheet', 'answer', 'job', 'allow', 'photo'],
  ]
  for (const set of SETS) {
    const tiles = some(...set)
    // The Nandi box comes and folds again.
    add(`${set.join(' + ')}: large, the Nandi box, large again`, [step(BIG, tiles), step({ ...BIG, corner: CORNER }, tiles), step(BIG, tiles)])
  }
  for (const set of [['cam', 'answer'], ['sheet', 'answer', 'allow'], ['cam', 'sheet', 'answer', 'job']]) {
    add(`${set.join(' + ')}: a laptop with the Nandi box`, [step({ ...LAPTOP, corner: CORNER }, some(...set))])
  }
  for (const set of [['answer'], ['cam', 'answer'], ['tall', 'answer'], ['cam', 'sheet', 'answer'], ['cam', 'cam', 'cam', 'cam'], ['cam', 'sheet', 'answer', 'job', 'allow', 'photo'], ['dak', 'cam']]) {
    const tiles = oneColumn(some(...set))
    add(`${set.join(' + ')}: a tablet sideways, then upright`, [step(SIDEWAYS, tiles), step(UPRIGHT, tiles)], TABLET)
  }
  const five = some('cam', 'answer', 'sheet', 'job', 'allow')
  add('cards coming one by one, then two of them closing', [
    ...five.map((_, i) => step(BIG, five.slice(0, i + 1))), step(BIG, five.filter(t => t.id !== 'answer2')), step(BIG, five.filter(t => t.id === 'cam1' || t.id === 'sheet3')),
  ])
  add('he holds a card while a new one comes', [step(BIG, five.slice(0, 3)), step(BIG, change(five.slice(0, 4), 'answer2', { held: true }))])
  add('a text that changes a little, then a lot', [
    step(BIG, five.slice(0, 2)), step(BIG, change(five.slice(0, 2), 'answer2', { need: [{ w: 600, h: 200 }] })),
    step(BIG, change(five.slice(0, 2), 'answer2', { need: [{ w: 600, h: 800 }, { w: 420, h: 1500, cols: 2 }] })),
  ])
  for (const side of ['left', 'right', 'top', 'bottom']) {
    add(`his wish: the camera ${side}`, [step(BIG, five.slice(0, 3)), step(BIG, change(five.slice(0, 3), 'cam1', { side }))])
  }
  for (const size of ['large', 'small']) {
    add(`his wish: the answer ${size}`, [step(BIG, five.slice(0, 3)), step(BIG, change(five.slice(0, 3), 'answer2', { size }))])
  }
  for (const id of ['cam1', 'answer2']) {
    add(`his wish, of two cards: ${id} large, then to the right`, [step(BIG, five.slice(0, 2)), step(BIG, change(five.slice(0, 2), id, { size: 'large' })),
      step(BIG, change(five.slice(0, 2), id, { size: 'large', side: 'right' }))])
  }
  add('his wish, of two cameras: one large, then small', [step(BIG, some('cam', 'cam')), step(BIG, change(some('cam', 'cam'), 'cam1', { size: 'large' })),
    step(BIG, change(some('cam', 'cam'), 'cam1', { size: 'small' }))])
  add('his wish on a tablet: the sheet large', [step(SIDEWAYS, oneColumn(some('cam', 'answer', 'sheet'))),
    step(SIDEWAYS, change(oneColumn(some('cam', 'answer', 'sheet')), 'sheet3', { size: 'large' }))], TABLET)
  add('too small for the smallest boxes', [step({ w: 500, h: 380 }, five)])
  const roll = dice(3)
  for (let i = 1; i <= 8; i++) {
    const tiles = Array.from({ length: 2 + roll(5) }, (_, k) => randomTile(roll, `c${k + 1}`))
    add(`some cards ${i}`, [step(i % 2 ? BIG : { ...BIG, corner: CORNER }, tiles)])
  }
  return out
}

const round = (v, by) => Math.round(v * by) / by

/** What must come out of each step: the boxes, whether cards stand under the corner, and how the texts stand in them. */
export function runCase({ sizes, steps }) {
  let was = null
  return steps.map(({ room, tiles }) => {
    was = arrange(tiles, room, sizes, was)
    const boxes = {}, letters = {}
    for (const t of tiles) {
      const b = was.boxes.get(t.id)
      boxes[t.id] = [b.x, b.y, b.w, b.h]
      if (t.kind !== 'text') continue
      const l = lettersIn(t, b.w, b.h)
      letters[t.id] = [round(l.s, 100), round(l.col, 10), l.cols, l.scrolls]
    }
    return { boxes, under: was.under, letters }
  })
}

/** The file, one line a step. */
export function casesText() {
  const line = (c) => {
    const want = runCase(c)
    const steps = c.steps.map((s, i) => `   ${JSON.stringify({ ...s, want: want[i] })}`)
    return `  {"name": ${JSON.stringify(c.name)}, "sizes": ${JSON.stringify(c.sizes)}, "steps": [\n${steps.join(',\n')}\n  ]}`
  }
  return `{\n "about": "The boxes of the card layout. Written by npm run layout-cases in Nandi_Frontend (src/lib/stage/layoutCases.js); never by hand.",\n "cases": [\n${cases().map(line).join(',\n')}\n ]\n}\n`
}
