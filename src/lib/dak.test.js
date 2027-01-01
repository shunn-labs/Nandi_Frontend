// Tests for dak.js: the owner's Dak on this screen (the bell's count, the box's items). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  bellTitle, boxSource, dakChime, dakDoneHere, dakFromList, dakFromState, dakGroups, dakInitial, dakItem, dakLink, dakSeenHere, dakWanted,
  fileVerb, sizeText, sourceLabel, whenLabel,
} from './dak.js'

const row = (id, extra = {}) => ({
  id, kind: 'note', title: `Item ${id}`, body: '', level: 'info', source: 'scheduler', file_ids: [], files: [],
  action: null, quiet: false, created_at: '2026-12-20T09:00:00+00:00', seen: false, later: false, done: false, ...extra,
})

test('a dak_state frame sets the bell; nothing new clears the newest', () => {
  let s = dakFromState(dakInitial(), { action: 'dak_state', unseen: 2, latest: { id: 'b', title: 'Backup done', kind: 'result', level: 'success' }, posted: 'b' })
  assert.deepEqual([s.unseen, s.latest.id, s.latest.title], [2, 'b', 'Backup done'])
  s = dakFromState(s, { action: 'dak_state', unseen: 0, latest: null, posted: null })
  assert.deepEqual([s.unseen, s.latest], [0, null])
  assert.equal(dakFromState(s, null), s)
  assert.equal(dakFromState(s, { unseen: -3 }).unseen, 0)
})

test('the chime: only for a new item; a warning or an error is an alert', () => {
  assert.equal(dakChime({ unseen: 1, posted: null }), '')
  assert.equal(dakChime({ unseen: 1, posted: 'a', latest: { level: 'info' } }), 'info')
  assert.equal(dakChime({ unseen: 1, posted: 'a', latest: { level: 'error' } }), 'alert')
  assert.equal(dakChime({ unseen: 1, posted: 'a', latest: { level: 'warning' } }), 'alert')
})

test('the list: new first, newest first; broken rows are dropped', () => {
  const s = dakFromList(dakInitial(), { unseen: 2, items: [
    row('old-seen', { seen: true, created_at: '2026-12-19T09:00:00Z' }),
    row('a', { created_at: '2026-12-20T08:00:00Z' }),
    row('b', { created_at: '2026-12-20T10:00:00Z' }),
    { title: 'no id' }, null,
  ] })
  assert.deepEqual(s.items.map(i => i.id), ['b', 'a', 'old-seen'])
  assert.deepEqual([s.unseen, s.loaded, s.error], [2, true, ''])
  assert.deepEqual(dakGroups(s.items).map(g => [g.key, g.items.length]), [['new', 2], ['seen', 1]])
  assert.deepEqual(dakGroups([]), [])
})

test('an item: files, a proposal, unknown kinds and levels', () => {
  const it = dakItem(row('f', {
    kind: 'result', level: 'nope', files: [{ file_id: 'x1', name: 'report.pdf', mime: 'application/pdf', size: 2048 }, { name: 'no id' }],
    action: { say: 'Shall I open it on your PC?', then: 'open report.pdf on my PC' },
  }))
  assert.equal(it.level, 'info')
  assert.deepEqual(it.files, [{ id: 'x1', name: 'report.pdf', mime: 'application/pdf', size: 2048 }])
  assert.deepEqual(it.action, { say: 'Shall I open it on your PC?', then: 'open report.pdf on my PC' })
  assert.equal(dakItem(row('g', { kind: 'weird', action: { say: 'x', then: '  ' } })).kind, 'note')
  assert.equal(dakItem(row('g', { action: { say: 'x', then: '  ' } })).action, null, 'a question with nothing to do is no proposal')
  assert.deepEqual(dakItem(row('h', { files: undefined, file_ids: ['y'] })).files, [{ id: 'y', name: '', mime: '', size: 0 }])
  assert.equal(dakItem(row('i', { title: '   ' })).title, 'Untitled')
})

test('seen here: cards stay, muted; cleared here: cards go and the count follows', () => {
  let s = dakFromList(dakInitial(), { unseen: 3, items: [row('a'), row('b'), row('c', { seen: true })] })
  s = dakSeenHere(s, ['a'])
  assert.deepEqual(s.items.map(i => [i.id, i.seen]), [['a', true], ['b', false], ['c', true]], 'muted in place, not moved')
  s = dakSeenHere(s)
  assert.ok(s.items.every(i => i.seen))
  let t = dakFromList(dakInitial(), { unseen: 2, items: [row('a'), row('b'), row('c', { seen: true })] })
  t = dakDoneHere(t, ['a', 'c'])
  assert.deepEqual([t.items.map(i => i.id), t.unseen], [['b'], 1])
  t = dakDoneHere(t)
  assert.deepEqual([t.items, t.unseen, t.latest], [[], 0, null])
})

