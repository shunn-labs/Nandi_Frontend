// Live inside the page (the app's LiveEngine.kt) on fakes: what the panel sees through the real liveReduce,
// a command from the mic to the brain and back, Stop with work still open, and every way a start can fail.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ScribeProtocol } from '../ears.js'
import { LiveMeter } from '../meter.js'
import { LiveStore } from '../store.js'
import { MemoryClipStore } from '../voice.js'
import { IDLE_PUMP_MS, LOCK_NAME, LiveEngine, MAX_BACKLOG, acquireLock, testKeys } from './engine.js'
import { BRAIN_HTTP_URL, BRAIN_URL, LINE, engineRig } from './test/engineRig.js'
import { FakeClaude, FakeLocks, FakeNet, FakeSpeaker, MemoryStorage, QUICK_ACTIONS_TEXT, frame, pack, settle } from './test/fakes.js'

const SCRIBE_BASE = ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms, true, pack.micRate, { languages: ['hi', 'en', 'bn'], times: true })
const LIVE_ON = "Live is on (scribe_v3_live · eleven_v4_turbo · claude-haiku-5-5). Say “Nandi …”; commands go to Nandi's brain."

test('a spoken command, as the panel sees it: heard, judged, "Okay sir", the brain, the result at your pause', async () => {
  const r = engineRig()
  assert.deepEqual(await r.engine.start(), { ok: true })
  assert.deepEqual(r.kinds(), ['hello_ok', 'listening', 'link', 'notice'])
  assert.deepEqual(r.msgs[0], { type: 'hello_ok', control: true, listening: true, asleep: false, call: '', link: 'none', door: false, pc_mode: false, tasks: [] })
  assert.equal(r.msgs[3].text, LIVE_ON)
  assert.equal(r.locks.held.has(LOCK_NAME), true)

  await r.say(LINE)
  await r.feed(5)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.kinds(4), [
    'partial',                      // "Nandi" while you speak
    'state', 'task', 'line',        // talking mode; the task (waiting); the line, judged
    'state', 'said', 'state',       // "Okay sir." in the voice
    'task', 'task',                 // 2 s later to the brain (running), its answer (done)
    'speed',                        // the speed marks: your last word → sent, sent → result
    'answer',                       // what it wrote to be shown (more than its spoken line): the page's card
    'state', 'said',                // the brain's own spoken line, at your pause
    'speed',                        // result → its first sound (spec L-023)
    'state',
    'task',                         // told
  ])
  const [ack, result] = r.of('said')
  assert.deepEqual([ack.text, ack.how, result.text, result.how], ['Okay sir.', 'voice', r.net.brainSpeech, 'voice'])
  const tasks = r.of('task')
  const running = tasks.find(t => t.status === 'running')
  assert.equal(Math.round((running.ts - ack.ts) * 10) / 10, pack.timing.holdS, 'the hold starts after the "Okay sir"')

  // what the panel shows (liveReduce)
  assert.equal(r.state.control, true)
  assert.equal(r.state.listening, true)
  assert.equal(r.state.link, 'ok')
  assert.equal(r.state.said, r.net.brainSpeech)
  assert.deepEqual(r.state.lines.map(l => [l.text, l.to, l.what]), [[LINE, 'nandi', 'quick_command']])
  assert.deepEqual(r.state.tasks.map(t => [t.text, t.status, t.shown, t.told]), [['Turn off the lights', 'done', 'Lights off.', true]])

  // the services, as the page called them
  assert.deepEqual(r.net.scribeSockets.map(s => s.url), [`${SCRIBE_BASE}&token=tok-1`], 'the primed token opens the first session')
  assert.equal(r.net.tokenRequests.length, 2, 'the spare used, a new spare minted')
  assert.ok(r.net.tokenRequests.every(q => q.init.headers['xi-api-key'] === 'xi-test-key'))
  assert.deepEqual(r.net.ttsRequests.map(q => q.body), [
    { inputs: [{ text: 'Okay sir.', voice_id: pack.models.defaultVoice }], model_id: 'eleven_v4_turbo' },
    { inputs: [{ text: r.net.brainSpeech, voice_id: pack.models.defaultVoice }], model_id: 'eleven_v4_turbo' },
  ])
  assert.deepEqual(r.speakers[0].played, [4800, 4800])
  assert.equal(r.claude.calls.length, 1, 'one judge call; one result with the brain\'s own line needs no report call')
  assert.equal(r.claude.calls[0].params.system[0].text, pack.brain.system)
  assert.equal(r.net.brainSockets.length, 1, 'one kept connection: signed in at start, the task goes over it (L-002)')
  const [kept] = r.net.brainSockets
  assert.equal(kept.url, BRAIN_URL)
  assert.deepEqual(kept.sent, [{ type: 'auth', token: 'jwt-test' }, {
    query: 'Turn off the lights\n\n(His exact words: "Nandi, turn off the lights.")', client_id: 'web-test', device_name: 'Test page',
    request_id: running.id, attachments: [], stream: false, speech: true, mode: 'voice', lang: 'en', source: 'live',
  }])
  const speed = r.of('speed').at(-1)
  assert.equal(speed.n, 1)
  assert.ok(speed.start >= pack.timing.holdS * 1000, `a verdict without "risk" is held (${speed.start} ms)`)
  assert.equal(typeof speed.brain, 'number')
  assert.equal(typeof speed.speak, 'number')

  r.engine.stop()
  assert.deepEqual(r.kinds(r.msgs.length - 3), ['control', 'listening', 'notice'])
  assert.deepEqual(r.msgs.at(-3), { type: 'control', control: false, listening: false })
  assert.equal(r.msgs.at(-1).text, 'Live is off')
  assert.equal(r.state.listening, false)
  assert.equal(r.state.control, false)
  assert.equal(r.mic.stopped, 1)
  assert.equal(r.vads[0].closed, true)
  assert.equal(r.speakers[0].closed, true)
  await settle(1)
  assert.equal(r.locks.held.has(LOCK_NAME), false, 'the next page may drive Live now')
  await r.idle(1)
  assert.equal(r.timers.repeats.size, 0, 'nothing open: the page timer stops')
})

