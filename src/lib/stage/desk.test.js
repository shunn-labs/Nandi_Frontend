// The cards' places on this screen (desk.ts). What an act does to a card is rules.test.js; here: that every way to
// close or open a card is that one routine, whose turn it is in front, and whose time is up.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Desk, GRACE_S } from './desk.ts'
import { BOOK } from './rules.ts'

const T0 = 1000
/** A desk with a page behind it that keeps the list of what it shows, as ChatView does. */
function screen(...facts) {
  const desk = new Desk()
  const s = { desk, facts: [], closed: [], back: [], now: T0 }
  s.show = (...add) => { s.facts = [...s.facts, ...add.map((f, i) => ({ title: f.id.toUpperCase(), at: s.now + i / 1000, ...f }))]; desk.sync(s.facts, s.now) }
  s.set = (id, patch) => { s.facts = s.facts.map(f => (f.id === id ? { ...f, ...patch } : f)); desk.sync(s.facts, s.now) }
  s.faded = () => { s.facts = s.facts.filter(f => !desk.isClosing(f.id)); desk.sync(s.facts, s.now) }
  s.act = (...acts) => { const out = desk.act(acts, s.now); s.faded(); return out }
  s.wait = (seconds, opts) => {
    const out = []
    for (let i = 0; i < seconds * 2; i++) { s.now += 0.5; const o = desk.tick(s.now, opts); if (o) { out.push(...o.done.map(d => d.id)); s.faded() } }
    return out
  }
  s.seat = (id) => { const x = desk.view().seats.get(id); return x && `${x.n} ${x.state}${x.locked ? ' locked' : ''}` }
  desk.onClosed = (f) => s.closed.push(...f.map(x => x.id))
  desk.onBack = (f) => { s.back.push(...f); s.facts = [...s.facts, ...f.map(x => ({ ...x, at: s.now }))] }
  if (facts.length) s.show(...facts)
  return s
}
const file = (id, more) => ({ id, kind: 'file', ...more })
const answer = (id, more) => ({ id, kind: 'answer', words: 40, ...more })
const ask = (id, more) => ({ id, kind: 'ask', waiting: true, breaks: true, ...more })
const cam = (id, more) => ({ id, kind: 'live', media: 'video', ...more })
const key = (id, more) => ({ id, kind: 'key', breaks: true, life: 60, item: { value: 'TOP-SECRET' }, ...more })

test('new cards get the lowest free number and come to the front; numbers show from two cards on', () => {
  const s = screen(file('a'))
  assert.deepEqual([s.seat('a'), s.desk.view().numbered, s.desk.view().front], ['1 open', false, 'a'])
  s.show(answer('b'), cam('c'))
  assert.deepEqual([s.seat('b'), s.seat('c'), s.desk.view().numbered, s.desk.view().front], ['2 open', '3 open', true, 'c'])
  s.act({ do: 'close', numbers: [2] })
  s.show(file('d'))
  assert.deepEqual([s.seat('c'), s.seat('d')], ['3 open', '2 open'])
})

test('a question, Dak and the conversation box have no number; the box is never in front', () => {
  const s = screen(file('a'), ask('p'), { id: 'dak', kind: 'dak' }, { id: 'talk', kind: 'talk', hold: true })
  assert.deepEqual(['a', 'p', 'dak', 'talk'].map(id => s.desk.view().seats.get(id).n), [1, 0, 0, 0])
  assert.deepEqual([s.desk.view().front, s.desk.view().open], ['dak', 3])
  assert.equal(screen({ id: 'talk', kind: 'talk', hold: true }).desk.view().front, '')
})

test('a new card puts a maximised one back in its place; full screen gives way only to a question and a key', () => {
  const s = screen(cam('c'))
  s.act({ do: 'max', ids: ['c'] })
  s.show(file('a'))
  assert.equal(s.seat('c'), '1 open')
  for (const [next, want] of [[file('b'), 'full'], [ask('q', { quiet: true }), 'full'], [ask('p'), 'open']]) {
    s.act({ do: 'full', ids: ['c'] })
    s.show(next)
    assert.equal(s.desk.view().seats.get('c').state, want, next.id)
  }
  s.act({ do: 'full', ids: ['c'] })
  s.show(key('k'))
  assert.equal(s.seat('c'), '1 open')
})

