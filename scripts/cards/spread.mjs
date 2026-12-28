// An Allow card: on the screen he asked from; after 20 seconds on the others too; one answer closes it everywhere.
import { world, sleep } from './lib.mjs'
const w = await world('spread')
const pc = await w.client('pc', 1600, 900)
const tab = await w.client('tab', 1180, 820)
// a question: here at once, there after 20 s, closed everywhere by one answer
const began = Date.now()
await tab.type('allow')
await tab.until(() => tab.win('Whatsapp'))
w.check((await tab.wins()).some(x => x.title === 'Whatsapp') && (await pc.wins()).length === 0, 'an Allow card asks where he is', [await tab.wins(), await pc.wins()])
await tab.shot('t2-allow-tab')
// clear puts it aside as a chip
let r = await tab.say('clear'); await sleep(400)
const a = (await tab.wins()).find(x => x.title === 'Whatsapp')
w.check(a?.hidden, 'clear puts the question aside, not away', a)
console.log('     clear said: ' + r.response)
await tab.shot('t3-allow-chip')
await pc.until(() => pc.win('Whatsapp'), 22000)
const waited = (Date.now() - began) / 1000
w.check((await pc.wins()).some(x => x.title === 'Whatsapp') && waited > 19 && waited < 22, `after 20 s the other screen has it too (${waited.toFixed(1)} s)`)
const q = (await pc.wins()).find(x => x.title === 'Whatsapp')
console.log('     there it is: ' + JSON.stringify(q))
await pc.shot('t4-allow-spread')
// answer it on the other one
if (q?.hidden) { await pc.page.click('button:has-text("Allow this?")').catch(e => w.check(false, 'the chip opens', e.message.split('\n')[0])); await sleep(300) }
await pc.page.click('[data-win]:has(.win__title:text-is("Whatsapp")) button:text-is("Allow")').catch(e => w.check(false, 'Allow can be pressed', e.message.split('\n')[0]))
await sleep(5200)
w.check(!(await tab.wins()).some(x => x.title === 'Whatsapp') && !(await pc.wins()).some(x => x.title === 'Whatsapp'), 'one answer closes it on both', [await tab.wins(), await pc.wins()])
await w.end()
