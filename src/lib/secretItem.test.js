import { test } from 'node:test'
import assert from 'node:assert/strict'
import { masked, secretItem } from './secretItem.js'
import { copySecret } from './clipboard.js'

test('a show_secret frame becomes a key card with its own time', () => {
  const it = secretItem({ action: 'show_secret', wid: 'secret-1', name: 'EXA_API_KEY', where: 'vps · nandi-brain',
    value: 'exa-x', ttl: 60 }, 1000)
  assert.deepEqual(it, { id: 'secret-1', at: 1000, name: 'EXA_API_KEY', where: 'vps · nandi-brain', value: 'exa-x', life: 60 })
})

test('no name or no value: no card', () => {
  assert.equal(secretItem({ name: 'X', value: '' }), null)
  assert.equal(secretItem({ value: 'v' }), null)
  assert.equal(secretItem(null), null)
})

test('its time is held between 5 s and 5 minutes', () => {
  assert.equal(secretItem({ name: 'X', value: 'v', ttl: 99999 }, 0).life, 300)
  assert.equal(secretItem({ name: 'X', value: 'v', ttl: 1 }, 0).life, 5)
  assert.equal(secretItem({ name: 'X', value: 'v' }, 0).life, 60)
})

test('what is drawn: four characters and stars, never how long it is; of a short key only stars', () => {
  assert.equal(masked('sk-ant-api03-abcdefgh'), 'sk-a****************')
  assert.equal(masked('sk-ant-api03-abcdefgh'.repeat(9)), 'sk-a****************')
  assert.equal(masked('12345678901'), '****************')
  assert.equal(masked('a\nbcdefghijklmnop'), 'abc****************')
})

test('copying: the desktop app does it and wipes it later; a browser only copies; refused is said', async () => {
  const asked = []
  const shell = (answer) => ({ contract: 4, copySecret: async (t) => { asked.push(t); return answer } })
  assert.equal(await copySecret('exa-1', shell(true)), 'wiped')
  assert.equal(await copySecret('exa-2', shell(false)), '')
  assert.equal(await copySecret('exa-3', { contract: 4, copySecret: async () => { throw new Error('gone') } }), '')
  assert.deepEqual(asked, ['exa-1', 'exa-2'])
  const page = (writeText) => ({ writeText: async (t) => { asked.push(t); return writeText() } })
  assert.equal(await copySecret('exa-4', null, page(() => undefined)), 'copied')
  assert.equal(await copySecret('exa-5', { contract: 3 }, page(() => undefined)), 'copied', 'an older app has no copy of its own')
  assert.equal(await copySecret('exa-6', null, page(() => { throw new Error('not in front') })), '')
  assert.equal(await copySecret('exa-7', null, null), '', 'a page without a clipboard')
  assert.deepEqual(asked, ['exa-1', 'exa-2', 'exa-4', 'exa-5', 'exa-6'])
})
