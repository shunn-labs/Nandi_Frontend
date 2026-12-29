// The desktop app's bridge as the page sees it (lib/desktop.js): which shell it is (contract 2 has its
// own Settings window, contract 3 the talk key and the pop-up card), the state sent for the tray, the
// ready call, and the sign-in hand-back. In Node there is no
// window, so the module's own bridge is absent and every helper is tested with a stand-in.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as desktopMod from './desktop.js'
import {
  canOpenDesktopSettings, canCaption, canPopup, contractOf, desktopCaption, desktopContract, desktopLoginRequest, desktopLoginUrl, desktopPopup, hasCaption, hasPopup,
  desktopPc, hasSettingsWindow, isDesktop, openDesktopSettings, pcOf, readySender, stateReporter, talkShortcut,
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
      ready: (...a) => calls.push(['ready', ...a]),
      // 0.2 answers an old page's pop-up calls with stand-ins that do nothing
      popup: { show: () => calls.push(['popup.show']), resize: () => {}, hide: () => calls.push(['popup.hide']), focus: () => {} },
    },
  }
}

/** The talk-key shell's bridge (0.3, contract 3): the pop-up card's window as src/preload.js has it. */
function talkShell() {
  const calls = []
  const listeners = new Set()
  let st = { open: false, visible: false }
  return {
    calls,
    emit: (s) => { st = s; for (const fn of listeners) fn(s) },
    bridge: {
      version: '0.3.0', platform: 'linux', contract: 3,
      shortcuts: { talk: { accelerator: 'Control+Alt+N', label: 'Ctrl+Alt+N', ok: true } },
      openSettings: (section) => calls.push(['openSettings', section]),
      setState: (s) => calls.push(['setState', s]),
      ready: (...a) => calls.push(['ready', ...a]),
      popup: {
        show: (h) => calls.push(['show', h]),
        resize: (h) => calls.push(['resize', h]),
        hide: () => calls.push(['hide']),
        focus: () => calls.push(['focus']),
        state: () => st,
        onState: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
      },
    },
  }
}

test('in a browser: no desktop mode, contract 0, no Settings window to open, no pop-up', () => {
  assert.equal(isDesktop, false)
  assert.equal(desktopContract, 0)
  assert.equal(canOpenDesktopSettings, false)
  assert.equal(openDesktopSettings('general'), false)
  assert.equal(canPopup, false)
  const popup = desktopPopup()
  popup.show(120)
  popup.hide()
  assert.deepEqual(popup.state(), { open: false, visible: false })
  assert.equal(typeof popup.onState(() => {}), 'function')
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

test('ready: once; a contract-3 shell hears that the page answers the talk key, an older one gets ready() as before', () => {
  const t = talkShell()
  const readyT = readySender(t.bridge)
  readyT()
  readyT()
  assert.deepEqual(t.calls, [['ready', { talk: true }]], 'sent once, with talk: true')

  const slim = slimShell()
  readySender(slim.bridge)()
  assert.deepEqual(slim.calls, [['ready']], 'contract 2: no argument (its window comes forward on the key)')

  const old = { ready: (...a) => { old.calls.push(a) }, calls: [] }
  readySender(old)()
  assert.deepEqual(old.calls, [[]], 'contract 1 too')
  readySender(null)()                                           // a browser: nothing
})

test('the talk key: only a contract-3 shell has one, as it registered it', () => {
  assert.deepEqual(talkShortcut(talkShell().bridge), { label: 'Ctrl+Alt+N', ok: true })
  assert.deepEqual(talkShortcut({ contract: 3, shortcuts: { talk: { accelerator: 'Control+Alt+N', ok: false } } }),
    { label: 'Control+Alt+N', ok: false }, 'taken by another app: it says so')
  assert.equal(talkShortcut(slimShell().bridge), null)
  assert.equal(talkShortcut({ contract: 3 }), null)
  assert.equal(talkShortcut(null), null)
})

test('the pop-up card: only a contract-3 shell moves it; the heights are whole pixels', () => {
  const t = talkShell()
  assert.equal(hasPopup(t.bridge), true)
  const popup = desktopPopup(t.bridge)
  popup.show(181.2)
  popup.resize('203.7')
  popup.resize(undefined)
  popup.focus()
  popup.hide()
  assert.deepEqual(t.calls, [['show', 182], ['resize', 204], ['resize', 0], ['focus'], ['hide']])

  const seen = []
  const off = popup.onState(s => seen.push(s))
  t.emit({ open: true, visible: true })
  assert.deepEqual(popup.state(), { open: true, visible: true })
  t.emit({ open: true, visible: false, reason: 'closed' })
  off()
  t.emit({ open: false, visible: false })
  assert.deepEqual(seen, [{ open: true, visible: true }, { open: true, visible: false, reason: 'closed' }], 'unsubscribed after off()')

  const slim = slimShell()
  assert.equal(hasPopup(slim.bridge), false, "0.2's stand-in pop-up is not a card window")
  const none = desktopPopup(slim.bridge)
  none.show(120)
  none.hide()
  assert.deepEqual(slim.calls, [], 'nothing reaches a contract-2 shell')
  assert.deepEqual(none.state(), { open: false, visible: false })
  assert.equal(hasPopup({ contract: 3 }), false, 'no popup object: nothing to call')

  const broken = { contract: 3, popup: { show: () => { throw new Error('gone') }, hide: () => { throw new Error('gone') },
    state: () => { throw new Error('gone') }, onState: () => { throw new Error('gone') } } }
  const b = desktopPopup(broken)
  b.show(100)
  b.hide()
  assert.deepEqual(b.state(), { open: false, visible: false }, 'a failing call is swallowed')
  assert.equal(typeof b.onState(() => {}), 'function')
})

test('the caption, the small globe with its line: contract 5 only, and safe anywhere', () => {
  const calls = []
  const bridge = { contract: 5, caption: { show: () => calls.push('show'), hide: () => calls.push('hide') } }
  assert.equal(hasCaption(bridge), true)
  assert.equal(hasCaption({ ...bridge, contract: 4 }), false)
  assert.equal(hasCaption({ contract: 5 }), false, 'no caption object: nothing to call')
  assert.equal(hasCaption(null), false)
  assert.equal(canCaption, false, 'none in a browser')
  const c = desktopCaption(bridge)
  c.show()
  c.hide()
  assert.deepEqual(calls, ['show', 'hide'])
  desktopCaption({ ...bridge, contract: 4 }).show()
  desktopCaption(null).hide()
  assert.equal(calls.length, 2, 'an older app gets no calls')
  desktopCaption({ contract: 5, caption: { show: () => { throw new Error('gone') }, hide: () => {} } }).show()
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

test('which of his PCs the app is on: only a PC id, and nothing in a browser or an older app', () => {
  assert.equal(pcOf({ contract: 4, pc: 'pc2' }), 'pc2')
  assert.equal(pcOf({ contract: 4, pc: 'pc' }), 'pc')
  assert.equal(pcOf({ contract: 4 }), '')
  assert.equal(pcOf({ pc: 'tablet' }), '')
  assert.equal(pcOf({ pc: 2 }), '')
  assert.equal(pcOf(null), '')
  assert.equal(desktopPc, '')
})
