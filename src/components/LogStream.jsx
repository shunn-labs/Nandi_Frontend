import React from 'react'
import { MARK, peek, told, took, when } from '../lib/journal.js'
import { clock, Day, Detail } from './LogParts.jsx'

/**
 * The Logs tab's "All": everything that happens in the brain, each step on its own line, newest on top: what the brain
 * prints, and what Nandi does with the real content behind it (a line that opens). Brain: docs/journal.md.
 */
export default function LogStream({ entries, open, toggle }) {
  return entries.map((entry, i) => (
    <React.Fragment key={entry.id}>
      <Day at={when(entry)} before={i ? when(entries[i - 1]) : Date.now()} />
      <Row entry={entry} isOpen={open.has(entry.id)} toggle={toggle} />
    </React.Fragment>
  ))
}

const Row = React.memo(function Row({ entry, isOpen, toggle }) {
  const { tag, text } = told(entry)
  const isLine = entry.part === 'line'
  const facts = [entry.count > 1 ? `×${entry.count}` : '', entry.note, took(entry.ms)].filter(Boolean).join(' · ')
  const inside = isLine || isOpen ? '' : peek(entry)
  const row = (
    <>
      <span className="srow__time">{clock(when(entry))}</span>
      <span className={`jmark jmark--${entry.state}`} title={isLine ? undefined : entry.state}>{isLine && entry.state === 'info' ? '' : MARK[entry.state] || '·'}</span>
      <em className="srow__tag" title={tag}>{tag}</em>
      <span className="srow__text">{text}{facts && <span className="srow__facts">{facts}</span>}{inside && <span className="srow__peek">{inside}</span>}</span>
    </>
  )
  const look = `srow srow--${isLine ? 'line' : entry.part} srow--${entry.state}`
  if (!entry.detail.length) return <div className={look}>{row}</div>
  return (
    <div className={isOpen ? 'sopen' : undefined}>
      <button type="button" className={`${look} srow--more`} aria-expanded={isOpen} onClick={() => toggle(entry.id)}>{row}</button>
      {isOpen && <Detail entry={entry} />}
    </div>
  )
})
