import React, { memo, useEffect, useState, useSyncExternalStore } from 'react'
import {
  cardEnd, cardPhase, cardTone, duration, progressLine, shownCards, sourceLabel, stepStopping, waitingPrompt,
} from '../lib/work.js'
import { answerRow, munshiView } from '../lib/munshiView.js'
import './WorkStack.css'

// While a card is up the stack redraws this often (timers, folding away).
const TICK_MS = 250

/**
 * What Nandi's brain is doing, as task cards (lib/work.js has the rules):
 * one card per task — a command said to Live, typed, or a scheduled run —
 * with its steps as they start and end: a running ring, then a ✓ that draws
 * itself, a ✗ with the reason, ■ when stopped. Under each step's title, the
 * call the brain made — `tool(arguments)`, secrets masked — so he sees how
 * Nandi thinks; what came back is in the console's Transcript, not here.
 * Stop on the card stops the whole
 * task; the small ■ on a running step stops only that step. A card folds away a
 * few seconds after it ends (longer after a failure) and is kept in the
 * console's Activity tab.
 *
 * In the middle (`placement` 'middle') up to three cards; older running ones and
 * the commands Live has not sent yet are pills under them. In the dock
 * (`placement` 'dock', windows on the stage — an Allow card is one) each task is
 * one line, and a task waiting on an open card says so there.
 *
 * Props:
 *   work        lib/work.js state
 *   prompts     the screen's prompt messages: a task waiting on an open card says so
 *   activities  the screen's job cards (MCP progress lines) for a running step's latest line
 *   live        the Live client (lib/live.js) or null: Live's own waiting commands, the spoken
 *               answer of a finished Live task, and, with a brain without Munshi, "say allow" while
 *               Live is awake and hands spoken answers to the brain (its state's `door`)
 *   onStop(requestId, stepId?)
 *   onShown(bool)  cards are up (ChatView moves the globe aside)
 */
