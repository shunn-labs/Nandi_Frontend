import test from 'node:test'
import assert from 'node:assert/strict'
import { isOwnMicrophone, microphoneError, soundButton } from './tileSound.js'

const PC = { clientId: 'web_react_abc', ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0 Safari/537.36' }
const MAC = { clientId: 'web_react_mac', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0 Safari/537.36' }
const PHONE = { clientId: 'web_react_ph', touch: true, ua: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/143.0 Mobile Safari/537.36' }
const TABLET = { clientId: 'web_react_tb', touch: true, ua: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/143.0 Safari/537.36' }
const BIG_TABLET = { ...PC, touch: true }

test('a screen starts muted when it is the microphone itself', () => {
  assert.equal(isOwnMicrophone('web_react_abc_camera', PC), true)
  assert.equal(isOwnMicrophone('web_react_abc_camera_object_detection', PC), true)      // the same camera with boxes
  assert.equal(isOwnMicrophone('ubuntu_pc_camera', PC), true)
  assert.equal(isOwnMicrophone('phone_back_camera', PHONE), true)
  assert.equal(isOwnMicrophone('tab_phone_front_camera', TABLET), true)
  assert.equal(isOwnMicrophone('tab_phone_front_camera', BIG_TABLET), true)
})

test('every other camera is heard at once', () => {
  assert.equal(isOwnMicrophone('web_react_abcdef_camera', PC), false)                   // another browser, similar id
  assert.equal(isOwnMicrophone('phone_back_camera', PC), false)
  assert.equal(isOwnMicrophone('labcam', PC), false)
  assert.equal(isOwnMicrophone('ubuntu_pc_camera', MAC), false)
  assert.equal(isOwnMicrophone('ubuntu_pc_camera', PHONE), false)
  assert.equal(isOwnMicrophone('ubuntu_pc_camera', BIG_TABLET), false)
  assert.equal(isOwnMicrophone('tab_phone_front_camera', PHONE), false)                 // the tablet's, on the phone
  assert.equal(isOwnMicrophone('phone_back_camera', TABLET), false)
  assert.equal(isOwnMicrophone('', PC), false)
  assert.equal(isOwnMicrophone('ubuntu_pc_camera'), false)
})

test('the sound button says what is the case', () => {
  assert.deepEqual([soundButton({ hear: true }).on, soundButton({ hear: true }).text], [true, 'Sound on'])
  assert.equal(soundButton({ hear: false }).text, 'Sound off')
  assert.equal(soundButton({ hear: false, own: true }).text, 'Muted, own microphone')
  assert.equal(soundButton({ hear: true, own: true }).text, 'Sound on')                 // turned on by hand
  assert.equal(soundButton({ hear: true, blocked: true }).text, 'Tap to hear')
  assert.equal(soundButton({ hear: true, blocked: true }).on, false)
})

test('a missing microphone never stops the picture, and the reason is said', () => {
  assert.match(microphoneError({ name: 'NotAllowedError' }), /blocked.*without sound/)
  assert.match(microphoneError({ name: 'NotFoundError' }), /No microphone found/)
  assert.match(microphoneError(new Error('busy')), /busy/)
})
