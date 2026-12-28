// Tests for stageItems.js: which card a box or a message becomes, and what the desk hears about it. Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { answerTitle, dakCard, factOf, keyCard, stageItems, talkFact, taskFacts, taskOf } from './stageItems.js'
import { notificationMessage, promptMessage } from './messages.js'
import { Desk } from './stage/desk.ts'
import { initialWork, workReduce } from './work.js'

const NOW = 1_800_000_000_000
const box = (id, type, more = {}) => ({ id, type, label: id, at: NOW, ...more })
const one = (what) => stageItems({ now: NOW, ...what })[0]
const picked = (item, ...keys) => Object.fromEntries(keys.map(k => [k, item[k]]))

test('a box: its row in the rule book, and what "the last picture" or "the video" may mean', () => {
  const rows = [
    [box('a', 'frame', { fileId: 'f1' }), { rule: 'file', media: 'image', file: 'f1', own: false, kind: 'media' }],
    [box('b', 'file', { file: { file_id: 'f2', mime: 'image/png' } }), { rule: 'file', media: 'image', file: 'f2', own: false, kind: 'media' }],
    [box('c', 'file', { file: { file_id: 'f3', mime: 'video/mp4' } }), { rule: 'file', media: 'video', file: 'f3', own: false, kind: 'media' }],
    [box('d', 'file', { file: { file_id: 'f4', filename: 'daily tasks.xlsx' } }), { rule: 'file', media: undefined, file: 'f4', own: false, kind: 'doc' }],
    [box('e', 'audio'), { rule: 'file', media: undefined, file: undefined, own: false, kind: 'compact' }],
    [box('f', 'stream', { streamId: 's' }), { rule: 'live', media: 'video', file: undefined, own: false, kind: 'media' }],
    [box('g', 'camera', { streamId: 's' }), { rule: 'live', media: 'video', file: undefined, own: true, kind: 'media' }],
    [box('h', 'audio_stream', { streamId: 's' }), { rule: 'live', media: undefined, file: undefined, own: false, kind: 'compact' }],
  ]
  for (const [b, want] of rows) assert.deepEqual(picked(one({ boxes: [b] }), 'rule', 'media', 'file', 'own', 'kind'), want, b.type)
})

test('a picture takes its own shape once it is known', () => {
  const photo = box('p', 'file', { file: { file_id: 'f', mime: 'image/png' } })
  assert.equal(one({ boxes: [photo] }).aspect, 4 / 3)
  assert.equal(one({ boxes: [photo], aspects: { p: 0.5 } }).aspect, 0.5)
  assert.equal(one({ boxes: [box('d', 'file', { file: { mime: 'application/pdf' } })], aspects: { d: 2 } }).aspect, undefined)
})

test('a question waits, breaks in, and counts from when it was answered here', () => {
  const m = promptMessage({ id: 'p1', title: 'Send this message to the daily tasks group on WhatsApp now?', device: 'tab' })
  const done = new Map()
  assert.deepEqual(picked(one({ messages: [m], promptDone: done }), 'rule', 'name', 'title', 'waiting', 'breaks', 'quiet', 'doneAt', 'alert'), {
    rule: 'ask', name: 'Send this message to the daily tasks group on…', title: 'Tablet', waiting: true, breaks: true, quiet: false,
    doneAt: undefined, alert: true })
  const answered = { ...m, status: 'accepted' }
  assert.equal(one({ messages: [answered], promptDone: done }).doneAt, NOW)
  assert.equal(one({ messages: [answered], promptDone: done, now: NOW + 3000 }).doneAt, NOW, 'not from a later look')
  assert.equal(one({ messages: [answered], promptDone: done }).breaks, false)
})

test('a question that also waits here because it was not answered elsewhere opens quietly', () => {
  const it = one({ messages: [promptMessage({ id: 'p1', title: 'Allow?', quiet: true })] })
  assert.deepEqual(picked(it, 'quiet', 'breaks', 'waiting', 'alert'), { quiet: true, breaks: false, waiting: true, alert: true })
})

test('a job: its name, and when it ended', () => {
  const m = { role: 'activity', source: 'job', id: 'j', ts: NOW, title: 'On the PC: sort the photos', state: 'running', progress: 1, total: 4 }
  assert.deepEqual(picked(one({ messages: [m] }), 'rule', 'name', 'source', 'doneAt'),
    { rule: 'job', name: 'sort the photos', source: 'working · 1 of 4', doneAt: undefined })
  assert.equal(one({ messages: [{ ...m, state: 'done', doneAt: NOW + 5 }] }).doneAt, NOW + 5)
  assert.equal(one({ messages: [{ ...m, source: 'android' }] }), undefined, 'other work stays in the console')
})

