// Which windows a spoken command means (lib/stageWindows.js): the brain's screen__close and
// screen__control op=window name them by kind.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isImageWindow, isLiveView, isVideoWindow, pickWindows } from './stageWindows.js'

const vision = (id, at, data) => ({ id, at, type: 'vision', kind: 'media', data })
const items = [
  vision('cam', 1, { type: 'camera', streamId: 'pc' }),
  vision('snap', 2, { type: 'frame', camera: 'gate' }),
  vision('clip', 3, { type: 'file', fileId: 'f-clip', file: { file_id: 'f-clip', filename: 'reel.mp4', mime: 'video/mp4' } }),
  vision('photo', 4, { type: 'file', fileId: 'f-photo', file: { file_id: 'f-photo', filename: 'car.jpg', mime: 'image/jpeg' } }),
  vision('bill', 5, { type: 'file', fileId: 'f-bill', file: { file_id: 'f-bill', filename: 'bill.pdf', mime: 'application/pdf' } }),
  { id: 'a1', at: 6, type: 'answer', kind: 'doc', data: {} },
  { id: 'a2', at: 7, type: 'answer', kind: 'doc', data: {} },
  { id: 'n1', at: 8, type: 'notification', kind: 'panel', data: {} },
]

test('kinds: live views, pictures and moving pictures', () => {
  assert.deepEqual(items.filter(isLiveView).map(i => i.id), ['cam'])
  assert.deepEqual(items.filter(isImageWindow).map(i => i.id), ['snap', 'photo'])
  assert.deepEqual(items.filter(isVideoWindow).map(i => i.id), ['cam', 'clip'])
})

test('the newest of a kind, or all of it', () => {
  assert.deepEqual(pickWindows(items, 'last_video'), ['clip'])
  assert.deepEqual(pickWindows(items, 'videos'), ['cam', 'clip'])
  assert.deepEqual(pickWindows(items, 'last_image'), ['photo'])
  assert.deepEqual(pickWindows(items, 'images'), ['snap', 'photo'])
  assert.deepEqual(pickWindows(items, 'last_answer'), ['a2'])
  assert.deepEqual(pickWindows(items, 'answers'), ['a1', 'a2'])
  assert.deepEqual(pickWindows(items, 'files'), ['clip', 'photo', 'bill'])
  assert.deepEqual(pickWindows(items, 'notifications'), ['n1'])
})

test('front is the window on top; closing skips a live view, a size change takes it', () => {
  const order = ['a1', 'clip', 'cam']                  // back → front
  assert.deepEqual(pickWindows(items, 'front', { order }), ['clip'])
  assert.deepEqual(pickWindows(items, 'front', { order, live: true }), ['cam'])
  assert.deepEqual(pickWindows(items, 'front', { order: [] }), [])
})

test('all: everything but live views when closing, everything for a size change', () => {
  assert.equal(pickWindows(items, 'all').includes('cam'), false)
  assert.equal(pickWindows(items, 'all', { live: true }).length, items.length)
})

test('file ids add the windows of those files; unknown words pick nothing', () => {
  assert.deepEqual(pickWindows(items, 'none', { fileIds: ['f-bill'] }), ['bill'])
  assert.deepEqual(pickWindows(items, 'last_answer', { fileIds: ['f-photo'] }), ['photo', 'a2'])
  assert.deepEqual(pickWindows(items, 'cupboard'), [])
  assert.deepEqual(pickWindows(null, 'all'), [])
})
