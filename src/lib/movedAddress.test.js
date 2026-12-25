import test from 'node:test'
import assert from 'node:assert/strict'
import { movedAddress } from './movedAddress.js'

test('a saved old address is read as the new one', () => {
  assert.equal(movedAddress('wss://vision.shunnlabs.in/ws/signal'), 'wss://sanjay.shunnlabs.in/ws/signal')
  assert.equal(movedAddress('https://audio.shunnlabs.in'), 'https://sanjay.shunnlabs.in')
  assert.equal(movedAddress('https://media.shunnlabs.in/cam/whep'), 'https://sanjay.shunnlabs.in/cam/whep')
  assert.equal(movedAddress(' https://dev-audio.shunnlabs.in/ '), 'https://dev-sanjay.shunnlabs.in/')
  assert.equal(movedAddress('wss://dev-vision.shunnlabs.in/ws/signal'), 'wss://dev-sanjay.shunnlabs.in/ws/signal')
})

test('every other address stays as it was typed', () => {
  for (const url of ['http://127.0.0.1:8200', 'ws://localhost:8765/ws/signal', 'https://sanjay.shunnlabs.in',
    'https://audio.shunnlabs.in.example.com', 'https://brain.shunnlabs.in', '']) {
    assert.equal(movedAddress(url), url)
  }
  assert.equal(movedAddress(null), '')
})
