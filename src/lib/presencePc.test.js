// The register frame names the PC the desktop app is installed on (he has two), so that the brain acts on the one
// he is speaking from. The bridge must be there before the modules load, so this has a file of its own.
import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.window = {
  innerWidth: 1280, innerHeight: 800,
  nandiDesktop: { contract: 4, pc: 'pc2', windowState: () => ({ visible: true, focused: true }), onWindowState: () => () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
}
globalThis.document = { hidden: false, hasFocus: () => true, addEventListener: () => {}, querySelector: () => null }

const { registerFields } = await import('./presence.js')

test('the desktop app on the second PC registers as pc2', () => {
  const f = registerFields()
  assert.equal(f.kind, 'desktop')
  assert.equal(f.pc, 'pc2')
})