test('Off during the hold drops the task: nothing goes to the brain, nothing is spoken after On (L-001)', async () => {
  const r = engineRig()
  await r.engine.start()
  await r.say(LINE)
  assert.equal(r.of('task').at(-1).status, 'waiting')
  r.engine.stop()
  const after = r.msgs.length
  const dropped = r.of('task').at(-1)
  assert.deepEqual([dropped.status, dropped.error, dropped.told], ['cancelled', 'Live was turned off before it started', true])
  assert.ok(r.of('notice').some(n => n.text === 'Dropped 1 command not sent yet'))
  await r.idle(3)
  assert.equal(r.net.brainSockets.flatMap(s => s.sent).some(m => m.query), false, 'never sent')
  assert.equal(r.msgs.slice(after).some(m => m.kind === 'said'), false, 'nothing is spoken while Live is off')
  await r.idle(1)
  assert.equal(r.timers.repeats.size, 0, 'no task open any more: the page timer stops')

  assert.deepEqual(await r.engine.start(), { ok: true })
  await r.feed(3)
  assert.equal(r.of('said').length, 1, 'only the old "Okay sir": nothing from before is told after On')
  assert.deepEqual(r.speakers[1].played, [])
})

test('Off while the brain works: it finishes quietly, its result is a card on the screen and never spoken (L-001)', async () => {
  const r = engineRig()
  r.net.brainAnswer = 'hold'
  await r.engine.start()
  await r.say(LINE)
  await r.feed(2.5)
  assert.equal(r.net.held.length, 1)
  assert.equal(r.of('task').at(-1).status, 'running')
  r.engine.stop()
  await r.idle(5)
  assert.equal(r.timers.repeats.size, 1, 'a task is open: the timer keeps running')
  r.net.held[0].answer()
  await settle()
  const done = r.of('task').at(-1)
  assert.deepEqual([done.status, done.told], ['done', true])
  assert.equal(r.state.tasks[0].status, 'done')
  const card = r.of('answer').at(-1)
  assert.deepEqual([card.id, card.text], [done.id, 'Lights off.'], 'the screen gets the result')
  await settle(1)
  assert.equal(r.net.brainSockets.every(s => s.readyState === 3), true, 'the kept connection is let go once the task is done')
  await r.idle(1)
  assert.equal(r.timers.repeats.size, 0)

  assert.deepEqual(await r.engine.start(), { ok: true })
  await r.feed(3)
  assert.equal(r.of('said').filter(m => m.text === r.net.brainSpeech).length, 0, 'never spoken, after On either')
})

test('Stop all and an Allow card reach the running task', async () => {
  const r = engineRig()
  r.net.brainAnswer = 'hold'
  await r.engine.start()
  await r.say(LINE)
  await r.feed(2.5)
  r.engine.needsYou('Allow the camera?')
  assert.deepEqual([r.state.tasks[0].status, r.state.tasks[0].step], ['needs_you', 'Allow the camera?'])
  r.engine.needsYou('', false)
  assert.equal(r.state.tasks[0].status, 'running')
  r.engine.cancelAll()
  await settle()
  const sock = r.net.brainSockets.at(-1)
  assert.deepEqual(sock.sent.at(-1), { type: 'cancel', request_id: r.state.tasks[0].id })
  assert.deepEqual([r.state.tasks[0].status, r.state.tasks[0].error, r.state.tasks[0].told], ['cancelled', 'stopped by you', true])
})

test('the brain refuses the sign-in (close 1008): the link shows "refused", commands wait; a new sign-in sends them', async () => {
  const r = engineRig()
  r.net.brainAuth = 'refuse'
  await r.engine.start()
  await settle()
  assert.equal(r.state.link, 'refused')
  assert.match(r.state.linkWhy, /refused the sign-in/)
  assert.equal(r.state.notice, 'The brain refused the sign-in: sign in again. Commands wait until then.')
  await r.say(LINE)
  await r.feed(3)
  assert.equal(r.state.tasks[0].status, 'waiting')
  assert.equal(r.net.brainSockets.length, 1, 'nothing is sent with a refused sign-in')

  r.token = 'jwt-renewed'
  r.net.brainAuth = 'ok'
  await r.idle(1)                                                // the page timer reads the sign-in
  await r.feed(1)
  assert.equal(r.state.link, 'ok')
  assert.equal(r.state.tasks[0].status, 'done')
  assert.deepEqual(r.net.brainSockets.at(-1).sent[0], { type: 'auth', token: 'jwt-renewed' })
})

test('signed out: the link is "none" and commands wait', async () => {
  const r = engineRig({ token: '' })
  await r.engine.start()
  await settle()
  assert.equal(r.state.link, 'none')
  assert.equal(r.state.notice, 'Not signed in: commands wait until you sign in.')
})

