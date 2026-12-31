// Dak's board: numbered boxes that fill the card, pages, one thing alone, and his words for all of it; clearing,
// locking and bringing back done by the brain, and the board loading again.
import { world, sleep } from './lib.mjs'
const w = await world('dak')
const c = await w.client('pc', 1600, 900)

const board = () => c.page.evaluate(() => ({
  boxes: [...document.querySelectorAll('.dak__item:not(.dak__item--alone)')].map(e => ({
    n: Number(e.querySelector('.dak__n')?.textContent), title: e.querySelector('.dak__title')?.textContent || '',
    locked: e.querySelector('.dak__icon[aria-pressed]')?.getAttribute('aria-pressed') === 'true',
    r: (({ x, y, width, height }) => ({ x, y, w: width, h: height }))(e.getBoundingClientRect()),
  })),
  alone: document.querySelector('.dak__item--alone .dak__n')?.textContent || '',
  rows: document.querySelectorAll('.dak__row').length,
  pages: document.querySelector('.dak__pages .dak__count')?.textContent || '',
  back: [...document.querySelectorAll('.dak__foot button')].map(b => b.textContent).find(t => /Bring back/.test(t)) || '',
  grid: (r => r && { w: r.width, h: r.height })(document.querySelector('.dak__grid')?.getBoundingClientRect()),
}))
const reported = async () => (await c.screen())?.dak

await c.say('dak 8')
let r = await c.say('open the dak')
await c.until(async () => (await board()).boxes.length > 0, 5000)
await sleep(400)
let b = await board()
const area = b.boxes.reduce((t, x) => t + x.r.w * x.r.h, 0)
w.check(b.boxes.length >= 2 && b.boxes.length <= 6 && b.boxes.every((x, i) => x.n === i + 1), `"open the Dak": ${b.boxes.length} numbered boxes`, b.boxes.map(x => x.n))
w.check(b.grid && area / (b.grid.w * b.grid.h) > 0.8, `   they fill the card (${Math.round(100 * area / (b.grid.w * b.grid.h))} % of it, gaps counted out)`, b.grid)
w.check(b.pages === `1 / ${Math.ceil(8 / b.boxes.length)}` || (b.boxes.length >= 8 && !b.pages), `   pages instead of a scroll: ${b.pages || 'one page'}`)
let d = await reported()
w.check(d && d.items.length === 8 && d.items.map(x => x.n).join() === '1,2,3,4,5,6,7,8' && d.page === 1, '   the brain hears the board: eight numbers, page 1', d)
await c.shot('dak1-board')

const second = d.items.find(x => x.n === 2)
await c.say('open the second one')
await c.until(async () => (await board()).alone === '2' && (await reported())?.item === second.id)
d = await reported()
w.check(d.item === second.id, '"open the second one": it alone, and the brain knows', d.item)
await c.shot('dak2-alone')
await c.say('show me the next one')
await c.until(async () => (await board()).alone === '3' && (await reported())?.item === d.items.find(x => x.n === 3).id)
w.check((await board()).alone === '3', '"show me the next one": the third one')
await c.say('back to the list')
await c.until(async () => !(await board()).alone && (await reported())?.item === '')
w.check(!(await board()).alone, '"back to the list"')
if ((await board()).pages) {
  await c.say('next page')
  await c.until(async () => (await reported())?.page === 2)
  w.check((await reported()).page === 2, '"next page": page 2')
  await c.say('previous page')
  await c.until(async () => (await reported())?.page === 1)
}

r = await c.say('clear the first and the third')
await c.until(async () => (await reported())?.items.length === 6, 5000)
d = await reported()
w.check(d.items.map(x => x.n).join() === '2,4,5,6,7,8', '"clear the first and the third": gone, and the others keep their numbers', d.items.map(x => x.n))
w.check(/Bring back 2/.test((await board()).back), '   "Bring back 2" is offered', (await board()).back)
await c.say('lock the second one')
await c.until(async () => (await reported())?.items.find(x => x.n === 2)?.locked === true, 5000)
w.check((await reported()).items.find(x => x.n === 2).locked, '"lock the second one": locked')
await c.say('clear the dak')
await c.until(async () => (await reported())?.items.length === 1, 5000)
d = await reported()
w.check(d.items.length === 1 && d.items[0].n === 2, '"clear the Dak": only the locked one is left', d.items)
await c.shot('dak3-locked')
await c.say('bring it back')
await c.until(async () => (await reported())?.items.length === 6, 5000)
d = await reported()
w.check(d.items.map(x => x.n).join() === '2,4,5,6,7,8', '"bring it back": the last clearing, with its numbers', d.items.map(x => x.n))

await c.page.click('.dak__item:has(.dak__n:text-is("4")) .dak__icon[aria-label^="Clear"]')
await c.until(async () => (await reported())?.items.length === 5, 5000)
w.check(!(await reported()).items.some(x => x.n === 4), 'its × clears one')
await c.page.click('.dak__foot button:has-text("Bring back")')
await c.until(async () => (await reported())?.items.length === 6, 5000)
w.check((await reported()).items.some(x => x.n === 4), '"Bring back" brings it back')

await c.say('make the second one full screen')
const isFull = () => c.page.evaluate(() => { const e = document.querySelector('[data-win]:has(.dak)'); const r = e?.getBoundingClientRect(); return !!r && r.width >= innerWidth - 2 && r.height >= innerHeight - 2 })
await c.until(async () => (await board()).alone === '2' && await isFull())
const full = await isFull()
w.check(full, '"make the second one full screen": it alone, on the whole screen')
await c.shot('dak4-full')
await c.say('close the dak')
await c.until(async () => !(await c.win('Dak')), 4000)
w.check(!(await c.win('Dak')), '"close the Dak": its card goes')
r = await c.say('open the third message in dak')
await c.until(async () => { const x = await reported(); return (await board()).alone === '3' && x?.item && x.item === x.items.find(t => t.n === 3)?.id }, 5000)
d = await reported()
w.check(d.item && d.item === d.items.find(t => t.n === 3)?.id, '"open the third message in Dak", Dak shut: it opens with the third one alone', [d.item, d.items.slice(0, 4)])

const p = await w.client('phone', 420, 860, { user: `${w.user}-narrow` })
await p.say('dak 3')
await p.say('open the dak')
await p.until(async () => (await p.page.evaluate(() => document.querySelectorAll('.dak__row').length)) === 3, 5000)
w.check((await p.page.evaluate(() => document.querySelectorAll('.dak__row').length)) === 3, 'a narrow window: three short rows')
await p.page.click('.dak__row >> nth=1')
await p.until(() => p.page.evaluate(() => !!document.querySelector('.dak__item--alone')))
w.check(await p.page.evaluate(() => document.querySelector('.dak__item--alone .dak__n')?.textContent === '2'), '   a tap opens one alone')
await p.shot('dak5-narrow')

await w.end()
