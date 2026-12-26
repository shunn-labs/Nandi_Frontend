import React, { useState } from 'react'
import { byText, outcomeText, usePromptClock } from './PromptCard.jsx'
import { skipped } from '../lib/messages.js'
import AnswerRow from './AnswerRow.jsx'
import { clock } from './PlanCard.jsx'
import './PlanCard.css'
import './MemoryPlanCard.css'
import './JobPlanCard.css'

/**
 * The plan of a long job, waiting for his yes: nothing runs before it. The brain's planner
 * (claude_engine/longplan.py) looked around, maybe asked him something, and sends an ordinary form prompt
 * with one optional field, `skip` (the steps to leave out), plus `job_plan`, so an older screen still gets
 * the numbered lines and the field.
 *
 *   Start    runs the ticked steps    → accept {skip: "2,3"}  (empty: every step)
 *   Cancel   drops the job            → decline
 *   Change   his words                → change {change: "…"}; the brain plans again, sends a new card and
 *            closes this one ("changed")
 *   Words    the same, said to Nandi or typed in the chat: "start", "leave out 2", "no", or what to change
 *
 * msg: a prompt message (lib/messages.js promptMessage) whose `jobPlan` is set (jobPlanOf).
 * onAnswer(id, 'accept' | 'decline' | 'change', content)
 */
export default function JobPlanCard({ msg, onAnswer }) {
  const plan = msg.jobPlan
  const { left, expired, live } = usePromptClock(msg, msg.hasExpiry)
  const [kept, setKept] = useState(() => new Set(plan.steps.map((s) => s.n)))
  const [choice, setChoice] = useState('')         // 'start' | 'cancel' | 'change', once tapped here
  const [draft, setDraft] = useState('')

  const toggle = (n) => {
    if (!live) return
    setKept((prev) => {
      const next = new Set(prev)
      if (next.has(n)) next.delete(n)
      else next.add(n)
      return next
    })
  }
  const answer = (what, action, content) => {
    if (!live) return
    setChoice(what)
    onAnswer(msg.id, action, content)
  }
  const sendChange = (e) => {
    e.preventDefault()
    const change = draft.trim()
    if (change) answer('change', 'change', { change })
  }

  const all = kept.size === plan.steps.length
  const nothing = plan.steps.length > 0 && kept.size === 0

  return (
    <div className={`prompt-card plan-card job-plan ${live ? '' : 'prompt-card--done'}`}>
      <div className="prompt-card__head">
        <span>{plan.revision > 1 ? `Changed plan · ${plan.revision}` : 'Plan of a long job'}</span>
        {live && left != null && <span className="prompt-card__timer">{clock(left)}</span>}
      </div>
      <div className="plan-card__title">{plan.title || msg.title}</div>

      {plan.steps.length > 0 ? (
        <ol className="plan-card__steps">
          {plan.steps.map((s) => {
            const on = kept.has(s.n)
            return (
              <li key={s.n} className={on ? '' : 'memory-plan__step--off'}>
                <label className="job-plan__row">
                  <input type="checkbox" checked={on} disabled={!live} onChange={() => toggle(s.n)}
                    aria-label={`Step ${s.n}: ${s.line}`} />
                  <span className="plan-card__n">{s.n}</span>
                  <span className="plan-card__action">{s.line}</span>
                  <span className={`job-plan__effort job-plan__effort--${s.effort}`} title="How hard this step thinks">{s.effort}</span>
                  {s.uses && <span className="job-plan__uses">{s.uses}</span>}
                </label>
              </li>
            )
          })}
        </ol>
      ) : (
        msg.message && <div className="prompt-card__what">{msg.message}</div>
      )}

      {plan.found.length > 0 && <Note head="Found so far" lines={plan.found} />}
      {plan.assumptions.length > 0 && <Note head="I take it that" lines={plan.assumptions} />}
      {plan.left_out.length > 0 && (
        <Note head="Left for you" kind="needs" lines={plan.left_out.map((l) => (l.why ? `${l.text}: ${l.why}` : l.text))} />
      )}
      <div className="plan-card__about">{about(plan)}</div>
      {live && <AnswerRow msg={msg} />}
      {msg.status === 'invalid' && <div className="prompt-card__why">That answer doesn't fit — try again.</div>}

      {live && (
        <>
          <div className="prompt-card__actions">
            <button className="prompt-card__btn prompt-card__btn--deny" onClick={() => answer('cancel', 'decline', {})}>Cancel</button>
            <button className="prompt-card__btn plan-card__approve" disabled={nothing}
              onClick={() => answer('start', 'accept', { skip: skipped(plan.steps, kept) })}>
              {all ? 'Start' : `Start ${kept.size} of ${plan.steps.length}`}
            </button>
          </div>
          {msg.canChange && (
            <form className="prompt-card__reply plan-card__change" onSubmit={sendChange}>
              <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500}
                placeholder="Change something, or add an idea…" aria-label="Change the plan" />
              <button className="prompt-card__btn" type="submit" disabled={!draft.trim()}>Change</button>
            </form>
          )}
        </>
      )}

      {!live && (
        <div className="prompt-card__outcome">
          {planOutcome(msg.status, choice, expired)}
          {!expired && <span className="prompt-card__by">{byText(msg.by)}</span>}
        </div>
      )}
    </div>
  )
}

const Note = ({ head, lines, kind }) => (
  <div className={`plan-card__note${kind ? ` plan-card__note--${kind}` : ''}`}>
    <div className="plan-card__note-head">{head}</div>
    <ul>{lines.map((t, i) => <li key={i}>{t}</li>)}</ul>
  </div>
)

const money = (usd) => `$${usd.toFixed(2)}`

/** "Full report · about $0.30, asks you at $0.50" */
function about(plan) {
  const cost = plan.cost ? `about ${money(plan.cost)}${plan.limit ? `, asks you at ${money(plan.limit)}` : ''}` : ''
  return [plan.size === 'big' ? 'Full report' : 'Short answer', cost].filter(Boolean).join(' · ')
}

function planOutcome(status, choice, expired) {
  if (expired) return 'No answer yet: the plan waits in Dak. Nothing has run.'
  switch (status) {
    case 'sent': return choice === 'cancel' ? 'Cancelling…' : choice === 'change' ? 'Changing the plan…' : 'Starting…'
    case 'answered': return '✓ Started'
    case 'denied': return 'Cancelled: nothing was done.'
    case 'changed': return 'Changed: a new plan is coming.'
    case 'expired': return 'No answer: the plan waits in Dak. Nothing has run.'
    case 'closed': return 'Closed.'
    default: return outcomeText(status)
  }
}