test('the words on the bell, the box and the cards', () => {
  assert.equal(bellTitle(0), 'Dak: nothing new')
  assert.equal(bellTitle(1), 'Dak: 1 new item')
  assert.equal(bellTitle(4), 'Dak: 4 new items')
  assert.equal(boxSource({ unseen: 2, loaded: true, items: [] }), '2 new')
  assert.equal(boxSource({ unseen: 0, loaded: false, items: [] }), 'opening…')
  assert.equal(boxSource({ unseen: 0, loaded: true, items: [1, 2] }), '2 kept')
  assert.equal(boxSource({ unseen: 0, loaded: true, items: [] }), 'empty')
  assert.equal(sourceLabel({ kind: 'reply', source: 'chat' }), 'Reply')
  assert.equal(sourceLabel({ kind: 'action', source: 'nandi' }), 'Nandi asks')
  assert.equal(sourceLabel({ kind: 'result', source: 'vault' }), 'Bhringi')
  assert.equal(sourceLabel({ kind: 'note', source: 'garden' }), 'Garden')
  assert.equal(fileVerb('video/mp4'), 'Play')
  assert.equal(fileVerb('audio/mpeg'), 'Play')
  assert.equal(fileVerb('application/pdf'), 'Show')
  assert.equal(fileVerb('text/markdown', 'Report – Two pumps.md'), 'Open report')
  assert.equal(fileVerb('text/markdown', 'notes.md'), 'Show')
  assert.deepEqual([sizeText(0), sizeText(900), sizeText(2048), sizeText(3.5 * 1024 * 1024), sizeText(40 * 1024 * 1024)],
    ['', '900 B', '2 KB', '3.5 MB', '40 MB'])
  const now = Date.parse('2026-12-20T12:00:00')
  assert.ok(/\d/.test(whenLabel(Date.parse('2026-12-20T09:30:00'), now)))
  assert.ok(whenLabel(Date.parse('2026-12-19T09:30:00'), now).startsWith('Yesterday'))
  assert.equal(whenLabel(0, now), '')
})

// ── the board ──────────────────────────────────────────────
import {
  dakActs, dakBoard, dakClosed, dakLockedHere, dakNumbered, dakPageThings, dakPages, dakPer, dakReport, dakRows, dakThings,
} from './dak.js'

const listed = (ids, extra = {}) => ({ items: ids.map((id, i) => row(id, { created_at: `2026-12-20T09:0${9 - i}:00+00:00`, ...extra[id] })), unseen: ids.length, back: 0 })
const opened = (ids, extra) => dakFromList(dakInitial(), listed(ids, extra))

test('the board numbers what it shows when it opens, and keeps the numbers while it is open', () => {
  let s = opened(['a', 'b', 'c'])
  assert.deepEqual(dakThings(s).map(t => [t.id, t.n]), [['a', 1], ['b', 2], ['c', 3]])
  s = dakFromList(s, listed(['new', 'a', 'c']))                  // b went, a new one came
  assert.deepEqual(dakThings(s).map(t => [t.id, t.n]), [['a', 1], ['c', 3], ['new', 4]], 'the next number, not a free one')
  s = dakFromList(s, listed(['new', 'a', 'b', 'c']))             // b came back
  assert.equal(dakThings(s).find(t => t.id === 'b').n, 2, 'one that comes back has its old number')
  s = dakFromList(dakClosed(s), listed(['new', 'a', 'b', 'c']))
  assert.deepEqual(dakThings(s).map(t => t.id), ['new', 'a', 'b', 'c'], 'opened again: numbered afresh, new first')
})

test('the boxes fill the card in rows of a good shape; a page holds what fits', () => {
  assert.deepEqual(dakRows(1, 1200, 700), [1])
  assert.deepEqual(dakRows(2, 1200, 700), [2])
  assert.deepEqual(dakRows(5, 1200, 700), [3, 2])
  assert.deepEqual(dakRows(3, 600, 900), [1, 1, 1], 'a tall card: one above the other')
  assert.equal(dakRows(0, 100, 100).length, 0)
  assert.equal(dakPer(1860, 800), 6, 'a large screen: six')
  assert.equal(dakPer(500, 260), 4, 'a small card: four')
  assert.equal(dakPer(500, 200), 2, 'lower: two')
  assert.equal(dakPer(200, 100), 1, 'smaller than a box: one')
  const s = dakBoard(opened(['a', 'b', 'c', 'd', 'e', 'f', 'g']), { per: 3 })
  assert.equal(dakPages(s), 3)
  assert.deepEqual(dakPageThings(dakBoard(s, { page: 3 })).map(t => t.id), ['g'])
  assert.equal(dakBoard(s, { page: 9 }).board.page, 3, 'never past the last page')
  assert.equal(dakBoard(s, { item: 'e' }).board.page, 2, 'a thing opened alone: its page')
})

