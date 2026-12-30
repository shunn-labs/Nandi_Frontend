// longListen.test.js — what he has told of a long command (spec L-038): the text, and when the question is due.
//
//     node --test src/lib/live/longListen.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LongListen, cutEnding } from './longListen.js'

const T = { endS: 2, askS: 30, giveUpS: 300 }

test('the pieces are one text; the ending words stay out of it, unless he goes on', () => {
  const x = new LongListen(0)
  x.add('First open the sheet,', 5)
  x.add("then add a row. That's it", 20, 'then add a row.')
  assert.equal(x.text, 'First open the sheet, then add a row.')
  assert.equal(x.shown('and se'), 'First open the sheet, then add a row. and se')
  x.add('about the motor. Now the battery.', 23)
  assert.equal(x.text, "First open the sheet, then add a row. That's it about the motor. Now the battery.")
  assert.equal(x.ending, null)
  x.removeLast()
  assert.equal(x.text, "First open the sheet, then add a row. That's it")
})

test('the question comes 2 quiet seconds after his ending words, and once after 30 without them', () => {
  const x = new LongListen(0)
  assert.equal(x.when(100, T), '', 'he has not begun')
  x.add('Open the sheet', 5)
  assert.equal(x.when(29, T), '')
  assert.equal(x.when(30, T), 'ask')
  x.ask()
  assert.equal(x.when(100, T), '', 'asked is asked')
  x.add('and close it', 200)
  assert.equal(x.when(100, T), '', 'not a second time for the quiet alone')
  x.add('thats it', 210, '')
  assert.equal(x.when(1.9, T), '')
  x.add('you can start now', 211, '')                              // said twice: both are ending words
  assert.equal(x.text, 'Open the sheet and close it')
  assert.equal(x.when(2, T), 'ask')
  x.ask()
  assert.equal(x.when(299, T), '')
  assert.equal(x.when(300, T), 'give up')
})

test('ending words with nothing before them: it is over; while a piece is read nothing is due', () => {
  const x = new LongListen(0)
  x.add("that's it", 5, '')
  assert.equal(x.when(2, T), 'over')
  x.reading = true
  assert.equal(x.when(400, T), '')
})

test('ending words found by the small AI: cut when it is clear which they are, else nothing is lost', () => {
  assert.equal(cutEnding('then send it to Rahul, that wraps it up.', 'that wraps it up'), 'then send it to Rahul')
  assert.equal(cutEnding('main bol chuka', 'main bol chuka'), '')
  const long = 'and at the end of it all print the two pages please'
  assert.equal(cutEnding(long, long), long, 'a whole long line is no ending')
  assert.equal(cutEnding('send it to Rahul, that wraps it up', 'that finishes it'), 'send it to Rahul, that wraps it up', 'words he did not say')
  assert.equal(cutEnding('send it to Rahul', ''), 'send it to Rahul')
  const x = new LongListen(0)
  const p = x.add('send it to Rahul, that wraps it up', 5)
  x.ends(p, 'that wraps it up')
  assert.deepEqual([x.text, x.when(2, T)], ['send it to Rahul', 'ask'])
  const q = x.add('and one more', 9)
  x.ends(p, 'Rahul')                                              // an answer for a piece that is not the last any more
  assert.equal(x.text, 'send it to Rahul, that wraps it up and one more')
  assert.equal(x.ending, null)
  assert.equal(q, x.pieces.at(-1))
})
