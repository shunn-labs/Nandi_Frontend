// Where windows go (lib/tiling.js): every window gets a place, and then takes only what it needs of it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { FIT_WIDTH, HEAD, MIN_W, fitOf, fitRect, layoutTiles, tileSpec } from './tiling.js'

const STAGE = { w: 1400, h: 780 }
const whole = { x: 0, y: 0, w: STAGE.w, h: STAGE.h }

test('what each window is sized by', () => {
  assert.deepEqual(fitOf({ type: 'vision', kind: 'media' }), { mode: 'media' })
  assert.deepEqual(fitOf({ type: 'vision', kind: 'compact' }), { mode: 'content', w: FIT_WIDTH.audio })
  assert.deepEqual(fitOf({ type: 'vision', kind: 'doc' }), { mode: 'fill' })          // a PDF keeps its place
  assert.deepEqual(fitOf({ type: 'answer', kind: 'doc' }), { mode: 'content', w: 640 })
  assert.deepEqual(fitOf({ type: 'prompt', kind: 'panel' }), { mode: 'content', w: 480 })
  assert.deepEqual(fitOf({ type: 'notification', kind: 'panel' }), { mode: 'content', w: 460 })
  assert.deepEqual(fitOf({ type: 'dak', kind: 'doc' }), { mode: 'fill' })
  assert.deepEqual(fitOf(null), { mode: 'fill' })
})

test('a phone (9:16) video is tall and narrow, with no black bars', () => {
  const r = fitRect(whole, { mode: 'media' }, { aspect: 9 / 16 })
  assert.equal(r.h, STAGE.h)
  assert.ok(Math.abs(r.w - (STAGE.h - HEAD) * 9 / 16) < 1e-6)
  assert.ok(Math.abs((r.w / (r.h - HEAD)) - 9 / 16) < 1e-6)        // the picture's own shape
  assert.ok(r.w < STAGE.w / 3)
  assert.ok(Math.abs(r.x - (STAGE.w - r.w) / 2) < 1e-6)            // in the middle
})

test('a window is never narrower than its title bar needs, so its close button stays', () => {
  // A short place (a row shared with others) would make a phone video 121 px wide.
  const slot = { x: 0, y: 0, w: 450, h: 255 }
  const r = fitRect(slot, { mode: 'media' }, { aspect: 9 / 16 })
  assert.equal(r.w, MIN_W)
  assert.equal(r.h, slot.h)                                          // thin side bars, never taller than its place
  const tiny = fitRect({ x: 0, y: 0, w: 150, h: 255 }, { mode: 'media' }, { aspect: 9 / 16 })
  assert.equal(tiny.w, 150)                                          // a place narrower still is all there is
  const card = fitRect(slot, { mode: 'content', w: 100 }, { need: 90 })
  assert.equal(card.w, MIN_W)
})

test('a 16:9 video or a photo may be large', () => {
  const r = fitRect(whole, { mode: 'media' }, { aspect: 16 / 9 })
  assert.ok(r.w > STAGE.w * 0.9)
  assert.ok(Math.abs((r.w / (r.h - HEAD)) - 16 / 9) < 1e-6)
  const wide = fitRect({ x: 0, y: 0, w: 600, h: 780 }, { mode: 'media' }, { aspect: 16 / 9 })
  assert.equal(wide.w, 600)                                          // bounded by the place's width
  assert.ok(wide.h < 780)
})

test('a card is as big as its content, and never more than its place', () => {
  const short = fitRect(whole, { mode: 'content', w: 480 }, { need: 150 })
  assert.deepEqual([short.w, short.h], [480, 150])
  assert.deepEqual([short.x, short.y], [(STAGE.w - 480) / 2, (STAGE.h - 150) / 2])
  const tall = fitRect(whole, { mode: 'content', w: 640 }, { need: 2000 })
  assert.equal(tall.h, STAGE.h)                                      // scrolls inside beyond that
  const narrow = fitRect({ x: 10, y: 20, w: 300, h: 400 }, { mode: 'content', w: 640 }, { need: 120 })
  assert.equal(narrow.w, 300)
  const unmeasured = fitRect(whole, { mode: 'content', w: 640 }, {})
  assert.equal(unmeasured.h, STAGE.h)
})

test('a document fills its place; nothing known about a picture fills it too', () => {
  assert.deepEqual(fitRect({ x: 5, y: 6, w: 700, h: 500 }, { mode: 'fill' }), { x: 5, y: 6, w: 700, h: 500 })
  assert.deepEqual(fitRect({ x: 5, y: 6, w: 700, h: 500 }, { mode: 'media' }, {}), { x: 5, y: 6, w: 700, h: 500 })
})

test('one window still gets the whole stage as its place', () => {
  const { rects } = layoutTiles([tileSpec({ id: 'a', kind: 'doc' })], STAGE)
  assert.deepEqual(rects.get('a'), whole)
})
