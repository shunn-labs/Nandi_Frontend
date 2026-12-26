// Small per-device screen preferences (lib/uiPrefs.js): the Nandi box's quiet time, the Space key.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SPACE_MODE_CHOICES, TALK_LINGER_CHOICES, TALK_LINGER_DEFAULT,
  getSpaceMode, getTalkLinger, normalizeUiControl, setSpaceMode, setTalkLinger,
} from './uiPrefs.js'

function withStorage(initial, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage')
  const old = globalThis.localStorage
  const data = new Map(Object.entries(initial))
  globalThis.localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)) },
    removeItem: (k) => { data.delete(k) },
  }
  try { return fn(data) } finally {
    if (had) globalThis.localStorage = old
    else delete globalThis.localStorage
  }
}

test('the box’s quiet time: 12 s by default, and the choices the owner gets', () => {
  assert.equal(TALK_LINGER_DEFAULT, 12)
  assert.deepEqual(TALK_LINGER_CHOICES.map(c => c.value), [5, 8, 12, 20, 30, 60])
  withStorage({}, () => assert.equal(getTalkLinger(), 12))
})

test('a choice is kept on this device; anything else falls back to 12 s', () => {
  withStorage({}, (data) => {
    assert.equal(setTalkLinger(30), 30)
    assert.equal(data.get('nandi_talk_linger'), '30')
    assert.equal(getTalkLinger(), 30)
    assert.equal(setTalkLinger(7), 12)                  // not one of the choices
    assert.equal(getTalkLinger(), 12)
  })
  withStorage({ nandi_talk_linger: 'soon' }, () => assert.equal(getTalkLinger(), 12))
})

test('no storage at all (blocked site data): the default, and no error', () => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage')
  const old = globalThis.localStorage
  globalThis.localStorage = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
  try {
    assert.equal(getTalkLinger(), 12)
    assert.equal(setTalkLinger(20), 20)
  } finally {
    if (had) globalThis.localStorage = old
    else delete globalThis.localStorage
  }
})

test('the Space key: tap to start and tap to stop by default; hold when chosen; kept on this device', () => {
  assert.deepEqual(SPACE_MODE_CHOICES.map(c => c.value), ['tap', 'hold'])
  withStorage({}, (data) => {
    assert.equal(getSpaceMode(), 'tap')
    assert.equal(setSpaceMode('hold'), 'hold')
    assert.equal(data.get('nandi_space_mode'), 'hold')
    assert.equal(getSpaceMode(), 'hold')
    assert.equal(setSpaceMode('wiggle'), 'tap')
  })
  withStorage({ nandi_space_mode: 'sometimes' }, () => assert.equal(getSpaceMode(), 'tap'))
})

test('Nandi may switch this device’s camera, its sound, or the microphone alone', () => {
  for (const target of ['camera', 'camera_sound', 'microphone']) {
    assert.deepEqual(normalizeUiControl({ action: 'ui_set', target, value: 'on' }), { action: 'ui_set', target, value: true })
    assert.deepEqual(normalizeUiControl({ action: 'ui_set', target, value: false }), { action: 'ui_set', target, value: false })
  }
  assert.equal(normalizeUiControl({ action: 'ui_set', target: 'speaker', value: 'on' }), null)      // unknown: ignored
})
