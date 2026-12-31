import { useMemo, useRef } from 'react'
import { stageItems } from '../lib/stageItems.js'

const FIELDS = ['at', 'type', 'kind', 'title', 'source', 'alert', 'aspect', 'data',
  'rule', 'name', 'media', 'file', 'own', 'words', 'waiting', 'doneAt', 'hold', 'life', 'quiet', 'breaks']
const same = (a, b) => FIELDS.every(k => a[k] === b[k])
const NONE = []

/**
 * Everything that goes on the stage, as items in the order they appeared (lib/stageItems.js says what
 * each field is).
 *
 * An item whose box or message did not change is the *same object* as last time. The stage's windows are
 * memoised on it, so a job's progress frame re-renders the job's window and nothing else: the other
 * windows (a playing video, a PDF) do not re-render, let alone blink.
 */
export default function useStageItems({ boxes, aspects, messages, hidden, extra = NONE }) {
  const cache = useRef(new Map())
  const promptDone = useRef(new Map())

  return useMemo(() => {
    const prev = cache.current
    const next = new Map()
    const list = stageItems({ boxes, aspects, messages, hidden, extra, promptDone: promptDone.current }).map((d) => {
      const old = prev.get(d.id)
      const item = old && same(old, d) ? old : d
      next.set(d.id, item)
      return item
    })
    cache.current = next
    return list
  }, [boxes, aspects, messages, hidden, extra])
}
