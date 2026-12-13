#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  live-pack-stamp.mjs  –  re-stamp Live's conversation pack after editing it
//
//    node scripts/live-pack-stamp.mjs           write the right stamp into the pack and spec.lock.json
//    node scripts/live-pack-stamp.mjs --check   only say whether the stamp is right (exit 1 if not)
//
//  The rule is in src/lib/live/test/packStamp.js (the same in every copy of Live).
// ═══════════════════════════════════════════════════════════

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stamp, storedStamp, restamped } from '../src/lib/live/test/packStamp.js'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'live', 'pack')
const packPath = path.join(dir, 'conversation-pack.json')
const lockPath = path.join(dir, 'spec.lock.json')

const text = fs.readFileSync(packPath, 'utf8')
const want = stamp(text)
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

if (process.argv.includes('--check')) {
  const ok = storedStamp(text) === want && lock.pack_stamp === want
  console.log(ok ? `stamp ${want}: right` : `stamp wrong: pack says ${storedStamp(text)}, lock says ${lock.pack_stamp}, content gives ${want}`)
  process.exit(ok ? 0 : 1)
}

fs.writeFileSync(packPath, restamped(text))
lock.pack_stamp = want
fs.writeFileSync(lockPath, JSON.stringify(lock, null, 1) + '\n')
console.log(`stamp ${want}`)
