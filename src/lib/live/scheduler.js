// ═══════════════════════════════════════════════════════════
//  scheduler.js  –  Live's time and its jobs, without page timers
//
//  The Kotlin core runs on coroutines (delay, withTimeoutOrNull, launch, a
//  250 ms ticker). A browser throttles timers in a hidden tab, so here time is
//  driven from outside: the page calls pump() for every audio frame (and from
//  a slow page timer when the mic is off), and everything that waits on time
//  goes through this scheduler:
//
//    sleep(sec, signal)            Kotlin delay(): resolves on the first pump at/after the due time
//    timeout(work, sec, signal)    Kotlin withTimeoutOrNull(): the work's value, or null when sec
//                                  passes first (the work's own signal is then aborted)
//    every(sec, fn)                a ticker: fn on the first pump `sec` after the last run
//    pump(now)                     fires everything due, in time order (then their code runs as
//                                  microtasks, in the same order)
//
//  Cancellation is the AbortSignal (Kotlin's Job cancellation): a cancelled
//  sleep / timeout / guarded await rejects with CancelledError (name
//  "AbortError"), which every catch passes on, like CancellationException.
//  launch(block) is Kotlin's scope.launch: the block starts on a microtask
//  (not inside the caller), gets its own signal, and every failure is caught.
//  Kotlin delay(≤0) returns at once and withTimeoutOrNull(≤0) gives null at
//  once; the same here.
// ═══════════════════════════════════════════════════════════

/** A cancelled job's error (Kotlin's CancellationException). */
export class CancelledError extends Error {
  constructor(message = 'cancelled') {
    super(message)
    this.name = 'AbortError'
  }
}

export function isCancel(e) {
  return e instanceof CancelledError || (e != null && e.name === 'AbortError')
}

/** The error a cancelled signal throws (its reason when that is a cancellation). */
export function cancelReason(signal) {
  const r = signal && signal.reason
  return isCancel(r) ? r : new CancelledError()
}

/** Kotlin's cancellation check at a suspension point (e.g. after yield()). */
export function throwIfCancelled(signal) {
  if (signal && signal.aborted) throw cancelReason(signal)
}

/** An error's message, as Kotlin's e.message would print it. */
export function errMessage(e) {
  if (e == null) return 'null'
  if (typeof e === 'object' && 'message' in e) return String(e.message)
  return String(e)
}

/** The page's monotonic clock in seconds (the default when no clock is injected). */
export function monotonicNow() {
  const p = globalThis.performance
  return (p && typeof p.now === 'function' ? p.now() : Date.now()) / 1000
}

/**
 * Settles like `promise`, or rejects with CancelledError as soon as `signal` aborts: an awaited
 * call is interrupted by cancellation, as a Kotlin suspension point is. The promise itself is
 * never left unhandled.
 */
export function guard(promise, signal) {
  const p = Promise.resolve(promise)
  if (!signal) return p
  if (signal.aborted) {
    p.catch(() => {})
    return Promise.reject(cancelReason(signal))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      p.catch(() => {})
      reject(cancelReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    p.then((v) => {
      signal.removeEventListener('abort', onAbort)
      resolve(v)
    }, (e) => {
      signal.removeEventListener('abort', onAbort)
      reject(e)
    })
  })
}

/** An AbortController that also aborts when `parent` does. dispose() unlinks it (call it when done). */
export function childController(parent) {
  const controller = new AbortController()
  let dispose = () => {}
  if (parent) {
    if (parent.aborted) {
      controller.abort(parent.reason)
    } else {
      const onAbort = () => controller.abort(parent.reason)
      parent.addEventListener('abort', onAbort, { once: true })
      dispose = () => parent.removeEventListener('abort', onAbort)
    }
  }
  return { controller, signal: controller.signal, dispose }
}

/** One launched block (Kotlin's Job): cancel(), isActive, join(). */
export class Job {
  constructor(parentSignal) {
    const c = childController(parentSignal)
    this.controller = c.controller
    this.signal = c.signal
    this.unlink = c.dispose
    this.completed = false
    this.done = new Promise((resolve) => { this.resolveDone = resolve })
  }

  /** Running (or about to run) and not cancelled: Kotlin's Job.isActive. */
  get isActive() {
    return !this.completed && !this.signal.aborted
  }

  cancel(reason) {
    if (!this.signal.aborted) this.controller.abort(reason ?? new CancelledError())
  }

  /** Resolves when the block has finished (normally, by failing or by cancellation). Never rejects. */
  join() {
    return this.done
  }

  finish() {
    this.completed = true
    this.unlink()
    this.resolveDone()
  }
}

function defaultOnError(e) {
  console.error('[live] job failed:', e)
}

/**
 * Kotlin's scope.launch: block(signal, job) starts on a microtask with its own signal (a child
 * of `signal`). A cancellation ends it quietly; any other failure goes to onError.
 */
export function launch(block, { signal, onError = defaultOnError } = {}) {
  const job = new Job(signal)
  Promise.resolve()
    .then(() => {
      throwIfCancelled(job.signal)                // cancelled before it started: never runs
      return block(job.signal, job)
    })
    .then(() => {}, (e) => {
      if (isCancel(e)) return
      try {
        onError(e)
      } catch { /* a failing error handler must not leave a rejected promise */ }
    })
    .then(() => job.finish())
  return job
}