test('start failures say why and leave nothing open', async (t) => {
  const closedAll = async (r) => {
    await settle(1)                                              // a Web Lock is let go asynchronously
    assert.equal(r.locks.held.has(LOCK_NAME), false, 'lock released')
    assert.ok(r.vads.every(v => v.closed), 'speech detector closed')
    assert.ok(r.speakers.every(s => s.closed), 'speaker closed')
    assert.equal(r.mic.opened, r.mic.stopped, 'mic stopped')
    assert.equal(r.msgs.some(m => m.type === 'hello_ok'), false, 'never said it was on')
  }

  await t.test('no keys: the settings open at Live', async () => {
    const r = engineRig({ keys: false })
    assert.deepEqual(await r.engine.start(), { error: 'Paste your ElevenLabs key and Anthropic key in Live settings first.', needKeys: true })
    assert.equal(r.mic.opened, 0)
    await closedAll(r)
  })

  await t.test('only one key', async () => {
    const r = engineRig({ keys: false })
    r.storage.setItem('nandi.live.elevenlabs', 'xi-test-key')
    assert.deepEqual(await r.engine.start(), { error: 'Paste your Anthropic key in Live settings first.', needKeys: true })
  })

  await t.test('mic permission denied', async () => {
    const r = engineRig()
    r.mic.deny = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    assert.deepEqual(await r.engine.start(), { error: 'Nandi needs the microphone permission.' })
    assert.equal(r.net.tokenRequests.length, 0)
    await closedAll(r)
  })

  await t.test('no microphone / mic in use', async () => {
    const r = engineRig()
    r.mic.deny = Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })
    assert.deepEqual(await r.engine.start(), { error: "Live couldn't start: no microphone was found." })
    r.mic.deny = Object.assign(new Error('Could not start audio source'), { name: 'NotReadableError' })
    assert.deepEqual(await r.engine.start(), { error: "Live couldn't start: the microphone is in use by another app." })
    await closedAll(r)
  })

  await t.test('the speech detector does not load', async () => {
    const r = engineRig()
    r.vadError = new Error('the speech detector model did not load (HTTP 404)')
    assert.deepEqual(await r.engine.start(), { error: "Live couldn't start: the speech detector model did not load (HTTP 404)" })
    assert.equal(r.mic.opened, 0)
    await closedAll(r)
  })

  await t.test('another page drives Live', async () => {
    const r = engineRig()
    const other = engineRig({ locks: r.locks })
    assert.deepEqual(await other.engine.start(), { ok: true })
    assert.deepEqual(await r.engine.start(), { busy: true })
    assert.equal(r.mic.opened, 0)
    assert.equal(r.locks.held.has(LOCK_NAME), true, "the other page's lock is untouched")
    other.engine.stop()
    await settle(1)
    assert.deepEqual(await r.engine.start(), { ok: true })
    r.engine.stop()
  })

  await t.test('offline', async () => {
    const r = engineRig()
    r.online = false
    assert.deepEqual(await r.engine.start(), { error: 'No internet connection.' })
    await closedAll(r)
  })

  await t.test('the ElevenLabs key is refused (the first token)', async () => {
    const r = engineRig()
    r.net.tokenStatus = 401
    assert.deepEqual(await r.engine.start(), { error: "Live couldn't start: transcriber token: the ElevenLabs key was refused (HTTP 401)" })
    assert.equal(r.mic.opened, 1)
    await closedAll(r)
  })

  await t.test('the page may not play sound yet (no tap)', async () => {
    const r = engineRig()
    r.deps.createSpeaker = () => {
      const s = new FakeSpeaker()
      s.ready = async () => { throw new Error('this page may not play sound yet: tap the page, then press Live again') }
      r.speakers.push(s)
      return s
    }
    assert.deepEqual(await r.engine.start(), { error: "Live couldn't start: this page may not play sound yet: tap the page, then press Live again" })
    await closedAll(r)
  })
})

test('Off while starting: the start is dropped and nothing stays open', async () => {
  const r = engineRig()
  let loaded
  r.deps.loadVad = () => new Promise((resolve) => { loaded = resolve })
  const starting = r.engine.start()
  await settle()
  r.engine.stop()
  const vad = { closed: false, close() { this.closed = true }, reset() {}, async process() { return [] } }
  loaded(vad)
  assert.deepEqual(await starting, { stopped: true })
  assert.equal(vad.closed, true)
  assert.equal(r.mic.opened, 0)
  await settle(1)
  assert.equal(r.locks.held.has(LOCK_NAME), false)
  assert.equal(r.engine.on, false)
})

test('the mic stops by itself: Live goes off and says why', async () => {
  const r = engineRig()
  await r.engine.start()
  r.mic.onEnded()
  assert.deepEqual(r.kinds(r.msgs.length - 4), ['control', 'listening', 'notice', 'error'])
  assert.equal(r.state.error, 'The microphone stopped (unplugged or taken away), so Live is off.')
  assert.equal(r.state.listening, false)
  assert.equal(r.engine.on, false)
  await settle(1)
  assert.equal(r.locks.held.has(LOCK_NAME), false)
})

test('the lab build: no brain, no voice — commands are pretend and nothing is spoken or paid for in voice', async () => {
  const r = engineRig({ brain: false, voice: false })
  await r.engine.start()
  assert.equal(r.msgs[0].link, 'none')
  assert.match(r.of('notice')[0].text, /commands are pretend \(no brain\)\.$/)
  await r.say(LINE)
  await r.feed(8)
  assert.deepEqual(r.of('line').map(l => [l.text, l.to, l.what]), [[LINE, 'nandi', 'quick_command']])
  assert.deepEqual(r.of('command').map(c => [c.state, c.command]),
    ['speaking', 'holding', 'working', 'started', 'done'].map(st => [st, 'Turn off the lights']))
  assert.deepEqual(r.of('said').map(e => e.text), ['Okay sir.', pack.clips.done[0]], 'said on the screen, never sent for voice')
  assert.equal(r.net.ttsRequests.length, 0)
  assert.equal(r.speakers.length, 0)
  assert.equal(r.net.brainSockets.length, 0)
  r.engine.stop()
})

