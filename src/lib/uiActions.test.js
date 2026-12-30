// What the brain sends to this page must reach the part that acts on it. uiActions.js says which
// actions go to the listeners; ChatView's listener handles them. An action that is missing in the list is thrown
// away without a word (30 Dec 2026: `call_state`, so Live never slept through a call on the PC).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { UI_ACTIONS } from './uiActions.js'

/** Not from the brain: clientControl.js says this one itself. */
const LOCAL = new Set(['ui_disconnected'])

test('every action ChatView handles is let through to it', () => {
  const src = readFileSync(new URL('../components/ChatView.jsx', import.meta.url), 'utf8')
  const from = src.indexOf('onUiFrame((f) => {')
  assert.ok(from > 0, 'the listener moved: look for it again')
  const body = src.slice(from, src.indexOf('\n  }), [', from))
  const handled = [...body.matchAll(/^ {6}case '([a-z_]+)'/gm)].map(m => m[1])
  assert.ok(handled.length > 20 && handled.includes('call_state'), `found only ${handled.join(', ')}`)
  assert.deepEqual(handled.filter(a => !UI_ACTIONS.has(a) && !LOCAL.has(a)), [])
})
