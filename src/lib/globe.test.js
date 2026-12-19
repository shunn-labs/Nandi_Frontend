// The globe's colour for Live, its tap, and its place beside the task cards (lib/globe.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { ASIDE_BREAK_PX, TINT_RGB, asidePlace, globeTapAction, liveLight } from './globe.js'

test('the tint: none with Live off (the theme accent), amber while it starts, deep blue asleep, green awake', () => {
  assert.equal(liveLight(null), 'off')
  assert.equal(liveLight({ on: false, listening: true }), 'off')
  assert.equal(liveLight({ on: true, listening: false }), 'connecting')
  assert.equal(liveLight({ on: true, listening: true, asleep: true }), 'asleep')
  assert.equal(liveLight({ on: true, listening: true, asleep: false }), 'awake')
  assert.deepEqual(Object.keys(TINT_RGB).sort(), ['asleep', 'awake', 'connecting'])
  assert.equal(TINT_RGB.off, undefined, 'off has no tint of its own')
  const [ar, ag, ab] = TINT_RGB.awake
  assert.ok(ag > ar && ag > ab, 'awake is green')
  const [sr, sg, sb] = TINT_RGB.asleep
  assert.ok(sb > sr && sb > sg && sb > 150 && sr < 80, 'asleep is a deep blue')
  const [cr, cg, cb] = TINT_RGB.connecting
  assert.ok(cr > cg && cg > cb, 'starting is amber')
})

test('the tap: awake → sleep, asleep → wake, starting → nothing, Live off → the old tap (talk)', () => {
  assert.equal(globeTapAction({ on: true, listening: true, asleep: false }), 'sleep')
  assert.equal(globeTapAction({ on: true, listening: true, asleep: true }), 'wake')
  assert.equal(globeTapAction({ on: true, listening: false }), 'none')
  assert.equal(globeTapAction({ on: false }), 'talk')
})

test('beside the cards on a wide screen: left, smaller, clear of the left edge', () => {
  for (const [w, h] of [[1920, 1000], [1366, 700], [900, 800], [ASIDE_BREAK_PX, 600]]) {
    const p = asidePlace(w, h, 120)
    assert.ok(p.x < w * 0.3, `${w}: on the left (${p.x})`)
    assert.ok(p.x - p.r * 1.5 > 0, `${w}: its glow stays on the screen`)
    assert.ok(p.r >= 36 && p.r <= 84, `${w}: radius ${p.r}`)
    assert.ok(p.y > p.r && p.y < h - 120, `${w}: above the dock (${p.y})`)
    const ringTop = p.y - p.r * 1.3
    const stackTop = Math.min(88, Math.max(40, h * 0.08))
    assert.ok(Math.abs(ringTop - stackTop) <= 12, `${w}: level with the first card (${ringTop} vs ${stackTop})`)
  }
})

test('above the cards on a narrow screen: centred, near the top, small', () => {
  const p = asidePlace(390, 760, 160)
  assert.equal(p.x, 195)
  assert.ok(p.r >= 22 && p.r <= 44)
  assert.ok(p.y < 120, `near the top (${p.y})`)
})
