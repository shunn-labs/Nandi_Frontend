// The PC agent's small globe with its one line, in the desktop app (contract 5): it takes the card's place while the
// mode is on, says each sentence in one line, and goes with the mode. The desktop app is a stand-in here
// (window.nandiDesktop). Live is driven by a second page: it holds Live's lock and sends what a driving page sends.
import { world, sleep } from './lib.mjs'
const w = await world('caption')
const bridge = () => {
  const cb = { cmd: [] }
  window.__calls = []
  window.__press = () => cb.cmd.forEach(f => f({ command: 'wake' }))
  const note = (what) => () => { window.__calls.push(what) }
  window.nandiDesktop = {
    contract: 5, pc: 'pc', version: '9.9.9', shortcuts: { talk: { label: 'Ctrl+Alt+N', ok: true }, live: { label: 'Ctrl+Alt+L', ok: true } },
    ready: () => {}, setState: () => {}, showMain: note('showMain'), openSettings: () => {}, copySecret: async () => true,
    windowState: () => ({ visible: false, focused: false }), onWindowState: () => () => {},
    onCommand: (f) => { cb.cmd.push(f); return () => { cb.cmd = cb.cmd.filter(x => x !== f) } },
    getSettings: async () => null, setSetting: async () => ({ ok: false }), login: async () => ({ ok: false }), cancelLogin: () => {}, reload: () => {},
    popup: { show: note('card up'), resize: () => {}, hide: note('card gone'), focus: () => {}, onState: () => () => {}, state: () => ({ open: true, visible: true }) },
    caption: { show: note('globe up'), hide: note('globe gone') },
  }
}
const pc = await w.client('pc', 1280, 800, { init: bridge, permissions: ['microphone'] })
// The voice server offers Live, so this browser needs no keys; Live's lock is taken: this page follows the driver.
await pc.page.route('**/v1/live/info', r => r.fulfill({ json: { available: true, running: false, voice_id: false } }))
const driver = await pc.context.newPage()
await driver.route('**/driver', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>driver</title>' }))
await driver.goto(new URL('driver', pc.page.url()).href)
await driver.evaluate(() => new Promise((up) => {
  navigator.locks.request('nandi-live', () => { up(); return new Promise(() => {}) })
  const ch = new BroadcastChannel('nandi-live')
  window.__say = msg => ch.postMessage({ t: 'msg', msg })
  window.__asked = []
  ch.onmessage = (e) => {
    window.__asked.push(e.data.t)
    if (e.data.t === 'hello') window.__say({ type: 'hello_ok', listening: true, asleep: false, control: true, link: 'ok', tasks: [] })
  }
}))
const say = async (msg) => { await driver.evaluate(m => window.__say(m), msg) }
const calls = () => pc.page.evaluate(() => window.__calls.splice(0))

// Live awake: the card, as always.
const [card] = await Promise.all([pc.context.waitForEvent('page', { timeout: 5000 }), pc.page.evaluate(() => window.__press())])
await card.waitForSelector('.lp', { timeout: 2000 })
w.check(await pc.until(async () => (await card.textContent('.lp__badge')) === 'awake', 8000), 'Live is awake: its card is up, as always', await card.textContent('.lp__badge'))
await calls()

// The mode starts: the globe comes, the card goes.
const [cap] = await Promise.all([pc.context.waitForEvent('page', { timeout: 5000 }), say({ kind: 'pc_mode', on: true, why: 'asked' })])
await cap.waitForSelector('.cap__globe', { timeout: 2000 })
await cap.setViewportSize({ width: 460, height: 56 })
let seen = await calls()
w.check(seen.includes('globe up') && seen.includes('card gone'), 'the mode starts: the globe takes the card’s place', seen)
w.check(await pc.until(async () => (await card.$('.lp')) === null), 'and the card is empty')
const now = () => cap.evaluate(() => { const l = document.querySelector('.cap__line'); return l.classList.contains('cap__line--in') ? [l.className.match(/--(\w+) /)?.[1], l.textContent] : ['', ''] })
const shows = async (kind, text, what) => {
  const ok = await pc.until(async () => { const [k, t] = await now(); return k === kind && t === text }, 1500)
  w.check(ok, what, await now())
}
await shows('', '', 'only the globe at first')
const drawn = () => cap.evaluate(() => {
  const c = document.querySelector('.cap__globe')
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  let n = 0, sum = 0
  for (let i = 3; i < d.length; i += 4) if (d[i] > 60) { n++; sum += d[i - 3] * 3 + i }
  return [n, sum]
})
const [dots, before] = await drawn()
await sleep(400)
w.check(dots > 200 && (await drawn())[1] !== before, 'it is drawn, and it turns', dots)

// One sentence: his words, the brain's short line, green, gone.
await say({ kind: 'partial', text: 'can you please open the YouTube website for me in the Brave browser' })
await shows('hearing', '… YouTube website for me in the Brave browser', 'his last words while he speaks')
w.check((await calls()).includes('globe up'), 'a new sentence: onto the screen the mouse is on')
await sleep(300)
await cap.screenshot({ path: `${process.env.CARDS_SHOTS || '/tmp/nandi-card-shots'}/caption-hearing.png`, omitBackground: true })
await say({ kind: 'partial', text: '' })
await say({ kind: 'pc_line', id: 't1', state: 'doing', line: 'Open YouTube in Brave' })
await shows('doing', 'Open YouTube in Brave', 'what the brain understood')
await sleep(300)
const box = await cap.evaluate(() => {
  const l = document.querySelector('.cap__line').getBoundingClientRect()
  const g = document.querySelector('.cap__globe').getBoundingClientRect()
  return { lines: Math.round(l.height), left: l.left, gap: g.left - l.right, right: innerWidth - g.right, w: innerWidth, bg: getComputedStyle(document.documentElement).backgroundColor }
})
w.check(box.lines < 40 && box.left > 0 && box.gap >= 0 && box.right < 10, 'one line, beside the globe at the right edge', box)
w.check(box.bg === 'rgba(0, 0, 0, 0)', 'nothing behind it', box.bg)
await cap.screenshot({ path: `${process.env.CARDS_SHOTS || '/tmp/nandi-card-shots'}/caption-doing.png`, omitBackground: true })
await say({ kind: 'pc_line', id: 't1', state: 'done', line: '' })
await shows('done', 'Open YouTube in Brave', 'done: the same line, green')
await sleep(300)
await cap.screenshot({ path: `${process.env.CARDS_SHOTS || '/tmp/nandi-card-shots'}/caption-done.png`, omitBackground: true })
w.check(await pc.until(async () => (await now())[1] === '', 4500), 'then only the globe')

// The longest line still fits in one.
await say({ kind: 'pc_line', id: 't2', state: 'doing', line: 'Download presentation attachments from yesterday’s university newsletter message' })
await sleep(200)
const wide = await cap.evaluate(() => { const l = document.querySelector('.cap__line'); return [l.getBoundingClientRect().left >= 0, l.getBoundingClientRect().height < 40] })
w.check(wide[0] && wide[1], 'eight long words: one line, cut with …', wide)
await cap.screenshot({ path: `${process.env.CARDS_SHOTS || '/tmp/nandi-card-shots'}/caption-long.png`, omitBackground: true })

// A card waits for him: the line says so.
await say({ kind: 'task', id: 't2', text: 'press send', words: 'press send', status: 'needs_you' })
await shows('waiting', 'Waiting for your OK', 'a card waits')
await sleep(700)
await cap.screenshot({ path: `${process.env.CARDS_SHOTS || '/tmp/nandi-card-shots'}/caption-waiting.png`, omitBackground: true })
await say({ kind: 'task', id: 't2', text: 'press send', words: 'press send', status: 'done' })
await say({ kind: 'pc_line', id: 't2', state: 'no', line: '' })
await shows('no', 'Not done', 'refused')

// The key while the mode is on brings no card; a picture for him opens the app.
await calls()
await pc.page.evaluate(() => window.__press())
await sleep(200)
w.check(!(await calls()).includes('card up'), 'the talk key brings no card while the globe is there')

// The mode ends: the globe goes, Live's card is back.
await say({ kind: 'pc_mode', on: false, why: 'button' })
w.check(await pc.until(async () => (await cap.$('.cap')) === null), 'the mode ends: the globe goes')
seen = await calls()
w.check(seen.includes('globe gone') && seen.includes('card up'), 'and the card is back, Live is still awake', seen)
await w.end()