test('a notification: a long one gets a card, a short one only toasts', () => {
  const long = notificationMessage({ id: 1, title: 'Report', body: `${'word '.repeat(80)}`, created_at: new Date(NOW).toISOString() })
  assert.deepEqual(picked(one({ messages: [long] }), 'rule', 'words', 'hold', 'life', 'breaks'),
    { rule: 'note', words: 81, hold: false, life: undefined, breaks: false })
  const small = notificationMessage({ id: 2, title: 'Water', body: 'Drink some.', created_at: new Date(NOW).toISOString() })
  assert.equal(one({ messages: [small] }), undefined)
  assert.equal(one({ messages: [{ ...small, reopenedAt: NOW }] }).rule, 'note', 'opened from the transcript')
  // Said out loud somewhere (talk mode): it stays until the talk is over, then shows how it ended for a moment.
  const talk = { ...small, talkId: 't1' }
  assert.deepEqual(picked(one({ messages: [talk] }), 'hold', 'life'), { hold: true, life: 8 })
  assert.deepEqual(picked(one({ messages: [{ ...talk, talkOutcome: { at: NOW } }] }), 'hold', 'life'), { hold: false, life: 8 })
  assert.equal(one({ messages: [talk], now: NOW + 11 * 60000 }), undefined, 'an old one from the backlog is not pinned')
})

test('an answer: every one that is worth a card and was not closed; older ones are the page\'s to retire', () => {
  const ai = (id, more = {}) => ({ role: 'ai', id, text: 'One two three', ts: NOW, panel: true, ...more })
  const list = stageItems({ now: NOW, hidden: new Set(['c']), messages: [ai('a'), ai('b', { panel: false }), ai('c'),
    ai('d', { panel: false, reopenedAt: NOW + 1, history: true }), ai('e', { thinking: true })] })
  assert.deepEqual(list.map(i => [i.id, i.rule, i.words]), [['a', 'answer', 3], ['d', 'answer', 3]])
  assert.match(list[0].source, /^answer · /)
  assert.match(list[1].source, /^earlier answer · /)
})

test('an answer is called by its heading, else by its first words', () => {
  assert.equal(answerTitle('Here is the plan.\n\n## Three urgent tasks\n- a'), 'Three urgent tasks')
  assert.equal(answerTitle('- **Buy** a new hard disk'), 'Buy a new hard disk')
  assert.equal(answerTitle('1. First thing'), 'First thing')
  assert.equal(answerTitle('| Task | Due |\n|---|---|\n| a | b |'), 'Answer')
  assert.equal(answerTitle('| Task | Due |\n|---|---|\n\nTwo are late.'), 'Two are late.')
  assert.equal(answerTitle('```js\nconst a = 1\n```'), 'Answer')
  assert.equal(answerTitle('---\nनमस्ते, यह रही सूची'), 'नमस्ते, यह रही सूची')
  const long = answerTitle('The camera on the roof saw one person near the gate at ten past six this evening')
  assert.ok(long.length <= 49 && long.endsWith('…'), long)
  assert.equal(answerTitle(''), 'Answer')
})

test('Dak and a key', () => {
  assert.deepEqual(picked(dakCard({ items: [], loaded: true, unseen: 0, error: '' }, NOW), 'id', 'rule', 'kind', 'title'),
    { id: 'dak', rule: 'dak', kind: 'doc', title: 'Dak' })
  const key = keyCard({ id: 'secret-1', at: NOW, name: 'EXA_API_KEY', where: 'vps', value: 'exa-0123456789', life: 45 })
  assert.deepEqual(picked(key, 'rule', 'life', 'breaks', 'title', 'source'),
    { rule: 'key', life: 45, breaks: true, title: 'EXA_API_KEY', source: 'from vps' })
})

test('the value of a key never reaches the desk, and so never a report', () => {
  const desk = new Desk()
  const key = keyCard({ id: 'secret-1', at: NOW, name: 'EXA_API_KEY', where: 'vps', value: 'exa-0123456789', life: 45 })
  desk.sync([factOf(key)], NOW / 1000)
  assert.deepEqual(desk.lines(NOW / 1000).map(l => [l.id, l.kind, l.title, l.left_s]), [['secret-1', 'key', 'EXA_API_KEY', 45]])
  const closed = desk.act([{ do: 'close', ids: ['secret-1'] }], NOW / 1000)
  assert.ok(!JSON.stringify([factOf(key), closed, desk.lines(NOW / 1000)]).includes('0123456789'))
})

test('facts: seconds, the name, and what opens it again', () => {
  const cam = box('g', 'camera', { streamId: 's' })
  const f = factOf(one({ boxes: [cam] }))
  assert.deepEqual([f.kind, f.at, f.own, f.media, f.item], ['live', NOW / 1000, true, 'video', cam])
  const ask = factOf(one({ messages: [promptMessage({ id: 'p1', title: 'Allow?' })] }))
  assert.deepEqual([ask.title, ask.waiting, ask.item], ['Allow?', true, undefined])
})

test('the conversation box and the task cards lie beside the others', () => {
  const work = workReduce(initialWork(), { action: 'work', request_id: 'r1', seq: 1, state: 'running', title: 'Task one', started_at: NOW }, NOW)
  assert.deepEqual(taskFacts(work, NOW), [{ id: 'task:r1', kind: 'task', title: 'Task one', at: NOW / 1000, hold: true }])
  assert.deepEqual([taskOf('task:r1'), taskOf('talk')], ['r1', ''])
  const desk = new Desk()
  desk.sync([talkFact(NOW), ...taskFacts(work, NOW)], NOW / 1000)
  assert.deepEqual([desk.view().open, desk.view().front, desk.view().numbered], [0, '', false])
})
