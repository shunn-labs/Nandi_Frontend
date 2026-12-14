import React, { useEffect, useState } from 'react'
import './LivePanel.css'

// A task's chip.
const STATUS = {
  waiting: 'Waiting', running: 'Running', needs_you: 'Needs your OK', done: 'Done', partial: 'Partly done',
  error: 'Failed', cancelled: 'Stopped', unknown: 'Not sure',
}
const OPEN = new Set(['waiting', 'running', 'needs_you'])
// Live ↔ Nandi's brain: [tone, text].
const LINK = {
  ok: ['ok', 'Brain connected'],
  down: ['bad', "Can't reach Nandi's brain: tasks wait"],
  refused: ['bad', 'The brain refused the sign-in: sign in again, then press Live'],
  none: ['wait', 'Connecting to the brain…'],
}

function heardTag(to) {
  if (to === 'nandi') return ['nandi', 'for Nandi']
  if (to === 'skip') return ['quiet', 'skipped']
  if (to === 'error') return ['bad', 'not understood']
  return ['quiet', 'ignored']
}

function statusLine(s) {
  if (s.conn !== 'open' || !s.listening) return 'Connecting…'
  if (s.asleep) return 'Asleep'                  // the body says the rest ("say “Hey Nandi”"): the header is narrow
  if (s.speaking) return 'Speaking'
  if (s.mode === 'busy') return 'Busy mode: say “Nandi” first'
  if (s.mode === 'dictation') return 'Taking your plan'
  return 'Listening'
}

function detailOf(t) {
  if (t.status === 'running' || t.status === 'needs_you') return t.step
  if (t.status === 'done' || t.status === 'partial') return t.answer || t.shown
  return t.error
}

/** The timing marks of the last commands (medians): end of your line → sent, the brain's work, result → spoken. */
function speedLine(sp) {
  if (!sp || !(sp.n > 0)) return ''
  const sec = ms => (ms == null ? '–' : `${(ms / 1000).toFixed(1)} s`)
  return `Speed (last ${sp.n}): to the brain ${sec(sp.start)} · brain ${sec(sp.brain)} · to your ears ${sec(sp.speak)}`
}

/**
 * Nandi Live's window (lib/live.js): what Live's mic hears and how each line
 * was taken, what Nandi said, and the tasks handed to Nandi's brain with how
 * they went. Shown while Live is on; the header folds it. Live starts asleep
 * (only “Hey Nandi” is listened for, nothing is sent): Wake and Sleep do what
 * the words do.
 */
export default function LivePanel({ client, onOff }) {
  const [s, setS] = useState(() => client.getState())
  const [folded, setFolded] = useState(false)
  useEffect(() => {
    setS(client.getState())
    return client.subscribe(setS)
  }, [client])

  const on = s.conn === 'open' && s.listening
  const open = s.tasks.filter(t => OPEN.has(t.status)).length
  const [linkTone, linkText] = LINK[s.link] || LINK.none

  return (
    <aside className={`live${folded ? ' live--folded' : ''}`} aria-label="Nandi Live">
      <header className="live__head">
        <button className="live__title" onClick={() => setFolded(f => !f)} aria-expanded={!folded}
          title={folded ? 'Show what Live hears' : 'Fold'}>
          <span className={`live__dot live__dot--${!on ? 'wait' : s.asleep ? 'sleep' : 'on'}`} aria-hidden="true" />
          <b>Live</b>
          <span className="live__status">{statusLine(s)}</span>
          {open > 0 && <span className="live__count">{open} open</span>}
        </button>
        <button className="live__btn" onClick={() => (s.asleep ? client.wake('tap') : client.sleep('tap'))} disabled={!on}
          title={s.asleep ? 'Wake Nandi without the wake word' : 'Put Nandi to sleep (or say “Nandi, so jao”)'}>
          {s.asleep ? 'Wake' : 'Sleep'}
        </button>
        <button className="live__btn" onClick={() => client.cancelAll()} disabled={!open || s.conn !== 'open'}
          title="Stop every task (or say “Nandi, ruko”)">Stop all</button>
        <button className="live__btn" onClick={onOff}
          title="Turn Live off: commands not sent yet are dropped; one already running finishes and shows here, unspoken">Off</button>
      </header>

      {!folded && (
        <div className="live__body">
          {s.error && <p className="live__note live__note--bad">{s.error}</p>}
          {on && !s.control && <p className="live__note">Another Nandi page is driving Live. Stop all and Off work from here.</p>}
          {on && <p className={`live__link live__link--${linkTone}`}>{linkText}</p>}
          {on && speedLine(s.speed) && <p className="live__speed">{speedLine(s.speed)}</p>}

          {on && (
            <section className="live__heard" aria-label="Heard">
              {s.asleep && <p className="live__empty">Asleep: nothing is sent until you say “Hey Nandi” (or press Wake).</p>}
              {!s.asleep && s.lines.length === 0 && !s.partial
                && <p className="live__empty">Talk as usual: lines meant for Nandi go to her brain.</p>}
              {s.lines.map(l => {
                const [tone, tag] = heardTag(l.to)
                return (
                  <p key={l.id} className={`live__line live__line--${tone}`}>
                    <span className="live__tag">{tag}</span>{l.text}
                  </p>
                )
              })}
              {s.partial && <p className="live__line live__line--partial">{s.partial}…</p>}
              {s.said && <p className="live__said"><span className="live__tag">Nandi</span>{s.said}</p>}
            </section>
          )}

          {s.tasks.length > 0 && (
            <ol className="live__tasks" aria-label="Tasks for Nandi's brain">
              {s.tasks.map(t => (
                <li key={t.id} className={`live__task live__task--${t.status}`}>
                  <span className="live__chip">{STATUS[t.status] || t.status}</span>
                  <span className="live__task-text">{t.text}</span>
                  {detailOf(t) && <span className="live__task-detail">{detailOf(t)}</span>}
                </li>
              ))}
            </ol>
          )}
          {s.notice && <p className="live__notice">{s.notice}</p>}
        </div>
      )}
    </aside>
  )
}
