// What he types about the cards in his own words (the brain's client control, spec L-025): it happens on the stage,
// the conversation box never comes up for it, and the transcript keeps the line.
import { world, sleep } from './lib.mjs'
const w = await world('lines')
const pc = await w.client('pc', 1600, 900, { init: () => localStorage.setItem('nandi_talk_linger', '5') })

// Did the box show, even for a moment, since the last look?
await pc.page.evaluate(() => {
  window.__talk = 0
  const up = () => { const e = document.querySelector('.talk-dock .talk, .talk-dock > *'); return !!e && !e.className.includes('leaving') && e.getBoundingClientRect().height > 0 }
  const look = () => { if (up()) window.__talk++; requestAnimationFrame(look) }
  look()
})
const seen = () => pc.page.evaluate(() => { const n = window.__talk; window.__talk = 0; return n })
const caption = () => pc.page.evaluate(() => document.querySelector('.captions--on .captions__text')?.textContent || '')
const titles = async () => (await pc.wins()).filter(x => !x.hidden).map(x => x.title)
/** One line typed; → the frames in which the box was up until `ms` later. */
const typed = async (line, ms = 700) => { await seen(); await pc.type(line); await sleep(ms); return seen() }

await pc.type('answer+picture'); await pc.until(async () => (await pc.wins()).length === 2)
await pc.say('camera'); await pc.until(async () => (await pc.wins()).length === 3)
const start = await titles()
await pc.until(async () => { await seen(); await sleep(150); return !(await seen()) }, 8000)         // the box has folded

let box = await typed('close the second card')
w.check((await titles()).length === 2 && !(await titles()).includes(start[1]), '"close the second card" closes the second', [start, await titles()])
w.check(box === 0, 'and the conversation box never shows', `${box} frames`)
box = await typed('bring it back')
w.check((await titles()).length === 3 && box === 0, '"bring it back" brings it back, no box', [await titles(), box])
box = await typed('card 7 band karo')
w.check(/7/.test(await caption()) && box === 0, 'no card 7: one line under the core, no box', [await caption(), box])
box = await typed('lock the first one')
w.check((await pc.wins()).filter(x => x.locked).length === 1 && box === 0, '"lock the first one" locks one, no box', [await pc.wins(), box])
await pc.shot('i1-lines')
box = await typed('screen saaf karo')
w.check((await titles()).length === 2 && box === 0, '"screen saaf karo" leaves the locked one and the live camera, no box', [await titles(), box])

// A free sentence: the small AI needs a moment (the stand-in brain plays it: its choice stands in brackets).
await pc.type('unlock the first one'); await sleep(400)
const cam = (await pc.wins()).find(x => /cam/i.test(x.title))
box = await typed(`I have read the other one, it can go [close ${(await pc.wins()).find(x => x !== cam && x.title !== cam?.title)?.n}]`, 1700)
w.check((await titles()).length === 1 && box === 0, 'a free sentence closes the right card, and the box never shows', [await titles(), box])

// What Live heard goes to the brain first, before Live does anything with it.
const heard = await pc.hear('bring it back')
await sleep(500)
w.check(heard.status === 'screen' && heard.sound === 'ok' && !heard.say && (await titles()).length === 2, 'heard by Live: done at once, a sound is enough', [heard, await titles()])
const not = await pc.hear('what is the weather today')
w.check(not.status === 'none', 'and a line about something else goes on its way', not)

// Not about the cards, though a word of it could be: the box comes with the answer.
await seen()
await pc.type('what is next')
w.check(await pc.until(seen, 3000) > 0, 'a line about something else still opens the box')
await sleep(300)
const turn = await pc.page.evaluate(() => document.querySelector('.talk-dock')?.textContent || '')
w.check(turn.includes('what is next') && !turn.includes('saaf'), 'with that line in it, and none about the cards', turn.slice(0, 200))

// The console keeps all of them, marked.
await pc.page.keyboard.press('Control+Backquote')
await pc.page.click('.console [role="tab"]:has-text("Transcript"), .console button:has-text("Transcript")').catch(() => {})
const kept = await pc.until(() => pc.page.evaluate(() => {
  const rows = [...document.querySelectorAll('.console__pane--turns .turn, .console__pane--turns .tr')].map(e => e.textContent)
  return rows.some(r => r.includes('close the second card')) ? rows : null
}), 1500)
w.check(!!kept, 'the transcript has his line', kept)
w.check((kept || []).some(r => r.includes('close the second card') && r.includes('cards') && !r.includes('Done')), 'marked, with no "Done." under it', kept)
await pc.shot('i2-transcript')
await w.end()
