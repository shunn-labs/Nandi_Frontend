// Live in the page starts asleep, like the phone (LiveEngine.kt + Sleeper.kt) and the Pi: only the wake word
// hears, nothing is sent or judged; "hey Nandi" or Wake hands the last 2 s and the mic to Live; "Nandi, so jao" in
// any words, five quiet minutes, or Sleep hands them back. On fakes (test/engineRig.js), virtual time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOTE_S } from '../chimes.js'
import { LINE, engineRig } from './test/engineRig.js'
import { QUICK_ACTIONS_TEXT, pack, settle } from './test/fakes.js'

/** Two notes and a 50 ms tail at the voice rate: what each chime plays. */
const CHIME = 2 * Math.trunc(NOTE_S * pack.voiceRate) + Math.trunc(0.05 * pack.voiceRate)
const CLIP = 2400                                        // a saved quick line in the rig (0.1 s)
const VOICE = 4800                                       // a line in the voice (FakeNet: 0.2 s)
const GOODNIGHT = pack.clips.sleep[0]
const ASLEEP_ON = 'Live is on, asleep: say “hey Nandi” to wake it; nothing is sent until then. Awake: scribe_v3_live · ' +
  "eleven_v4_turbo · claude-haiku-5-5; commands go to Nandi's brain."
const SLEEPY = 'Nandi, I am done for today, you can also rest.'

/** Live on and asleep, 3 s of a quiet room heard. */
async function asleep(opts = {}) {
  const r = engineRig({ sleeps: true, ...opts })
  assert.deepEqual(await r.engine.start(), { ok: true })
  await r.feed(3)
  return r
}

/** Live on and woken by the Wake button. */
async function awake(opts = {}) {
  const r = await asleep(opts)
  assert.equal(await r.engine.wake('tap'), true)
  await settle()
  return r
}

/** What the services were asked for so far. */
function sent(r) {
  return { vad: r.vadFrames(), scribe: r.net.scribeSockets.length, claude: r.claude.calls.length, tts: r.net.ttsRequests.length,
    tokens: r.net.tokenRequests.length }
}

test('Live starts asleep: only the wake word hears; no speech detector, nothing sent, nothing judged', async () => {
  const r = engineRig({ sleeps: true })
  assert.deepEqual(await r.engine.start(), { ok: true })
  assert.deepEqual(r.kinds(), ['state', 'sleep', 'hello_ok', 'listening', 'link', 'notice'])
  assert.deepEqual([r.msgs[1].asleep, r.msgs[1].reason], [true, 'start'])
  assert.equal(r.msgs[2].asleep, true, 'a page that opens later sees it asleep too')
  assert.equal(r.msgs.at(-1).text, ASLEEP_ON)
  assert.equal(r.state.asleep, true)
  assert.equal(typeof r.wakes[0].opts.onError, 'function')

  await r.feed(3)
  await r.feed(2, true)                                  // someone talks, but not "hey Nandi"
  await r.feed(2)
  assert.equal(r.wakes[0].fed, 700, 'every frame went to the wake word')
  assert.deepEqual(sent(r), { vad: 0, scribe: 0, claude: 0, tts: 0, tokens: 1 }, 'only the token primed at start')
  assert.equal(r.net.brainSockets.length, 0, 'the brain is checked at the first wake')
  assert.deepEqual(r.speakers[0].played, [])
  assert.deepEqual(r.levels, [], 'no level bar while asleep')
  assert.deepEqual(r.engine.store.wakesOn().map(w => [w.type, w.reason]), [['sleep', 'start']])
  assert.deepEqual(await r.engine.echoCheck(), { error: 'Live is asleep: wake it first (say “hey Nandi” or press Wake)' })
  assert.deepEqual(r.errors, [])
})

