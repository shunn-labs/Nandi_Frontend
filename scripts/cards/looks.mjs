// Pictures only, to look at: the usual cards at four sizes, light and dark.
import { world, sleep } from './lib.mjs'
const w = await world('looks')
const sets = [['l1', 1280, 800, 'light'], ['l2', 1180, 820, 'dark'], ['l3', 700, 900, 'light'], ['l4', 1920, 1080, 'light']]
await Promise.all(sets.map(async ([n, W, H, scheme]) => {
  const c = await w.client(n, W, H, { scheme })
  await c.type('answer')
  await c.until(() => c.win('Your day'))
  await c.say('camera'); await c.say('sheet'); c.say('job'); await sleep(300); c.say('question', false); c.say('plan', false); await sleep(500)
  await c.say('lock 1'); await c.say('minimise 3'); await c.say('key'); await sleep(900)
  await c.shot('looks-' + n)
}))
await w.end()