test('frames wait in order for the speech detector; past 5 s of backlog the oldest are dropped', async () => {
  const r = engineRig()
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  r.deps.loadVad = async () => ({ closed: false, close() {}, reset() {}, async process() { calls++; await gate; return [] } })
  await r.engine.start()
  for (let i = 0; i < 60; i++) r.mic.onFrames(Array.from({ length: 10 }, () => frame(false)))
  assert.equal(calls, 1, 'one frame at a time')
  release()
  await settle()
  assert.equal(calls, 1 + MAX_BACKLOG, `600 frames sent while the detector was busy: ${MAX_BACKLOG} kept`)
  r.engine.stop()
})

test('two pages take turns driving Live: each reads what the other kept, so no day record is lost', async () => {
  const locks = new FakeLocks()
  const storage = new MemoryStorage()
  const a = engineRig({ locks, storage })
  const b = engineRig({ locks, storage })                        // both pages open before anything is said
  for (const [page, text] of [[a, 'Nandi, first line.'], [b, 'Nandi, second line.'], [a, 'Nandi, third line.']]) {
    assert.deepEqual(await page.engine.start(), { ok: true })
    await page.say(text)
    page.engine.stop()
    await settle(1)
  }
  assert.deepEqual(new LiveStore({ storage }).recent(10).map(l => l.text), ['Nandi, first line.', 'Nandi, second line.', 'Nandi, third line.'])
  assert.equal(new LiveMeter({ storage, prices: pack.prices }).count('judged'), 3)
  b.engine.dispose()                                             // a page closing writes nothing old over it
  assert.equal(new LiveMeter({ storage, prices: pack.prices }).count('judged'), 3)
})

test('a page that opens later gets a snapshot: the opening message and the last lines', async () => {
  const r = engineRig()
  await r.engine.start()
  await r.say(LINE)
  const snap = r.engine.snapshot()
  assert.deepEqual(snap[0].type, 'hello_ok')
  assert.equal(snap[0].control, false)
  assert.equal(snap[0].listening, true)
  assert.deepEqual(snap.slice(1).map(e => e.kind), ['notice', 'line', 'said'])
  r.engine.stop()
})

test('the Web Lock: one page at a time; without Web Locks there is no guard', async () => {
  const locks = new FakeLocks()
  const a = await acquireLock(locks)
  assert.ok(a)
  assert.equal(await acquireLock(locks), null)
  a.release()
  await settle(1)
  const b = await acquireLock(locks)
  assert.ok(b)
  b.release()
  const none = await acquireLock(undefined)
  assert.equal(typeof none.release, 'function')
})

test('dispose: Live off, the task worker stopped, the page timer gone', async () => {
  const r = engineRig()
  await r.engine.start()
  r.engine.dispose()
  assert.equal(r.engine.on, false)
  assert.equal(r.timers.repeats.size, 0)
  await settle(1)
  assert.equal(r.locks.held.has(LOCK_NAME), false)
  assert.equal(r.engine.root.signal.aborted, true)
})

