// One command after another (spec L-023), end to end on virtual time: the gate, the partial words, the queue, the judge,
// the task list, the brain and the voice each take the time they really take, so a report can be cut, held back or told
// twice exactly as it can in the room. The gaps are those of the owner's test of 26 Dec 2026; the words are invented.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BrainAnswer } from './tasks.js'
import { HeardLine, Verdict } from './types.js'
import { brainMode, makeConductor, runTest } from './test/testRig.js'

const JUDGE_S = 0.9          // the judge
const VOICE_S = 0.4          // text → the first sound
const REPORT_S = 0.8         // the report call
const STT_S = 1.1            // his last word → the line (0.7 s of silence, then the transcript)
const RATE = 2.6             // words per second, his and Nandi's
const wordsOf = x => x.trim().split(/\s+/).length

/**
 * say: [{ at (he starts), text, kind, answer, brainS, status, ack }] → what Nandi said: { text, from, to, cut }, and the
 * numbers of the room. He talks over whatever she says: his second new partial stops her, as in the room.
 */
async function room(s, script, until) {
  const clock = { get t() { return 1000 + s.now } }
  const m = makeConductor(s, clock)
  const spoken = []
  let playing = null
  let turn = Promise.resolve()
  let stops = 0
  m.voice.stop = () => { stops++; if (playing) playing() }
  m.voice.textsBetween = () => (spoken.length ? [spoken[spoken.length - 1].text] : [])
  m.voice.lastText = () => (spoken.length ? spoken[spoken.length - 1].text : '')
  m.voice.recentTexts = n => spoken.slice(-n).map(x => x.text)
  // LiveVoice in small: one line at a time, the pause checked at the first sound, a stop ends the lines that wait too
  m.voice.say = (text, signal, { hold, onStart, info = {} } = {}) => {
    const mine = stops
    const job = turn.then(async () => {
      info.heardS = 0
      if (mine !== stops) return false
      await s.sched.sleep(text === 'ok' ? 0 : VOICE_S)
      if (mine !== stops) return false
      if (hold && hold()) return null
      const line = { text, from: s.now, to: null, cut: false }
      spoken.push(line)
      m.voice.speaking = true
      if (onStart) onStart()
      const stopped = new Promise((resolve) => { playing = () => resolve(true) })
      line.cut = await Promise.race([stopped, s.sched.sleep(wordsOf(text) / RATE).then(() => false)])
      playing = null
      line.to = s.now
      info.heardS = line.to - line.from
      m.voice.speaking = false
      return !line.cut
    })
    turn = job.catch(() => {})
    return job
  }
  m.voice.clip = (key, signal, opts) => m.voice.say(key, signal, opts)
  const byText = new Map(script.map(x => [x.text, x]))
  m.judge.judge = async (ctx) => {
    await s.sched.sleep(JUDGE_S)
    const x = byText.get(ctx.line)
    return new Verdict('nandi', x.kind || 'quick_command', 0.95, x.ack || '', `Do: ${x.text}`, 'en', 0, {}, false, 'low')
  }
  m.judge.report = async (facts) => {
    await s.sched.sleep(REPORT_S)
    m.judge.reports.push(facts)
    return facts.finished.map(f => `(short) ${f.brain_said.split(' ').slice(0, 6).join(' ')}`).join(' ')
  }
  const { tl } = brainMode(s, m, clock)
  tl.link.run = async (task) => {
    const x = byText.get(task.words)
    await s.sched.sleep(x.brainS)
    return new BrainAnswer(x.status || 'ok', x.answer, x.answer, x.status === 'error' ? ['it did not work'] : [])
  }
  tl.setLink(tl.link)
  s.launch(sig => m.c.run(sig), { background: true })
  s.launch(sig => tl.run(sig), { background: true })
  const events = []
  let over = 0                                                   // lines of Nandi's that began while he talked
  for (const x of script) {
    const words = x.text.split(' ')
    const end = x.at + words.length / RATE
    events.push([x.at, () => { m.c.onUserTalking(true) }])
    for (let i = 2; i <= words.length; i += 2) events.push([x.at + i / RATE, () => { m.c.onPartial(words.slice(0, i).join(' ')) }])
    events.push([end + 0.7, () => { m.c.onUserTalking(false) }])
    events.push([end + STT_S, () => { m.c.onLine(new HeardLine(x.text, 'en', 1000 + x.at, 1000 + end + 0.7, 400)) }])
  }
  events.sort((a, b) => a[0] - b[0])
  while (s.now < until) {
    const next = Math.min(events.length ? events[0][0] : Infinity, (Math.floor(s.now / 0.25 + 1e-6) + 1) * 0.25)
    await s.advanceTimeBy(next - s.now)
    await s.runCurrent()
    while (events.length && events[0][0] <= s.now + 1e-9) events.shift()[1]()
    if (Math.abs(s.now / 0.25 - Math.round(s.now / 0.25)) < 1e-6) m.c.tick()
    await s.runCurrent()
  }
  const talks = script.map(x => [x.at + 0.3, x.at + wordsOf(x.text) / RATE])
  for (const l of spoken) if (talks.some(([a, b]) => l.from >= a && l.from < b)) over++
  return { spoken, over, tl, m, cut: spoken.filter(l => l.cut).length, told: spoken.filter(l => l.text !== 'ok') }
}

