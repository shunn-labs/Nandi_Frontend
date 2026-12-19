// ═══════════════════════════════════════════════════════════
//  globe.js  –  the globe's colour for Live, and its place beside the task cards
//
//  Plain logic for components/Core.jsx (tests: globe.test.js):
//    liveLight   Live's state, which tints the globe's dots: green while
//                awake, deep blue while asleep, amber while it starts; the
//                theme's own accent with Live off. (No ring or dot any more:
//                the colour is the whole signal.) Tapping the globe wakes or
//                sleeps Live (ChatView). A card waiting for him still turns
//                the globe amber, whatever Live is doing.
//    asidePlace  while task cards take the middle (components/WorkStack.jsx),
//                the globe glides aside: to the left on a wide screen, to the
//                top on a narrow one. WorkStack.css keeps its cards clear of
//                it with the same numbers (--globe-r there).
// ═══════════════════════════════════════════════════════════

/** off | connecting | asleep | awake, from the page's Live state ({on, listening, asleep}). */
export function liveLight(live) {
  if (!live || !live.on) return 'off'
  if (!live.listening) return 'connecting'
  return live.asleep ? 'asleep' : 'awake'
}

/** The globe's tint (r, g, b) for each Live state; none for off (the theme's accent then). */
export const TINT_RGB = {
  connecting: [245, 158, 11],     // amber: starting
  asleep: [29, 78, 216],          // deep blue: resting, says "Hey Nandi" wakes it
  awake: [16, 185, 129],          // green: listening to him
}

/** What the globe's tap does: with Live on and listening it wakes or sleeps Live, else the old tap. */
export function globeTapAction(live) {
  const light = liveLight(live)
  if (light === 'awake') return 'sleep'
  if (light === 'asleep') return 'wake'
  if (light === 'connecting') return 'none'
  return 'talk'
}

/** Narrower than this, the globe goes above the cards instead of beside them. */
export const ASIDE_BREAK_PX = 720

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

/**
 * Where the globe sits in a w × h area while task cards are up; `taken` is the bottom part the
 * dock and captions use. → { x, y, r }
 * Wide: on the left, its light ring level with the top of the first card (the stack's top is
 * the same clamp in WorkStack.css), so the two read as one row: who works, and what.
 */
export function asidePlace(w, h, taken = 0) {
  const usable = Math.max(160, h - (taken > 0 ? taken : 0))
  if (w < ASIDE_BREAK_PX) {
    const r = clamp(w * 0.09, 22, 44)
    return { x: w / 2, y: r * 1.6 + 12, r }
  }
  const r = clamp(Math.min(w * 0.08, usable * 0.13), 36, 84)
  const top = clamp(h * 0.08, 40, 88)
  return { x: Math.max(r * 1.9 + 16, w * 0.17), y: Math.min(top + r * 1.3 + 10, usable - r * 1.4), r }
}
