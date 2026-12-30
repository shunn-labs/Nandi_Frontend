// learned.test.js — sentences he corrected, and the same one again (spec L-035).
//
//     node --test src/lib/live/learned.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AGAIN_SAME, KEEP_DAYS, LEARNED_KEY, Learned, MAX, SAME, alike } from './learned.js'

const storage = (items = {}) => ({ items, getItem: k => items[k] ?? null, setItem: (k, x) => { items[k] = x } })
const LIGHT = 'turn off the bedroom light'

test('the same sentence again goes his way, in the same situation, on every device with that storage', () => {
  const st = storage()
  const phone = new Learned({ storage: st })
  const pc = new Learned({ storage: st })
  assert.equal(pc.whose(LIGHT, 'idle'), '')
  phone.add(LIGHT, 'not_nandi', 'idle')
  for (const l of [phone, pc, new Learned({ storage: st })]) {
    assert.equal(l.whose('Turn off the bedroom lights.', 'idle'), 'not_nandi')
    assert.equal(l.whose(LIGHT, 'talking'), '')
    assert.equal(l.whose('turn off the kitchen fan', 'idle'), '')
  }
  pc.add('Turn off the bedroom lights!', 'nandi', 'idle')
  assert.equal(phone.whose(LIGHT, 'idle'), 'nandi', 'his newest word counts')
  assert.equal(phone.list().length, 1)
})

test('short lines are not kept; the oldest go when there are too many, and all after a while', () => {
  let now = 1e12
  const l = new Learned({ wallMs: () => now })
  for (const x of ['', 'haan theek hai', 'okay']) l.add(x, 'not_nandi', 'idle')
  assert.deepEqual(l.list(), [])
  const line = (i) => {                                            // 24 letters by chance, in six words: none like another
    let x = i * 7919 + 17
    const letter = () => String.fromCharCode(97 + Math.floor((x = (x * 48271) % 2147483647) / 1000) % 26)
    return Array.from({ length: 6 }, () => letter() + letter() + letter() + letter()).join(' ')
  }
  for (let i = 0; i < MAX + 5; i++) l.add(line(i), 'nandi', 'idle')
  assert.equal(l.list().length, MAX)
  assert.equal(l.whose(line(MAX + 4), 'idle'), 'nandi')
  now += KEEP_DAYS * 86400000 + 1
  assert.deepEqual([l.list(), l.whose(line(MAX + 4), 'idle')], [[], ''])
})

test('a damaged or refusing storage never stops Live', () => {
  const errors = []
  const bad = new Learned({ storage: { getItem: () => '{oops', setItem: () => { throw new Error('full') } }, onError: e => errors.push(e) })
  assert.equal(bad.whose(LIGHT, 'idle'), '')
  bad.add(LIGHT, 'nandi', 'idle')
  assert.ok(errors.length >= 2)
  assert.equal(new Learned({ storage: storage({ [LEARNED_KEY]: '[1, null, {"text": 5}, {"text": "a"}]' }) }).whose(LIGHT, 'idle'), '')
})

test('how alike two lines are', () => {
  assert.equal(alike('Turn off the fan!', 'turn off the fan'), 100)
  assert.ok(alike(LIGHT, 'turn off the bedroom lights') >= SAME)
  assert.ok(alike('turn off the fan', 'turn off the fan please') >= AGAIN_SAME)
  assert.ok(alike('turn off the fan please', 'open the calculator now') < AGAIN_SAME)
  assert.equal(alike('fan off', 'open the calculator and turn the fan off after it'), 0)
  assert.equal(alike('पंखा बंद कर दो', 'पंखा बंद कर दो।'), 100)
  assert.equal(alike('', ''), 0)
})
