// Drives the real page in a headless Chrome against the stand-in brain (see run.mjs).
//
//   const w = await world('name')                 one browser, one user of its own
//   const pc = await w.client('pc', 1920, 1080)   one device of that user ({ user }: of another one)
//   await pc.type('answer')                       as he types it; pc.say(…) sends the same words from outside, and
//                                                 their answer comes back here instead of showing on the page
//   await pc.hear('close it')                     as Nandi Live asks the brain about a line it heard there
//   w.check(ok, 'what it says', got)              one line of the result; await w.end() prints the sum
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

export const BRAIN = process.env.CARDS_BRAIN || 'http://127.0.0.1:8119'
export const PAGE = process.env.CARDS_PAGE || 'http://127.0.0.1:5199/'
export const SHOTS = process.env.CARDS_SHOTS || join(tmpdir(), 'nandi-card-shots')
mkdirSync(SHOTS, { recursive: true })

/** CHROME_PATH, else the newest headless Chrome that Playwright has fetched, else an installed one. */
function chrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const dir = join(homedir(), '.cache', 'ms-playwright')
  const fetched = (existsSync(dir) ? readdirSync(dir) : []).filter(d => d.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    .map(d => join(dir, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'))
  const found = [...fetched, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => existsSync(p))
  if (!found) throw new Error('no Chrome found: set CHROME_PATH')
  return found
}
export const sleep = (ms) => new Promise(r => setTimeout(r, ms))

export async function world(name) {
  const user = `${name}-${Date.now().toString(36)}`
  const browser = await chromium.launch({
    executablePath: chrome(),
    args: ['--autoplay-policy=no-user-gesture-required'],
  })
  const results = []
  const w = {
    user, browser, results, errors: [],
    check(ok, what, got) {
      results.push(!!ok)
      console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}${ok || got === undefined ? '' : `  (${typeof got === 'string' ? got : JSON.stringify(got)})`}`)
      return !!ok
    },
    async client(name, width, height, { user = w.user, scheme = 'dark', permissions = ['clipboard-read', 'clipboard-write'], touch = false, init } = {}) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, permissions, hasTouch: touch })
      await context.addCookies([{ name: 'nandi_device_id', value: name, url: PAGE }])
      await context.addInitScript(({ user: u, s }) => {
        localStorage.setItem('user_token', u)
        localStorage.setItem('nandi_scheme', s)
      }, { user, s: scheme })
      if (init) await context.addInitScript(init)
      const page = await context.newPage()
      page.setDefaultTimeout(2500)
      page.on('pageerror', e => w.errors.push(`${name}: ${e.message}`))
      page.on('console', m => {
        if (m.type() === 'error' && !/404|Failed to load resource|ws\/logs/.test(m.text())) w.errors.push(`${name}: ${m.text().slice(0, 300)}`)
      })
      await page.goto(PAGE, { timeout: 15000 })
      const id = `web_react_${name}`
      const c = {
        name, id, page, context,
        async type(line) {
          await page.fill('.chat-input-bar__textarea', line)
          await page.press('.chat-input-bar__textarea', 'Enter')
        },
        say: (line, wait = true) => post('/bench', { user, client_id: id, say: line, wait }),
        frame: (frame) => post('/bench', { user, client_id: id, frame }),
        hear: (words, extra) => control(user, id, words, extra),
        wins: () => page.evaluate(() => [...document.querySelectorAll('[data-win]')].map(e => {
          const r = e.getBoundingClientRect()
          const cs = getComputedStyle(e)
          return {
            id: e.dataset.win, cls: e.className, title: e.querySelector('.win__title')?.textContent || '',
            n: Number(e.querySelector('.win__n')?.textContent) || 0, x: Math.round(r.x), y: Math.round(r.y),
            w: Math.round(r.width), h: Math.round(r.height), front: e.classList.contains('win--front'),
            hidden: e.classList.contains('win--min') || cs.display === 'none' || cs.visibility === 'hidden',
            leaving: e.classList.contains('win--leaving'), locked: !!e.querySelector('.win__btn--on[aria-pressed="true"]'),
          }
        }).filter(x => !x.leaving)),
        chips: () => page.evaluate(() => [...document.querySelectorAll('.stage__chip, .chip')].map(e => e.textContent.trim())),
        async win(title) { return (await c.wins()).find(x => x.title.includes(title)) },
        button: (title, label) => page.click(`[data-win]:has(.win__title:text-is("${title}")) .win__btn[aria-label^="${label}"]`),
        shot: (file) => page.screenshot({ path: join(SHOTS, `${file}.png`) }),
        async until(fn, ms = 3000) {
          const end = Date.now() + ms
          for (;;) {
            const v = await fn()
            if (v) return v
            if (Date.now() > end) return v
            await sleep(40)
          }
        },
        screen: async () => (await screens(user)).find(s => s.client_id === id),
      }
      await c.until(async () => !!(await c.screen()), 6000)
      return c
    },
    screens,
    async end() {
      w.check(w.errors.length === 0, 'no error in any page', w.errors.slice(0, 6))
      await browser.close()
      const bad = results.filter(r => !r).length
      console.log(`${user}: ${results.length} checks, ${bad} failed`)
      process.exit(bad ? 1 : 0)
    },
  }
  async function screens(of = user) {
    const r = await fetch(`${BRAIN}/api/screens`, { headers: { Authorization: `Bearer ${of}` } })
    const j = await r.json()
    return j.screens || j
  }
  return w
}

/** What Nandi Live asks the brain about a line it heard on this device, before it does anything with it (spec L-025). */
function control(user, client_id, words, extra = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BRAIN.replace('http', 'ws')}/ws/chat`)
    const send = (o) => ws.send(JSON.stringify(o))
    ws.onopen = () => send({ type: 'auth', token: user })
    ws.onerror = () => reject(new Error('the chat socket does not open'))
    ws.onmessage = ({ data }) => {
      const o = JSON.parse(data)
      if (o.status === 'authenticated') send({ type: 'control', request_id: 'live-door-1', words, lang: '', live_tasks: [], client_id, screen: true, only: true, ...extra })
      else if (o.type === 'control_result') { ws.close(); resolve(o) }
    }
  })
}

export async function post(path, body) {
  const r = await fetch(BRAIN + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return r.json()
}
