// ═══════════════════════════════════════════════════════════
//  queue.js  –  an ordered async queue (Kotlin's Channel)
//
//    send(item)            trySend: never waits; false once closed
//    receive(signal)       the next item; waits for one; rejects when closed and
//                          empty (ClosedReceiveChannelException) or when signal aborts
//    receiveOrNull(signal) the same, but null when closed and empty (receiveCatching)
//    close()               no more sends; what is queued can still be received
//    clear()               drops what is queued, unreceived (Kotlin: tryReceive until empty)
//
//  { conflated: true } keeps only the latest unreceived item (Channel.CONFLATED,
//  the task list's wake-up). A receive cancelled by its signal takes nothing
//  out of the queue: the next receive still gets the item.
// ═══════════════════════════════════════════════════════════

import { cancelReason } from './scheduler.js'

const CLOSED = Symbol('closed')

export class QueueClosedError extends Error {
  constructor() {
    super('queue closed')
    this.name = 'QueueClosedError'
  }
}

export class Queue {
  constructor({ conflated = false } = {}) {
    this.conflated = conflated
    this.items = []
    this.waiters = []
    this.closed = false
  }

  get size() {
    return this.items.length
  }

  get isClosed() {
    return this.closed
  }

  send(item) {
    if (this.closed) return false
    const w = this.waiters.shift()
    if (w) {
      if (w.signal) w.signal.removeEventListener('abort', w.onAbort)
      w.resolve(item)
      return true
    }
    if (this.conflated) this.items = [item]
    else this.items.push(item)
    return true
  }

  /** Drops every queued item (a receive already waiting keeps waiting). Returns how many. */
  clear() {
    const n = this.items.length
    this.items = []
    return n
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const w of this.waiters.splice(0)) {
      if (w.signal) w.signal.removeEventListener('abort', w.onAbort)
      w.resolve(CLOSED)
    }
  }

  take(signal) {
    if (this.items.length) return Promise.resolve(this.items.shift())
    if (this.closed) return Promise.resolve(CLOSED)
    if (signal && signal.aborted) return Promise.reject(cancelReason(signal))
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

  receive(signal) {
    return this.take(signal).then((v) => {
      if (v === CLOSED) throw new QueueClosedError()
      return v
    })
  }

  receiveOrNull(signal) {
    return this.take(signal).then(v => (v === CLOSED ? null : v))
  }
}
