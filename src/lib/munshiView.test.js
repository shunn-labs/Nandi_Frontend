// Tests for a card's answer row (munshiView.js) and its hint (messages.js voiceHint). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { NOTHING, answerRow, listenSeconds } from './munshiView.js'
import { promptMessage, voiceHint } from './messages.js'

const allow = promptMessage({ id: 'c1', kind: 'confirm', title: 'Send to Rahul on WhatsApp', source: 'android', answers: 'allow' })
const key = (byVoice) => promptMessage({ id: 'k1', kind: 'confirm', title: 'Show a key?', source: 'vault', answers: 'tap', by_voice: byVoice })
const idle = { ...NOTHING, on: true, canListen: true }

test('at rest: his own words, and the mic button', () => {
  assert.deepEqual(answerRow(allow, idle), { phase: '', mic: 'start', text: 'Answer in your own words, or tap', said: '' })
})

test('Live on, or no microphone: the hint without a button', () => {
  assert.equal(answerRow(allow, { ...idle, canListen: false }).mic, '')
})

test('a brain without Munshi: the fixed words, as before', () => {
  assert.deepEqual(answerRow(allow, { ...idle, on: false }), { phase: '', mic: '', text: 'Say or type “allow” or “deny”', said: '' })
  assert.equal(voiceHint(promptMessage({ id: 'p', kind: 'form', answers: 'pick', can_change: true })),
    'Say or type an option, or “the first one” · or say what to change')
})

test('what goes on shows on its own card only', () => {
  const now = { ...idle, id: 'c1', phase: 'listening', say: 'Tell Rahul you will be late?' }
  assert.deepEqual(answerRow(allow, now),
    { phase: 'listening', mic: 'stop', text: 'Listening: just say it', said: 'Tell Rahul you will be late?' })
  assert.equal(answerRow(allow, { ...now, hearing: true }).text, 'Listening…')
  assert.equal(answerRow(allow, { ...now, note: 'other' }).text, 'That was another voice. Still listening for you')
  assert.deepEqual(answerRow({ ...allow, id: 'c2' }, now), { phase: '', mic: 'start', text: 'Answer in your own words, or tap', said: '' })
  assert.equal(answerRow(allow, { ...now, phase: 'speaking' }).text, 'Nandi is asking')
  assert.equal(answerRow(allow, { ...now, phase: 'speaking' }).mic, '')
  assert.equal(answerRow(allow, { ...now, phase: 'thinking' }).text, 'Understanding…')
  assert.equal(answerRow(allow, { ...now, phase: 'thinking' }).mic, 'stop')
  assert.equal(answerRow(allow, { ...now, phase: 'waiting' }).mic, '')
})

test('it went wrong: the row says so, and the button is back', () => {
  for (const [note, words] of [['failed', /try again/], ['no_mic', /No microphone/], ['offline', /not sent/]]) {
    const row = answerRow(allow, { ...idle, id: 'c1', note })
    assert.match(row.text, words)
    assert.equal(row.mic, 'start')
  }
  assert.equal(answerRow({ ...allow, id: 'c2' }, { ...idle, id: 'c1', note: 'failed' }).text, 'Answer in your own words, or tap')
})

test('a key: a full sentence in his voice, or only a tap', () => {
  assert.equal(answerRow(key(true), idle).text, 'Say it in a full sentence, so I know your voice, or tap')
  assert.equal(answerRow(key(true), idle).mic, 'start')
  assert.equal(answerRow(key(false), idle).text, 'Tap to answer: this one is not answered by voice')
  assert.equal(answerRow(key(false), idle).mic, '')
})

test('a free question, and a card his words can change', () => {
  assert.equal(voiceHint(promptMessage({ id: 'q', kind: 'form', answers: 'text' }), true), 'Say or type your answer')
  assert.equal(voiceHint(promptMessage({ id: 'm', kind: 'form', answers: 'steps', can_change: true }), true),
    'Answer in your own words, say what to change, or tap')
})

test('a summary or a plan gets more time', () => {
  assert.equal(listenSeconds(allow), 20)
  assert.equal(listenSeconds({ ...allow, memoryPlan: { steps: [] } }), 45)
  assert.equal(listenSeconds({ ...allow, plan: { steps: [] } }), 45)
  assert.equal(listenSeconds({ ...allow, jobPlan: { steps: [] } }), 45)
})