function WorkStack({ work, prompts, activities, live, placement = 'middle', onStop, onShown }) {
  const [now, setNow] = useState(Date.now())
  const liveState = useLive(live)
  const { cards, more } = shownCards(work, now)
  const waiting = placement === 'middle' ? liveWaiting(liveState) : []
  const up = cards.length > 0

  useEffect(() => {
    if (!up) return undefined
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [up])
  // A frame just arrived: the clock is read again, so a new card does not wait for the tick.
  useEffect(() => { setNow(Date.now()) }, [work])
  useEffect(() => { onShown?.(up) }, [up, onShown])
  useEffect(() => () => onShown?.(false), [onShown])

  if (!up) return null
  const byVoice = !!(liveState && liveState.on && liveState.listening && !liveState.asleep && liveState.door)
  const liveTasks = liveState ? liveState.tasks : []

  if (placement === 'dock') {
    return (
      <div className="work-dock" aria-label="What Nandi is doing">
        {[...cards, ...more].map(c => (
          <DockLine key={c.id} card={c} now={now} onStop={onStop} needs={!!waitingPrompt(c, prompts)} />
        ))}
      </div>
    )
  }
  return (
    <section className="work-stack" aria-label="What Nandi is doing">
      {cards.map(c => (
        <WorkCard key={c.id} card={c} now={now} onStop={onStop}
          waitingOn={waitingPrompt(c, prompts)} line={progressLine(c, activities)}
          answer={liveAnswer(c, liveTasks)} voice={byVoice} />
      ))}
      {(more.length > 0 || waiting.length > 0) && (
        <div className="work-pills">
          {more.map(c => (
            <span key={c.id} className={`wpill wpill--${cardTone(c)}`} title={c.title}>
              <Mark state={c.state === 'done' ? toneMark(cardTone(c)) : 'running'} />
              <span className="wpill__text">{c.title}</span>
            </span>
          ))}
          {waiting.map(t => (
            <span key={t.id} className="wpill wpill--next" title="Said to Live: starts when the task before it ends">
              <span className="wpill__next">Next</span>
              <span className="wpill__text">{t.text}</span>
            </span>
          ))}
        </div>
      )}
    </section>
  )
}

export default memo(WorkStack)

/**
 * One task card. `still`: a finished card in the console (no animation, no Stop, no timer tick).
 * `hold`: inside the Nandi box (TalkWindow), where the box folds as a whole: the card never
 * folds by itself.
 */
export const WorkCard = memo(function WorkCard({ card, now = Date.now(), onStop, waitingOn = null, line = '', answer = '', voice = false, still = false, hold = false }) {
  const tone = cardTone(card)
  const phase = still ? 'still' : hold ? (card.state === 'done' ? 'up' : 'running') : cardPhase(card, now)
  const running = card.state === 'running'
  const took = running ? duration(Math.max(0, now - card.startedAt)) : card.endedAt ? duration(card.endedAt - card.startedAt) : ''
  const stopping = tone === 'stopping'
  return (
    <article className={`wcard wcard--${tone}${phase === 'leaving' ? ' wcard--leaving' : ''}${still ? ' wcard--still' : ''}`}
      aria-label={`${card.title}: ${running ? 'running' : cardEnd(card)}`}>
      <div className="wcard__bar" aria-hidden="true"><i /></div>
      <header className="wcard__head">
        <SourceIcon source={card.source} />
        <h3 className="wcard__title" title={card.title}>{card.title}</h3>
        {took && <span className="wcard__time">{took}</span>}
        {running && card.canStop && !still && (
          <button type="button" className="wcard__stop" onClick={() => onStop?.(card.id)} disabled={stopping}
            title={card.source === 'scheduled' ? 'Stop what this run is doing on a device' : 'Stop this task (or say “stop …”)'}>
            {stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
      </header>
      {card.words && !hold && <p className="wcard__words" title="What you said">“{card.words}”</p>}

      {card.steps.length > 0 && (
        <ol className="wcard__steps">
          {card.steps.map(s => {
            const halting = stepStopping(card, s)
            return (
              <li key={s.id} className={`wstep wstep--${s.state}${halting ? ' wstep--halting' : ''}`}>
                <Mark state={s.state} />
                <span className="wstep__body">
                  <span className="wstep__title">{s.title}</span>
                  {s.call && <code className="wstep__call" title={s.call}>{s.call}</code>}
                  {s.state === 'running' && line && <span className="wstep__line">{line}</span>}
                  {s.state === 'running' && halting && <span className="wstep__line">Stopping…</span>}
                  {s.error && (s.state === 'failed' || s.state === 'unknown') && <span className="wstep__why">{s.error}</span>}
                </span>
                {s.state !== 'running' && s.ms != null && <span className="wstep__ms">{duration(s.ms)}</span>}
                {s.state === 'running' && s.canStop && !halting && !still && running && (
                  <button type="button" className="wstep__stop" onClick={() => onStop?.(card.id, s.id)}
                    title="Stop only this step" aria-label={`Stop ${s.title}`}>
                    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1.5" /></svg>
                  </button>
                )}
              </li>
            )
          })}
        </ol>
      )}
      {running && card.steps.length === 0 && (
        <p className="wcard__thinking"><span className="wcard__dots" aria-hidden="true"><i /><i /><i /></span>Thinking</p>
      )}

      {waitingOn && !still && <Needs msg={waitingOn} voice={voice} />}

      {!running && (
        <footer className={`wcard__end wcard__end--${tone}`} aria-live="polite">
          <span>{cardEnd(card)}</span>
          {answer && <q className="wcard__said">{answer}</q>}
        </footer>
      )}
    </article>
  )
})

/** The open card this task waits on: how to answer it, or what Munshi is doing about it right now. */
function Needs({ msg, voice }) {
  const view = useSyncExternalStore(munshiView.subscribe, munshiView.get)
  return (
    <p className="wcard__needs" role="status">
      <span className="wcard__needs-dot" aria-hidden="true" />
      {voice || view.on ? `Needs you · ${answerRow(msg, view).text}` : 'Needs your OK on the card'}
    </p>
  )
}

function DockLine({ card, now, onStop, needs = false }) {
  const tone = cardTone(card)
  const running = card.state === 'running'
  const current = [...card.steps].reverse().find(s => s.state === 'running')
  const waits = running && needs
  return (
    <div className={`wdock wdock--${tone}${waits ? ' wdock--needs' : ''}${cardPhase(card, now) === 'leaving' ? ' wdock--leaving' : ''}`} role="status">
      {waits ? <span className="wcard__needs-dot" aria-hidden="true" /> : <Mark state={running ? 'running' : toneMark(tone)} />}
      <span className="wdock__text"><b>{card.title}</b></span>
      {waits ? <span className="wdock__state wdock__state--needs">needs your OK</span>
        : running && current ? <span className="wdock__state">{current.title}</span>
          : !running ? <span className={`wdock__state wdock__state--${tone}`}>{cardEnd(card)}</span> : null}
      <span className="wdock__trail" aria-hidden="true">
        {card.steps.slice(-8).map(s => <i key={s.id} className={`wdock__pip wdock__pip--${s.state}`} />)}
      </span>
      {running && card.canStop && (
        <button type="button" className="wdock__stop" onClick={() => onStop?.(card.id)} disabled={tone === 'stopping'}>
          {tone === 'stopping' ? 'Stopping…' : 'Stop'}
        </button>
      )}
    </div>
  )
}

/** A step's mark: a turning ring, a ✓ that draws itself, a ✗, a ■, or a ?. (The Transcript uses it too.) */
export function Mark({ state }) {
  if (state === 'running') return <span className="wmark wmark--running" aria-label="running" />
  return (
    <span className={`wmark wmark--${state}`} aria-label={state}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle className="wmark__ring" cx="10" cy="10" r="8.6" />
        {state === 'ok' && <path className="wmark__draw" d="M6.1 10.4l2.6 2.6 5.3-5.6" />}
        {state === 'failed' && <path className="wmark__draw" d="M7.2 7.2l5.6 5.6M12.8 7.2l-5.6 5.6" />}
        {state === 'stopped' && <rect className="wmark__fill" x="7" y="7" width="6" height="6" rx="1.2" />}
        {state === 'unknown' && <path className="wmark__draw" d="M8 8.1a2.1 2.1 0 1 1 2.9 1.9c-.6.3-.9.7-.9 1.3M10 13.6v.1" />}
      </svg>
    </span>
  )
}

const toneMark = (tone) => ({ ok: 'ok', partial: 'failed', failed: 'failed', stopped: 'stopped' }[tone] || 'unknown')

function SourceIcon({ source }) {
  const label = sourceLabel(source)
  const path = {
    live: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v3',
    voice: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v3',
    chat: 'M4 6h16v9H8l-4 3zM8 10h8',
    scheduled: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  }[source] || 'M4 6h16v9H8l-4 3z'
  return (
    <span className={`wcard__src wcard__src--${source}`} title={label} aria-label={label}>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
    </span>
  )
}

/** What Live said for a finished task of its own (its id is the brain's request id). */
function liveAnswer(card, tasks) {
  if (card.source !== 'live' || card.state !== 'done') return ''
  const t = (tasks || []).find(x => x && x.id === card.id)
  const said = t && (t.answer || t.shown)
  return said ? String(said).slice(0, 220) : ''
}

/** Commands said to Live that it has not sent to the brain yet (it sends one at a time). */
function liveWaiting(s) {
  if (!s || !s.on) return []
  return (s.tasks || []).filter(t => t && t.status === 'waiting').slice(0, 3)
}

/** Live's state, followed while this stack is mounted (null without Live). */
function useLive(client) {
  const [s, setS] = useState(() => (client ? client.getState() : null))
  useEffect(() => {
    if (!client) return undefined
    setS(client.getState())
    return client.subscribe(setS)
  }, [client])
  return s
}