test('"hey Nandi" wakes it: the last 2 s go through the speech detector before the chime; the wake word alone is not acted on', async () => {
  const r = await asleep()
  r.net.transcripts.push('Hey Nandi.')
  await r.heyNandi()
  const woke = r.of('sleep').at(-1)
  assert.deepEqual([woke.asleep, woke.reason, woke.score, woke.wakes], [false, 'word', 0.995, { word: 1 }])
  assert.deepEqual([r.state.asleep, r.state.lastWake, r.state.wakes], [false, 'word', { word: 1 }])
  assert.deepEqual(r.speakers[0].played, [CHIME])
  // 2 s kept before the wake (200 frames) and the 9 after it in the same 100 ms batch, all before the chime
  assert.deepEqual(r.speakers[0].notes, [209])
  assert.equal(r.vadFrames(), 209)

  await r.feed(2.5)
  const line = r.of('line').at(-1)
  assert.deepEqual([line.text, line.to], ['Hey Nandi.', 'skip'], 'the chime answered it')
  assert.equal(r.claude.calls.length, 0)
  assert.ok(r.levels.length > 0, 'the level bar moves while awake')
  assert.deepEqual(r.net.brainSockets[0].sent, [{ type: 'auth', token: 'jwt-test' }], 'the first wake checks the brain')

  await r.say(LINE)
  await r.feed(5)
  assert.equal(r.claude.calls[0].params.system[0].text, pack.sleep.brainSystem, 'the judge knows Live can sleep')
  assert.equal(r.state.tasks[0].status, 'done')
  const [wake] = r.engine.store.wakesOn().filter(w => w.type === 'wake')
  assert.deepEqual([wake.reason, wake.score, wake.asleep_s, wake.while_asleep, wake.bug],
    ['word', 0.995, 4, { stt_sent_s: 0, stt_sessions: 0, llm_calls: 0, tts_chars: 0 }, undefined])
  await r.feed(25)
  const [outcome] = r.engine.store.wakesOn().filter(w => w.type === 'wake_outcome')
  assert.deepEqual([outcome.for_nandi, outcome.suspect], [1, false], '30 s on: one line was for Nandi, so not a false wake')
  assert.deepEqual(r.errors, [])
})

test('the Wake button: nothing kept to replay, the chime at once; pressed again while awake it changes nothing', async () => {
  const r = await awake()
  const woke = r.of('sleep').at(-1)
  assert.deepEqual([woke.asleep, woke.reason, woke.score ?? null], [false, 'tap', null], 'a button has no score')
  assert.deepEqual(r.speakers[0].played, [CHIME])
  assert.deepEqual(r.speakers[0].notes, [0])
  assert.equal(await r.engine.wake('tap'), false)
  assert.equal(r.of('sleep').length, 2, 'start, tap')
  await r.say(LINE)
  await r.feed(5)
  assert.equal(r.of('line').at(-1).to, 'nandi')
})

test('asleep, and the brain asks about a card here (spec L-017): it wakes, asks without a chime, and sleeps again when that is over', async () => {
  const r = await asleep()
  r.engine.needsYou('Send to Rahul on WhatsApp', true, { id: 'p1' })
  await r.feed(1)
  assert.equal(r.state.asleep, true, 'a card alone does not wake it')
  r.engine.needsYou('Send to Rahul on WhatsApp', true, { id: 'p1', say: 'Shall I tell Rahul you are late?', lang: 'en', listen_s: 20 })
  await r.feed(1.5)
  assert.deepEqual([r.state.asleep, r.of('sleep').at(-1).reason], [false, 'card'])
  assert.deepEqual(r.of('said').map(m => m.text), ['Shall I tell Rahul you are late?'])
  assert.deepEqual(r.speakers[0].played, [VOICE], 'the question, no chime')
  await r.feed(3)
  r.engine.needsYou('', false, { id: 'p1', outcome: 'accept' })     // tapped on the screen
  await r.feed(6)
  assert.equal(r.state.asleep, false)
  await r.feed(4)
  assert.deepEqual([r.state.asleep, r.of('sleep').at(-1).reason], [true, 'card'])
  assert.deepEqual(r.speakers[0].played, [VOICE], 'and no goodnight')
  assert.deepEqual(r.errors, [])
})

