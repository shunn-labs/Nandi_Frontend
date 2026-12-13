import { test } from 'node:test'
import assert from 'node:assert/strict'
import { secretItem } from './secretItem.js'

test('a show_secret frame becomes a card that hides after its ttl', () => {
  const it = secretItem({ action: 'show_secret', wid: 'secret-1', name: 'ANTHROPIC_API_KEY', where: 'vps · nandi-brain',
    value: 'sk-x', ttl: 60 }, 1000)
  assert.deepEqual(it, { id: 'secret-1', name: 'ANTHROPIC_API_KEY', where: 'vps · nandi-brain', value: 'sk-x', until: 61000 })
})

test('no name or no value: no card', () => {
  assert.equal(secretItem({ name: 'X', value: '' }), null)
  assert.equal(secretItem({ value: 'v' }), null)
  assert.equal(secretItem(null), null)
})

test('the ttl is held between 5 s and 2 minutes', () => {
  assert.equal(secretItem({ name: 'X', value: 'v', ttl: 99999 }, 0).until, 120000)
  assert.equal(secretItem({ name: 'X', value: 'v', ttl: 1 }, 0).until, 5000)
  assert.equal(secretItem({ name: 'X', value: 'v' }, 0).until, 60000)
})
