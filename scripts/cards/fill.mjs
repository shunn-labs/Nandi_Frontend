// The layout in the real page at three sizes: the stage is filled, nothing lies over anything, texts are not cut.
import { world, sleep } from './lib.mjs'
import { look, judge, card } from './stage.mjs'
const w = await world('fill')

// Each window is a user of its own: an Allow card nobody answers goes to his other screens after 20 s.
async function sets(name, W, H) {
  const c = await w.client(name, W, H, { user: `${w.user}-${name}` })
  const need = async (what, { filled = 0.9, letters = 0 } = {}) => {
    await sleep(700)
    const v = await look(c), j = judge(v)
    w.check(!j.bad.length && j.filled >= filled, `${W} × ${H}: ${what}: ${v.cards.length} cards fill ${Math.round(j.filled * 100)} %`, [j, v])
    if (letters) w.check(v.cards.every(x => !x.s || (x.s >= letters && !x.scrolls)), `   its letters at least × ${letters}, nothing scrolls`, v.cards.map(x => [x.title, x.s, x.scrolls]))
    w.check(!v.cards.some(x => x.wide), '   no text is cut at the side', v.cards.filter(x => x.wide).map(x => x.title))
    return v
  }
  await c.type('answer'); await c.until(() => c.win('Your day'))
  await need('an answer beside the Nandi box', { letters: 1.2 })
  await c.say('camera')
  await need('a camera and an answer', { letters: 1 })
  await c.say('job'); await need('and a job')
  c.say('allow', false); await sleep(200)
  let v = await need('and an Allow card')
  const buttons = await c.page.evaluate(() => [...document.querySelectorAll('.win--alert button')].filter(b => /Allow|Deny|Don/.test(b.textContent)).map((b) => {
    const r = b.getBoundingClientRect(), p = b.closest('.win').getBoundingClientRect()
    return r.height > 20 && r.bottom <= p.bottom && r.top >= p.top
  }))
  w.check(buttons.length >= 2 && buttons.every(Boolean), '   the Allow card shows its buttons', buttons)
  await c.say('sheet'); await need('and a sheet')
  await c.say('picture'); await need('and a picture')
  await c.shot(`fill_${W}_six`)
}

await Promise.all([sets('big', 1920, 1080), sets('box', 1280, 800), sets('tab', 1180, 820), (async () => {
  // eight at most: the oldest one waits small
  const c = await w.client('many', 1920, 1080)
  for (const n of ['one', 'two', 'three', 'four']) await c.say(`camera ${n}`)
  await sleep(700)
  let v = await look(c), j = judge(v)
  const sizes = v.cards.map(x => x.w * x.h)
  w.check(!j.bad.length && Math.max(...sizes) / Math.min(...sizes) < 1.05, 'four cameras: four boxes of one size', [v.cards, j])
  await c.shot('fill_four')
  for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) await c.say(`sheet ${n}`)
  await sleep(900)
  v = await look(c); j = judge(v)
  w.check(v.cards.length === 8 && !j.bad.length, 'ten cards: eight stand, the oldest sheets wait small', [v.cards.map(x => x.title), j])
  w.check(['one', 'two', 'three', 'four'].every(n => card(v, n)), '   the live cameras stay large', v.cards.map(x => x.title))
  await c.shot('fill_ten')
})(), (async () => {
  // the list: a narrow window, and a phone's width
  const c = await w.client('list', 800, 900)
  await c.type('answer'); await c.until(() => c.win('Your day')); await c.say('sheet'); await c.say('camera'); await sleep(700)
  const v = await look(c)
  w.check(v.cards.length === 3 && !judge({ ...v, talk: null, stage: { x: 0, y: -1e5, w: 800, h: 2e5 } }).bad.length, 'a narrow window: a list, nothing over anything', v)
  w.check(v.cards.every(x => !x.s), '   with normal letters', v.cards)
  await c.shot('fill_list')
})()])
await w.end()