test('the conversation box changes nothing about the cards when it opens', () => {
  const s = screen(cam('c'))
  s.act({ do: 'max', ids: ['c'] })
  s.show({ id: 'talk', kind: 'talk', hold: true })
  assert.deepEqual([s.seat('c'), s.desk.view().front], ['1 max', 'c'])
})

test('a quiet question opens behind the others', () => {
  const s = screen(file('a'))
  s.show(ask('q', { quiet: true }))
  assert.deepEqual([s.desk.view().front, s.desk.view().order], ['a', ['q', 'a']])
})

test('✕, a number, a clock and a clear are one routine: the page hears what to take away', () => {
  const s = screen(file('a'), file('b'), file('c'), answer('d'))
  s.act({ do: 'close', ids: ['a'] })
  s.act({ do: 'close', numbers: [2] })
  assert.deepEqual(s.wait(31), ['d'])
  const out = s.act({ do: 'clear' })
  assert.deepEqual(s.closed, ['a', 'b', 'd', 'c'])
  assert.deepEqual(out, { done: [{ do: 'close', id: 'c', kind: 'file', title: 'C', n: 3 }], left: [] })
})

test('a card that fades out is gone for the desk at once', () => {
  const s = screen(file('a'), file('b'))
  s.desk.act([{ do: 'close', ids: ['b'] }], s.now)
  s.desk.sync(s.facts, s.now)                                   // the page still draws it
  assert.deepEqual([[...s.desk.view().closing], s.seat('b'), s.desk.lines(s.now).map(l => l.id)],
    [[['b', { n: 2, state: 'open', locked: false }]], undefined, ['a']], 'it fades with the seat it had')
  s.faded()
  assert.deepEqual([...s.desk.view().closing], [])
})

test('shown again while it fades out: it stays', () => {
  const s = screen(file('a'))
  s.desk.act([{ do: 'close', ids: ['a'] }], s.now)
  s.desk.shown('a', s.now)
  s.faded()
  assert.deepEqual([s.seat('a'), s.facts.length], ['1 open', 1])
})

test('shown again: in front, not small, with its whole time', () => {
  const s = screen(file('a'), file('b'))
  s.act({ do: 'minimise', ids: ['a'] })
  s.wait(80)
  s.desk.shown('a', s.now)
  assert.deepEqual([s.seat('a'), s.desk.view().front], ['1 open', 'a'])
  assert.deepEqual(s.wait(89), ['b'])
  assert.deepEqual(s.wait(2), ['a'])
})

test('its time: a file a minute and a half, an answer from when Nandi has stopped speaking', () => {
  const s = screen(file('f'), answer('a'))
  assert.deepEqual(s.wait(40, { speaking: true }), [])
  assert.deepEqual(s.wait(29), [])
  assert.deepEqual(s.wait(1.5), ['a'])
  assert.deepEqual(s.wait(25), ['f'])
})

test('a card he holds stays, and ten seconds longer once he lets go', () => {
  const s = screen(file('f'))
  assert.deepEqual(s.wait(200, { held: id => id === 'f' }), [])
  assert.deepEqual(s.wait(GRACE_S - 1), [])
  assert.deepEqual(s.wait(2), ['f'])
})

test('an answered question goes after four seconds, with the mouse still on its button', () => {
  const s = screen(ask('p'))
  const on = { held: id => id === 'p' }
  assert.deepEqual(s.wait(300, on), [])                          // it waits as long as it takes
  s.set('p', { waiting: false, doneAt: s.now })
  assert.equal(s.desk.leftOf('p', s.now), 4)
  assert.deepEqual([s.wait(3.5, on), s.wait(1, on)], [[], ['p']])
})

test('large and small cards have no clock; back in their place they get ten seconds', () => {
  for (const act of ['max', 'full', 'minimise']) {
    const s = screen(file('f'))
    s.act({ do: act, ids: ['f'] })
    assert.deepEqual(s.wait(200), [], act)
    s.act({ do: 'restore', ids: ['f'] })
    assert.deepEqual([s.wait(9), s.wait(2)], [[], ['f']], act)
  }
})