test('a card that closes while Live is waking for it is not asked about', async () => {
  const r = await asleep()
  r.engine.needsYou('Send to Rahul', true, { id: 'p1' })
  r.engine.needsYou('Send to Rahul', true, { id: 'p1', say: 'Shall I tell Rahul?', lang: 'en', listen_s: 20 })
  r.engine.needsYou('', false, { id: 'p1', outcome: 'accept' })
  await r.feed(4)
  assert.deepEqual(r.of('said'), [])
})

const NEWS = 'Your meeting with Rahul is in ten minutes.'
const message = (extra = {}) => ({ offer_id: 'm1', text: NEWS, lang: 'en', headlines: [{ id: 'a', text: NEWS, then: null }], more: 0, wait_s: 60,
  wake: 'middle', listen_s: 20, plain: true, ...extra })

test('asleep, and the brain has something to say (spec L-044): it wakes without a chime, says it, and sleeps again after the silence', async () => {
  const r = await asleep()
  assert.equal(await r.engine.offer({ ...message(), wake: undefined }), false, 'an ordinary offer does not wake it')
  assert.equal(r.state.asleep, true)
  assert.equal(await r.engine.offer(message()), true)
  assert.deepEqual([r.state.asleep, r.of('sleep').at(-1).reason], [false, 'card'])
  await r.feed(3)
  assert.deepEqual(r.of('said').map(m => m.text), [NEWS])
  assert.deepEqual(r.speakers[0].played, [VOICE], 'no chime')
  await r.feed(22)
  assert.deepEqual(r.of('dak').map(m => m.outcome), ['silent'])
  await r.feed(9)
  assert.deepEqual([r.state.asleep, r.of('sleep').at(-1).reason], [true, 'card'])
  assert.deepEqual(r.speakers[0].played, [VOICE], 'and no goodnight')

  assert.equal(await r.engine.offer(message({ offer_id: 'm2' })), true)
  await r.feed(2)
  await r.say('Okay.')
  await r.feed(60)
  assert.deepEqual(r.of('dak').map(m => m.outcome), ['silent', 'heard'])
  assert.equal(r.state.asleep, false, 'he answered: she is there for his next command')
  assert.deepEqual(r.errors, [])
})

test('asleep, and something urgent comes (spec L-044): the chime, the message, and she stays awake once he answered; on a call nothing', async () => {
  const r = await asleep()
  const urgent = message({ wake: 'urgent', listen_s: 30, stay: true, wait_s: 15 })
  await r.engine.callState('on')
  assert.equal(await r.engine.offer(urgent), false)
  assert.equal(r.state.asleep, true)
  await r.engine.callState('')
  assert.equal(await r.engine.offer(urgent), true)
  await r.feed(3)
  assert.deepEqual(r.speakers[0].played, [CHIME, VOICE])
  assert.deepEqual([r.of('said').map(m => m.text), r.state.lastWake], [[NEWS], 'urgent'])
  await r.say('Okay.')
  await r.feed(400)
  assert.deepEqual([r.of('dak').map(m => m.outcome), r.state.asleep], [['heard'], false])
  assert.deepEqual(r.errors, [])
})

test('"Nandi, so jao": asleep at once with the saved goodnight and the sleep chime; then nothing is sent', async () => {
  const r = await awake()
  await r.say('Nandi, so jao.')
  await r.feed(1)
  const line = r.of('line').at(-1)
  assert.deepEqual([line.to, line.what], ['nandi', 'sleep'])
  assert.deepEqual([r.of('sleep').at(-1).asleep, r.of('sleep').at(-1).reason], [true, 'rule'])
  assert.deepEqual(r.of('said').map(m => [m.text, m.how]), [[GOODNIGHT, 'clip']], 'going to sleep costs nothing')
  assert.deepEqual(r.speakers[0].played, [CHIME, CLIP, CHIME])
  assert.equal(r.state.asleep, true)
  assert.equal(r.claude.calls.length, 0, 'the rule needs no judge')

  const before = sent(r)
  await r.say(LINE)
  await r.feed(3)
  assert.deepEqual(sent(r), before)
  assert.deepEqual(r.engine.store.wakesOn().map(w => [w.type, w.reason]),
    [['sleep', 'start'], ['wake', 'tap'], ['sleep', 'rule']])
  assert.deepEqual(r.errors, [])
})

