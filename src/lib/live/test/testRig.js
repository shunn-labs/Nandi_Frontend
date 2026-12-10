// ═══════════════════════════════════════════════════════════
//  testRig.js  –  what the Live tests share (Node only, never bundled)
//
//    runTest / testScope   kotlinx-coroutines-test in small: virtual time in
//                          seconds, runCurrent, advanceTimeBy (timers due at
//                          exactly the target are not run), advanceUntilIdle,
//                          drive(promise) (runTest's auto-advance while the test
//                          body waits), a background signal, and a failure in
//                          any launched job fails the test
//    the fakes             Clock, MemoryStorage
//    pack, cases           the conversation pack and rule-cases.json
// ═══════════════════════════════════════════════════════════

import fs from 'node:fs'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parsePack } from '../pack.js'
import { createScheduler, launch } from '../scheduler.js'

const here = path.dirname(fileURLToPath(import.meta.url))

export const packText = fs.readFileSync(path.join(here, '..', 'pack', 'conversation-pack.json'), 'utf8')
export const sourceText = fs.readFileSync(path.join(here, '..', 'pack', 'SOURCE.md'), 'utf8')
export const pack = parsePack(packText)
export const cases = JSON.parse(fs.readFileSync(path.join(here, 'rule-cases.json'), 'utf8'))

// ── virtual time ────────────────────────────────────────────────────────

/** Lets every queued promise job run (all engine work here is promise jobs: no real I/O). */
export async function flush() {
  await nextTurn()
  await nextTurn()
}

export function testScope() {
  let vt = 0
  const errors = []
  const onError = (e) => { errors.push(e) }
  const sched = createScheduler({ now: () => vt, onError })
  const root = new AbortController()
  const background = new AbortController()

  async function runCurrent() {
    for (;;) {
      await flush()
      if (sched.pump(vt) === 0) return
    }
  }

  return {
    sched,
    errors,
    onError,
    /** The test's own scope (TestScope): jobs launched here are cancelled when the test ends. */
    signal: root.signal,
    /** backgroundScope. */
    backgroundSignal: background.signal,
    /** Virtual time in seconds (testScheduler.currentTime / 1000). */
    clock: () => vt,
    get now() { return vt },
    flush,
    runCurrent,
    async advanceTimeBy(sec) {
      const target = vt + sec
      await runCurrent()
      for (;;) {
        const due = sched.nextDue()
        if (due == null || !(due < target)) break
        vt = Math.max(vt, due)
        await runCurrent()
      }
      vt = target
    },
    async advanceUntilIdle() {
      for (let i = 0; i < 100000; i++) {
        await runCurrent()
        const due = sched.nextDue()
        if (due == null) return
        vt = Math.max(vt, due)
      }
      throw new Error('advanceUntilIdle: never idle')
    },
    /** Awaits `promise`, moving virtual time on whenever nothing else can run (runTest's auto-advance). */
    async drive(promise) {
      let settled = false
      const p = Promise.resolve(promise)
      p.then(() => { settled = true }, () => { settled = true })
      for (let i = 0; !settled; i++) {
        if (i > 100000) throw new Error('drive: never finished')
        await runCurrent()
        if (settled) break
        const due = sched.nextDue()
        if (due == null) {
          await flush()
          if (!settled) throw new Error('drive: waiting on something no timer will bring')
        } else {
          vt = Math.max(vt, due)
        }
      }
      return p
    },
    launch(block, { background: bg = false } = {}) {
      return launch(block, { signal: bg ? background.signal : root.signal, onError })
    },
    end() {
      background.abort()
      root.abort()
    },
  }
}

/** Kotlin's runTest: the body gets the scope; afterwards every job is cancelled and any job failure fails the test. */
export async function runTest(fn) {
  const s = testScope()
  try {
    await fn(s)
  } finally {
    s.end()
    await flush()
  }
  if (s.errors.length) throw s.errors[0]
}

// ── the fakes (the agent's tests/conftest.py) ───────────────────────────

export class Clock {
  constructor(t = 1000) {
    this.t = t
  }

  advance(s) {
    this.t += s
  }
}

export class MemoryStorage {
  constructor() {
    this.map = new Map()
  }

  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
}
