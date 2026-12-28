// Two screens: what he asks on one shows only there.
import { world, sleep } from './lib.mjs'
const w = await world('two')
const pc = await w.client('pc', 1600, 900)
const tab = await w.client('tab', 1180, 820)
const t0 = (await pc.wins()).length + (await tab.wins()).length
w.check(t0 === 0, 'both start empty')

// asked on one, shown on one
await tab.type('answer')
await tab.until(() => tab.win('Your day'))
await sleep(500)
w.check((await tab.wins()).length === 1 && (await pc.wins()).length === 0, 'an answer shows only where it was asked')
w.check(await pc.page.evaluate(() => !document.querySelector('.talk')), 'no conversation box opens on the other')
await tab.type('task + job'); await sleep(900)
await tab.shot('t1-task-tab'); await pc.shot('t1-task-pc')
await tab.until(() => tab.win('Job'), 9000)
await sleep(300)
w.check((await tab.wins()).some(x => x.title === 'Job'), 'the job shows where it was asked', await tab.wins())
w.check((await pc.wins()).length === 0, 'and not on the other', await pc.wins())
await tab.say('close all'); await sleep(300)

await w.end()