test('a locked card stays: no clock, no new command takes it', () => {
  const s = screen(file('f'), answer('a'))
  s.act({ do: 'lock', what: 'all' })
  s.desk.expire(['f', 'a'])
  assert.deepEqual(s.wait(3000), [])
  assert.deepEqual([s.seat('f'), s.seat('a')], ['1 open locked', '2 open locked'])
  s.act({ do: 'unlock', ids: ['f'] })
  assert.deepEqual([s.wait(89), s.wait(2)], [[], ['f']])
  s.act({ do: 'close', ids: ['a'] })                             // but he may close it
  assert.equal(s.seat('a'), undefined)
})

test('a new command: the cards from before go as soon as nobody holds them', () => {
  const s = screen(answer('a'), answer('b'), answer('c'))
  s.act({ do: 'minimise', ids: ['c'] })
  s.desk.expire(['a', 'b', 'c'])
  assert.deepEqual(s.wait(1, { speaking: true, held: id => id === 'b' }), ['a'])
  assert.deepEqual([s.wait(9), s.wait(2)], [[], ['b']])
  assert.equal(s.seat('c'), '3 min')
})

test('a question waits; ✕ makes it a chip; answered anywhere it goes after four seconds, as a chip too', () => {
  const s = screen(ask('p'))
  assert.deepEqual(s.wait(500), [])
  assert.deepEqual(s.act({ do: 'close', ids: ['p'] }).done.map(d => d.do), ['chip'])
  assert.deepEqual([s.seat('p'), s.desk.view().open, s.desk.view().small, s.closed], ['0 chip', 0, 1, []])
  s.set('p', { waiting: false, doneAt: s.now })
  assert.deepEqual([s.wait(3), s.wait(1.5)], [[], ['p']])
})

test('a job stays while it runs, then a minute', () => {
  const s = screen({ id: 'j', kind: 'job' })
  assert.deepEqual(s.wait(500), [])
  s.set('j', { doneAt: s.now })
  assert.deepEqual([s.wait(59), s.wait(2)], [[], ['j']])
})

test('a card on hold (its talk still goes on) has no clock', () => {
  const s = screen({ id: 'n', kind: 'note', words: 0, hold: true })
  assert.deepEqual(s.wait(200), [])
  s.set('n', { hold: false })
  assert.deepEqual([s.wait(19), s.wait(2)], [[], ['n']])
})

test('a key: a minute, holding it does not help; locked five minutes in all', () => {
  const s = screen(key('k'))
  assert.equal(s.desk.leftOf('k', s.now), 60)
  assert.deepEqual([s.wait(59, { held: () => true }), s.wait(2, { held: () => true })], [[], ['k']])
  const l = screen(key('k'))
  l.wait(50)
  l.act({ do: 'lock', ids: ['k'] })
  assert.equal(l.desk.leftOf('k', l.now), 250)
  assert.deepEqual([l.wait(249), l.wait(2)], [[], ['k']])
  const m = screen(key('k'))
  m.act({ do: 'minimise', ids: ['k'] })
  assert.deepEqual(m.wait(61), ['k'])
})

test('bring it back: the page gets what it needs, the card a number and its time', () => {
  const box = { url: '/f/x' }
  const s = screen(file('a', { item: box }), file('b'), cam('c'))
  s.act({ do: 'lock', ids: ['c'] }, { do: 'clear' })
  assert.deepEqual(s.closed, ['a', 'b'])
  s.show(file('n'))
  const out = s.act({ do: 'back' })
  // n took the number of a meanwhile; b has its old one again
  assert.deepEqual(out.done, [{ do: 'back', id: 'a', kind: 'file', title: 'A', n: 4 }, { do: 'back', id: 'b', kind: 'file', title: 'B', n: 2 }])
  assert.equal(s.back[0].item, box)
  assert.deepEqual([s.seat('n'), s.seat('a'), s.seat('b'), s.desk.view().front], ['1 open', '4 open', '2 open', 'b'])
  assert.deepEqual([s.wait(89), s.wait(2)], [[], ['n', 'a', 'b']])
})

test('what comes back has the numbers he knows, whatever order it lay in', () => {
  const s = screen(file('a'), file('b'), file('c'))
  s.desk.raise('a')
  s.act({ do: 'clear' })
  s.act({ do: 'back' })
  assert.deepEqual([s.seat('a'), s.seat('b'), s.seat('c')], ['1 open', '2 open', '3 open'])
})