test('what the brain asks of the board', () => {
  const s = dakBoard(opened(['a', 'b', 'c', 'd']), { per: 2 })
  let r = dakActs(s, [{ do: 'dak_open', numbers: [2] }], true)
  assert.deepEqual([r.s.board.item, r.done[0].id, r.done[0].n, r.opens], ['b', 'b', 2, false], 'the second one alone')
  r = dakActs(r.s, [{ do: 'dak_next' }], true)
  assert.equal(r.s.board.item, 'c', 'next: the next thing')
  r = dakActs(r.s, [{ do: 'dak_list' }], true)
  assert.deepEqual([r.s.board.item, r.s.board.page, r.done.length], ['', 2, 1], 'back to the list, at the page it was on')
  r = dakActs(r.s, [{ do: 'dak_prev' }, { do: 'dak_prev' }], true)
  assert.deepEqual([r.s.board.page, r.done.length, r.left[0].why], [1, 1, 'none'], 'the page before; there is none before that')
  r = dakActs(s, [{ do: 'dak_open', numbers: [7] }], true)
  assert.deepEqual([r.done.length, r.left[0].why, r.left[0].n], [0, 'no thing', 7], 'a number it does not have')
  r = dakActs(s, [{ do: 'dak_open', numbers: [-1] }], true)
  assert.equal(r.s.board.item, 'd', 'the last one')
})

test('Dak shut: it opens first, and the thing he named opens when the list is there', () => {
  const shut = dakClosed(opened(['a', 'b', 'c']))
  let r = dakActs(shut, [{ do: 'dak_open', numbers: [2] }], false)
  assert.deepEqual([r.opens, r.done.length, r.s.board.want.numbers], [true, 1, [2]])
  const s = dakFromList(r.s, listed(['x', 'a', 'b', 'c']))
  assert.equal(s.board.item, 'a', 'numbered as it shows them: the second is a')
  r = dakActs(shut, [{ do: 'dak_open' }], false)
  assert.deepEqual([r.opens, r.s.board.item], [true, ''])
  r = dakActs(shut, [{ do: 'dak_next' }], false)
  assert.deepEqual([r.opens, r.left[0].why], [false, 'none'], 'next, and no board: nothing')
})

test('the link in a WhatsApp message opens his Dak at that question, or at that thing', () => {
  assert.deepEqual([dakLink('?q=14'), dakLink('?dak=b'), dakLink('?q=14&x=1')], [{ question: 14 }, { ids: ['b'] }, { question: 14 }])
  for (const other of ['', '?q=', '?q=abc', '?q=-2', '?q=1.5', '?dak=', '?desktop=1', null]) assert.equal(dakLink(other), null, String(other))
  const list = listed(['a', 'b', 'c'])
  list.items[2].source_ref = { question: 14 }
  const open = want => dakFromList(dakWanted(dakInitial(), want), list).board
  assert.deepEqual([open({ question: 14 }).item, open({ question: 14 }).want], ['c', null])
  assert.equal(open({ ids: ['b'] }).item, 'b')
  assert.deepEqual([open({ question: 9 }).item, open({ question: 9 }).page], ['', 1], 'answered already: the whole board')
})

test('/open, the address of that link: the phone app may open it itself, every other device goes on to the page', () => {
  const file = name => readFileSync(new URL(`../../public/${name}`, import.meta.url), 'utf8')
  assert.match(file('open/index.html'), /location\.replace\('\/' \+ location\.search\)/)
  const [{ relation, target }] = JSON.parse(file('.well-known/assetlinks.json'))
  assert.deepEqual([relation, target.namespace, target.package_name],
    [['delegate_permission/common.handle_all_urls'], 'android_app', 'com.shunnlabs.nandi'])
  assert.ok(target.sha256_cert_fingerprints.length && target.sha256_cert_fingerprints.every(k => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(k)))
})

test('locked things stay through clear all; the screen tells the brain its board', () => {
  let s = opened(['a', 'b', 'c'], { b: { locked: true } })
  assert.equal(dakItem(row('z', { locked: true })).locked, true)
  s = dakDoneHere(s)
  assert.deepEqual([s.items.map(i => i.id), s.back], [['b'], 2], 'all but the locked one; two can come back')
  s = dakLockedHere(s, ['b'], false)
  assert.equal(s.items[0].locked, false)
  s = dakBoard(dakNumbered(dakFromList(s, listed(['a', 'b']))), { item: 'b' })
  assert.deepEqual(dakReport(s), { item: 'b', page: 1, pages: 1,
    items: [{ id: 'a', n: 1, title: 'Item a', locked: false }, { id: 'b', n: 2, title: 'Item b', locked: false }] })
  assert.equal(dakFromList(s, listed(['a'])).board.item, '', 'the open one went: back to the list')
})
