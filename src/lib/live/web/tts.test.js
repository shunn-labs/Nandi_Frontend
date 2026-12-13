// The voice from the page (the app's ElevenTts): request shapes, the Flash fallback, whole samples, a stop.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CancelledError } from '../scheduler.js'
import { ElevenTts, STALL_S, ttsRequest, usesDialogue } from './tts.js'
import { FakeNet, FakeTimers, bodyOf, pack, response } from './test/fakes.js'

async function all(it) {
  const out = []
  for await (const c of it) out.push(c)
  return out
}

function tts(fetch, extra = {}) {
  const notices = []
  const t = new ElevenTts({ key: 'xi-key', voiceId: 'VOICE1', pack, fetch, onNotice: n => notices.push(n),
    setTimer: () => 0, clearTimer: () => {}, ...extra })
  return { t, notices }
}

/** A body whose reads wait until the request is aborted, then fail as fetch does. */
function hangingBody(signal, first = []) {
  let i = 0
  return {
    getReader() {
      return {
        read: () => (i < first.length
          ? Promise.resolve({ done: false, value: first[i++] })
          : new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))),
        releaseLock() { throw new TypeError('a read is pending') },
      }
    },
  }
}

test('v4 Turbo speaks through text-to-dialogue, Flash through text-to-speech', () => {
  assert.equal(usesDialogue('eleven_v4_turbo'), true)
  assert.equal(usesDialogue('eleven_v3_conversational'), true)
  assert.equal(usesDialogue('eleven_flash_v2_5'), false)
  assert.deepEqual(ttsRequest('eleven_v4_turbo', 'V', 'Okay sir.'),
    { path: '/v1/text-to-dialogue/stream', body: { inputs: [{ text: 'Okay sir.', voice_id: 'V' }], model_id: 'eleven_v4_turbo' } })
  assert.deepEqual(ttsRequest('eleven_flash_v2_5', 'V/1', 'Okay sir.'),
    { path: '/v1/text-to-speech/V%2F1/stream', body: { text: 'Okay sir.', model_id: 'eleven_flash_v2_5' } })
  const long = '🙂'.repeat(2001)                          // 2001 code points, 4002 UTF-16 units
  assert.equal(ttsRequest('eleven_v4_turbo', 'V', long).body.inputs[0].text, '🙂'.repeat(2000))
})

test('one line: the request, then PCM16 at 24 kHz in whole samples', async () => {
  const net = new FakeNet()
  const { t } = tts(net.fetch)
  const chunks = await all(t.stream('Okay sir.'))
  assert.deepEqual(chunks.map(c => c.length), [2400, 2400])       // 4801 + 4799 bytes: the odd byte waits
  const r = net.ttsRequests[0]
  assert.equal(r.url, 'https://api.elevenlabs.io/v1/text-to-dialogue/stream?output_format=pcm_24000')
  assert.equal(r.init.method, 'POST')
  assert.deepEqual(r.init.headers, { 'xi-api-key': 'xi-key', 'content-type': 'application/json' })
  assert.deepEqual(r.body, { inputs: [{ text: 'Okay sir.', voice_id: 'VOICE1' }], model_id: 'eleven_v4_turbo' })
  assert.equal(t.model, 'eleven_v4_turbo')
})

test('an odd byte at the end of a network chunk is carried into the next one', async () => {
  // bytes 01 | 02 03 04 ff | ff 7f | 09 | 05   →   samples 0201 0403 | ffff | 097f | (05 alone at the end: dropped)
  const fetch = async () => response(200, { chunks: [Uint8Array.of(0x01), Uint8Array.of(0x02, 0x03, 0x04, 0xff),
    Uint8Array.of(0xff, 0x7f), Uint8Array.of(0x09), Uint8Array.of(0x05)] })
  const got = await all(tts(fetch).t.stream('hi'))
  assert.deepEqual(got.map(c => [...c]), [[0x0201, 0x0403], [-1], [0x097f]])
})

test('v4 Turbo refused (403): Flash from then on, with a notice', async () => {
  const net = new FakeNet()
  net.ttsStatus.set('eleven_v4_turbo', 403)
  const { t, notices } = tts(net.fetch)
  const chunks = await all(t.stream('Okay sir.'))
  assert.equal(chunks.reduce((n, c) => n + c.length, 0), 4800)
  assert.deepEqual(notices, ['eleven_v4_turbo refused (403); using eleven_flash_v2_5'])
  assert.equal(t.model, 'eleven_flash_v2_5')
  const [first, second] = net.ttsRequests
  assert.equal(first.body.model_id, 'eleven_v4_turbo')
  assert.equal(second.url, 'https://api.elevenlabs.io/v1/text-to-speech/VOICE1/stream?output_format=pcm_24000')
  assert.deepEqual(second.body, { text: 'Okay sir.', model_id: 'eleven_flash_v2_5' })
  await all(t.stream('Done.'))
  assert.equal(net.ttsRequests.length, 3, 'the next line goes straight to Flash')
  assert.equal(net.ttsRequests[2].body.model_id, 'eleven_flash_v2_5')
  assert.equal(notices.length, 1)
})

