// What stands on the stage of a page, and what is wrong with it.
import { sleep } from './lib.mjs'

/** The stage, its open cards and the Nandi box, in page px, once nothing glides any more. */
export async function look(c) {
  let v, was = ''
  for (let i = 0; i < 50; i++) {
    v = await now(c)
    const is = JSON.stringify(v)
    if (!v.glides && is === was) return v
    was = is
    await sleep(120)
  }
  return v
}
const now = (c) => c.page.evaluate(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } }
  const shown = (e) => { const cs = getComputedStyle(e); return cs.display !== 'none' && cs.visibility !== 'hidden' }
  const wins = [...document.querySelectorAll('[data-win]')].filter(e => shown(e) && !e.matches('.win--min, .win--leaving'))
  const dock = document.querySelector('.talk-dock')
  const tray = document.querySelector('.stage__tray')
  // A busy PC paints seldom: two equal looks do not say that a card has arrived, its animation does.
  const glides = document.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity
    && a.effect.target?.closest('[data-win], .talk-dock'))
  return {
    glides,
    stage: box(document.querySelector('.stage')),
    talk: dock && dock.offsetHeight > 30 ? box(dock) : null,
    tray: tray ? box(tray) : null,
    cards: wins.map(e => {
      const fit = e.querySelector('.fit--on'), s = fit?.parentElement
      return { title: e.querySelector('.win__title').textContent, ...box(e), s: fit ? Number(fit.style.zoom) : 0, cols: fit ? Number(fit.style.columnCount) || 1 : 0,
        scrolls: !!s && s.scrollHeight > s.clientHeight + 1, wide: !!s && s.scrollWidth > s.clientWidth + 1 }
    }),
  }
})
const over = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
/** What is wrong with it: cards over each other, over the Nandi box, over the small ones, outside the stage; and how much is filled. */
export function judge({ stage, talk, tray, cards }) {
  const bad = []
  cards.forEach((a, i) => {
    if (a.x < stage.x - 1 || a.y < stage.y - 1 || a.x + a.w > stage.x + stage.w + 1 || a.y + a.h > stage.y + stage.h + 1) bad.push(`${a.title} is outside`)
    if (talk && over(a, talk) > 4) bad.push(`${a.title} is under the Nandi box`)
    if (tray && over(a, tray) > 4) bad.push(`${a.title} is over the small cards`)
    for (const b of cards.slice(i + 1)) if (over(a, b) > 4) bad.push(`${a.title} is over ${b.title}`)
  })
  const free = stage.w * stage.h - (talk ? over(talk, stage) : 0) - (tray ? stage.w * 44 : 0)
  return { bad, filled: cards.reduce((a, c) => a + c.w * c.h, 0) / free }
}
export const card = (v, title) => v.cards.find(c => c.title.includes(title))
export const same = (a, b, by = 2) => a && b && ['x', 'y', 'w', 'h'].every(k => Math.abs(a[k] - b[k]) <= by)