test('a sleep only the judge heard is not asked about (spec L-029): asleep at once with a short goodbye; unsure stays awake', async () => {
  const sleepy = async (line, confidence, before = 0) => {
    const r = await awake()
    r.verdicts.set(line, { to: 'nandi', kind: 'sleep', confidence, say: '', command: '', lang: 'en' })
    await r.feed(before)
    await r.say(line)
    await r.feed(1)
    return r
  }

  let r = await sleepy(SLEEPY, 0.9)
  assert.deepEqual([r.of('line').at(-1).to, r.of('line').at(-1).what], ['nandi', 'sleep'])
  assert.deepEqual([r.state.asleep, r.of('sleep').at(-1).reason], [true, 'asked'])
  assert.deepEqual(r.of('said').map(m => [m.text, m.how]), [[GOODNIGHT, 'clip']], 'a saved line: no question, no waiting')
  assert.deepEqual(r.speakers[0].played, [CHIME, CLIP, CHIME])

  r = await sleepy('I am done for today, you can also rest.', 0.8, 60)     // no name, nobody talked to it for a minute
  assert.equal(r.of('line').at(-1).what, 'sleep: not sure, stays awake')
  assert.equal(r.state.notice, 'Did you ask me to sleep? Say "Nandi, so jao" to be sure.')
  assert.equal(r.state.asleep, false)
  assert.equal(r.of('said').length, 0, 'and it does not ask aloud either')
})

test('a command, then sleep: the light first, then one goodbye; "done" is not said', async () => {
  const r = await awake()
  const both = 'Nandi, lights off kar do aur so jao.'
  r.verdicts.set(both, { to: 'nandi', kind: 'quick_command', confidence: 0.95, parts: 1, say: 'Okay.', command: 'Turn off the lights',
    lang: 'hi', risk: 'low', more: [], then: ['sleep'] })
  await r.say(both)
  await r.feed(5)
  assert.equal(r.state.tasks[0].status, 'done', 'the work was done before it slept')
  assert.deepEqual([r.of('sleep').at(-1).asleep, r.of('sleep').at(-1).reason], [true, 'then'])
  assert.equal(r.of('said').at(-1).text, GOODNIGHT, 'the goodbye is the last word')
  assert.equal(r.state.asleep, true)
  assert.deepEqual(r.errors, [])
})

test('five quiet minutes: asleep without a word or a sound; the pack has the number, the server may turn it off (spec L-029)', async () => {
  const r = await awake()
  await r.say(LINE)
  await r.feed(5)
  const played = r.speakers[0].played.length, said = r.of('said').length
  await r.feed(pack.timing.idleSleepS - 20)
  assert.equal(r.state.asleep, false)
  await r.feed(30)
  assert.deepEqual([r.of('sleep').at(-1).asleep, r.of('sleep').at(-1).reason], [true, 'idle'])
  assert.deepEqual([r.speakers[0].played.length, r.of('said').length], [played, said], 'no goodbye, no chime')
  assert.deepEqual(r.errors, [])

  const off = await awake({ idleSleepMin: 0 })
  await off.feed(pack.timing.idleSleepS + 30)
  assert.equal(off.state.asleep, false, '0 minutes: only when he says so')
})

