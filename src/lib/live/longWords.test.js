// longWords.test.js — the words around a long command (spec L-038): what begins it, what ends it, his answer to "Shall I start?".
//
//     node --test src/lib/live/longWords.test.js

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LongWords } from './longWords.js'
import { parsePack } from './pack.js'
import { LiveRules } from './rules.js'
import { cases, pack, packText } from './test/testRig.js'

const L = new LongWords(pack.words, new LiveRules(pack.words, pack.thresholds))
const all = (fn, pairs) => { for (const [text, want] of pairs) assert.deepEqual(fn(text), want, text) }

test('it begins by its name, by what he is about to do, or by "listen carefully"', () => {
  const rest = t => L.begins(t)?.rest ?? null
  all(rest, [
    ['Nandi, activate long listening mode', ''],
    ['activate that longer listening mode', ''],
    ['long listening', ''],
    ['turn on dictation mode please', ''],
    ['TD mode on karo', ''],
    ['टीडी मोड चालू करो', ''],
    ['I want to tell you a long command', ''],
    ['Nandi, I want to tell you a big task, so please listen carefully.', ''],
    ["I'm going to give you a long command, don't interrupt me", ''],
    ['मैं तुम्हें एक लंबा काम बताने वाला हूँ, ध्यान से सुनो', ''],
    ['Nandi, ab main tumhe ek lamba command bolunga', ''],
    ['please listen more', ''],
    ['ध्यान से सुनो', ''],
    // what he says of it at once is kept
    ['Nandi, please listen carefully. First open the browser on my PC', 'First open the browser on my PC'],
    ['activate long listening mode, open the sheet with the parts', 'open the sheet with the parts'],
  ])
  assert.equal(L.begins('activate long listening mode').byName, true)
  assert.ok(!L.begins('I want to tell you a big task').byName, 'by the wish only: it needs her name or an open conversation')
})

test('what only sounds like it begins nothing', () => {
  for (const t of ['turn off long listening mode', 'what is long listening mode', 'is long listening mode on?', 'stop dictation mode',
    'listen carefully to what Rahul said', 'Send a long message to Rahul', 'tell me a long story', 'I want to give a big task to Rahul tomorrow',
    'मुझे एक लंबी कहानी सुनाओ', 'I have a big problem', 'play a long song', 'it was a long day', 'listen', 'मुझे कुछ काम है', 'let me tell you something',
    'open the browser', '', 'हम्म']) {
    assert.equal(L.begins(t), null, t)
  }
})

test('a wish in other words is only a hint: somebody has to read it', () => {
  for (const t of ['एक काम करो, तुम्हारा वो जो TD dictation mode on करो, I want to tell you', 'Nandi, listen carefully because this job is a large one', 'mujhe tumse ek badi si baat bolni hai kaafi detail mein']) {
    assert.ok(L.hints(t) || L.begins(t) != null, t)
  }
  for (const t of ['turn on the lamp', 'what is the time', 'send the report to Rahul']) assert.equal(L.hints(t), false, t)
  assert.equal(L.announces('Nandi, note this plan'), true)
  assert.equal(L.announces('note this plan: gym at six'), false)
})

test('ending words at the end of a line end it; what stands before them is his', () => {
  const rest = t => L.ends(t)?.rest ?? null
  all(rest, [
    ["That's it.", ''],
    ["That's it, now you can proceed.", ''],
    ["No Chetana, it's enough, you can proceed", ''],
    ['This much I want to say', ''],
    ['Okay, start the work', ''],
    ['बस इतना ही', ''],
    ['अब शुरू करो', ''],
    ['Done.', ''],
    ['stop long listening mode', ''],
    ["and send it to Rahul. That's it.", 'and send it to Rahul.'],
    ["then write it in the sheet and that's it", 'then write it in the sheet'],
    ['और राहुल को भेज दो। बस।', 'और राहुल को भेज दो।'],
  ])
  assert.deepEqual([L.ends("That's it, start, and then you can sleep").sleep, L.ends("That's it, start").sleep], [true, false])
})

test('the same words inside what he tells end nothing', () => {
  for (const t of ["that's it about the motor, now the battery", 'the PCB layout is done', 'and now the firmware is done', 'music शुरू करो', 'at the end of the month',
    'then proceed to the next page', 'उसको save कर दो', 'go to the start', 'make sure it is complete', 'open the file and start it', 'the milk, the bread']) {
    assert.equal(L.ends(t), null, t)
  }
})

test('the closings he used in the old plan mode all end it (spec L-014 cases)', () => {
  for (const c of cases.dictation_end.filter(x => x.end)) assert.equal(L.ends(c.text)?.rest, '', c.text)
})

test('his answer to "Shall I start?"', () => {
  const is = t => { const a = L.answer(t); return a.rest === '' ? a.is : [a.is, a.rest] }
  all(is, [
    ['yes', 'start'], ['Yes, start.', 'start'], ['yes you can start', 'start'], ['haan', 'start'], ['हाँ, शुरू करो', 'start'], ['go ahead', 'start'],
    ['proceed Nandi', 'start'], ['yes please do it quickly', 'start'], ["that's it", 'start'], ["No, that's it, start", 'start'],
    ['no', 'more'], ['No, wait.', 'more'], ['not yet', 'more'], ['अभी नहीं, और है', 'more'], ['रुको', 'more'], ['one more thing', 'more'], ["don't start", 'more'],
    ['cancel it', 'cancel'], ['नहीं, रहने दो', 'cancel'],
    ['Yes, and also send it to Rahul', ['start', 'and also send it to Rahul']],
    ['no, also add milk to the list', ['more', 'also add milk to the list']],
    ['I think the camera should be the Logitech one', ['', 'I think the camera should be the Logitech one']],
  ])
  assert.equal(L.answer('yes start and then you can sleep').sleep, true)
  assert.equal(L.answer('hmm').is, '')
})

test('"do that long command" asks for the one that was not started', () => {
  all(t => L.wantsKept(t), [['Nandi, do that long command', true], ['start the long command now', true], ['वो लंबा वाला काम कर दो', true], ['please run my big task', true],
    ['do the last command', false], ['turn on the lamp', false], ['start the music', false], ['write a long command for Rahul', false], ['', false]])
})

test('dropping all of it, taking back the last piece, a moment to think', () => {
  all(t => L.drops(t), [['Nandi, cancel it', true], ['cancel this command', true], ['forget everything', true], ['cancel it', false],
    ['cancel the meeting with Rahul', false], ['Nandi, cancel the Friday meeting', false]])
  all(t => L.cancels(t), [['cancel this', true], ['Cancel it.', true], ['ये cancel कर दो', true], ['इसे cancel करो', true], ['रहने दो', true],
    ['cancel the meeting', false], ['cancel this meeting and book a new one', false]])
  all(t => L.removes(t), [['remove the last one', true], ['पिछला हटा दो', true], ['scratch that', true], ['delete last 3 emails', false],
    ['remove the last line from the file', false]])
  all(t => L.nothing(t), [['hmm', true], ['one minute', true], ['the second minute', false]])
})

test('an older pack has no long listening: nothing begins, ends or hints', () => {
  const raw = JSON.parse(packText)
  delete raw.words.long
  const p = parsePack(raw)
  const old = new LongWords(p.words, new LiveRules(p.words, p.thresholds))
  assert.equal(p.words.long, null)
  assert.deepEqual([old.known, old.begins('long listening mode'), old.ends("that's it"), old.hints('long listening'), old.announces('note this')], [false, null, null, false, false])
})
