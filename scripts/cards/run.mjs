#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  scripts/cards  –  the card system tried in a real browser
//
//    npm run cards                      every check, side by side (about a minute)
//    npm run cards -- rules key         only these
//    npm run cards -- --serve           only start the two servers, and keep them (another run uses them)
//
//  The page runs against a stand-in brain (test/card_bench.py in the brain's repository): the real card rules
//  and sockets, but no model, no database, no key and no login. Both servers listen on this PC only. They are
//  started here when they are not up yet, and stopped again at the end.
//
//    BRAIN_DIR     the brain's working copy (default: ../brain, then ../Nandi_Brain_Server)
//    BRAIN_PYTHON  its Python (default: BRAIN_DIR/.venv/bin/python)
//    CARDS_SHOTS   where the pictures go (default: the temp folder, nandi-card-shots)
//    CHROME_PATH   Chrome or Chromium (default: the one Playwright has fetched)
//
//  Unit tests (npm test) need none of this.
// ═══════════════════════════════════════════════════════════

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRAIN, PAGE, SHOTS, sleep } from './lib.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WEB = path.join(HERE, '..', '..')
const ALL = ['rules', 'fill', 'hand', 'two', 'spread', 'key', 'talk', 'lines', 'reload', 'other', 'looks', 'dak', 'popup', 'caption']
const AT_ONCE = 5                    // more pages than this at a time slow each other down
const LIMIT_MS = 90_000

const args = process.argv.slice(2)
const serveOnly = args.includes('--serve')
const names = args.filter(a => !a.startsWith('--'))
const unknown = names.filter(n => !ALL.includes(n))
if (unknown.length) { console.error(`no such check: ${unknown.join(', ')} (there are: ${ALL.join(', ')})`); process.exit(2) }

const mine = []
const up = (url) => fetch(url, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false)
async function serve(name, url, cmd, argv, opts) {
  if (await up(url)) return
  const child = spawn(cmd, argv, { ...opts, stdio: ['ignore', 'ignore', 'pipe'] })
  mine.push(child)
  let said = ''
  child.stderr.on('data', (d) => { said = (said + d).slice(-2000) })
  for (let i = 0; i < 80; i++) {
    if (await up(url)) return
    if (child.exitCode !== null) break
    await sleep(250)
  }
  throw new Error(`${name} does not start:\n${said}`)
}
const stop = () => { for (const c of mine) c.kill() }
process.on('SIGINT', () => { stop(); process.exit(130) })

function brainDir() {
  const dir = process.env.BRAIN_DIR || ['../brain', '../Nandi_Brain_Server'].map(d => path.join(WEB, d)).find(d => existsSync(path.join(d, 'test', 'card_bench.py')))
  if (!dir) throw new Error('no working copy of the brain: set BRAIN_DIR')
  return path.resolve(dir)
}

const one = (name) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(HERE, `${name}.mjs`)], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  const timer = setTimeout(() => { out += `\n  FAIL no end after ${LIMIT_MS / 1000} s`; child.kill() }, LIMIT_MS)
  child.on('close', (code) => { clearTimeout(timer); resolve({ name, out, ok: code === 0 }) })
})

let bad = 0
try {
  if (!await up(`${BRAIN}/api/screens`)) {
    const dir = brainDir()
    await serve('the stand-in brain', `${BRAIN}/api/screens`, process.env.BRAIN_PYTHON || path.join(dir, '.venv', 'bin', 'python'),
      ['-m', 'test.card_bench', new URL(BRAIN).port], { cwd: dir })
  }
  // Something is up there already: it must be this folder's page, or another copy's code would be tried unnoticed.
  if (await up(PAGE) && !await fetch(`${PAGE}@fs${path.join(WEB, 'index.html')}`).then(r => r.ok, () => false)) {
    throw new Error(`${PAGE} serves another working copy. Take other ports: CARDS_PAGE=http://127.0.0.1:5299/ CARDS_BRAIN=http://127.0.0.1:8219`)
  }
  await serve('the page', PAGE, 'npx', ['vite', '--host', '127.0.0.1', '--port', new URL(PAGE).port, '--strictPort'], {
    cwd: WEB, env: { ...process.env, VITE_API_BASE: BRAIN, VITE_AUDIO_BASE: BRAIN, VITE_VISION_SIGNAL_URL: `${BRAIN.replace('http', 'ws')}/ws/signal` },
  })
  if (serveOnly) {
    console.log(`the page:  ${PAGE}   (localStorage.user_token = any word: each word is a user of its own)\nthe brain: ${BRAIN}\nCtrl+C stops them`)
    await new Promise(() => {})
  }
  const queue = [...(names.length ? names : ALL)]
  const worker = async () => {
    while (queue.length) {
      const { name, out, ok } = await one(queue.shift())
      if (!ok) bad++
      const lines = out.trimEnd().split('\n')
      console.log([`== ${name}`, ...lines.filter(l => !l.startsWith('  ok'))].join('\n'))
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  console.log(bad ? `${bad} failed` : 'all right', `· pictures in ${SHOTS}`)
} catch (e) {
  console.error(e.message)
  bad = 1
}
stop()
process.exit(bad ? 1 : 0)
