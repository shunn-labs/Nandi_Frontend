import test from 'node:test'
import assert from 'node:assert/strict'
import CASES from './journal/cases.json' with { type: 'json' }
import {
  append, CARDS_MAX, facts, FILTERS, flow, flowBack, flowEnd, flowRenew, headline, hits, merge, peek, readEntry, renew, rows, STREAM_MAX,
  told, took, under, when,
} from './journal.js'

const fed = (frames) => frames.map(readEntry).filter(Boolean).reduce(merge, [])

test('the cases both apps share', () => {
  const cards = fed(CASES.frames)
  for (const list of CASES.lists) {
    const got = rows(cards, list.filter, list.words || '')
      .map(r => ({ id: r.entry.id, entries: r.entries.map(e => e.id), under: under(r), facts: facts(r) }))
    assert.deepEqual(got, list.rows, `${list.filter} ${list.words || ''}`)
  }
  for (const [ms, text] of CASES.took) assert.equal(took(ms), text)
})

test('the stream both apps share: everything on its own, newest first', () => {
  const list = CASES.stream.frames.map(readEntry).reduce(flow, [])
  assert.deepEqual(list.map(e => ({ id: e.id, at: when(e), state: e.state, ...{ tag: told(e).tag, text: told(e).text }, peek: peek(e) })), CASES.stream.rows)
  for (const [words, ids] of CASES.stream.words) assert.deepEqual(list.filter(e => hits(e, 'all', words)).map(e => e.id), ids, words)
})

const line = (id, at, title = id) => ({ id, part: 'line', state: 'info', title, at })

test('the stream: the past goes below, a page read again leaves no hole', () => {
  const list = [line('a', 50), line('b', 60)].map(readEntry).reduce(flow, [])
  const more = flowBack(list, [line('a', 50, 'again'), line('z', 40), null, line('y', 30)])
  assert.deepEqual(more.map(e => e.title), ['b', 'a', 'z', 'y'])
  assert.equal(flowEnd(more), '1970-01-01T00:00:00.031Z')
  assert.equal(flowEnd([]), '')
  assert.deepEqual(flowRenew(more, [line('c', 70), line('b', 60, 'b2')], [readEntry(line('d', 80)), readEntry(line('c', 70, 'c2'))]).map(e => e.title),
    ['d', 'c2', 'b2', 'a', 'z', 'y'], 'the page is newer than the list, what arrived is newer than the page')
  assert.deepEqual(flowRenew(more, [line('q', 900), line('p', 800)]).map(e => e.title), ['q', 'p'], 'a long break: the old part would not join')
})

test('the stream stays bounded, but what he loaded with Earlier stays', () => {
  let list = []
  for (let i = 0; i < STREAM_MAX + 5; i++) list = flow(list, readEntry(line(`n${i}`, i)))
  assert.equal(list.length, STREAM_MAX)
  assert.equal(list[0].id, `n${STREAM_MAX + 4}`)
  const long = flowBack(list, [line('o1', -2), line('o2', -3)])
  assert.equal(flow(long, readEntry(line('new', 1e6))).length, STREAM_MAX + 2)
})

test('the order frames come in does not matter for a finished card', () => {
  const last = new Map(CASES.frames.filter(f => f.id).map(f => [f.id, f]))
  const heads = [...last.values()].sort((a, b) => (b.request === b.id) - (a.request === a.id))
  assert.deepEqual(fed(heads), fed(CASES.frames))
  assert.deepEqual(fed(heads.reverse()), fed(CASES.frames), 'steps before the card they belong to')
})

test('merge gives new objects only where something changed', () => {
  const cards = fed(CASES.frames)
  const next = merge(cards, readEntry({ id: 'z', request: 'r2', part: 'tool', title: 'x', at: 9800 }))
  assert.notEqual(next, cards)
  assert.equal(next.find(c => c.head.id === 'r1'), cards.find(c => c.head.id === 'r1'))
  assert.equal(cards.find(c => c.head.id === 'r2').entries.length, 1)
})

test('a page of the past goes under what is here, and nothing comes twice', () => {
  const cards = fed(CASES.frames)
  const old = { id: 'o1', request: 'o1', part: 'command', state: 'ok', title: 'Old', at: 10 }
  const got = append(cards, [{ head: old, entries: [{ id: 'o2', request: 'o1', part: 'tool', title: 'y', at: 11 }] },
    { head: CASES.frames[1], entries: [] }, { head: null }, null])
  assert.equal(got.length, cards.length + 1)
  assert.deepEqual(got.at(-1).entries.map(e => e.id), ['o2'])
  assert.deepEqual(append([], 'nonsense'), [])
})

test('the newest page read again wins, but not over what arrived meanwhile', () => {
  const e = (id, title, more = {}) => ({ id, request: '', part: 'dak', state: 'ok', title, at: 5, ...more })
  const cards = [e('a', 'old a', { at: 9 }), e('b', 'old b')].map(readEntry).reduce(merge, [])
  const got = renew(cards, [{ head: e('a', 'new a', { at: 9 }), entries: [] }, { head: e('c', 'c', { at: 7 }), entries: [] }],
    [readEntry(e('c', 'newer c', { at: 7 }))])
  assert.deepEqual(got.map(c => c.head.title), ['new a', 'newer c', 'old b'])
})

test('the list stays bounded', () => {
  let cards = []
  for (let i = 0; i < CARDS_MAX + 20; i++) cards = merge(cards, readEntry({ id: `n${i}`, title: 'x', part: 'tool', at: i }))
  assert.equal(cards.length, CARDS_MAX)
  assert.equal(cards[0].head.id, `n${CARDS_MAX + 19}`)
})

test('a broken frame is none, an unknown part is background', () => {
  for (const bad of [null, 'x', {}, { id: '' }, { id: 'a' }]) assert.equal(readEntry(bad), null)
  const e = readEntry({ id: 'a', title: 't', part: 'new thing', detail: [{ label: 'x' }, null, { label: 'y', text: 'z' }] })
  assert.equal(e.part, 'background')
  assert.equal(e.detail.length, 1)
  assert.equal(headline(e), '✓ Background: t')
  assert.equal(new Set(FILTERS.map(f => f.key)).size, FILTERS.length)
})