test('a call on this device (spec L-034): asleep at once, nothing told or sent; awake again after it, with the answer', async () => {
  const r = await awake()
  r.net.brainAnswer = 'hold'                             // the brain takes its time
  const ask = 'Nandi, when does my flight leave?'
  r.verdicts.set(ask, { to: 'nandi', kind: 'question', confidence: 0.95, say: '', command: 'When does my flight leave?', lang: 'en', risk: 'low' })
  r.net.brainSpeech = 'It leaves at six in the evening.'
  await r.say(ask)
  await r.feed(2)
  assert.equal(r.state.tasks[0].status, 'running')
  assert.equal(await r.engine.callState('ringing'), true)
  assert.deepEqual([r.state.call, r.state.asleep], ['ringing', false])
  assert.equal(await r.engine.callState('on'), true)
  assert.deepEqual([r.state.call, r.state.asleep, r.of('sleep').at(-1).reason], ['on', true, 'call'])
  assert.equal(r.engine.hello(true).call, 'on')
  const before = { ...sent(r), said: r.of('said').length, played: r.speakers[0].played.length }

  r.net.held[0].answer()                                 // the answer comes in the middle of the call
  await r.say('Haan bolo, main sun raha hoon.')
  await r.feed(20)
  assert.equal(r.state.tasks[0].status, 'done', 'the screen has it')
  assert.deepEqual({ ...sent(r), said: r.of('said').length, played: r.speakers[0].played.length }, before, 'not a word said, not a word sent')

  assert.equal(await r.engine.callState('nonsense'), true, 'anything else = no call')
  await settle()
  assert.deepEqual([r.state.call, r.state.asleep, r.of('sleep').at(-1).reason], ['', false, 'call'])
  await r.feed(6)
  assert.equal(r.of('said').at(-1).text, r.net.brainSpeech, 'now she tells it')
  assert.deepEqual(r.errors, [])
})

/**
 * His PC and his phone on one server (spec L-040), as its server/oneDevice.mjs wires them: the word is weighed by `may`,
 * and a device that wakes puts the other to sleep.
 */
async function pcAndPhone(may = () => true) {
  const pc = engineRig({ sleeps: true }), phone = engineRig({ sleeps: true })
  const wire = (r, other, name) => {
    r.deps.mayWake = w => (w.reason === 'word' ? may(name) : true)
    r.deps.others = () => [other.engine]
    r.deps.elsewhere = () => (other.engine.asleep ? null : other.engine)
    r.engine.bus.subscribe((ev) => { if (ev.kind === 'sleep' && !ev.asleep && ev.reason !== 'card' && !other.engine.asleep) other.engine.sleep('moved') })
  }
  wire(pc, phone, 'pc')
  wire(phone, pc, 'phone')
  /** The same quiet room for both, tenth of a second by tenth, so that their clocks stay together. */
  const quiet = async (seconds) => {
    for (let i = 0; i < Math.round(seconds * 10); i++) { await pc.feed(0.1); await phone.feed(0.1) }
  }
  for (const r of [pc, phone]) assert.deepEqual(await r.engine.start(), { ok: true })
  await quiet(3)
  return { pc, phone, quiet }
}