// ── Test keys (Settings) ────────────────────────────────────────────────
function keysRig({ elevenLabs = 'xi-test-key', anthropic = 'sk-ant-test-key' } = {}) {
  const storage = new MemoryStorage()
  if (elevenLabs) storage.setItem('nandi.live.elevenlabs', elevenLabs)
  if (anthropic) storage.setItem('nandi.live.anthropic', anthropic)
  const net = new FakeNet()
  const claude = new FakeClaude(() => ({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn', usage: {} }))
  const speakers = []
  let t = 50
  const deps = {
    fetch: net.fetch, WebSocket: net.WebSocket, setTimer: () => 0, clearTimer: () => {},
    judgeClient: () => claude,
    createSpeaker: () => {
      const s = new FakeSpeaker()
      speakers.push(s)
      return s
    },
  }
  return { storage, net, claude, speakers, deps, clock: () => (t += 0.125) }
}

test('Test keys: a transcriber connection, "OK" in the voice (played here), an 8-token Claude reply', async () => {
  const k = keysRig()
  const out = await testKeys({ pack, deps: k.deps, storage: k.storage, clock: k.clock })
  assert.deepEqual(out, [
    [true, 'ElevenLabs transcriber: OK (connected in 125 ms)'],
    [true, 'ElevenLabs voice: OK (eleven_v4_turbo, 0.2 s of audio in 250 ms)'],     // the test clock: 125 ms a reading
    [true, 'Claude (claude-haiku-5-5): OK'],
  ])
  assert.deepEqual(k.net.scribeSockets.map(s => [s.url, s.closedWith]), [[`${SCRIBE_BASE}&token=tok-1`, 1000]])
  assert.equal(k.net.scribeSockets[0].sent.length, 0, 'no audio sent: nothing billed')
  assert.equal(k.net.tokenRequests.length, 1, 'no spare minted')
  assert.deepEqual(k.net.ttsRequests[0].body.inputs, [{ text: 'OK', voice_id: pack.models.defaultVoice }])
  assert.deepEqual(k.speakers.map(s => [s.played, s.closed]), [[[4800], true]])
  assert.equal(k.claude.calls[0].params.max_tokens, 8)
})

test('Test keys: what is missing or refused, each on its own line', async () => {
  const none = keysRig({ elevenLabs: '', anthropic: '' })
  assert.deepEqual(await testKeys({ pack, deps: none.deps, storage: none.storage }), [
    [false, 'ElevenLabs key: not set'],
    [false, 'Anthropic key: not set'],
  ])

  const bad = keysRig()
  bad.net.tokenStatus = 401
  bad.net.ttsStatus.set('eleven_v4_turbo', 401)
  bad.claude.answer = () => { throw Object.assign(new Error('401 invalid x-api-key'), { name: 'AuthenticationError' }) }
  assert.deepEqual(await testKeys({ pack, deps: bad.deps, storage: bad.storage, play: false }), [
    [false, 'ElevenLabs transcriber: transcriber token: the ElevenLabs key was refused (HTTP 401)'],
    [false, 'ElevenLabs voice HTTP 401: {"detail":"eleven_v4_turbo not allowed"}'],
    [false, 'Claude: AuthenticationError: 401 invalid x-api-key'],
  ])
  assert.equal(bad.speakers.length, 0)

  const mute = keysRig()
  mute.deps.createSpeaker = () => Object.assign(new FakeSpeaker(), { ready: async () => { throw new Error('tap the page first') } })
  const [, voice] = await testKeys({ pack, deps: mute.deps, storage: mute.storage, clock: mute.clock })
  assert.match(voice[1], /^ElevenLabs voice: OK \(.*\); it could not be played here: tap the page first$/)
  assert.equal(voice[0], true)
})

test('Check echo: Nandi says its 3 longest saved lines; the result is a notice, an echo_check event and a saved record', async () => {
  const r = engineRig()
  assert.deepEqual(await r.engine.echoCheck(), { error: 'Live is off: turn Live on first.' })
  assert.deepEqual(await r.engine.start(), { ok: true })
  await r.feed(0.5)
  const sp = r.speakers[0]
  const played0 = sp.played.length
  const running = r.engine.echoCheck()
  assert.deepEqual(await r.engine.echoCheck(), { error: 'a check is already running' }, 'one check at a time')
  await r.feed(6)                                     // the gaps and the settle time pass on the mic's frames
  const res = await running
  assert.equal(sp.played.length - played0, 3, 'three saved lines played')
  assert.match(res.text, /^Echo check \(3 lines\): /)
  assert.equal(res.data.lines, 3)
  assert.equal(res.data.stopped_itself, 0, 'Nandi never stops itself')
  assert.deepEqual(r.of('echo_check').map(m => m.lines), [3])
  const notices = r.of('notice').map(m => m.text)
  assert.ok(notices.some(t => t.startsWith('Echo check: Nandi says 3 of its saved lines')), notices.join(' | '))
  assert.ok(notices.includes(res.text), 'the result is the panel notice')
  const saved = r.storage.getItem('nandi.live.echo-checks').trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual(saved.map(x => x.lines), [3])
  assert.deepEqual(r.errors, [])
  r.engine.stop()
  assert.deepEqual(await r.engine.echoCheck(), { error: 'Live is off: turn Live on first.' })
})

test('Check echo before the saved lines exist, and Off during the check: each says why', async () => {
  const r = engineRig()
  const bare = engineRig()
  bare.engine.clipStore = new MemoryClipStore()                     // nothing made yet…
  for (const m of [pack.models.tts, pack.models.ttsFallback]) bare.net.ttsStatus.set(m, 500)   // …and the voice fails
  assert.deepEqual(await bare.engine.start(), { ok: true })
  const res = await bare.engine.echoCheck()
  assert.match(res.error, /saved quick lines aren't made yet/)
  bare.engine.stop()

  assert.deepEqual(await r.engine.start(), { ok: true })
  const running = r.engine.echoCheck()
  await r.feed(0.5)
  r.engine.stop()
  assert.deepEqual(await running, { error: 'Live was turned off during the check.' })
  assert.deepEqual(r.errors, [])
})

test('the engine needs no brain to be constructed, and stop() before start() is harmless', () => {
  const e = new LiveEngine({ pack, deps: { setRepeat: () => 1, clearRepeat: () => {} }, storage: new MemoryStorage() })
  assert.equal(e.on, false)
  e.stop()
  e.dispose()
})

test('timed: a low-risk command reaches the brain within its line\'s pause; a risky one keeps the hold (L-003, L-004)', async () => {
  const r = engineRig()
  assert.deepEqual(await r.engine.start(), { ok: true })
  await r.feed(1)
  const low = 'Nandi, fan on karo.'
  const risky = 'Nandi, Papa ko call karo.'
  r.verdicts.set(low, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Turn on the fan', lang: 'hi', risk: 'low' })
  r.verdicts.set(risky, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: 'Papa ko call karta hoon.', command: 'Call Papa',
    lang: 'hi', risk: 'low' })                            // the judge said low; the pack's word list says call is risky
  await r.say(low)
  await r.feed(5)
  const first = r.of('speed').find(x => x.n === 1)
  const hangMs = pack.timing.hangMs
  assert.ok(first.start <= hangMs + 100, `end of your line → sent: ${first.start} ms`)
  await r.say(risky)
  await r.feed(8)
  const ids = r.state.tasks.map(t => [t.text, t.status])
  assert.deepEqual(ids, [['Call Papa', 'done'], ['Turn on the fan', 'done']])
  const two = r.of('speed').filter(x => x.n === 2).at(0)
  assert.ok(two.start > first.start, 'the median now includes the held one')
  assert.deepEqual(r.errors, [])
})

test('the voice door: the panel is told when he can answer cards by voice (a brain with it, and voice ID) (L-013)', async () => {
  const plain = engineRig()
  plain.net.brainFeatures = ['speech', 'notes', 'control']        // the brain has the door, but this Live has no voice ID
  await plain.engine.start()
  await settle()
  assert.equal(plain.state.link, 'ok')
  assert.equal(plain.state.door, false, 'approvals by voice would be refused here: no voice hints on cards')
  assert.equal(plain.of('door').length, 0)

  const r = engineRig()
  r.net.brainFeatures = ['speech', 'notes', 'control']
  r.deps.voiceGate = { check: async () => ({ verdict: 'owner', score: 0.7 }) }
  await r.engine.start()
  await settle()
  assert.deepEqual(r.of('door').map(e => e.on), [true])
  assert.equal(r.state.door, true)
  assert.equal(r.engine.hello(false).door, true, 'a page that follows is told in the opening message')

  const old = engineRig()                                         // an older brain: no "control"
  old.deps.voiceGate = r.deps.voiceGate
  await old.engine.start()
  await settle()
  assert.equal(old.state.door, false)
})

// ── spec L-024: the PC agent mode ───────────────────────────────────────
test('the PC agent mode, whole: switched on by words, a sentence to the brain with no judge, a sound for "done", the badge, the button', async () => {
  const r = engineRig()
  r.net.brainFeatures = ['speech', 'notes', 'control', 'pc_mode']
  await r.engine.start()
  await settle()
  assert.equal(r.engine.pcModeOff(), false, 'not on: nothing to end')
  await r.say('Nandi, activate my PC agent')
  await r.feed(5)
  assert.equal(r.state.pcMode, true)
  assert.equal(r.engine.hello(false).pc_mode, true, 'a screen that opens later gets the badge')
  assert.deepEqual(r.net.prepared[0], '')
  const judged = r.claude.calls.length
  const saidBefore = r.of('said').length
  const playedBefore = r.speakers[0].played.length

  await r.say('open the calculator')
  await r.feed(2)
  assert.deepEqual(r.state.tasks.map(t => [t.text, t.status]), [['open the calculator', 'done']])
  assert.equal(r.claude.calls.length, judged, 'no judge')
  assert.equal(r.of('said').length, saidBefore, 'no words')
  assert.equal(r.speakers[0].played.length, playedBefore + 1, 'one short sound')
  const { last } = r.of('speed').at(-1)
  assert.equal(last.status, 'done')

  assert.equal(r.engine.pcModeOff(), true, 'the badge\'s button')
  assert.equal(r.state.pcMode, false)
  await r.feed(2)
  assert.match(r.of('said').at(-1).text, /PC agent/)

  await r.say('Nandi, activate my PC agent')
  await r.feed(5)
  assert.equal(r.state.pcMode, true)
  r.engine.stop()
  assert.equal(r.state.pcMode, false, 'Live off: the mode too')
  assert.deepEqual(r.of('pc_mode').map(e => [e.on, e.why]), [[true, 'asked'], [false, 'button'], [true, 'asked'], [false, 'off']])
  assert.deepEqual(r.errors, [])
})

// ── spec L-025: the cards on his screen ─────────────────────────────────
test('"close the second card", whole: the brain does it, one short sound, no task; a query the brain does there needs no report either', async () => {
  const r = engineRig()
  r.net.brainFeatures = ['speech', 'notes', 'control', 'screen']
  r.net.door = f => (f.screen && f.words.includes('second card') ? { status: 'screen', sound: 'ok', say: '' } : null)
  await r.engine.start()
  await settle()
  const saidBefore = r.of('said').length
  const played = () => r.speakers[0].played.length
  let before = played()
  await r.say('Close the second card.')
  await r.feed(3)
  assert.deepEqual(r.net.controls.map(f => [f.words, f.screen, f.only]), [['Close the second card.', true, true]])
  assert.equal(played(), before + 1, 'one short sound')
  assert.equal(r.of('said').length, saidBefore, 'no words')
  assert.deepEqual(r.state.tasks, [])
  assert.deepEqual(r.state.lines.map(l => [l.to, l.what]), [['nandi', 'screen']])

  // the door left it alone, the judge made it a command, and then the brain found it was about the cards
  const line = 'Nandi, make the camera a bit larger for me'
  r.verdicts.set(line, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Make the camera larger', lang: 'en', risk: 'low' })
  r.net.brainAnswer = 'hold'
  await r.say(line)
  await r.feed(5)
  assert.equal(r.net.held.length, 1)
  before = played()
  r.net.brainSockets[0].recv({ type: 'response', request_id: r.net.held[0].query.request_id, status: 'ok', response: 'Done.', speech: '', screen: 'ok', show_card: false })
  await r.feed(5)
  assert.equal(played(), before + 1, 'the sound')
  assert.equal(r.of('answer').length, 0)
  await r.idle(40)
  assert.equal(r.of('said').filter(e => /done|lights/i.test(e.text)).length, 0, 'nothing to report')
  assert.equal(r.state.tasks[0].screen, 'ok')
  assert.deepEqual(r.errors, [])
})

// ── spec L-020: the brain's quick actions, and the judge's pick ─────────
test('the brain\'s quick actions: fetched with the login at start, on the timer and at a new sign-in; in the judge\'s context; the pick rides to the brain (L-020)', async () => {
  const r = engineRig()
  assert.deepEqual(await r.engine.start(), { ok: true })
  await settle()
  assert.deepEqual(r.net.quickCalls, [{ url: `${BRAIN_HTTP_URL}/api/live/quick-actions`, auth: 'Bearer jwt-test' }], 'one GET at start, with the login')
  assert.deepEqual([r.engine.quickFeed.text, r.engine.quickFeed.count, r.engine.quickFeed.version], [QUICK_ACTIONS_TEXT, 1, 'abc123def456'])
  assert.equal(r.engine.quickFeed.running, true)

  // the judge sees the list in its USER context (the cached system text is the pack's), and its pick rides to the brain as `quick`
  const line = 'Nandi, PC ka volume 30 kar do.'
  r.verdicts.set(line, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Set the PC volume to 30', lang: 'hi', risk: 'low',
    action: { tool: 'ubuntu_control.set_volume', device: 'pc', args: [{ name: 'percent', value: '30' }] } })
  await r.say(line)
  await r.feed(5)
  assert.deepEqual(r.errors, [])
  const user = r.claude.calls[0].params.messages[0].content
  assert.ok(user.includes(`\nbrain: connected\ntasks: none\nquick_actions:\n${QUICK_ACTIONS_TEXT}\nrecent:\n`), user)
  assert.equal(r.claude.calls[0].params.system[0].text, pack.brain.system)
  const q = r.net.brainSockets[0].sent.find(m => m.query)
  assert.deepEqual(q.quick, { tool: 'ubuntu_control.set_volume', device: 'pc', args: { percent: '30' }, confidence: 0.95 })
  assert.equal(q.source, 'live')
  assert.equal(r.state.tasks[0].status, 'done')

  // the repeating timer (every 5 min in the page; the fake fires each repeat once per idle second)
  await r.idle(1)
  assert.equal(r.net.quickCalls.length, 2)
  // a new sign-in: fetched at once, with the new login
  r.token = 'jwt-2'
  r.engine.refreshLink()
  await settle()
  assert.equal(r.net.quickCalls.length, 3)
  assert.equal(r.net.quickCalls.at(-1).auth, 'Bearer jwt-2')
  // signed out: nothing is asked, and the judge knows no quick actions
  r.token = ''
  r.engine.refreshLink()
  await settle()
  assert.equal(r.net.quickCalls.length, 3)
  assert.equal(r.engine.quickFeed.text, '')
  assert.equal(r.engine.session.conductor.quickText(), '')
  // signed in again: the list is back
  r.token = 'jwt-test'
  r.engine.refreshLink()
  await settle()
  assert.equal(r.net.quickCalls.length, 4)
  assert.equal(r.engine.quickFeed.text, QUICK_ACTIONS_TEXT)
  // an older brain (404): no quick road, an empty list, no error
  r.net.quickStatus = 404
  await r.engine.quickFeed.refresh()
  assert.equal(r.net.quickCalls.length, 5)
  assert.deepEqual([r.engine.quickFeed.text, r.engine.quickFeed.failed], ['', '404'])
  assert.deepEqual(r.errors, [])

  // Live off: nothing is fetched while off (no judge runs); the next start fetches again; dispose leaves no timer
  r.engine.stop()
  assert.equal(r.engine.quickFeed.running, false)
  await r.idle(1)
  assert.equal(r.timers.repeats.size, 0)
  assert.equal(r.net.quickCalls.length, 5, 'nothing while off')
  r.net.quickStatus = 200
  assert.deepEqual(await r.engine.start(), { ok: true })
  await settle()
  assert.equal(r.net.quickCalls.length, 6)
  assert.equal(r.engine.quickFeed.text, QUICK_ACTIONS_TEXT)
  r.engine.dispose()
  assert.equal(r.engine.quickFeed.running, false)
  assert.equal(r.timers.repeats.size, 0)
})

test('without the brain\'s http base there is no quick-actions feed: nothing is fetched, the judge\'s context and the frame are as before (L-020)', async () => {
  const r = engineRig({ httpUrl: '' })
  await r.engine.start()
  await r.say(LINE)
  await r.feed(5)
  assert.equal(r.engine.quickFeed, null)
  assert.equal(r.net.quickCalls.length, 0)
  assert.ok(!r.claude.calls[0].params.messages[0].content.includes('quick_actions'))
  assert.ok(!('quick' in r.net.brainSockets[0].sent.find(m => m.query)))
  assert.deepEqual(r.errors, [])
})

test('signed out at start: no quick-actions call until the sign-in the page timer reads (L-020)', async () => {
  const r = engineRig({ token: '' })
  await r.engine.start()
  await settle()
  assert.equal(r.net.quickCalls.length, 0)
  assert.equal(r.engine.quickFeed.text, '')
  r.token = 'jwt-test'
  await r.idle(1)                                                // the page timer reads the sign-in
  await settle()
  assert.equal(r.net.quickCalls.length, 1, 'one GET, with the new login (the timer and the sign-in share it)')
  assert.equal(r.net.quickCalls[0].auth, 'Bearer jwt-test')
  assert.equal(r.engine.quickFeed.text, QUICK_ACTIONS_TEXT)
})

// ── spec L-031: his word list ────────────────────────────────────────────
const WORDS = { focus: ['Nandi', 'Dak', 'PC agent'], context: 'Nandi, मेरा Dak खोलो।', pairs: [['Brinki', 'Bhringi']], count: 3, version: 'w1' }

test('his word list: fetched like the quick actions; its words go to the transcriber, and the judge reads the right ones (L-031)', async () => {
  const r = engineRig()
  r.net.words = WORDS
  await r.engine.start()
  await settle()
  assert.deepEqual(r.net.wordsCalls, [{ url: `${BRAIN_HTTP_URL}/api/live/words`, auth: 'Bearer jwt-test' }])
  const line = 'Nandi, open Brinki.'
  for (const l of [line, 'Nandi, open Bhringi.']) r.verdicts.set(l, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Open Bhringi', lang: 'en', risk: 'low' })
  await r.say(line)
  await r.feed(5)
  assert.deepEqual(r.errors, [])
  const [ws] = r.net.scribeSockets
  assert.deepEqual(new URL(ws.url).searchParams.getAll('keyterms'), WORDS.focus)
  assert.deepEqual(ws.sent.map(m => m.previous_text).filter(Boolean), [WORDS.context], 'once, with the first sound')
  assert.equal(ws.sent[0].previous_text, WORDS.context)
  assert.ok(r.claude.calls[0].params.messages[0].content.endsWith('\nNEW LINE: "Nandi, open Bhringi."'))

  r.token = ''                                                    // signed out: the pack's own word, the line as heard
  r.engine.refreshLink()
  await settle()
  await r.feed(20)
  await r.say(line)
  assert.deepEqual(new URL(r.net.scribeSockets.at(-1).url).searchParams.getAll('keyterms'), pack.models.sttKeyterms)
  assert.ok(r.claude.calls.at(-1).params.messages[0].content.endsWith(`\nNEW LINE: "${line}"`))
  r.engine.stop()
  assert.deepEqual([r.engine.quickFeed.running, r.engine.wordsFeed.running], [false, false])
  r.engine.dispose()
  assert.equal(r.timers.repeats.size, 0)
})

test('switched off, or a brain without a list: the transcriber gets the pack\'s own key word, as before (L-031)', async () => {
  for (const off of [true, false]) {
    const r = engineRig({ words: !off })
    if (off) r.net.words = WORDS
    await r.engine.start()
    await r.say(LINE)
    await r.feed(5)
    assert.deepEqual(r.errors, [])
    assert.equal(r.net.wordsCalls.length, off ? 0 : 1)
    assert.equal(r.engine.wordsFeed === null, off)
    assert.deepEqual(r.net.scribeSockets.map(s => s.url), [`${SCRIBE_BASE}&token=tok-1`])
    assert.ok(r.net.scribeSockets[0].sent.every(m => !('previous_text' in m)))
    assert.equal(r.net.quickCalls.length, 1)
  }
})

test('a risky verdict\'s pick never reaches the brain, and a verdict without one sends no key (L-020)', async () => {
  const r = engineRig()
  await r.engine.start()
  const risky = 'Nandi, Papa ko call karo.'
  r.verdicts.set(risky, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: 'Papa ko call karta hoon.', command: 'Call Papa', lang: 'hi', risk: 'low',
    action: { tool: 'android.place_call', device: 'phone', args: [{ name: 'name', value: 'Papa' }] } })   // the judge said low; "call" is a pack risky word
  await r.say(risky)
  await r.feed(8)
  const frames = r.net.brainSockets.flatMap(s => s.sent).filter(m => m.query)
  assert.equal(frames.length, 1)
  assert.ok(!('quick' in frames[0]), 'held, and no pick')
  await r.say(LINE)                                              // no action in the verdict
  await r.feed(8)
  const all = r.net.brainSockets.flatMap(s => s.sent).filter(m => m.query)
  assert.equal(all.length, 2)
  assert.ok(!('quick' in all[1]))
  assert.deepEqual(r.errors, [])
})

test('two commands in a row run on the brain at once, over the one kept connection (spec L-021)', async () => {
  const r = engineRig()
  r.net.brainAnswer = 'hold'
  const SECOND = 'Nandi, think deeply and make a report on solar panels.'
  r.verdicts.set(LINE, { ...r.verdicts.get(LINE), risk: 'low' })
  r.verdicts.set(SECOND, { to: 'nandi', kind: 'quick_command', confidence: 0.95, say: '', command: 'Make a report on solar panels', lang: 'en',
    risk: 'low', action: null, effort: 'deep' })
  await r.engine.start()
  await r.say(LINE)
  await r.feed(2.5)                                                // past merge_s: the next line is its own command
  await r.say(SECOND)
  await r.feed(1)
  assert.deepEqual(r.errors, [])
  assert.equal(r.net.held.length, 2, 'both queries are at the brain, neither waited for the other')
  assert.equal(r.net.brainSockets.length, 1, 'over the one kept connection')
  const [first, second] = r.net.held.map(h => h.query)
  assert.deepEqual([first.query.split('\n')[0], second.query.split('\n')[0]], ['Turn off the lights', 'Make a report on solar panels'])
  assert.ok(!('effort' in first), 'no level said: no key')
  assert.equal(second.effort, 'deep', "the judge's level rides in the query frame")
  const status = id => r.state.tasks.find(t => t.id === id).status
  assert.deepEqual([status(first.request_id), status(second.request_id)], ['running', 'running'])
  assert.deepEqual(r.msgs.filter(m => m.kind === 'line' && m.to === 'nandi').map(l => l.effort), ['auto', 'deep'], 'the Live log gets the level')
  r.net.held[1].answer()                                           // the brain finishes the second first: only it ends
  await r.feed(0.5)
  assert.deepEqual([status(first.request_id), status(second.request_id)], ['running', 'done'])
  r.net.held[0].answer()
  await r.feed(0.5)
  assert.deepEqual([status(first.request_id), status(second.request_id)], ['done', 'done'])
})
