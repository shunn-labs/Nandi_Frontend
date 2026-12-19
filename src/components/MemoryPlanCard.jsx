import React, { useState } from 'react'
import { byText, outcomeText, usePromptClock } from './PromptCard.jsx'
import { memorySkip, voiceHint } from '../lib/messages.js'
import './PlanCard.css'
import './MemoryPlanCard.css'

const STORE_LABEL = {
  lesson: 'Lesson', habit: 'Habit', fact: 'Fact', profile: 'Who you are', name: 'Name', mydata: 'My data', other: 'Other',
}

/**
 * "Remember this?" — where Nandi plans to keep what you asked it to remember. The brain's memory
 * planner (manager/memory/planner.py) sends an ordinary form prompt with one optional field, `skip`
 * (the step numbers to leave out), plus `memory_plan`, so an older screen still gets the numbered
 * lines and the field.
 *
 *   Approve  saves the ticked steps   → accept {skip: "2,3"}  (empty: every step)
 *   Cancel   saves nothing            → decline
 *   Change   is a chat message ("Change the memory plan: …"); the brain plans again, sends a new
 *            card and closes this one ("changed")
 *   Words    the same, said to Nandi or typed in the chat (the brain's card door): "yes", "save all",
 *            "leave out 2", "no", or what to change
 *
 * msg: a prompt message (lib/messages.js promptMessage) whose `memoryPlan` is set:
 *      { ref, revision, title, steps: [{n, store, line, replaces}], known, cant_do }
 * onAnswer(id, 'accept' | 'decline', content)
 * onChange(text)
 */
export default function MemoryPlanCard({ msg, onAnswer, onChange }) {
  const plan = msg.memoryPlan
  const { left, expired, live } = usePromptClock(msg, msg.hasExpiry)
  const [kept, setKept] = useState(() => new Set(plan.steps.map((s) => s.n)))
  const [choice, setChoice] = useState('')         // 'approve' | 'cancel', once tapped here
  const [draft, setDraft] = useState('')
  const [asked, setAsked] = useState('')

  const toggle = (n) => {
    if (!live) return
    setKept((prev) => {
      const next = new Set(prev)
      if (next.has(n)) next.delete(n)
      else next.add(n)
      return next
    })
  }
  const approve = () => {
    if (!live || kept.size === 0) return
    setChoice('approve')
    onAnswer(msg.id, 'accept', { skip: memorySkip(plan.steps, kept) })
  }
  const cancel = () => {
    if (!live) return
    setChoice('cancel')
    onAnswer(msg.id, 'decline', {})
  }
  const sendChange = (e) => {
    e.preventDefault()
    const text = draft.trim()
    if (!live || !text) return
    onChange(text)
    setAsked(text)
    setDraft('')
  }

  // The brain's title says where things go ("Remember: 1 lesson, 1 name?"); an older brain sends none.
  const head = msg.title || (plan.revision > 1 ? `Changed memory plan · revision ${plan.revision}` : 'Remember this?')
  const saving = kept.size === plan.steps.length ? 'Save all' : `Save ${kept.size} of ${plan.steps.length}`

  return (
    <div className={`prompt-card plan-card memory-plan ${live ? '' : 'prompt-card--done'}`}>
      <div className="prompt-card__head">
        <span>{head}{plan.ref ? ` · ${plan.ref}` : ''}</span>
        {live && left != null && <span className="prompt-card__timer">{clock(left)}</span>}
      </div>
      {plan.title && <div className="plan-card__title">{plan.title}</div>}

      {plan.steps.length > 0 ? (
        <ol className="plan-card__steps memory-plan__steps">
          {plan.steps.map((s) => {
            const on = kept.has(s.n)
            return (
              <li key={s.n} className={`memory-plan__step${on ? '' : ' memory-plan__step--off'}`}>
                <label className="memory-plan__row">
                  <input type="checkbox" checked={on} disabled={!live} onChange={() => toggle(s.n)}
                    aria-label={`Step ${s.n}: ${s.line}`} />
                  <span className="plan-card__n">{s.n}</span>
                  <span className={`memory-plan__store memory-plan__store--${s.store}`}>{STORE_LABEL[s.store]}</span>
                  <span className="plan-card__action">
                    {s.line}
                    {s.replaces && <span className="memory-plan__replaces"> · replaces {s.replaces}</span>}
                  </span>
                </label>
              </li>
            )
          })}
        </ol>
      ) : (
        msg.message && <div className="prompt-card__what">{msg.message}</div>
      )}

      {plan.known.length > 0 && (
        <div className="plan-card__note">
          <div className="plan-card__note-head">Already known</div>
          <ul>{plan.known.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </div>
      )}
      {plan.cant_do.length > 0 && (
        <div className="plan-card__note plan-card__note--cant">
          <div className="plan-card__note-head">Can't do</div>
          <ul>{plan.cant_do.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </div>
      )}
      {live && <div className="plan-card__about">Nothing is saved until you approve.</div>}
      {live && (
        <div className="prompt-card__voice">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v3" />
          </svg>
          {voiceHint(msg)}
        </div>
      )}
      {msg.status === 'invalid' && <div className="prompt-card__why">That answer doesn't fit — try again.</div>}

      {live && (
        <>
          <div className="prompt-card__actions">
            <button className="prompt-card__btn prompt-card__btn--deny" onClick={cancel}>Cancel</button>
            <button className="prompt-card__btn plan-card__approve" onClick={approve} disabled={kept.size === 0}>
              {saving}
            </button>
          </div>
          <form className="prompt-card__reply plan-card__change" onSubmit={sendChange}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500}
              placeholder="Change something…" aria-label="Change the memory plan" />
            <button className="prompt-card__btn" type="submit" disabled={!draft.trim()}>Send</button>
          </form>
          {asked && <div className="plan-card__asked">Asked for a change: “{asked}”. A new plan will replace this one.</div>}
        </>
      )}

      {!live && (
        <div className="prompt-card__outcome">
          {memoryOutcome(msg.status, choice, expired, kept, plan)}
          {!expired && <span className="prompt-card__by">{byText(msg.by)}</span>}
        </div>
      )}
    </div>
  )
}

/** 42s, 12:05: the card waits up to 30 minutes. */
function clock(seconds) {
  if (seconds < 60) return `${seconds}s`
  const pad = (n) => String(n).padStart(2, '0')
  return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`
}

function memoryOutcome(status, choice, expired, kept, plan) {
  if (expired) return 'No answer in time: nothing was saved.'
  switch (status) {
    case 'sent': return choice === 'cancel' ? 'Cancelling…' : 'Saving…'
    case 'answered':
      if (choice === 'approve') {
        return kept.size === plan.steps.length ? '✓ Approved: saving every step.'
          : `✓ Approved: saving ${kept.size} of ${plan.steps.length} steps.`
      }
      if (choice === 'cancel') return 'Cancelled: nothing was saved.'
      return '✓ Approved'
    case 'denied': return 'Cancelled: nothing was saved.'
    case 'changed': return 'Changed — a new plan is coming.'
    case 'closed': return 'Closed: answered by voice or chat, or replaced by a new plan.'
    default: return outcomeText(status)
  }
}