/** A promise completed from outside (Kotlin's CompletableDeferred). complete() is true the first time. */
export function deferred() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  const d = {
    promise,
    completed: false,
    complete(value) {
      if (d.completed) return false
      d.completed = true
      resolve(value)
      return true
    },
  }
  return d
}

/** One holder at a time, first come first served (Kotlin's Mutex). lock() resolves with release(). */
export class Mutex {
  constructor() {
    this.locked = false
    this.waiters = []
  }

  lock(signal) {
    if (signal && signal.aborted) return Promise.reject(cancelReason(signal))
    if (!this.locked) {
      this.locked = true
      return Promise.resolve(this.releaser())
    }
    return new Promise((resolve, reject) => {
      const w = { resolve, signal, onAbort: null }
      if (signal) {
        w.onAbort = () => {
          const i = this.waiters.indexOf(w)
          if (i >= 0) this.waiters.splice(i, 1)
          reject(cancelReason(signal))
        }
        signal.addEventListener('abort', w.onAbort, { once: true })
      }
      this.waiters.push(w)
    })
  }

  releaser() {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiters.shift()
      if (next) {
        if (next.signal) next.signal.removeEventListener('abort', next.onAbort)
        next.resolve(this.releaser())
      } else {
        this.locked = false
      }
    }
  }
}

/**
 * The scheduler. `now()` is the clock in seconds (the page passes performance.now() / 1000;
 * tests pass a virtual clock). onError gets a failing every() callback.
 */
export function createScheduler({ now = monotonicNow, onError = defaultOnError } = {}) {
  let seq = 0
  const timers = []                 // { due, seq, fn }, sorted by due then seq

  function add(due, fn) {
    const t = { due, seq: ++seq, fn }
    let lo = 0
    let hi = timers.length
    while (lo < hi) {                // after every timer due at or before this one: time order, then FIFO
      const mid = (lo + hi) >> 1
      if (timers[mid].due <= due) lo = mid + 1
      else hi = mid
    }
    timers.splice(lo, 0, t)
    return t
  }

  function remove(t) {
    const i = timers.indexOf(t)
    if (i >= 0) timers.splice(i, 1)
  }

  /** Kotlin delay(): resolves on the first pump at or after now + sec; rejects when signal aborts. */
  function sleep(sec, signal) {
    if (signal && signal.aborted) return Promise.reject(cancelReason(signal))
    if (!(sec > 0)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        remove(t)
        reject(cancelReason(signal))
      }
      const t = add(now() + sec, () => {
        if (signal) signal.removeEventListener('abort', onAbort)
        resolve()
      })
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Kotlin withTimeoutOrNull(): `work` is a promise or a function (signal) → promise. Resolves
   * with its value, or null when `sec` passes first; the function's signal is then aborted, so the
   * work stops (as the Kotlin block is cancelled). Rejects when `signal` aborts or the work fails.
   */
  function timeout(work, sec, signal) {
    if (signal && signal.aborted) return Promise.reject(cancelReason(signal))
    const child = childController(signal)
    if (!(sec > 0)) {
      child.controller.abort(new CancelledError('timed out'))
      child.dispose()
      if (typeof work !== 'function') Promise.resolve(work).catch(() => {})
      return Promise.resolve(null)
    }
    let p
    try {
      p = Promise.resolve(typeof work === 'function' ? work(child.signal) : work)
    } catch (e) {
      child.dispose()
      return Promise.reject(e)
    }
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = () => {
        settled = true
        remove(t)
        child.dispose()
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (settled) return
        finish()
        reject(cancelReason(signal))
      }
      const t = add(now() + sec, () => {
        if (settled) return
        finish()
        child.controller.abort(new CancelledError('timed out'))
        resolve(null)
      })
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      p.then((v) => {
        if (settled) return
        finish()
        resolve(v)
      }, (e) => {
        if (settled) return
        finish()
        reject(e)
      })
    })
  }

  /** fn() on the first pump `sec` after the last run (fixed delay, like Kotlin's delay loop). Returns { cancel }. */
  function every(sec, fn) {
    let t = null
    let stopped = false
    const arm = (from) => {
      t = add(from + sec, (at) => {
        if (stopped) return
        arm(at)
        try {
          fn()
        } catch (e) {
          onError(e)
        }
      })
    }
    arm(now())
    return {
      cancel() {
        stopped = true
        if (t) remove(t)
      },
    }
  }

  /** Fires every timer due at or before `at` (default now()), in time order. Returns how many fired. */
  function pump(at = now()) {
    let fired = 0
    while (timers.length && timers[0].due <= at) {
      const t = timers.shift()
      fired++
      try {
        t.fn(at)
      } catch (e) {
        onError(e)
      }
    }
    return fired
  }

  return {
    now,
    sleep,
    timeout,
    every,
    pump,
    /** When the next timer is due (seconds), or null. */
    nextDue: () => (timers.length ? timers[0].due : null),
    /** How many timers wait. */
    get pending() { return timers.length },
  }
}