test('400, 404 and 422 also fall back; 401 and 500 are errors with the detail', async () => {
  for (const code of [400, 404, 422]) {
    const net = new FakeNet()
    net.ttsStatus.set('eleven_v4_turbo', code)
    const { t, notices } = tts(net.fetch)
    await all(t.stream('x'))
    assert.deepEqual(notices, [`eleven_v4_turbo refused (${code}); using eleven_flash_v2_5`])
  }
  for (const code of [401, 500]) {
    const net = new FakeNet()
    net.ttsStatus.set('eleven_v4_turbo', code)
    const { t, notices } = tts(net.fetch)
    await assert.rejects(all(t.stream('x')), { message: `ElevenLabs voice HTTP ${code}: {"detail":"eleven_v4_turbo not allowed"}` })
    assert.deepEqual(notices, [])
    assert.equal(t.model, 'eleven_v4_turbo')
  }
  const net = new FakeNet()
  net.ttsStatus.set('eleven_v4_turbo', 403)
  net.ttsStatus.set('eleven_flash_v2_5', 403)
  const { t } = tts(net.fetch)
  await assert.rejects(all(t.stream('x')), { message: 'ElevenLabs voice HTTP 403: {"detail":"eleven_flash_v2_5 not allowed"}' })
  const longDetail = async () => response(500, { text: 'e'.repeat(1000) })
  await assert.rejects(all(tts(longDetail).t.stream('x')), (e) => e.message === `ElevenLabs voice HTTP 500: ${'e'.repeat(300)}`)
})

test('no network: a plain error', async () => {
  const offline = async () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(all(tts(offline).t.stream('x')), { message: 'ElevenLabs voice: Failed to fetch' })
})

test('the meter counts the characters (code points) and the time to the first byte', async () => {
  const net = new FakeNet()
  const seen = []
  const meter = { ttsChars: n => seen.push(['chars', n]), ttsFirstByte: ms => seen.push(['first', Math.round(ms)]) }
  let now = 100
  const { t } = tts(net.fetch, { meter, now: () => (now += 0.25) })
  await all(t.stream('Okay 🙂'))
  assert.deepEqual(seen, [['chars', 6], ['first', 250]])
})

test('a stop ends the request at once, even while a read is waiting', async () => {
  let signal = null
  const fetch = async (url, init) => {
    signal = init.signal
    return { ok: true, status: 200, body: hangingBody(init.signal, [new Uint8Array(480)]) }
  }
  const { t } = tts(fetch)
  const it = t.stream('a long line')[Symbol.asyncIterator]()
  assert.equal((await it.next()).value.length, 240)
  const pending = it.next()                                      // waits for bytes that never come
  await it.return()
  assert.equal(signal.aborted, true)
  await assert.rejects(pending, { name: 'AbortError' })
})

test('a stop through the signal is a cancel, not an error', async () => {
  const fetch = async (url, init) => ({ ok: true, status: 200, body: hangingBody(init.signal) })
  const { t } = tts(fetch)
  const ctl = new AbortController()
  const p = all(t.stream('x', ctl.signal))
  setImmediate(() => ctl.abort(new CancelledError('stopped')))
  await assert.rejects(p, { name: 'AbortError' })
})

test('nothing for 40 s: the line has failed', async () => {
  const timers = new FakeTimers()
  let signal = null
  const fetch = async (url, init) => {
    signal = init.signal
    return { ok: true, status: 200, body: hangingBody(init.signal) }
  }
  const { t } = tts(fetch, { setTimer: timers.setTimer, clearTimer: timers.clearTimer })
  const p = all(t.stream('x'))
  await new Promise(r => setImmediate(r))
  assert.equal([...timers.pending.values()][0].ms, STALL_S * 1000)
  timers.fire()
  await assert.rejects(p, { message: 'ElevenLabs voice: no data in 40 s' })
  assert.equal(signal.aborted, true)
  assert.equal(timers.pending.size, 0)
})

test('an empty body is an empty line', async () => {
  const fetch = async () => ({ ok: true, status: 200, body: bodyOf([]) })
  assert.deepEqual(await all(tts(fetch).t.stream('x')), [])
})

test('voice tags go to v4 Turbo, never to the Flash fallback (it would read them aloud)', async () => {
  const net = new FakeNet()
  const { t } = tts(net.fetch)
  await all(t.stream('[laughs] Haha, okay.'))
  net.ttsStatus.set('eleven_v4_turbo', 403)
  await all(t.stream('[sighs] Long day, huh?'))
  const bodies = net.ttsRequests.map(q => q.body)
  assert.equal(bodies[0].inputs[0].text, '[laughs] Haha, okay.')
  assert.deepEqual(bodies.at(-1), { text: 'Long day, huh?', model_id: 'eleven_flash_v2_5' })
})
