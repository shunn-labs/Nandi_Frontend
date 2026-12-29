// The desktop app's talk key while Live is off (Ctrl+Alt+N): its card is there at once and says "Starting…",
// says why when Live can't start, and the key pressed again tries again. The desktop app is a stand-in here
// (window.nandiDesktop, contract 4); the voice server doesn't answer.
import { world, sleep } from './lib.mjs'
const w = await world('popup')
const bridge = () => {
  const cb = { cmd: [], pop: [] }
  window.__calls = []
  window.__press = () => cb.cmd.forEach(f => f({ command: 'wake' }))
  const note = (what) => (...a) => { window.__calls.push([what, ...a]) }
  window.nandiDesktop = {
    contract: 4, pc: 'pc', version: '9.9.9', shortcuts: { talk: { label: 'Ctrl+Alt+N', ok: true }, live: { label: 'Ctrl+Alt+L', ok: true } },
    ready: note('ready'), setState: () => {}, showMain: note('showMain'), openSettings: note('settings'), copySecret: async () => true,
    windowState: () => ({ visible: false, focused: false }), onWindowState: () => () => {},
    onCommand: (f) => { cb.cmd.push(f); return () => { cb.cmd = cb.cmd.filter(x => x !== f) } },
    getSettings: async () => null, setSetting: async () => ({ ok: false }), login: async () => ({ ok: false }), cancelLogin: () => {}, reload: () => {},
    popup: { show: note('show'), resize: note('resize'), hide: note('hide'), focus: note('focus'),
      onState: (f) => { cb.pop.push(f); return () => {} }, state: () => ({ open: true, visible: true }) },
  }
}
const pc = await w.client('pc', 1280, 800, { init: bridge, permissions: ['microphone'] })
// The voice server offers Live (so this browser needs no keys), but its socket never answers.
await pc.page.route('**/v1/live/info', r => r.fulfill({ json: { available: true, running: false, voice_id: false } }))
await sleep(600)
const opened = pc.context.waitForEvent('page', { timeout: 3000 })
const t0 = Date.now()
await pc.page.evaluate(() => window.__press())
const card = await opened
await card.waitForSelector('.lp', { timeout: 2000 })
const ms = Date.now() - t0
const text = (sel) => card.evaluate((s) => document.querySelector(s)?.textContent.trim() || '', sel)
w.check(ms < 700, 'the card is there at once', `${ms} ms`)
w.check(['Starting…', 'Live could not start'].includes(await text('.lp__status')), 'and says what Live is doing', await text('.lp__status'))
w.check(await pc.page.evaluate(() => window.__calls.some(c => c[0] === 'show')), 'the app is asked to show it')
const failed = await pc.until(async () => (await text('.lp__status')) === 'Live could not start', 12000)
w.check(failed, 'Live can’t start: the card says so', await text('.lp__status'))
w.check((await text('.lp__heard')).length > 8, 'with the reason', await text('.lp__heard'))
await card.setViewportSize({ width: 760, height: 190 }).catch(() => {})
await card.screenshot({ path: `${process.env.CARDS_SHOTS || '/tmp/nandi-card-shots'}/popup-failed.png` }).catch(() => {})
await pc.page.evaluate(() => window.__press())
await sleep(60)
w.check((await text('.lp__status')) !== '', 'the key again: the card stays, another try', await text('.lp__status'))
w.check(!(await pc.page.evaluate(() => window.__calls.some(c => c[0] === 'showMain'))), 'the app’s window stays where it is: no keys are asked for')

// Live in the page itself (a voice server without Live) and no keys saved: the app comes forward on its settings.
const old = await w.client('old', 1280, 800, { init: bridge })
await sleep(600)
await old.page.evaluate(() => window.__press())
w.check(await old.until(() => old.page.evaluate(() => window.__calls.some(c => c[0] === 'showMain'))), 'keys needed and missing: the app comes forward')
w.check(await old.until(() => old.page.evaluate(() => !!document.getElementById('live-key-eleven'))), 'on Settings › Live conversation')
await w.end()
