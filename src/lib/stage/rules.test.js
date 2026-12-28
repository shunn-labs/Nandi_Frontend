// The rule book of the cards (rules.ts) against the list the brain, this page and the phone app share
// (card-cases.json, written by the brain: python -m test.card_cases).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { actsIn, actsOf, BACK_S, BOOK, closesAt, decide, isClear, lifeOf, numbersAfter, ruleOf, takeRules, waitsForSpeech } from './rules.ts'

const text = readFileSync(new URL('./card-cases.json', import.meta.url), 'utf8')
const list = JSON.parse(text)

test('the copy of the list was not edited by hand', () => {
  const below = text.slice(text.indexOf('\n', text.indexOf('"stamp":')) + 1)
  assert.equal(createHash('sha256').update(below).digest('hex').slice(0, 16), list.stamp)
})

test('this page was built with the brain\'s rule book', () => {
  assert.deepEqual(BOOK, list.rules)
})

for (const c of list.life) {
  test(`life: ${c.kind}, ${c.words} words${c.failed ? ', failed' : ''}: ${c.life_s} s`, () => {
    assert.equal(lifeOf(c.kind, c.words, c.failed), c.life_s)
  })
}

for (const c of list.clock) {
  test(`clock: ${c.name}`, () => assert.equal(closesAt(c), c.closes))
}

test('clock: a key\'s own time, when its frame says one', () => {
  assert.equal(closesAt({ kind: 'key', opened: 100, shown: 100, life: 30 }), 130)
  assert.equal(closesAt({ kind: 'key', opened: 100, shown: 100, life: 9000 }), 400)
})

test('only what Nandi speaks about waits for her to finish', () => {
  assert.deepEqual(Object.keys(BOOK).filter(waitsForSpeech), ['answer', 'note'])
})

for (const c of list.numbers) {
  test(`numbers: ${c.events.join(' ')}`, () => {
    let cards = [], numbers = new Map()
    for (const e of c.events) {
      const [id, kind] = e.slice(1).split(' ')
      cards = e[0] === '+' ? [...cards, { id, kind }] : cards.filter(x => x.id !== id)
      numbers = numbersAfter(numbers, cards)
    }
    assert.deepEqual(Object.fromEntries(numbers), c.numbers)
  })
}

const NOW = 10000
for (const c of list.cases) {
  test(`case: ${c.name}`, () => {
    const cards = c.cards.map((card, i) => ({ state: 'open', locked: false, at: i, ...card }))
    const closed = (c.closed || []).map(g => ({ at: NOW - g.ago_s, cards: g.cards.map(x => ({ state: 'open', locked: false, ...x })) }))
    const before = JSON.stringify([cards, closed])
    const got = decide(cards, closed, c.act, NOW, c.one === true)
    assert.deepEqual(got.done.map(d => [d.do, d.card.id]), c.done, 'done')
    assert.deepEqual(got.left.map(l => [l.id, l.why]), c.left, 'left')
    const stands = (x) => [x.state, x.locked && 'locked', x.size, x.side].filter(Boolean).join(' ')
    assert.deepEqual(Object.fromEntries(got.cards.map(x => [x.id, stands(x)])), c.after, 'after')
    if (c.top) assert.equal(got.cards[got.cards.length - 1].id, c.top, 'in front')
    assert.equal(JSON.stringify([cards, closed]), before, 'what was handed in is not changed')
  })
}

test('what one act closed comes back in one go, and only once', () => {
  const cards = ['a', 'b', 'c'].map((id, i) => ({ id, kind: 'file', state: 'open', locked: i === 1, at: i }))
  const cleared = decide(cards, [], { do: 'clear' }, NOW)
  assert.deepEqual(cleared.closed.map(g => g.cards.map(c => c.id)), [['a', 'c']])
  const back = decide(cleared.cards, cleared.closed, { do: 'back' }, NOW + BACK_S)
  assert.deepEqual(back.cards.map(c => c.id), ['b', 'a', 'c'])
  assert.deepEqual(decide(back.cards, back.closed, { do: 'back' }, NOW + BACK_S).left, [{ why: 'none', id: '' }])
})

