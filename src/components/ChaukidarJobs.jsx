import React, { useCallback, useEffect, useState } from 'react'
import { countText, stateText, stepNow, thenText } from '../lib/chaukidar.js'
import { cancelChaukidar, chaukidarJobs } from '../lib/filesApi.js'
import { untilText, whenText } from '../lib/taskText.js'

const OPEN = ['waiting', 'asked', 'doing']

/**
 * What Chaukidar waits for, above the scheduled tasks: "when the copy is
 * finished, shut down the PC". Each job says what must be true, what happens
 * then and until when he waits; its story opens below it. A new job is given
 * in the chat, here it can only be cancelled.
 *
 * Nothing is shown when this brain has no Chaukidar (production, or an older one).
 *
 * loads     grows each time the Tasks tab loads its list: this one follows.
 * finished  the ones that ended are shown too.
 * onSay     a line for the tab's notice.
 */
export default function ChaukidarJobs({ loads, finished, onSay }) {
  const [list, setList] = useState({ on: false, jobs: [], ended: [] })
  const [open, setOpen] = useState(null)          // the number of the job whose story is shown

  // A brain that does not answer leaves the list as it was: the tab's own list says what is wrong.
  const load = useCallback(() => chaukidarJobs().then(setList).catch(() => {}), [])
  useEffect(() => { if (loads) load() }, [loads, load])
  if (!list.on) return null

  const cancel = async (job) => {
    if (!window.confirm(`Cancel "${job.title}"? Nothing more is done.`)) return
    try {
      onSay((await cancelChaukidar(job.number)).text)
    } catch (err) {
      onSay(`Could not cancel "${job.title}": ${err.message}`)
    }
    load()
  }
  const rows = finished ? [...list.jobs, ...list.ended] : list.jobs

  return (
    <section className="chaukidar">
      <div className="chaukidar__head">{countText(list.jobs)}</div>
      {rows.length > 0 && (
        <table className="devices tasks__table">
          <tbody>
            {rows.map(job => {
              const live = OPEN.includes(job.state)
              const shown = open === job.number
              return (
                <React.Fragment key={job.number}>
                  <tr className={live ? '' : 'tasks__row--dim'}>
                    <td className="tasks__title">
                      <strong>{job.title}</strong>
                      <span className="tasks__what" title={stepNow(job).then}>{thenText(stepNow(job))}</span>
                    </td>
                    <td className={live ? 'devices__on' : 'devices__off'}>{stateText(job)}</td>
                    <td>{live ? untilText(job.ends_at) : whenText(job.closed_at)}</td>
                    <td className="tasks__last">{live && job.looked_at ? `looked ${whenText(job.looked_at)}` : ''}</td>
                    <td className="files__actions">
                      <button className="devices__btn" onClick={() => setOpen(shown ? null : job.number)} aria-expanded={shown}>Story</button>
                      {live && <button className="devices__btn" onClick={() => cancel(job)}>Cancel</button>}
                    </td>
                  </tr>
                  {shown && <tr><td colSpan={5}><Story job={job} /></td></tr>}
                </React.Fragment>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}

/** What happened so far, line by line, and what the last look saw. */
function Story({ job }) {
  return (
    <ul className="tasks__runs">
      {(job.story || []).map((line, i) => <li key={i}>{whenText(line.at)} · {line.text}</li>)}
      {job.seen && <li>Seen last:<div className="tasks__output">{job.seen}</div></li>}
    </ul>
  )
}
