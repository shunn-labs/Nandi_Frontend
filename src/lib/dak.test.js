// Tests for dak.js: the owner's Dak on this screen (the bell's count, the box's items). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bellTitle, boxSource, dakChime, dakDoneHere, dakFromList, dakFromState, dakGroups, dakInitial, dakItem, dakSeenHere,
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
