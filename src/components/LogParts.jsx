import React from 'react'

export const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour12: false })

const dayOf = (at) => {
  const d = new Date(at)
  if (d.toDateString() === new Date().toDateString()) return ''
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

/** The day above the first row of a day that is not today. before: the time of the row above. */
export const Day = ({ at, before }) => {
  const day = dayOf(at)
  return day && day !== dayOf(before) ? <div className="journal__day">{day}</div> : null
}

/** What an opened row shows: the real content. */
export function Detail({ entry }) {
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
