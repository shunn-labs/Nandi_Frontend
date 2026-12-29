import React, { useCallback, useEffect, useRef, useState } from 'react'
import RawLog, { liveRow } from './RawLog.jsx'
import useLogStream from '../hooks/useLogStream.js'
import { readJournal } from '../lib/filesApi.js'
import { append, facts, filterOf, FILTERS, headline, MARK, merge, PART, readEntry, renew, rows, took, under } from '../lib/journal.js'
import { followsTop } from '../lib/logOrder.js'

const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour12: false })
const dayOf = (at) => {
  const d = new Date(at)
  if (d.toDateString() === new Date().toDateString()) return ''
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

/**
 * The Logs tab: what Nandi does, one card per command and one row for everything she does by herself (Brain:
 * docs/journal.md), newest first. A card opens to its steps, a step to its real content. The buttons list one
 * part only; the words search everything kept (30 days). "Raw" shows the brain's printed lines instead. A brain
 * without the journal has only those.
 *
 * onLatest(text)  called with each new entry, for the folded console's line
 * active          the tab is showing: the past is read then
 */
export default function LogPanel({ onLatest, active }) {
  const [cards, setCards] = useState([])
  const [next, setNext] = useState('')                 // where the page before the oldest card starts; '' = no more
  const [filter, setFilter] = useState('all')
  const [typed, setTyped] = useState('')
  const [words, setWords] = useState('')               // what is searched, a moment after he stops typing
  const [open, setOpen] = useState(() => new Set())    // the ids of opened rows
  const [raw, setRaw] = useState(false)
  const [lines, setLines] = useState([])
  const [old, setOld] = useState(false)                // a brain without the journal
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const [asked, setAsked] = useState(0)                // read the past again (connected, also after a break)
  const query = useRef(0)
  const arrived = useRef([])                           // what came since the page was asked for
  const told = useRef(false)                           // the folded line has something to show
  const bodyRef = useRef(null)
  const followRef = useRef(true)

  const { connected, refused } = useLogStream({
    raw: raw || old,
    onEntry: (frame) => {
      const entry = readEntry(frame)
      if (!entry) return
      told.current = true
      onLatest?.(headline(entry))
      arrived.current.push(entry)
      setCards(prev => merge(prev, entry))
    },
    onLine: (msg) => {
      if (old) onLatest?.(msg)
      setLines(prev => [...prev.slice(-300), liveRow(msg)])
    },
    onOpen: () => setAsked(n => n + 1),
  })

  // The folded line shows the last thing she did, also before anything new happens.
  useEffect(() => {
    if (!asked || told.current) return
    readJournal({ limit: 1 }).then(page => {
      const last = readEntry(page?.cards[0]?.head)
      if (last && !told.current) onLatest?.(headline(last))
    }).catch(() => {})                                 // the next entry fills it
  }, [asked, onLatest])

  useEffect(() => {
    const id = setTimeout(() => setWords(typed.trim()), 350)
    return () => clearTimeout(id)
  }, [typed])

  const load = useCallback(async (before) => {
    const mine = ++query.current
    if (!before) arrived.current = []
    setLoading(true)
    setNote('')
    try {
      const { parts = [], failed = false } = filterOf(filter)
      const page = await readJournal({ before, parts, failed, q: words })
      if (mine !== query.current) return               // another filter was chosen meanwhile
      if (page === null) { setOld(true); return }
      const since = arrived.current
      setCards(prev => (before ? append(prev, page.cards) : renew(prev, page.cards, since)))
      setNext(page.next)
    } catch (err) {
      if (mine === query.current) setNote(`The log could not be read (${err.message}).`)
    } finally {
      if (mine === query.current) { setLoading(false); arrived.current = [] }
    }
  }, [filter, words])
  // Another question starts from an empty list: pages of two questions would leave holes in the past.
  useEffect(() => { setCards([]); setNext('') }, [filter, words])
  useEffect(() => { if (active && !raw && !old) load('') }, [active, raw, old, asked, load])

  // New ones arrive on top: stay there unless he has scrolled down to read; back to the top on every opening.
  useEffect(() => { if (followRef.current && bodyRef.current) bodyRef.current.scrollTop = 0 }, [cards, lines])
  useEffect(() => { followRef.current = true; if (bodyRef.current) bodyRef.current.scrollTop = 0 }, [active, filter, words, raw])

  const toggle = useCallback((id) => setOpen(prev => {
    const now = new Set(prev)
    if (!now.delete(id)) now.add(id)
    return now
  }), [])

  if (refused) return <div className="console__pane console__empty">{refused}</div>
  const shown = rows(cards, filter, words)
  const printed = raw || old
  return (
    <div className="console__pane journal" ref={bodyRef} onScroll={() => { followRef.current = followsTop(bodyRef.current.scrollTop) }}>
      <div className="journal__bar">
        <span className={`logs__dot${connected ? '' : ' logs__dot--off'}`} title={connected ? 'Live' : 'Not connected'} />
        {!printed && (
          <>
            <div className="journal__filters" role="group" aria-label="What to show">
              {FILTERS.map(f => (
                <button key={f.key} type="button" aria-pressed={filter === f.key}
                  className={`journal__filter${filter === f.key ? ' journal__filter--on' : ''}`} onClick={() => setFilter(f.key)}>{f.label}</button>
              ))}
            </div>
            <input className="journal__search" type="search" value={typed} onChange={e => setTyped(e.target.value)}
              placeholder="Search 30 days" aria-label="Search the log" />
          </>
        )}
        {old && <span>This Nandi has no journal yet: her printed lines</span>}
        {!old && (
          <label className="journal__switch" title="The brain's printed lines, for finding faults">
            <input type="checkbox" checked={raw} onChange={e => setRaw(e.target.checked)} />Raw
          </label>
        )}
      </div>
      {printed ? <RawLog lines={lines} /> : (
        <>
          {shown.map((row, i) => {
            const day = dayOf(row.entry.at)
            return (
              <React.Fragment key={row.entry.id}>
                {day && day !== dayOf(shown[i - 1]?.entry.at ?? Date.now()) && <div className="journal__day">{day}</div>}
                <Card row={row} open={open} toggle={toggle} />
              </React.Fragment>
            )
          })}
          {shown.length === 0 && !loading && !note && (
            <div className="console__empty">{words || filter !== 'all' ? 'Nothing like that in the log.' : 'Nothing yet. What Nandi does appears here.'}</div>
          )}
          {note && <div className="console__empty">{note}</div>}
          {loading && <div className="console__empty">Reading…</div>}
          {next && !loading && <div className="logs__foot"><button className="logs__clear" onClick={() => load(next)}>Earlier</button></div>}
        </>
      )}
    </div>
  )
}

/** A command with its steps, or a row of its own. */
const Card = React.memo(function Card({ row, open, toggle }) {
  const { entry, entries } = row
  const isOpen = open.has(entry.id)
  const small = under(row)
  return (
    <div className={`jcard${entries.length ? ' jcard--steps' : ''}${isOpen ? ' jcard--open' : ''}`}>
      <button type="button" className="jrow" aria-expanded={isOpen} onClick={() => toggle(entry.id)}>
        <span className="jrow__time">{clock(entry.at)}</span>
        <Mark state={entry.state} />
        <span className="jrow__main">
          <span className="jrow__title">{entry.part !== 'command' && <em className={`jpart jpart--${entry.part}`}>{PART[entry.part]}</em>}{entry.title}</span>
          {small && <span className="jrow__small">{small}</span>}
        </span>
        <span className="jrow__facts">{facts(row)}</span>
      </button>
      {isOpen && (
        <div className="jcard__body">
          <Detail entry={entry} />
          {entries.map(e => <Step key={e.id} entry={e} isOpen={open.has(e.id)} toggle={toggle} />)}
        </div>
      )}
    </div>
  )
})

const Step = React.memo(function Step({ entry, isOpen, toggle }) {
  const more = entry.detail.length > 0
  return (
    <div className="jstep">
      <button type="button" className="jrow jrow--step" aria-expanded={more ? isOpen : undefined} disabled={!more} onClick={() => toggle(entry.id)}>
        <Mark state={entry.state} />
        <em className={`jpart jpart--${entry.part}`}>{PART[entry.part]}</em>
        <span className="jrow__main"><span className="jrow__title">{entry.title}</span></span>
        <span className="jrow__facts">{[entry.note, took(entry.ms)].filter(Boolean).join(' · ')}</span>
      </button>
      {isOpen && <Detail entry={entry} />}
    </div>
  )
})

function Detail({ entry }) {
  if (!entry.detail.length) return null
  return (
    <dl className="jdetail">
      {entry.detail.map((d, i) => (
        <React.Fragment key={i}>
          <dt>{d.label}</dt>
          <dd className={d.mono ? 'jdetail__mono' : undefined}>{d.text}</dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

const Mark = ({ state }) => <span className={`jmark jmark--${state}`} title={state}>{MARK[state] || '·'}</span>
