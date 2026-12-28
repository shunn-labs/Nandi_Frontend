// What each type of card is for the layout (looks.ts), and what is kept of the page's measurements.
import test from 'node:test'
import assert from 'node:assert/strict'
import { cardsFor, cornerHeight, cornerStep, tileOf, withNeed } from './looks.ts'

const about = { rigid: false, line: 0, cols: 0, trimW: 34, trimH: 58 }
const item = (type, more) => ({ id: 'x', type, kind: 'doc', ...more })

test('a picture keeps its shape, a file is a page until it is measured, everything else is a text', () => {
  assert.deepEqual(tileOf(item('vision', { kind: 'media', aspect: 1.5 }), undefined, 1.6),
    { id: 'x', weight: 1.6, kind: 'picture', aspect: 1.5, trimW: 2, trimH: 42 })
  assert.equal(tileOf(item('vision'), undefined, 1.6).kind, 'page')
  assert.equal(tileOf(item('dak'), undefined, 1.4).kind, 'page')
  assert.equal(tileOf(item('vision'), { ...about, need: [{ w: 500, h: 300 }] }, 1.6).kind, 'text')
  for (const type of ['answer', 'notification', 'prompt', 'plan', 'memoryPlan', 'jobPlan', 'job', 'key']) {
    assert.equal(tileOf(item(type), undefined, 1).kind, 'text', type)
  }
})

test('everything he has to answer shows whole, and a key too', () => {
  const whole = (type) => !!tileOf(item(type), undefined, 1).whole
  assert.deepEqual(['prompt', 'plan', 'memoryPlan', 'jobPlan', 'key'].map(whole), [true, true, true, true, true])
  assert.deepEqual(['answer', 'notification', 'job'].map(whole), [false, false, false])
})

test('before it is measured, a text is as high as its words say', () => {
  const high = (words) => tileOf(item('answer'), undefined, 1.2, { words }).need[0].h
  assert.ok(high(0) >= 100 && high(400) > high(40) * 2)
})

test('a table: its own width is its line and the least it takes; his wishes go along', () => {
  const t = tileOf(item('vision'), { ...about, need: [{ w: 640, h: 300 }], rigid: true, line: 640 }, 1.6, { held: true, side: 'left', size: 'large' })
  assert.deepEqual([t.rigid, t.line, t.narrow, t.held, t.side, t.size], [true, 640, 640, true, 'left', 'large'])
  assert.equal('words' in t, false)
})

test('measurements: one for each width and number of columns, the highest counts, the last eight stay', () => {
  let m = withNeed(undefined, { w: 500, h: 300 }, about)
  assert.equal(withNeed(m, { w: 500.4, h: 300.6 }, about), m, 'nothing new: the same object')
  assert.equal(withNeed(m, { w: 500, h: 280 }, about), m, 'lower: the higher one still counts')
  m = withNeed(m, { w: 500, h: 320 }, about)
  assert.deepEqual(m.need, [{ w: 500, h: 320 }])
  m = withNeed(m, { w: 500, h: 500, cols: 2 }, about)
  assert.equal(m.need.length, 2, 'two columns of the same width are another thing')
  for (let i = 1; i <= 12; i++) m = withNeed(m, { w: 500 + i * 10, h: 300 }, about)
  assert.equal(m.need.length, 8)
  assert.equal(m.need[7].w, 620)
})

test('measurements: a changed text, or another frame around it, starts anew', () => {
  const m = withNeed(withNeed(undefined, { w: 500, h: 300 }, about), { w: 700, h: 220 }, about)
  assert.deepEqual(withNeed(m, { w: 700, h: 260 }, about, true).need, [{ w: 700, h: 260 }], 'new content')
  assert.deepEqual(withNeed(m, { w: 700, h: 260 }, { ...about, rigid: true, line: 640 }).need, [{ w: 700, h: 260 }], 'it became a table')
  const framed = withNeed(m, { w: 700, h: 220 }, { ...about, trimH: 90 })
  assert.deepEqual([framed.trimH, framed.need.length], [90, 2], 'only its frame changed')
})

test('the corner for the Nandi box: in three steps, and it only grows while the box is up', () => {
  const H = 896
  assert.deepEqual([200, 304, 305, 390, 395, 480, 900].map(need => cornerStep(need, H)), [0, 0, 0, 1, 2, 2, 2])
  assert.equal(cornerStep(200, H, 2), 2)
  assert.deepEqual([0, 1, 2].map(step => cornerHeight(step, H)), [305, 394, 484])
})

test('how many cards stand on a stage: eight on a large one, fewer on a small one, never none', () => {
  assert.deepEqual([[1888, 896], [1248, 616], [900, 420], [310, 200], [100, 100]].map(([w, h]) => cardsFor(w, h)), [8, 8, 4, 1, 1])
})