test('one device answers (spec L-040): the other stays asleep and is told to stop sending; a tap there still wakes it', async () => {
  let win
  const { pc, phone } = await pcAndPhone(name => (name === 'pc' ? false : new Promise((ok) => { win = ok })))
  await pc.heyNandi()
  assert.deepEqual([pc.state.asleep, pc.speakers[0].played.length, pc.vadFrames()], [true, 0, 0], 'no chime, nothing heard')
  assert.deepEqual(pc.of('sleep').map(m => m.reason), ['start', 'start'], 'said again: a device that streams since its wake word stops')
  await phone.heyNandi()
  assert.equal(phone.state.asleep, true, 'not decided yet')
  const tapped = phone.engine.wake('tap')                // he taps in that moment: nothing is lost, and it is one wake
  win(true)
  assert.equal(await tapped, false)
  await settle()
  assert.deepEqual([phone.state.asleep, phone.state.lastWake], [false, 'word'])
  assert.equal(await pc.engine.wake('tap'), true, 'his finger is not weighed')
  await settle()
  assert.deepEqual([pc.state.asleep, phone.state.asleep, phone.of('sleep').at(-1).reason], [false, true, 'moved'])
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('he goes to another device (spec L-040): she sleeps here without a word, and his answer comes there', async () => {
  const { pc, phone, quiet } = await pcAndPhone()
  await pc.engine.wake('tap')
  await settle()
  pc.net.brainAnswer = 'hold'                            // the brain takes its time
  const ask = 'Nandi, when does my flight leave?'
  pc.verdicts.set(ask, { to: 'nandi', kind: 'question', confidence: 0.95, say: '', command: 'When does my flight leave?', lang: 'en', risk: 'low' })
  pc.net.brainSpeech = 'It leaves at six in the evening.'
  await pc.say(ask)
  await phone.feed(3)
  await quiet(2)
  assert.equal(pc.state.tasks[0].status, 'running')
  const played = pc.speakers[0].played.length

  assert.equal(await phone.engine.wake('word'), true)
  await settle()
  assert.deepEqual([pc.state.asleep, pc.of('sleep').at(-1).reason, phone.state.asleep], [true, 'moved', false])
  assert.equal(phone.engine.taskList.summary(), 'running: "When does my flight leave?"', 'the judge at the phone knows what runs')
  assert.equal(phone.state.tasks.length, 0, 'its own list stays empty')

  pc.net.held[0].answer()
  await quiet(6)
  assert.equal(phone.of('said').at(-1).text, pc.net.brainSpeech, 'told where he is')
  assert.equal(phone.of('answer').length, 1, 'and on the screen there')
  assert.equal(pc.state.tasks[0].status, 'done')
  assert.equal(pc.of('answer').length, 1)
  assert.deepEqual([pc.of('said').some(m => m.text === pc.net.brainSpeech), pc.speakers[0].played.length], [false, played], 'the PC said nothing more')
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('all asleep, or a call at the old device: its answer is told as before (spec L-040)', async () => {
  const { pc, phone, quiet } = await pcAndPhone()
  await pc.engine.wake('tap')
  await settle()
  pc.net.brainSpeech = 'Lights are off, sir.'
  pc.net.brainAnswer = 'hold'
  await pc.say(LINE)
  await quiet(4)
  assert.equal(await pc.engine.callState('on'), true)    // he picks up at the PC,
  assert.equal(await phone.engine.wake('tap'), true)     // and wakes her at the phone
  await settle()
  pc.net.held[0].answer()
  await quiet(6)
  assert.equal(phone.of('said').length, 0, 'what belongs to the call waits for its end, there')
  assert.equal(pc.engine.elsewhere(), null)
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('Live switched on in the middle of a call waits for its end like any other', async () => {
  const r = engineRig({ sleeps: true })
  assert.equal(await r.engine.callState('on'), false, 'Live is off: the page tells it again once it is on')
  assert.deepEqual(await r.engine.start(), { ok: true })
  assert.equal(await r.engine.callState('on'), true)
  assert.equal(await r.engine.wake('auto'), false)
  assert.equal(r.state.asleep, true)
  await r.engine.callState('')
  await settle()
  assert.equal(r.state.asleep, false, 'she was awake before the connection broke ("auto")')
  r.engine.stop()
  assert.equal(r.engine.inCall, '')
})

test('Off while asleep, and on again: everything closes, and it starts asleep again', async () => {
  const r = await asleep()
  r.engine.stop()
  assert.deepEqual(r.kinds(r.msgs.length - 3), ['control', 'listening', 'notice'])
  assert.equal(r.state.asleep, false)
  assert.deepEqual([r.wakes[0].closed, r.vads[0].closed, r.mic.stopped, r.speakers[0].closed], [true, true, 1, true])
  await settle()

  assert.deepEqual(await r.engine.start(), { ok: true })
  assert.equal(r.wakes.length, 2, 'a fresh wake word for the new session')
  assert.deepEqual([r.of('sleep').at(-1).asleep, r.of('sleep').at(-1).reason], [true, 'start'])
  assert.equal(r.state.asleep, true)
  await r.heyNandi()
  assert.equal(r.state.asleep, false)
  assert.deepEqual(r.of('sleep').at(-1).wakes, { word: 1 }, 'counted from this start')
  assert.deepEqual(r.errors, [])
})

test('back to sleep while the kept 2 s still go through the speech detector: the rest is dropped and no wake chime plays', async () => {
  const r = await asleep()
  let release
  r.vads[0].hold = new Promise((resolve) => { release = resolve })
  await r.heyNandi()
  assert.equal(r.state.asleep, false)
  assert.equal(r.vadFrames(), 1, 'the first kept frame waits in the speech detector')
  assert.equal(await r.engine.sleep('tap'), true)
  r.vads[0].hold = null
  release()
  await settle()
  assert.equal(r.vadFrames(), 1, 'the other kept frames were dropped, never run')
  assert.deepEqual(r.speakers[0].played, [CLIP, CHIME], 'the goodnight and the sleep chime only')
  assert.deepEqual([r.net.scribeSockets.length, r.claude.calls.length], [0, 0])
  assert.equal(r.state.asleep, true)
  await r.feed(2, true)
  assert.equal(r.vadFrames(), 1, 'asleep again: the mic feeds the wake word only')
  assert.equal(await r.engine.sleep('tap'), false, 'asleep already')
  assert.deepEqual(r.errors, [])
})

test('one brain link while awake (spec L-002): signed in at the wake, every task over it, pinged when quiet, let go at sleep', async () => {
  const r = await awake()
  await r.feed(1)
  assert.equal(r.net.brainSockets.length, 1, 'opened at the wake')
  const link = r.net.brainSockets[0]
  assert.deepEqual(link.sent, [{ type: 'auth', token: 'jwt-test' }], 'signed in once, during the chime')
  const second = 'Nandi, fan bhi band karo.'
  r.verdicts.set(second, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Turn off the fan', lang: 'hi', risk: 'low' })
  await r.say(LINE)
  await r.feed(5)
  await r.say(second)
  await r.feed(5)
  assert.deepEqual(r.state.tasks.map(t => t.status), ['done', 'done'])
  assert.equal(r.net.brainSockets.length, 1, 'no new connection or sign-in per task')
  assert.deepEqual(link.sent.filter(m => m.query).map(m => m.query.split('\n')[0]), ['Turn off the lights', 'Turn off the fan'])
  assert.equal(link.sent.filter(m => m.type === 'auth').length, 1)

  await r.feed(25)                                       // quiet: a ping, answered
  assert.ok(link.sent.some(m => m.type === 'ping'))
  assert.equal(link.readyState, 1)

  await r.say('Nandi, so jao.')
  await r.feed(1)
  assert.equal(r.state.asleep, true)
  assert.equal(link.readyState, 3, 'asleep, nothing kept open')
  await r.heyNandi()
  await r.feed(1)
  assert.equal(r.net.brainSockets.length, 2, 'the next wake opens it again')
  assert.deepEqual(r.errors, [])
})

test('at each wake the judge gets the chat just before (spec L-005), and the name from Live settings', async () => {
  const r = await asleep()
  r.storage.setItem('nandi.live.name', 'Ravi')
  r.chat = [{ who: 'owner', text: 'remind me to call the bank at 5' }, { who: 'nandi', text: 'Done, reminder set for 5 PM.' },
    { who: 'someone', text: 'ignored' }]
  assert.equal(await r.engine.wake('tap'), true)
  await r.feed(1)
  assert.deepEqual(r.chatAsked, [pack.persona.recentChatLines])
  await r.say(LINE)
  await r.feed(5)
  const user = r.claude.calls[0].params.messages[0].content
  assert.ok(user.includes('\nhis_name: Ravi\n'), user)
  // spec L-020: the brain's quick actions sit between the earlier chat and recent (the rig's brain has an http base)
  assert.ok(user.includes('earlier_in_chat (before this conversation, oldest first):\nowner: remind me to call the bank at 5\n' +
    `nandi: Done, reminder set for 5 PM.\nquick_actions:\n${QUICK_ACTIONS_TEXT}\nrecent:`), user)
  assert.deepEqual(r.errors, [])
})

test('the judge wakes with her: one tiny call at a wake after a quiet while, when the server wants it (spec L-031)', async () => {
  const plain = await awake()
  assert.equal(plain.claude.calls.length, 0, 'a page with its own key: no call')

  const r = await asleep()
  r.claude.warms = true
  const wake = async () => {
    assert.equal(await r.engine.wake('tap'), true)
    await settle()
  }
  await wake()
  assert.equal(r.claude.calls.length, 1)
  const { params } = r.claude.calls[0]
  assert.equal(params.max_tokens, 1)
  assert.equal(params.system[0].text, pack.sleep.brainSystem, 'the instructions his line will come with')
  assert.ok(params.messages[0].content.endsWith('NEW LINE: ""'))
  await r.say(LINE)
  await r.feed(5)
  assert.equal(r.claude.calls.length, 2)
  assert.equal(r.claude.calls[1].params.max_tokens, 600)
  await r.engine.sleep('tap')
  await r.feed(60)
  await wake()
  assert.equal(r.claude.calls.length, 2, 'a minute later: still loaded')
  await r.engine.sleep('tap')
  await r.feed(240)
  await wake()
  assert.equal(r.claude.calls.length, 3)
  assert.equal(r.claude.calls[2].params.max_tokens, 1)
  assert.deepEqual(r.errors, [])
})

test('small talk goes into Nandi\'s conversation as a note when the brain takes notes (spec L-008)', async () => {
  const r = await asleep()
  r.net.brainFeatures = ['speech', 'notes']
  assert.equal(await r.engine.wake('tap'), true)
  await r.feed(1)
  const chat = 'Nandi, kaisa hai?'
  r.verdicts.set(chat, { to: 'nandi', kind: 'chat', confidence: 0.95, say: '[laughs] बढ़िया! तुम बताओ?', command: '', lang: 'hi' })
  await r.say(chat)
  await r.feed(3)
  const [link] = r.net.brainSockets
  const notes = link.sent.filter(m => m.type === 'note')
  assert.equal(notes.length, 1)
  assert.deepEqual(notes[0].lines, [{ who: 'owner', text: chat, lang: 'hi' }, { who: 'nandi', text: 'बढ़िया! तुम बताओ?', lang: 'hi' }])
  assert.deepEqual(r.errors, [])
})

test('the line she left out is kept through a new session, and found again (spec L-037)', async () => {
  const cam = 'show me the front camera'
  const lamp = 'turn on the lamp near the window'
  const start = async (opts) => {
    const r = await awake(opts)
    r.asked = []
    r.finds = (text) => { r.asked.push(text); return [1] }
    return r
  }
  const old = await start()
  old.verdicts.set(lamp, { to: 'person', kind: 'none', confidence: 0.6, say: '', command: '', lang: 'en' })
  await old.say(lamp)
  await old.say(cam)
  assert.equal(old.state.tasks.length, 0)

  for (const [skipped, asked, tasks] of [[false, 0, []], [undefined, 1, ['Turn on the lamp near the window']]]) {
    const r = await start({ storage: old.storage, skipped, t: old.t + 120 })
    r.verdicts.set(lamp, { to: 'nandi', kind: 'quick_command', confidence: 0.9, say: '', command: 'Turn on the lamp near the window', lang: 'en' })
    await r.say('Nandi, that earlier command about the lamp, do that')
    assert.equal(r.asked.length, asked)
    assert.deepEqual(r.state.tasks.map(t => t.text), tasks)
    if (asked) assert.match(r.asked[0], new RegExp(`^Lines that were left out:\\n1\\. \\[.*\\] "${lamp}"\\n2\\. \\[.*\\] "${cam}"\\n\\nHe says now: "Nandi, that earlier`))
    assert.deepEqual(r.errors, [])
  }
})

test('long listening through the whole engine (spec L-038): the mode and his whole text reach the page; switched off, nothing begins', async () => {
  const r = await awake({})
  const seen = []
  r.reads = (text) => { seen.push(text); return { is: 'task', ending: '' } }
  await r.say('Nandi, activate long listening mode')
  assert.equal(r.state.mode, 'dictation')
  await r.say('Open the sheet with my parts')
  assert.equal(r.state.partial, 'Open the sheet with my parts')
  await r.say('and add the new camera')
  assert.equal(r.state.partial, 'Open the sheet with my parts and add the new camera')
  assert.match(seen.at(-1), /telling[\s\S]*Open the sheet with my parts[\s\S]*and add the new camera/)
  assert.equal(r.state.tasks.length, 0)
  assert.deepEqual(r.errors, [])

  const off = await awake({ longListening: false })
  off.verdicts.set('Nandi, activate long listening mode', { to: 'nandi', kind: 'chat', confidence: 0.9, say: 'Sure.', command: '', lang: 'en' })
  await off.say('Nandi, activate long listening mode')
  assert.notEqual(off.state.mode, 'dictation')
})
