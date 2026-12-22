import React, { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CORE_STATES } from './Core.jsx'
import Markdown from './Markdown.jsx'
import { WorkCard } from './WorkStack.jsx'
import { progressLine, waitingPrompt } from '../lib/work.js'
import { cardLabel, firstSentence } from '../lib/messages.js'
import './TalkWindow.css'

// While the box is up it redraws this often (the cards' clocks).
const TICK_MS = 250
// Closer to the top than this counts as following the conversation (the newest turn is on top).
const FOLLOW_PX = 60

const PROMPT_STATUS = {
  open: 'waiting for you', sent: 'answer sent', invalid: 'answer did not fit',
  allowed: 'allowed', denied: 'denied', answered: 'answered', expired: 'expired',
}

/**
 * The Nandi box: one conversation in one panel, pinned to the top right of the screen
 * (ChatView's .talk-dock). The newest exchange is on top and the earlier ones move down under it;
 * the panel scrolls, and stays on the newest unless he scrolled down to read. Each exchange shows
 * his words, the command Nandi took from them (when it differs), the task card with each tool call
 * and its arguments as they run (lib/work.js), and Nandi's words. It folds after the owner's quiet
 * time (lib/talkBox.js), and the next command opens a fresh one. The globe stays where it is and
 * what he is saying right now shows above the typing box (Captions.jsx LiveWords), not here.
 *
 * It reads its data from a small store ChatView writes (createTalkStore), so ChatView's other
 * changes do not re-render it for every step or tick. The store holds:
 *   turns        lib/turns.js boxTurns (newest first)
 *   prompts, activities, voice, onStop     for the cards (as WorkStack passes them)
 *   coreState    what Nandi is doing (the header's label)
 *   onDismiss    the ✕
 */
function TalkWindow({ store, leaving = false }) {
  const d = useSyncExternalStore(store.subscribe, store.get)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [])

  // The column stays on the newest exchange (the top) unless he scrolled down to read (checked
  // after every render: a card grows with its steps and its "needs your OK" line).
  const colRef = useRef(null)
  const followRef = useRef(true)
  useEffect(() => {
    const el = colRef.current
    if (el && followRef.current && el.scrollTop !== 0) el.scrollTop = 0
  })
  const onScroll = () => {
    const el = colRef.current
    if (el) followRef.current = el.scrollTop < FOLLOW_PX
  }

  const label = (CORE_STATES[d.coreState] || CORE_STATES.idle).label
  return (
    <div className={`talk${leaving ? ' talk--leaving' : ''}`} role="log" aria-label="Nandi, this conversation">
      <header className="talk__head">
        <i className={`talk__dot talk__dot--${d.coreState || 'idle'}`} aria-hidden="true" />
        <h2 className="talk__title">Nandi</h2>
        <span className="talk__state">{label}</span>
        <button type="button" className="talk__close" onClick={d.onDismiss} title="Close (it comes back when the conversation moves)"
          aria-label="Close the conversation box">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div className="talk__col" ref={colRef} onScroll={onScroll}>
        {d.turns.map((t, i) => <TalkTurn key={t.id} t={t} d={d} now={now} newest={i === 0} />)}
        {!d.turns.length && <p className="talk__empty">{label}</p>}
      </div>
    </div>
  )
}

export default memo(TalkWindow)

/**
 * One command in the box, as one card: the command Nandi sent to the brain (his words, small, under
 * it when they differ), the tools as they run with their arguments and ✓ / ✗, any Allow card it asked,
 * then Nandi: what she said while working ("On it…") and her reply.
 */
function TalkTurn({ t, d, now, newest }) {
  if (t.single) {
    const l = t.single
    return (
      <div className={`talk__turn talk__turn--single${newest ? ' talk__turn--newest' : ''}`}>
        {l.who === 'nandi'
          ? <p className="talk__nandi talk__nandi--short">{l.text}</p>
          : <p className="talk__you talk__you--aside">{l.text}</p>}
      </div>
    )
  }
  const nandi = t.nandi
  const long = !!(nandi && nandi.panel && !nandi.live)
  const command = t.command || (t.you && t.you.text) || ''
  const heard = t.command && t.you ? t.you.text : ''
  const lines = (t.lines || []).filter(l => l.text && !(nandi && nandi.text && nandi.text.includes(l.text)))
  return (
    <div className={`talk__turn${newest ? ' talk__turn--newest' : ''}`}>
      {command && (
        <div className="talk__ask">
          <span className="talk__tag talk__tag--cmd" title="What Nandi sent to the brain">Command</span>
          <p className="talk__cmd">{command}</p>
          {heard && <p className="talk__heard" title="What you said">“{heard}”</p>}
        </div>
      )}
      {t.card && (
        <WorkCard card={t.card} now={now} onStop={d.onStop} waitingOn={waitingPrompt(t.card, d.prompts)}
          line={progressLine(t.card, d.activities)} voice={d.voice} hold />
      )}
      {t.prompts.filter(p => !['open', 'sent', 'invalid'].includes(p.status)).map(p => (
        <p key={p.id} className="talk__card">{cardLabel(p)} · {p.title || p.message} · {PROMPT_STATUS[p.status] || p.status}</p>
      ))}
      {t.pending && !t.card && (
        <p className="talk__thinking"><span className="wcard__dots" aria-hidden="true"><i /><i /><i /></span>Thinking</p>
      )}
      {(nandi || lines.length > 0) && (
        <div className="talk__reply">
          <span className="talk__tag talk__tag--nandi">Nandi</span>
          {lines.map((l, i) => <p key={i} className="talk__aside">{l.text}</p>)}
          {nandi && (
            <div className={`talk__nandi${nandi.isError ? ' talk__nandi--error' : ''}`}>
              {nandi.thinking ? <i className="msg__thinking">{nandi.progress || 'Thinking…'}</i>
                : long ? <>{nandi.spoken || firstSentence(plain(nandi.text), 200)} <span className="talk__note">the whole answer is in its window</span></>
                : nandi.live ? nandi.text
                : <Markdown>{nandi.text}</Markdown>}
            </div>
          )}
        </div>
      )}
      {!nandi && t.shown && <p className="talk__card">Shown in its window</p>}
    </div>
  )
}

/** A long answer's text without its markdown furniture (tables, headings, code), for one line of it. */
function plain(text) {
  return String(text || '')
    .split('\n').filter(l => !/^\s*\|/.test(l) && !/^\s*[-:| ]+$/.test(l)).join(' ')
    .replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>]+/g, '').replace(/\s+/g, ' ').trim()
}

/** A tiny store for the box's data: ChatView writes it, the box reads it. */
export function createTalkStore(initial) {
  let value = initial
  const subs = new Set()
  return {
    get: () => value,
    set: (v) => {
      if (v === value) return
      value = v
      for (const fn of [...subs]) fn()
    },
    subscribe: (fn) => {
      subs.add(fn)
      return () => { subs.delete(fn) }
    },
  }
}
