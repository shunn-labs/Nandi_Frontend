// The agent's tests/test_asleep.py (the AsleepEars half), via the phone's Kotlin AsleepEarsTest.kt:
// asleep → awake → asleep, and the hand-over to Live.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsleepEars } from './asleepEars.js'
import { LiveGate } from './gate.js'
import { Word, fr, num, pack } from './test/testRig.js'

const prerollMs = pack.timing.wakePrerollMs
const preroll = prerollMs / 10

const ears = (word = new Word(), clock = () => 0) => new AsleepEars({ word, prerollMs, clock, wall: clock })
const range = (a, b, step = 1) => Array.from({ length: Math.ceil((b - a) / step) }, (_, i) => a + i * step)

test('awake_frames_are_lives', () => {
  const e = ears()
  assert.deepEqual(e.feed(fr(0)), [false, null])
})

test('a_wake_word_hands_over_the_two_seconds_before_it', () => {
  const e = ears(new Word([250]))
  e.sleep()
  const wakes = range(0, 260).map(k => e.feed(fr(k))[1]).filter(Boolean)
  assert.equal(wakes.length, 1)
  assert.equal(wakes[0].reason, 'word')
  assert.equal(wakes[0].score, 0.97)
  assert.equal(wakes[0].start, 251 - preroll)
  const got = []
  assert.ok(e.handOver(wakes[0], frames => got.push(...frames.map(num))))
  assert.deepEqual(got, range(51, 260))                           // 2 s before the word fired, and the frames after it
  assert.deepEqual(e.feed(fr(260)), [false, null])
})

test('a_wake_is_given_once_and_the_frames_after_it_are_kept', () => {
  const e = ears(new Word([5, 6, 7]))
  e.sleep()
  const out = range(0, 10).map(k => e.feed(fr(k)))
  assert.deepEqual(out.map(([, w]) => w?.reason).filter(Boolean), ['word'])
  assert.ok(out.every(([taken]) => taken))
})

test('a_wake_after_going_back_to_sleep_is_ignored', () => {
  const e = ears(new Word([3]))
  e.sleep()
  const w = range(0, 5).map(k => e.feed(fr(k))[1]).filter(Boolean)[0]
  e.sleep()
  assert.ok(!e.handOver(w, () => {}))
  assert.ok(e.asleep)
})

test('sleep_starts_the_detector_fresh', () => {
  const word = new Word()
  const e = ears(word)
  e.sleep()
  for (let k = 0; k < 50; k++) e.feed(fr(k))
  e.sleep()
  assert.equal(word.resets, 2)
  assert.equal(word.seen, 50)
})

test('own_voice_is_noted_but_the_word_still_counts', () => {
  // the Pi muted only the clap while Nandi makes sound; the wake word keeps its own say
  const e = ears(new Word([2]))
  e.sleep()
  const w = range(0, 3).map(k => e.feed(fr(k), true)[1]).filter(Boolean)
  assert.equal(w.length, 1)
})

test('the_room_level_for_the_speech_gate', () => {
  const e = ears(null)
  e.sleep()
  for (let k = 0; k < 300; k++) e.feed(fr(k, k % 50 !== 0 ? 300 : 3000))
  const hint = e.floorHint()
  assert.ok(hint > -42 && hint < -38, String(hint))              // 300/32768 ≈ -41 dBFS; the loud frames don't count
  assert.ok(Math.abs(LiveGate.levelDb(fr(1, 300)) - hint) <= 0.1)
})

test('no_level_before_any_frame', () => {
  const e = ears(null)
  e.sleep()
  assert.equal(e.floorHint(), null)
})

test('a_button_wakes_it', () => {
  const e = ears(null)
  assert.equal(e.wakeNow(), null)                                 // awake already
  e.sleep()
  for (let k = 0; k < 10; k++) e.feed(fr(k))
  const w = e.wakeNow()
  assert.ok(w)
  assert.equal(w.reason, 'manual')
  assert.equal(e.wakeNow(), null)
  const got = []
  assert.ok(e.handOver(w, frames => got.push(...frames.map(num))))
  assert.equal(got.length, 0)                                     // a button: Live hears from now
  assert.ok(!e.asleep)
})

test('closed_takes_nothing', () => {
  const e = ears(new Word([1]))
  e.sleep()
  e.close()
  assert.deepEqual(e.feed(fr(1)), [false, null])
  assert.equal(e.wakeNow(), null)
})

test('no_frame_is_lost_or_doubled_across_wakes_and_sleeps', () => {
  // Kotlin runs a real audio thread against a waking/sleeping one; a page has one thread, so the
  // same interleaving is made by hand: frames land between a wake and its hand-over, and while the
  // kept audio is being taken (the take callback feeds more), and frames after a sleep are dropped.
  const word = new Word(range(300, 100000, 700))
  const fired = []
  const e = ears(word)
  e.sleep()
  const live = []
  let awake = false
  let k = 0
  const toLive = (x) => { if (awake) live[live.length - 1].push(x) }
  const step = () => {
    const [took, w] = e.feed(fr(k))
    if (!took) toLive(k)
    if (w) fired.push(k)
    k++
    return w
  }
  for (let round = 0; round < 5; round++) {
    let w = null
    while (!w) w = step()
    for (let i = 0; i < 7; i++) step()                            // the wake waits a little for Live
    live.push([])
    awake = true
    let landed = 0
    assert.ok(e.handOver(w, (frames) => {
      live[live.length - 1].push(...frames.map(num))
      if (landed++ === 0) for (let i = 0; i < 3; i++) step()      // frames land while the kept ones are taken
    }))
    for (let i = 0; i < 20; i++) step()                           // awake: straight to Live
    awake = false
    e.sleep()
    for (let i = 0; i < 5; i++) step()                            // asleep again: the detector's, not Live's
  }
  assert.equal(live.length, 5)
  live.forEach((seg, i) => {
    assert.equal(seg[0], fired[i] - preroll + 1)                  // 2 s before the word, to the frame
    assert.deepEqual(seg, range(seg[0], seg[0] + seg.length))     // in order, none missing, none twice
  })
})
