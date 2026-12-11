#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  live-lab.mjs  –  run your recordings through Live in a real (headless) Chrome
//
//    node scripts/live-lab.mjs --mode setup                     paste the keys once (opens a window)
//    node scripts/live-lab.mjs --mode gate --dir <folder>       speech detector + gate only (free)
//    node scripts/live-lab.mjs --mode lines --dir <folder>      Scribe + the judge per recording
//    node scripts/live-lab.mjs --mode pipeline --dir <folder>   the whole engine in real time
//    node scripts/live-lab.mjs --mode wake --dir <folder>       the "hey Nandi" model only (free)
//
//  <folder> holds <name>.wav (16 kHz, 16-bit) + <name>.json ({"label": "nandi" | "person" | …})
//  pairs, as the app's "Run test lines" uses (wake: the .json is optional; its
//  "text" says whether the recording should wake Live). The recordings are served
//  to the page straight from that folder: never copied into the repo or the profile.
//
//  Options: --profile <dir>   the browser profile (keeps the keys; default
//                             node_modules/.cache/live-lab-profile, outside git)
//           --url <url>       the lab page (default http://localhost:5173/live-lab.html;
//                             the Vite dev server is started on 127.0.0.1 if it isn't running)
//           --chrome <path>   Chrome or Chromium (default: the first one found)
//           --pace <x>        lines mode: audio at x × real time (default 2, as the app)
//           --headed          show the window
//
//  lines and pipeline make real ElevenLabs and Anthropic calls with the keys
//  saved in the profile (a little money per run); gate and wake make none.
// ═══════════════════════════════════════════════════════════

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MODES = ['setup', 'gate', 'lines', 'pipeline', 'wake']
const CHROMES = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']

function args(argv) {
  const o = { mode: '', dir: '', profile: path.join(root, 'node_modules', '.cache', 'live-lab-profile'),
    url: 'http://localhost:5173/live-lab.html', chrome: process.env.CHROME_PATH || '', pace: 2, headed: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`)
      return argv[++i]
    }
    if (a === '--mode') o.mode = next()
    else if (a === '--dir') o.dir = path.resolve(next())
    else if (a === '--profile') o.profile = path.resolve(next())
    else if (a === '--url') o.url = next()
    else if (a === '--chrome') o.chrome = next()
    else if (a === '--pace') o.pace = Number(next())
    else if (a === '--headed') o.headed = true
    else if (a === '-h' || a === '--help') o.help = true
    else throw new Error(`unknown option ${a}`)
  }
  return o
}

function usage() {
  const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n')
  const rules = lines.map((l, i) => (l.startsWith('// ═') ? i : -1)).filter(i => i >= 0)
  return lines.slice(rules[0] + 1, rules[1]).map(l => l.replace(/^\/\/ ?/, '')).join('\n')
}

/** <name>.wav + <name>.json with a label, sorted by name (the app's loadLines); needLabel false: the .json is optional. */
function recordings(dir, needLabel = true) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`no such folder: ${dir}`)
  const out = []
  for (const file of fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.wav')).sort()) {
    const name = file.slice(0, -4)
    const meta = path.join(dir, `${name}.json`)
    let label = ''
    let text = ''
    try {
      const m = JSON.parse(fs.readFileSync(meta, 'utf8'))
      label = String(m.label || '')
      text = String(m.text || '')
    } catch { /* no label */ }
    if (!label && needLabel) {
      console.log(`skipped ${file}: no ${name}.json with a "label"`)
      continue
    }
    out.push({ name, file, label, text })
  }
  if (!out.length) throw new Error(`no usable recordings in ${dir} (16 kHz WAV${needLabel ? ' + JSON label' : ''})`)
  return out
}

async function reachable(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) })
    return r.ok
  } catch {
    return false
  }
}

/** The Vite dev server on 127.0.0.1, unless one already answers. Resolves with a stop function. */
async function devServer(url) {
  if (await reachable(url)) return () => {}
  const u = new URL(url)
  if (!['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error(`${url} does not answer`)
  const vite = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1',
    '--port', u.port || '5173', '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  vite.stdout.on('data', (d) => { out += d })
  vite.stderr.on('data', (d) => { out += d })
  const stop = () => { if (vite.exitCode == null) vite.kill('SIGTERM') }
  process.on('exit', stop)
  for (let i = 0; i < 100; i++) {
    if (vite.exitCode != null) throw new Error(`the Vite dev server stopped:\n${out}`)
    if (await reachable(url)) return stop
    await new Promise(r => setTimeout(r, 300))
  }
  stop()
  throw new Error(`the Vite dev server did not answer at ${url}:\n${out}`)
}

async function main() {
  const o = args(process.argv.slice(2))
  if (o.help || !MODES.includes(o.mode)) {
    console.log(usage())
    process.exit(o.help ? 0 : 2)
  }
  const files = o.mode === 'setup' ? [] : recordings(o.dir || (() => { throw new Error('--dir <folder> is needed') })(), o.mode !== 'wake')
  const chrome = o.chrome || CHROMES.find(p => fs.existsSync(p))
  if (!chrome) throw new Error('no Chrome found: give --chrome <path>')
  const stopVite = await devServer(o.url)
  fs.mkdirSync(o.profile, { recursive: true })
  const headed = o.headed || o.mode === 'setup'
  const ctx = await chromium.launchPersistentContext(o.profile, {
    executablePath: chrome,
    headless: !headed,
    args: ['--autoplay-policy=no-user-gesture-required'],
  })
  try {
    const allowed = new Map(files.map(f => [f.file, f]))
    await ctx.route(u => u.pathname.startsWith('/__live-lab/wav/'), (route) => {
      const file = decodeURIComponent(new URL(route.request().url()).pathname.slice('/__live-lab/wav/'.length))
      if (!allowed.has(file)) return route.fulfill({ status: 404, body: 'not a listed recording' })
      return route.fulfill({ status: 200, contentType: 'audio/wav', body: fs.readFileSync(path.join(o.dir, file)) })
    })
    const page = ctx.pages()[0] || await ctx.newPage()
    page.on('console', (m) => {
      if (m.type() === 'log') console.log(m.text())
      else if (m.type() === 'error') console.error(m.text())
    })
    page.on('pageerror', e => console.error(`page error: ${e.message}`))
    await page.goto(o.url)
    await page.waitForFunction(() => window.liveLab && window.liveLab.ready, null, { timeout: 30000 })
    const keys = await page.evaluate(() => window.liveLab.keys())
    console.log(`profile ${o.profile} · keys: ElevenLabs ${keys.elevenLabs}, Anthropic ${keys.anthropic}`)
    if (o.mode === 'setup') {
      console.log('Paste the keys in the window and press Save, then close the window.')
      await new Promise(resolve => ctx.on('close', resolve))
      return
    }
    console.log(`${files.length} recordings from ${o.dir} · mode ${o.mode}`)
    let report
    try {
      report = await page.evaluate(([mode, list, opts]) => window.liveLab.run(mode, list, opts), [o.mode, files, { pace: o.pace }])
    } catch (e) {
      // the page's own message, without the browser's stack
      throw new Error(String(e.message || e).split('\n')[0].replace(/^page\.evaluate: (Error: )?/, ''))
    }
    console.log(report)
  } finally {
    await ctx.close().catch(() => {})
    stopVite()
  }
}

main().catch((e) => {
  console.error(e && e.message ? e.message : e)
  process.exit(1)
})
