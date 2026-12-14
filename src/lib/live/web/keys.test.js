// The keys Live needs (the app's LiveKeys): cleaned when pasted, masked when shown, kept per site.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEY_ITEMS, LiveKeys, cleanKey, liveKeysMissing, maskKey, missingText } from './keys.js'
import { MemoryStorage } from './test/fakes.js'

test('a pasted key loses its spaces, newline and quotes', () => {
  assert.equal(cleanKey('  "sk-ant-api03-abc"\n'), 'sk-ant-api03-abc')
  assert.equal(cleanKey("'xi_123' "), 'xi_123')
  assert.equal(cleanKey(null), '')
})

test('a key is shown masked: enough to tell which one it is', () => {
  assert.equal(maskKey(''), 'not set')
  assert.equal(maskKey('   '), 'not set')
  assert.equal(maskKey('short'), '••••')
  assert.equal(maskKey('sk-ant-api03-0123456789wxyz'), 'sk-ant…wxyz')
})

test('saving: null leaves a value, "" clears it, the voice falls back to the default', () => {
  const storage = new MemoryStorage()
  const keys = new LiveKeys({ storage, defaultVoice: 'GEORGE' })
  assert.deepEqual(keys.value, { elevenLabs: '', anthropic: '', voiceId: 'GEORGE', name: '', missing: ['ElevenLabs key', 'Anthropic key'] })
  keys.save({ elevenLabs: ' xi-key ', anthropic: '"sk-ant-key"', voiceId: 'VOICE1' })
  assert.equal(storage.getItem(KEY_ITEMS.elevenLabs), 'xi-key')
  assert.equal(storage.getItem(KEY_ITEMS.anthropic), 'sk-ant-key')
  assert.deepEqual(keys.value, { elevenLabs: 'xi-key', anthropic: 'sk-ant-key', voiceId: 'VOICE1', name: '', missing: [] })
  keys.save({ anthropic: null, voiceId: '' })
  assert.equal(keys.value.anthropic, 'sk-ant-key')
  assert.equal(keys.value.voiceId, 'GEORGE')
  assert.equal(storage.getItem(KEY_ITEMS.voiceId), null)
  keys.save({ elevenLabs: '' })
  assert.deepEqual(keys.value.missing, ['ElevenLabs key'])
  assert.deepEqual(liveKeysMissing(storage), ['ElevenLabs key'])
})

test('the keys live under nandi.live.* and the message names what is missing', () => {
  assert.deepEqual(Object.values(KEY_ITEMS), ['nandi.live.elevenlabs', 'nandi.live.anthropic', 'nandi.live.voice_id', 'nandi.live.name'])
  assert.equal(missingText(['ElevenLabs key', 'Anthropic key']), 'Paste your ElevenLabs key and Anthropic key in Live settings first.')
})

test('blocked site data: no keys, and nothing throws', () => {
  const blocked = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  const keys = new LiveKeys({ storage: blocked })
  assert.deepEqual(keys.value.missing, ['ElevenLabs key', 'Anthropic key'])
  assert.doesNotThrow(() => keys.save({ elevenLabs: 'x' }))
  assert.deepEqual(new LiveKeys({ storage: null }).value.missing, ['ElevenLabs key', 'Anthropic key'])
})

test('the name Nandi calls you: tidied, kept, cleared', () => {
  const storage = new MemoryStorage()
  const keys = new LiveKeys({ storage })
  keys.save({ name: '  Ravi   Kumar \n' })
  assert.equal(keys.value.name, 'Ravi Kumar')
  assert.equal(storage.getItem(KEY_ITEMS.name), 'Ravi Kumar')
  keys.save({ name: 'x'.repeat(60) })
  assert.equal(keys.value.name.length, 40)
  keys.save({ name: '' })
  assert.equal(keys.value.name, '')
})