const counts = (told, part) => told.filter(l => l.text.includes(part)).length

test('five_quick_commands_in_a_row: one okay, no half sentence, one line at the end', () => runTest(async (s) => {
  const R = await room(s, [
    { at: 1, text: 'open YouTube on my PC please', answer: 'YouTube is open.', brainS: 1.2 },
    { at: 7, text: 'set the PC volume to forty', answer: 'Volume is 40.', brainS: 0.6 },
    { at: 13, text: 'turn on the torch of my phone', answer: 'Torch is on.', brainS: 1.5 },
    { at: 19, text: 'and turn off the lights in the lab', answer: 'Lab lights are off.', brainS: 2.0 },
    { at: 25, text: 'open the calendar on my PC too', answer: 'Calendar is open.', brainS: 1.0 },
  ], 45)
  assert.equal(R.cut, 0, JSON.stringify(R.spoken))
  assert.equal(R.over, 0)
  assert.equal(R.spoken.filter(l => l.text === 'ok').length, 1, 'one short word, for the first')
  assert.deepEqual(R.told.map(l => l.text), ['All 5 done.'])
  assert.equal(R.m.judge.reports.length, 0, 'no report call for it')
  assert.ok(R.told[0].from < 36, `said at the first real pause (${R.told[0].from})`)
  assert.ok(R.tl.tasks.every(t => t.told))
}))

test('the_gaps_of_26_december: nothing told twice from the start, nothing begun while he talks', () => runTest(async (s) => {
  const long = 'The invoice from the supplier came on Tuesday and it says the parts will be here by the end of next week, so nothing more is needed from you now.'
  const R = await room(s, [
    { at: 1, text: 'when do the parts for the new board arrive, look in my mail', kind: 'question', answer: long, brainS: 5, ack: 'On it.' },
    { at: 11.5, text: 'and put it into my notes for the board', answer: 'Noted.', brainS: 2 },
    { at: 18, text: 'show the lab camera', answer: 'Lab camera is live.', brainS: 1.5 },
    { at: 25.4, text: 'close the camera again and clear the screen', answer: 'Screen is clear.', brainS: 1 },
    { at: 60, text: 'what is on my calendar tomorrow morning', kind: 'question', answer: 'Only the lab review at ten.', brainS: 4 },
  ], 90)
  assert.equal(R.over, 0, JSON.stringify(R.spoken))
  assert.ok(R.cut <= 1, `${R.cut} cut`)
  assert.ok(counts(R.told, 'The invoice from the supplier') >= 1, 'the answer he asked for is told')
  assert.ok(counts(R.told.filter(l => !l.cut), 'The invoice from the supplier') === 1, 'to its end once')
  for (const x of ['Noted', 'Lab camera is live', 'Screen is clear']) assert.ok(counts(R.told, x) <= 1, x)
  assert.equal(counts(R.told, 'Only the lab review at ten'), 1)
  assert.ok(R.tl.tasks.every(t => t.told), 'nothing is left untold')
}))

test('a_failure_in_a_burst_is_heard, and only once', () => runTest(async (s) => {
  const R = await room(s, [
    { at: 1, text: 'take a photo with the lab camera', answer: 'The lab camera is offline.', status: 'error', brainS: 1.5 },
    { at: 7.5, text: 'set the PC volume to forty', answer: 'Volume is 40.', brainS: 0.6 },
    { at: 14, text: 'and open my mail on the PC', answer: 'Mail is open.', brainS: 0.8 },
  ], 40)
  assert.equal(R.over, 0, JSON.stringify(R.spoken))
  assert.equal(counts(R.told.filter(l => !l.cut), 'The lab camera is offline'), 1)
  assert.ok(R.told.length <= 3)
}))
