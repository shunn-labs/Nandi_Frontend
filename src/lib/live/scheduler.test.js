// The scheduler and the queue: Live's time and jobs without page timers, and Kotlin's cancellation rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Queue, QueueClosedError } from './queue.js'
import { CancelledError, Mutex, createScheduler, guard, isCancel, launch } from './scheduler.js'
import { flush } from './test/testRig.js'

function virtual() {
  const c = { t: 0 }
  const errors = []
  const sched = createScheduler({ now: () => c.t, onError: (e) => { errors.push(e) } })
  return { c, sched, errors }
}

test('sleep_resolves_on_the_first_pump_at_or_after_its_time', async () => {
  const { c, sched } = virtual()
  let woke = false
  const p = sched.sleep(1, undefined).then(() => { woke = true })
  c.t = 0.999
  sched.pump()
  await flush()
  assert.equal(woke, false)
  c.t = 1.5
  assert.equal(sched.pump(), 1)
  await p
  assert.equal(woke, true)
  await sched.sleep(0)                                            // Kotlin delay(0): at once, no timer
  assert.equal(sched.pending, 0)
})

test('a_cancelled_sleep_rejects_and_leaves_no_timer', async () => {
  const { sched } = virtual()
  const ac = new AbortController()
  const p = sched.sleep(5, ac.signal)
  ac.abort(new CancelledError())
  await assert.rejects(p, e => isCancel(e))
  assert.equal(sched.pending, 0)
  await assert.rejects(sched.sleep(1, ac.signal), e => isCancel(e))   // already cancelled: never waits
})

test('timeout_gives_the_value_or_null_and_stops_the_work', async () => {
  const { c, sched } = virtual()
  assert.equal(await sched.timeout(Promise.resolve(7), 1), 7)
  let workSignal = null
  const p = sched.timeout((sig) => { workSignal = sig; return new Promise(() => {}) }, 2)
  c.t = 2
  sched.pump()
  assert.equal(await p, null)
  assert.ok(workSignal.aborted)                                   // the work's own signal ends, as Kotlin cancels the block
  assert.equal(await sched.timeout(Promise.resolve(1), 0), null)  // withTimeoutOrNull(0): null at once
  const ac = new AbortController()
  const q = sched.timeout(new Promise(() => {}), 10, ac.signal)
  ac.abort(new CancelledError())
  await assert.rejects(q, e => isCancel(e))
  assert.equal(sched.pending, 0)
})

test('every_runs_with_a_fixed_delay_until_cancelled', () => {
  const { c, sched } = virtual()
  const runs = []
  const ticker = sched.every(0.25, () => { runs.push(c.t) })
  for (const t of [0.1, 0.25, 0.3, 0.6, 0.85]) {
    c.t = t
    sched.pump()
  }
  assert.deepEqual(runs, [0.25, 0.6, 0.85])                       // the next one is 0.25 s after the pump that ran it
  ticker.cancel()
  c.t = 5
  sched.pump()
  assert.equal(runs.length, 3)
})

test('pump_fires_in_time_order_then_first_come_first_served', async () => {
  const { c, sched } = virtual()
  const order = []
  sched.sleep(2).then(() => order.push('b'))
  sched.sleep(1).then(() => order.push('a1'))
  sched.sleep(1).then(() => order.push('a2'))
  c.t = 3
  assert.equal(sched.pump(), 3)
  await flush()
  assert.deepEqual(order, ['a1', 'a2', 'b'])
})

test('launch_starts_later_and_keeps_failures_and_cancels_apart', async () => {
  const errors = []
  let ran = false
  const job = launch(() => { ran = true }, { onError: (e) => { errors.push(e) } })
  assert.equal(ran, false)                                        // not inside the caller (Kotlin's dispatch)
  assert.ok(job.isActive)
  await job.join()
  assert.ok(ran && !job.isActive)
  const never = launch(() => { throw new Error('must not run') }, { onError: (e) => { errors.push(e) } })
  never.cancel()                                                  // cancelled before it started: never runs
  await never.join()
  const fails = launch(() => { throw new Error('boom') }, { onError: (e) => { errors.push(e) } })
  await fails.join()
  const quiet = launch(() => { throw new CancelledError() }, { onError: (e) => { errors.push(e) } })
  await quiet.join()
  assert.deepEqual(errors.map(e => e.message), ['boom'])
  const parent = new AbortController()
  const child = launch(sig => new Promise((resolve, reject) => sig.addEventListener('abort', () => reject(sig.reason))),
    { signal: parent.signal, onError: (e) => { errors.push(e) } })
  await flush()
  parent.abort(new CancelledError())                              // the scope's cancel reaches its jobs
  await child.join()
  assert.equal(child.isActive, false)
  assert.equal(errors.length, 1)
})

test('guard_interrupts_an_await_and_mutex_is_fifo', async () => {
  const ac = new AbortController()
  const p = guard(new Promise(() => {}), ac.signal)
  ac.abort(new CancelledError())
  await assert.rejects(p, e => isCancel(e))
  const m = new Mutex()
  const order = []
  const r1 = await m.lock()
  const w2 = m.lock().then((r) => { order.push(2); return r })
  const gone = new AbortController()
  const w3 = m.lock(gone.signal)
  const w4 = m.lock().then((r) => { order.push(4); return r })
  gone.abort(new CancelledError())                                // a cancelled waiter leaves the line
  await assert.rejects(w3, e => isCancel(e))
  r1()
  ;(await w2)()
  ;(await w4)()
  assert.deepEqual(order, [2, 4])
})

test('queue_is_a_channel', async () => {
  const q = new Queue()
  q.send(1)
  q.send(2)
  assert.equal(await q.receive(), 1)
  const ac = new AbortController()
  const waiting = q.receive(ac.signal)
  assert.equal(await waiting, 2)
  const cancelled = q.receive(ac.signal)
  ac.abort(new CancelledError())
  await assert.rejects(cancelled, e => isCancel(e))
  q.send(3)                                                       // the cancelled receive took nothing
  assert.equal(await q.receive(), 3)
  q.send(4)
  q.close()
  assert.equal(q.send(5), false)
  assert.equal(await q.receiveOrNull(), 4)                        // what was queued can still be received
  assert.equal(await q.receiveOrNull(), null)
  await assert.rejects(q.receive(), QueueClosedError)
  const wake = new Queue({ conflated: true })
  wake.send('a')
  wake.send('b')
  assert.equal(wake.size, 1)
  assert.equal(await wake.receive(), 'b')
})
