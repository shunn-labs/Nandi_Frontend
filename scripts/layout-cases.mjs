#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  layout-cases.mjs  –  the shared cases of the card layout (src/lib/stage/layoutCases.js)
//
//    npm run layout-cases                 write src/lib/stage/layout-cases.json anew
//    npm run layout-cases -- <app>        and its copy in the app's working copy
//    npm run layout-cases -- --check [<app>]   only say whether they are right (exit 1 if not)
//
//  Write them anew only when layout.ts is meant to give other boxes, and look at the pictures first
//  (scripts/cards).
// ═══════════════════════════════════════════════════════════

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { casesText } from '../src/lib/stage/layoutCases.js'

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'stage', 'layout-cases.json')
const IN_APP = 'core/src/test/resources/layout-cases.json'

const check = process.argv.includes('--check')
const files = [HERE, ...process.argv.slice(2).filter(a => !a.startsWith('--')).map(app => path.join(app, IN_APP))]
const text = casesText()
let bad = 0
for (const file of files) {
  const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text
  if (check) console.log(`${same ? 'right' : 'WRONG'}  ${file}`)
  else if (!same) { fs.writeFileSync(file, text); console.log(`written  ${file}`) } else console.log(`same  ${file}`)
  if (!same) bad++
}
process.exit(check && bad ? 1 : 0)