test('a card that comes back is not locked, not small', () => {
  const cards = [{ id: 'a', kind: 'file', state: 'min', locked: true, at: 1 }]
  const { closed } = decide(cards, [], { do: 'close', ids: ['a'] }, NOW)
  assert.deepEqual(decide([], closed, { do: 'back' }, NOW + 1).cards, [{ id: 'a', kind: 'file', state: 'open', locked: false, at: 1 }])
})

test('the brain\'s table takes the place of this page\'s, row by row; nonsense is left out', () => {
  try {
    takeRules({ answer: { life_s: 30, on_clear: 'explode', lock: 7, new_field: 1 }, memo: { life_s: 5, numbered: false }, file: 'x', live: null })
    assert.equal(ruleOf('answer').life_s, 30)
    assert.equal(ruleOf('answer').on_clear, 'close')
    assert.equal(ruleOf('answer').lock, 'open')
    assert.equal('new_field' in ruleOf('answer'), false)
    assert.equal(ruleOf('answer').word_s, 0.25)
    assert.deepEqual([lifeOf('memo'), ruleOf('memo').numbered], [5, false])
    assert.deepEqual([ruleOf('file').life_s, ruleOf('live').on_clear], [90, 'stay'])
    takeRules({ answer: { life_s: -1 } })
    assert.equal(ruleOf('answer').life_s, 20)
    takeRules(list.rules)
    assert.deepEqual(ruleOf('key'), BOOK.key)
  } finally { takeRules(undefined) }
  assert.deepEqual(ruleOf('answer'), BOOK.answer)
})

test('the acts of a frame: what this page knows, and nothing without a card named', () => {
  assert.deepEqual(actsOf([{ do: 'close', numbers: [2, 'x'], ids: [] }, { do: 'clear' }, { do: 'back' }, { do: 'dance', what: 'all' },
    { do: 'close' }, { do: 'lock', what: 'cupboard' }, { do: 'copy', what: 'key' }, { do: 'next' }, { do: 'arrange' }, { do: 'bigger' }, null, 'close']),
  [{ do: 'close', numbers: [2] }, { do: 'clear' }, { do: 'back' }, { do: 'copy', what: 'key' }, { do: 'next' }, { do: 'arrange' }])
  assert.deepEqual([actsOf(undefined), actsOf({ do: 'clear' })], [[], []])
})

test('a brain from before card_do says the same in two other frames', () => {
  assert.deepEqual(actsIn({ action: 'card_do', acts: [{ do: 'lock', numbers: [2] }] }), [{ do: 'lock', numbers: [2] }])
  assert.deepEqual(actsIn({ action: 'close_cards', what: 'last_image', file_ids: [] }), [{ do: 'close', what: 'last_image' }])
  assert.deepEqual(actsIn({ action: 'close_cards', file_ids: ['f1'] }), [{ do: 'close', file_ids: ['f1'] }])
  assert.deepEqual(actsIn({ action: 'close_cards' }), [])
  assert.deepEqual(['minimise', 'maximise', 'fullscreen', 'restore', 'spin'].map(d => actsIn({ action: 'window', do: d })),
    [[{ do: 'minimise', what: 'front' }], [{ do: 'max', what: 'front' }], [{ do: 'full', what: 'front' }], [{ do: 'restore', what: 'front' }], []])
  assert.deepEqual(actsIn({ action: 'window', do: 'fullscreen', file_ids: ['f1'] }), [{ do: 'full', file_ids: ['f1'] }])
})

test('"close all" is a clear; all of something named is not', () => {
  assert.deepEqual([{ do: 'clear' }, { do: 'close', what: 'all' }, { do: 'close', what: 'images' }, { do: 'minimise', what: 'all' }].map(isClear),
    [true, true, false, false])
})
