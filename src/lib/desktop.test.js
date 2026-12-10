// The desktop app's bridge as the page sees it (lib/desktop.js): which shell it is (contract 2 has its
// own Settings window), the state sent for the tray, and the sign-in hand-back. In Node there is no
// window, so the module's own bridge is absent and every helper is tested with a stand-in.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as desktopMod from './desktop.js'
import {
  canOpenDesktopSettings, contractOf, desktopContract, desktopLoginRequest, desktopLoginUrl, hasSettingsWindow, isDesktop,
  openDesktopSettings, stateReporter,
} from './desktop.js'

/** The slim shell's bridge (Nandi_Desktop_Assistant 0.2, src/preload.js), as far as these helpers use it. */
function slimShell() {
  const calls = []
  return {
    calls,
    bridge: {
      version: '0.2.0', platform: 'linux', contract: 2,
      openSettings: (section) => calls.push(['openSettings', section]),
      setState: (s) => calls.push(['setState', s]),
    },
  }
}

test('in a browser: no desktop mode, contract 0, no Settings window to open', () => {
  assert.equal(isDesktop, false)
  assert.equal(desktopContract, 0)
  assert.equal(canOpenDesktopSettings, false)
  assert.equal(openDesktopSettings('general'), false)
})

test('the contract: 2 for the slim shell, 1 for the old shells (they name none), 0 without a bridge', () => {
  assert.equal(contractOf(null), 0)
  assert.equal(contractOf(undefined), 0)
  assert.equal(contractOf({}), 1, 'desktop app 0.1 has no contract field')
  assert.equal(contractOf({ contract: 'x' }), 1)
  assert.equal(contractOf({ contract: 0 }), 1)
  assert.equal(contractOf({ contract: 2 }), 2)
  assert.equal(contractOf({ contract: 3 }), 3, 'a later shell keeps what contract 2 has')
})

test('only a contract-2 shell with openSettings opens its Settings window, at the section asked', () => {
  const { bridge, calls } = slimShell()
  assert.equal(hasSettingsWindow(bridge), true)
  assert.equal(openDesktopSettings('backend', bridge), true)
  assert.equal(openDesktopSettings(undefined, bridge), true)
  assert.equal(openDesktopSettings({ evil: true }, bridge), true)
  assert.deepEqual(calls, [['openSettings', 'backend'], ['openSettings', ''], ['openSettings', '']])

  const old = { getSettings: () => Promise.resolve({}), openSettings: () => { throw new Error('never called') } }
  assert.equal(hasSettingsWindow(old), false, 'an old shell: the page asks to update the app instead')
  assert.equal(openDesktopSettings('general', old), false)
  assert.equal(hasSettingsWindow({ contract: 2 }), false, 'no openSettings: nothing to call')

  const broken = { contract: 2, openSettings: () => { throw new Error('gone') } }
  assert.equal(openDesktopSettings('general', broken), false, 'a failing call says so instead of throwing')
})

test('the tray state is merged and sent only when something changed', () => {
  const { bridge, calls } = slimShell()
  const report = stateReporter(bridge)
  report({ connected: true, live: false })
  report({ connected: true })
  report({ live: true, liveListening: true })
  report({ live: true, liveListening: true })
  assert.deepEqual(calls, [
    ['setState', { connected: true, live: false }],
    ['setState', { connected: true, live: true, liveListening: true }],
  ])
  stateReporter(null)({ connected: true })                    // a browser: nothing to send, nothing thrown
})

test('the old voice, pop-up and desktop-settings calls are gone from the page', () => {
  for (const name of ['getDesktopDnd', 'onDesktopDnd', 'getDesktopSettings', 'setDesktopSetting', 'needsApp']) {
    assert.equal(name in desktopMod, false, `${name} is no longer exported`)
  }
})

test('the sign-in hand-back: only a numeric loopback port and a well-formed state', () => {
  const state = 'abcdefghijklmnop0123'
  assert.deepEqual(desktopLoginRequest(`?desktop_login=43210&state=${state}`), { port: 43210, state })
  assert.equal(desktopLoginRequest(`?desktop_login=80&state=${state}`), null, 'no privileged port')
  assert.equal(desktopLoginRequest(`?desktop_login=70000&state=${state}`), null)
  assert.equal(desktopLoginRequest('?desktop_login=43210&state=short'), null)
  assert.equal(desktopLoginRequest(`?desktop_login=4321x&state=${state}`), null)
  assert.equal(desktopLoginRequest(''), null)
  const url = new URL(desktopLoginUrl({ port: 43210, state }, 'tok en'))
  assert.equal(url.origin, 'http://127.0.0.1:43210')
  assert.equal(url.pathname, '/done')
  assert.equal(url.searchParams.get('state'), state)
  assert.equal(url.searchParams.get('token'), 'tok en')
})
