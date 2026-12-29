import React, { useRef, useState } from 'react'
import { searchLogs } from '../lib/filesApi.js'
import { logRows } from '../lib/logOrder.js'

function classifyLog(msg) {
  if (!msg) return 'info'
  // The brain marks each tool call's outcome itself: ✗ failed, ✓ worked. Its verdict wins over
  // words in the result ("✓ … → no errors found" is not an error).
  if (msg.includes('✗')) return 'error'
  if (msg.includes('✓')) return 'ok'
  const lower = msg.toLowerCase()
  if (lower.includes('error') || lower.includes('failed') || lower.includes('❌')) return 'error'
  if (lower.includes('warn') || lower.includes('⚠️')) return 'warn'
  if (lower.includes('route') || lower.includes('→') || lower.includes('selected')) return 'step'
  return 'info'
}

export const clockTime = (d) => d.toLocaleTimeString('en-GB', { hour12: false })

/** A line from the brain's log store as a row here; its time is the brain's, with the day when that is not today. */
function storedRow(line, id) {
  const d = new Date(line.ts)
  const known = !Number.isNaN(d.getTime())
  const today = known && d.toDateString() === new Date().toDateString()
  const day = known && !today ? `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ` : ''
  const type = line.level === 'error' ? 'error' : line.level === 'warn' ? 'warn' : classifyLog(line.msg)
  return { id, iso: line.ts, msg: line.msg, ts: known ? `${day}${clockTime(d)}` : '', type }
}

/** A printed line of the brain as a row. */
export const liveRow = (msg) => {
  const now = new Date()
  return { id: `${now.getTime()}-${Math.random()}`, msg, ts: clockTime(now), at: now.getTime(), type: classifyLog(msg) }
}

/**
 * The brain's printed lines, as a developer reads them: the Logs tab's "Raw" view. Newest on top
 * (lib/logOrder.js); "Earlier" brings what was printed before that from the brain's log store, 200 at a time.
 *
 * lines   the live ones, oldest first (liveRow)
 */
export default function RawLog({ lines }) {
  const [earlier, setEarlier] = useState([])           // oldest first
  const seq = useRef(0)
  const [store, setStore] = useState(true)             // false: this brain has no log store
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')

  const loadEarlier = async () => {
    setLoading(true)
    setNote('')
    try {
      // Before the oldest line on screen: a stored line carries the brain's own time, a live one only the
      // moment it arrived here.
      const until = earlier[0]?.iso || (lines[0]?.at ? new Date(lines[0].at).toISOString() : '')
      const found = await searchLogs({ until })
      if (found === null) { setStore(false); return }
      // The line asked from may come back again: skip what is already shown.
      const shown = new Set(earlier.map(e => `${e.iso}\n${e.msg}`))
      const rows = found.filter(l => !shown.has(`${l.ts}\n${l.msg}`)).reverse().map(l => storedRow(l, `earlier-${seq.current++}`))
      if (!rows.length) { setNote('Nothing earlier in the log store.'); return }
      setEarlier(prev => [...rows, ...prev])
    } catch (err) {
      setNote(`Could not load earlier logs (${err.message}).`)
    } finally {
      setLoading(false)
    }
  }

  const rows = logRows(lines, earlier)
  return (
    <div className="journal__raw">
      {rows.length === 0 && <div className="console__empty">Waiting for the brain's next line…</div>}
      {rows.map(log => (
        <div key={log.id} className={`log-entry log-entry--${log.type}`}>
          <span className="log-entry__ts">{log.ts}</span>
          <span className="log-entry__msg">{log.msg}</span>
        </div>
      ))}
      {note && <div className="console__empty">{note}</div>}
      {store && (
        <div className="logs__foot">
          <button className="logs__clear" onClick={loadEarlier} disabled={loading}
            title="Load what the brain printed before the oldest line here">{loading ? 'Loading…' : 'Earlier'}</button>
        </div>
      )}
    </div>
  )
}
