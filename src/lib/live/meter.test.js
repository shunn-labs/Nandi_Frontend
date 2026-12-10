// The meter: what the day cost (from the pack's prices), how right the decisions were, kept per day.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMeter, median } from './meter.js'
import { MemoryStorage, pack } from './test/testRig.js'

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} vs ${b}`)

test('seconds_tokens_and_cost', () => {
  const m = new LiveMeter({ prices: pack.prices })
  m.micFrame()                                                    // 10 ms of 16 kHz PCM16
  m.sttSent(32000 * 3600)                                         // one hour sent to the transcriber
  m.llm({ in: 1_000_000, out: 0, cache_read: 0, cache_write: 0 }, 900)
  m.ttsChars(1000)
  assert.equal(m.count('mic_s'), 0.01)
  assert.equal(m.count('stt_sent_s'), 3600)
  const c = m.cost()
  close(c.stt, pack.prices.sttPerHour)
  close(c.llm, pack.prices.haikuInPerM)
  close(c.tts, pack.prices.ttsPer1kChars)
  close(c.total, c.stt + c.tts + c.llm)
  const snap = m.snapshot()
  assert.equal(snap.medianLlmMs, 900)
  assert.equal(snap.medianSttMs, null)
  close(snap.costInr, c.total * pack.prices.usdInr)
})

test('medians_round_half_even_like_python', () => {
  assert.equal(median([]), null)
  assert.equal(median([1, 2]), 2)                                 // round(1.5) = 2
  assert.equal(median([2, 3]), 2)                                 // round(2.5) = 2
  assert.equal(median([5, 1, 3]), 3)
})

test('accuracy_from_your_marks', () => {
  const m = new LiveMeter({ prices: pack.prices })
  m.decided('a', 'nandi')
  m.decided('b', 'person')
  m.decided('c', 'nandi')
  assert.equal(m.accuracy().pct, null)                            // nothing marked yet
  m.mark('a', 'nandi')                                            // right
  m.mark('b', 'nandi')                                            // wrong: it was for Nandi
  m.mark('c', 'not_nandi')                                        // wrong: it wasn't
  assert.deepEqual(m.accuracy(), { right: 1, marked: 3, pct: 33.3 })
})

test('each_day_is_kept_and_a_new_day_starts_at_zero', () => {
  const storage = new MemoryStorage()
  let day = '2026-12-10'
  const m = new LiveMeter({ storage, prices: pack.prices, today: () => day })
  m.add('judged', 3)
  m.save()
  assert.equal(JSON.parse(storage.getItem('nandi.live.meter.2026-12-10')).judged, 3)
  const again = new LiveMeter({ storage, prices: pack.prices, today: () => day })   // a reload the same day
  assert.equal(again.count('judged'), 3)
  day = '2026-12-11'
  again.add('judged')                                             // the first count of a new day
  assert.equal(again.count('judged'), 1)
  assert.equal(JSON.parse(storage.getItem('nandi.live.meter.2026-12-10')).judged, 3)
})