test('a finished job that comes back has a minute again', () => {
  const s = screen({ id: 'j', kind: 'job', doneAt: T0 })
  s.wait(30)
  s.act({ do: 'close', ids: ['j'] })
  s.wait(300)
  s.act({ do: 'back' })
  assert.deepEqual([s.wait(59), s.wait(2)], [[], ['j']])
})

test('a key never comes back, and its value is not kept', () => {
  const s = screen(key('k'), file('a'))
  s.act({ do: 'clear' })
  const out = s.act({ do: 'back' })
  assert.deepEqual([out.done.map(d => d.id), out.left.map(l => [l.id, l.why])], [['a'], [['k', 'secret']]])
  assert.equal(s.back.length, 1)
})

test('what the page cannot bring back does not stay as an empty place', () => {
  const s = screen(cam('c', { own: true }))
  s.act({ do: 'close', ids: ['c'] })
  s.desk.onBack = () => {}                                       // the camera does not start
  s.desk.act([{ do: 'back' }], s.now)
  s.desk.sync([], s.now)
  assert.equal(s.seat('c'), '1 open')                            // still waited for
  s.wait(9)
  assert.equal(s.seat('c'), undefined)
})

test('touching a card brings it to the front and nothing else', () => {
  const s = screen(file('a'), file('b'))
  let n = 0
  s.desk.subscribe(() => n++)
  s.desk.raise('a')
  s.desk.raise('a')
  s.desk.raise('nobody')
  assert.deepEqual([s.desk.view().order, n], [['b', 'a'], 1])
})

test('several acts in one command, in their order', () => {
  const s = screen(file('a'), cam('c'), answer('b'))
  const out = s.act({ do: 'close', numbers: [1] }, { do: 'full', what: 'last_video' })
  assert.deepEqual(out.done.map(d => [d.do, d.id]), [['close', 'a'], ['full', 'c']])
})

test('the view is a new object only when something changed', () => {
  const s = screen(file('a'))
  const v = s.desk.view()
  s.desk.sync(s.facts.map(f => ({ ...f })), s.now)
  s.act({ do: 'close', what: 'images' })
  s.wait(10)
  assert.equal(s.desk.view(), v)
  s.set('a', { title: 'Another name' })
  assert.notEqual(s.desk.view(), v)
})

test('the report: by number, with the seconds left, and never a key\'s value', () => {
  const s = screen(ask('p'), file('a'), key('k'), cam('c'))
  s.act({ do: 'lock', ids: ['a'] })
  s.now += 10
  assert.deepEqual(s.desk.lines(s.now), [
    { id: 'a', kind: 'file', title: 'A', n: 1, state: 'open', locked: true, left_s: null },
    { id: 'k', kind: 'key', title: 'K', n: 2, state: 'open', locked: false, left_s: 50 },
    { id: 'c', kind: 'live', title: 'C', n: 3, state: 'open', locked: false, left_s: null },
    { id: 'p', kind: 'ask', title: 'P', n: 0, state: 'open', locked: false, left_s: null },
  ])
  assert.equal(JSON.stringify([s.desk.lines(s.now), [...s.desk.view().seats]]).includes('SECRET'), false)
})

test('the times are the rule book\'s', () => {
  assert.deepEqual([BOOK.file.life_s, BOOK.key.life_s, BOOK.key.lock_max_s, BOOK.job.life_s, BOOK.ask.life_s], [90, 60, 300, 60, 4])
})

test('Esc: the card that fills the screen, else the one in front that he may close', () => {
  const s = screen(answer('b'), file('a'), cam('c'), { id: 'talk', kind: 'talk', hold: true })
  assert.deepEqual([s.desk.full(), s.desk.top()], ['', 'a'])          // not the camera, nor the conversation box
  s.act({ do: 'lock', ids: ['a'] })
  assert.equal(s.desk.top(), 'b')
  s.act({ do: 'minimise', ids: ['b'] })
  assert.equal(s.desk.top(), '')
  s.act({ do: 'full', ids: ['c'] })
  assert.equal(s.desk.full(), 'c')
})

