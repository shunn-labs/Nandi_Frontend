// A long table with its fixed header beside a PDF; reduced motion; the page in a phone's browser. (This Chrome shows no PDF: white.)
import { world, sleep } from './lib.mjs'
import { look, judge } from './stage.mjs'
const w = await world('other')
await Promise.all([(async () => {
  const c = await w.client('a', 1920, 1080, { user: `${w.user}-a` })
  await c.say('csv'); await c.say('pdf'); await sleep(1500)
  let v = await look(c)
  w.check(!judge(v).bad.length && v.cards.length === 2, 'a long table and a PDF', v)
  const head = await c.page.evaluate(() => {
    const t = [...document.querySelectorAll('.fit--on table')].find(x => /Part 12/.test(x.textContent))
    let s = t.parentElement
    while (s && s.scrollHeight <= s.clientHeight + 1) s = s.parentElement
    s.scrollTop = 600
    const th = t.querySelector('th').getBoundingClientRect(), box = s.getBoundingClientRect()
    return { scrolled: s.scrollTop, off: Math.round(th.top - box.top), h: Math.round(th.height) }
  })
  w.check(head.scrolled > 100 && head.off >= -2 && head.off < 12, 'the header of a long table stays on top while it scrolls', head)
  await sleep(200); await c.shot('other_table_pdf')
})(), (async () => {
  const c = await w.client('b', 1280, 800, { user: `${w.user}-b`, scheme: 'light' })
  await c.say('text'); await sleep(900); await look(c); await c.shot('other_text')
  await c.say('answer'); await sleep(900); await look(c); await c.shot('other_text_answer')
})(), (async () => {
  const c = await w.client('c', 1280, 800, { user: `${w.user}-c` })
  await c.page.emulateMedia({ reducedMotion: 'reduce' })
  await c.say('sheet'); await c.say('camera'); await sleep(400)
  const running = await c.page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running' && a.effect.getTiming().duration > 50 && a.effect.getTiming().iterations !== Infinity && a.effect.target?.closest('[data-win]')).length)
  w.check(running === 0, 'reduced motion: nothing glides', running)
  const v = await look(c); w.check(!judge(v).bad.length && judge(v).filled > 0.9, '   and the stage is filled', judge(v))
})(), (async () => {
  const c = await w.client('d', 412, 900, { user: `${w.user}-d`, scheme: 'light' })
  await c.type('answer'); await c.until(() => c.win('Your day')); await c.say('sheet'); await c.say('camera'); await sleep(900); await look(c)
  const over = await c.page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  w.check(over <= 0, 'a phone browser: nothing sticks out at the side', over)
  await c.shot('other_phone')
})()])
await w.end()
