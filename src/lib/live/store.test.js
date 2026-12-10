// The store: day logs, labels, task records and notes, kept in an injected storage and read back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveStore } from './store.js'
import { MemoryStorage } from './test/testRig.js'

const at = s => () => new Date(s)                                 // a fixed local time

test('lines_labels_and_tasks_survive_a_reload', () => {
  const storage = new MemoryStorage()
  const a = new LiveStore({ storage, now: at('2026-12-10T09:30:05') })
  a.log({ id: 'l1', text: 'Nandi lights off', to: 'nandi' })
  a.log({ id: 'l2', text: 'Rahul aa jana', to: 'person' })
  a.label('l2', 'not_nandi')
  a.task({ type: 'task', id: 't1', status: 'waiting' })
  const b = new LiveStore({ storage, now: at('2026-12-10T18:00:00') })   // the page was reloaded
  const [decided, marked] = b.todayMarks()
  assert.deepEqual([...decided], [['l1', 'nandi'], ['l2', 'person']])
  assert.deepEqual([...marked], [['l2', 'not_nandi']])
  assert.deepEqual(b.recent().map(r => r.text), ['Nandi lights off', 'Rahul aa jana'])
  assert.equal(b.recent()[0].time, '2026-12-10T09:30:05')
  assert.equal(b.recent()[0].type, 'line')
  assert.deepEqual(b.taskRecords().map(r => [r.id, r.status, r.time]), [['t1', 'waiting', '2026-12-10T09:30:05']])
})

test('tasks_that_were_open_come_back_unknown_in_their_first_order', () => {
  const s = new LiveStore({ storage: new MemoryStorage(), now: at('2026-12-10T10:00:00') })
  s.task({ type: 'task', id: 'a', text: 'lights off', status: 'waiting' })
  s.task({ type: 'task', id: 'b', text: 'what time is it', status: 'waiting' })
  s.task({ type: 'task', id: 'b', text: 'what time is it', status: 'done', answer: 'Ten, sir.' })
  s.task({ type: 'task', id: 'a', text: 'lights off', status: 'running' })
  s.task({ type: 'told', how: 'report', ids: ['b'] })
  const tasks = s.restoredTasks()
  assert.deepEqual(tasks.map(t => [t.id, t.status]), [['a', 'unknown'], ['b', 'done']])
  assert.equal(tasks[0].error, 'the app stopped while it ran; it may have run')
  assert.equal(tasks[1].answer, 'Ten, sir.')
  assert.deepEqual(s.restoredTasks(1).map(t => t.id), ['b'])
})

test('cleanup_drops_old_days', () => {
  const storage = new MemoryStorage()
  let now = new Date('2026-11-20T12:00:00')
  const s = new LiveStore({ storage, now: () => now })
  s.log({ id: 'old', text: 'old line', to: 'skip' })
  now = new Date('2026-12-10T12:00:00')
  s.log({ id: 'new', text: 'new line', to: 'skip' })
  assert.equal(s.cleanup(14), 1)
  assert.equal(storage.getItem('nandi.live.logs.2026-11-20'), null)
  assert.notEqual(storage.getItem('nandi.live.logs.2026-12-10'), null)
  assert.deepEqual(JSON.parse(storage.getItem('nandi.live.index')).logs, ['2026-12-10'])
})

test('a_day_read_before_its_first_line_is_still_kept_for_the_next_page_load', () => {
  const storage = new MemoryStorage()
  const s = new LiveStore({ storage, now: at('2026-12-10T09:00:00') })
  assert.deepEqual(s.recent(), [])                                // Live starts: today's lines (none yet)
  assert.deepEqual(s.todayMarks(), [new Map(), new Map()])
  s.log({ id: 'l1', text: 'first line of the day', to: 'skip' })
  const next = new LiveStore({ storage, now: at('2026-12-10T09:05:00') })
  assert.deepEqual(next.recent().map(r => r.text), ['first line of the day'])
  assert.deepEqual(JSON.parse(storage.getItem('nandi.live.index')).logs, ['2026-12-10'])
})

test('a_dictated_plan_becomes_a_markdown_note', () => {
  const storage = new MemoryStorage()
  const s = new LiveStore({ storage, now: at('2026-12-10T21:05:00') })
  const n = s.saveNote('Tomorrow: Gym & Review!', ['Gym at 6', 'Review at 10'], ['subah gym', 'das baje review'])
  assert.equal(n.name, '2026-12-10_2105_tomorrow-gym-review.md')
  assert.equal(n.text, '# Tomorrow: Gym & Review!\n\n_Dictated to Nandi (Live), 2026-12-10 21:05_\n\n1. Gym at 6\n2. Review at 10\n\n' +
    '<details><summary>What was heard</summary>\n\n- subah gym\n- das baje review\n\n</details>\n')
  assert.deepEqual(new LiveStore({ storage }).notes().map(x => x.name), [n.name])   // kept for the next page load
})

test('a_full_storage_never_stops_live', () => {
  const errors = []
  const storage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }
  const s = new LiveStore({ storage, now: at('2026-12-10T10:00:00'), onError: (e) => { errors.push(e) } })
  s.log({ id: 'l1', text: 'still heard', to: 'skip' })
  assert.deepEqual(s.recent().map(r => r.text), ['still heard'])  // kept in memory
  assert.ok(errors.length > 0 && errors[0].message.includes('Quota'))
})
