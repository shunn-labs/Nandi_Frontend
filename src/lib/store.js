/**
 * A tiny store: a value, and who wants to know when it changes. For data that only a few components
 * follow (React's useSyncExternalStore), so the rest of the screen does not re-render for it.
 */
export function createStore(initial) {
  let value = initial
  const subs = new Set()
  return {
    get: () => value,
    set: (v) => {
      if (v === value) return
      value = v
      for (const fn of [...subs]) fn()
    },
    subscribe: (fn) => {
      subs.add(fn)
      return () => { subs.delete(fn) }
    },
  }
}