// ── the stage is full ──────────────────────────────────────────────────────
test('more cards than have room: the ones he has not touched for the longest wait small, live views last', () => {
  const s = screen(cam('c'), file('a'), file('b'))
  s.desk.setRoom(3, s.now)
  s.show(file('d'))
  assert.deepEqual(['c', 'a', 'b', 'd'].map(s.seat), ['1 open', '2 min', '3 open', '4 open'])
  s.desk.raise('b')                                     // touched: now it is the last to go
  s.show(file('e'))
  assert.deepEqual(['c', 'a', 'b', 'd', 'e'].map(s.seat), ['1 open', '2 min', '3 open', '4 min', '5 open'])
  s.desk.setRoom(1, s.now)                              // a small window: not even the camera has room
  assert.deepEqual(['c', 'b', 'e'].map(s.seat), ['1 min', '3 min', '5 open'], 'the newest always stands')
})

test('what is locked, waits for his answer or lies under his hand is not put aside', () => {
  const s = screen(file('a'), ask('p'), file('b'))
  s.act({ do: 'lock', ids: ['a'] })
  s.desk.tick(s.now, { held: id => id === 'b' })
  s.desk.setRoom(1, s.now)
  s.show(file('d'))
  assert.deepEqual(['a', 'p', 'b', 'd'].map(s.seat), ['1 open locked', '0 open', '2 open', '3 open'])
})

test('a card put aside for lack of room keeps its time; one he made small does not', () => {
  const s = screen(file('a'), file('b'), file('d'))
  s.act({ do: 'minimise', ids: ['b'] })
  s.desk.setRoom(1, s.now)
  assert.deepEqual(['a', 'b', 'd'].map(s.seat), ['1 min', '2 min', '3 open'])
  assert.deepEqual([s.desk.leftOf('a', s.now), s.desk.leftOf('b', s.now)], [BOOK.file.life_s, null])
  assert.deepEqual(s.wait(BOOK.file.life_s + 1).sort(), ['a', 'd'])
  // He opens one of them himself: then the other one makes room.
  const t = screen(file('a'), file('b'))
  t.desk.setRoom(1, t.now)
  t.act({ do: 'restore', ids: ['a'] })
  assert.deepEqual(['a', 'b'].map(t.seat), ['1 open', '2 min'])
})

test('his wishes for the layout stay with the card until it is put in order, or closes', () => {
  const s = screen(cam('c'), answer('a'), file('f'))
  const wish = (id) => { const { size, side } = s.desk.view().seats.get(id); return [size, side].filter(Boolean).join(' ') }
  s.act({ do: 'bigger', ids: ['c'] }, { do: 'left', ids: ['c'] }, { do: 'smaller', ids: ['f'] })
  assert.deepEqual([wish('c'), wish('a'), wish('f')], ['large left', '', 'small'])
  s.show(file('g'))
  assert.equal(wish('c'), 'large left', 'a new card changes nothing about them')
  s.act({ do: 'close', ids: ['c'] }, { do: 'back' })
  assert.equal(wish('c'), '', 'brought back: as it first came')
  const before = s.desk.view().arranged
  s.act({ do: 'max', ids: ['a'] }, { do: 'arrange' })
  assert.deepEqual([wish('f'), s.seat('a'), s.desk.view().arranged], ['', '2 open', before + 1])
})

test('next and previous: the card in front changes, a full one stays full', () => {
  const s = screen(answer('a'), file('b'), file('c'))
  const next = (what) => { s.act({ do: what }); return s.desk.view().front }
  assert.deepEqual([next('next'), next('next'), next('prev'), next('prev')], ['a', 'b', 'a', 'c'])
  s.act({ do: 'full', ids: ['c'] })
  assert.deepEqual([next('prev'), s.seat('b'), s.seat('c')], ['b', '2 full', '3 open'])
})

test('the narrow list shows one card at a time: larger is full, and there is no left or right', () => {
  const s = screen(answer('a'), file('b'))
  s.desk.one = true
  assert.deepEqual(s.act({ do: 'left', ids: ['b'] }).left.map(l => l.why), ['one'])
  s.act({ do: 'bigger', ids: ['b'] })
  assert.equal(s.seat('b'), '2 full')
})
