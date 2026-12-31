// A card by hand and by word: maximised, full, dragged, resized, small; the others keep or share the stage.
import { world, sleep } from './lib.mjs'
import { look, judge, card, same } from './stage.mjs'
const w = await world('hand')
const c = await w.client('pc', 1920, 1080)
await c.type('answer'); await c.until(() => c.win('Your day'))
await c.say('camera'); await c.say('sheet'); await c.say('picture')
await c.until(async () => !(await look(c)).talk, 14000)                    // the Nandi box folds
await sleep(600)
let v = await look(c), j = judge(v)
w.check(!v.talk && !j.bad.length && j.filled > 0.95, `the Nandi box folded: the cards take its room too (${Math.round(j.filled * 100)} %)`, [j, v])
await c.shot('fill_folded')
const before = v
const label = (title, what) => c.button(title, what)

await label('Front door', 'Maximise'); await sleep(500)
v = await look(c)
w.check(same(card(v, 'Front door'), v.stage), 'maximised it takes the whole stage', card(v, 'Front door'))
await label('Front door', 'Restore'); await sleep(500)
v = await look(c)
w.check(before.cards.every(b => same(b, card(v, b.title))), 'and goes back to its box, the others too', [before.cards, v.cards])

await label('Daily tasks.xlsx', 'Maximise'); await sleep(500)
v = await look(c)
w.check(card(v, 'Daily').s >= card(before, 'Daily').s && !card(v, 'Daily').wide, `a maximised sheet has larger letters (× ${card(before, 'Daily').s} → × ${card(v, 'Daily').s})`, card(v, 'Daily'))
await label('Daily tasks.xlsx', 'Restore'); await sleep(300)

const n = (await c.win('Daily')).n
await c.say(`full ${n}`); await sleep(500)
let page = await c.win('Daily')
w.check(page.w >= 1919 && page.h >= 1079, 'full by voice: the whole Nandi window', page)
await c.shot('fill_fullvoice')
await c.say(`restore ${n}`); await sleep(500)
v = await look(c)
w.check(before.cards.every(b => same(b, card(v, b.title))), 'and back, every card where it was', [before.cards, v.cards])

await label('Daily tasks.xlsx', 'Full screen'); await sleep(700)
w.check(await c.page.evaluate(() => !!document.fullscreenElement), 'the button: the whole monitor')
const fs = await c.page.evaluate(() => { const f = document.querySelector('[data-win]:fullscreen .fit--on'); const s = f?.parentElement; return f && { zoom: Number(f.style.zoom), scrolls: s.scrollHeight > s.clientHeight + 1, wide: s.scrollWidth > s.clientWidth + 1 } })
w.check(fs && fs.zoom >= 1.4 && !fs.scrolls && !fs.wide, '   its letters are large there too', fs)
await c.shot('fill_fullbutton')
await label('Daily tasks.xlsx', 'Leave full screen').catch(e => w.check(false, 'the button leaves it', e.message.split('\n')[0])); await sleep(700)
v = await look(c)
w.check(before.cards.every(b => same(b, card(v, b.title))), 'and back again', [before.cards, v.cards])

// drag a card by its title bar: towards the middle, so that its corner stays in the window
const head = async (title) => { const x = await c.win(title); return { x: x.x + 60, y: x.y + 18 } }
let at = await head('Your day')
const box = await c.win('Your day')
const by = [box.x + box.w / 2 > 960 ? -200 : 200, box.y + box.h / 2 > 540 ? -160 : 160]
await c.page.mouse.move(at.x, at.y); await c.page.mouse.down(); await c.page.mouse.move(at.x + by[0] / 5, at.y + by[1] / 5, { steps: 3 }); await c.page.mouse.move(at.x + by[0], at.y + by[1], { steps: 6 }); await c.page.mouse.up()
await sleep(600)
v = await look(c)
const moved = card(v, 'Your day'), old = card(before, 'Your day')
w.check(Math.abs(moved.w - old.w) < 2 && (Math.abs(moved.x - old.x) > 60 || Math.abs(moved.y - old.y) > 60), 'dragged, a card stays where he put it', [old, moved])
const rest = { ...v, cards: v.cards.filter(x => !x.title.includes('Your day')) }
w.check(!judge(rest).bad.length && judge(rest).filled > 0.9, `   the others share the whole stage (${Math.round(judge(rest).filled * 100)} %)`, judge(rest))
await c.shot('fill_dragged')
// and resize it by its corner
const grip = { x: moved.x + moved.w - 10, y: moved.y + moved.h - 10 }
await c.page.mouse.move(grip.x, grip.y); await c.page.mouse.down(); await c.page.mouse.move(grip.x - 160, grip.y - 90, { steps: 6 }); await c.page.mouse.up()
await sleep(500)
v = await look(c)
w.check(Math.abs(card(v, 'Your day').w - (moved.w - 160)) < 3, 'its corner makes it smaller', [moved, card(v, 'Your day')])
await c.page.mouse.move(5, 5)
await c.page.evaluate(() => document.activeElement?.blur?.())
await c.page.keyboard.press('o'); await sleep(700)
v = await look(c); j = judge(v)
w.check(!j.bad.length && j.filled > 0.95, 'the key O puts it back among the others', [j, v.cards])

// nothing moves while the button is down
const still = await look(c)
at = await head('Front door')
await c.page.mouse.move(at.x, at.y); await c.page.mouse.down()
await c.say('sheet Later'); await sleep(500)
v = await look(c)
w.check(still.cards.every(b => same(b, card(v, b.title))) && !card(v, 'Later'), 'while he holds the button down nothing moves, and the new card waits', v.cards)
await c.page.mouse.up(); await sleep(600)
v = await look(c); j = judge(v)
w.check(!!card(v, 'Later') && !j.bad.length, '   it comes when he lets go', [j, v.cards.map(x => x.title)])

// small: a row at the bottom, nothing over it
await label('Later.xlsx', 'Minimise'); await sleep(600)
v = await look(c); j = judge(v)
w.check(v.tray && !card(v, 'Later') && !j.bad.length && j.filled > 0.93, `a small card waits in a row of its own (${Math.round(j.filled * 100)} % of the rest is filled)`, [j, v])
await c.shot('fill_small')
await c.say('close files'); await sleep(300)

// Dak beside a camera
await c.say('dak 6'); await sleep(300)
await c.page.click('.bell, [aria-label*="Dak"]').catch(e => w.check(false, 'the bell opens Dak', e.message.split('\n')[0]))
await c.until(async () => (await c.wins()).some(x => /Dak/.test(x.title))); await sleep(700)
v = await look(c); j = judge(v)
w.check(!j.bad.length && j.filled > 0.9 && !!card(v, 'Dak'), `Dak is one of the boxes (${Math.round(j.filled * 100)} %)`, [j, v.cards])
await c.shot('fill_dak')
await w.end()
