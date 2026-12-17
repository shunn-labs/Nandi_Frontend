import React, { useEffect, useRef } from 'react'
import Markdown from './Markdown.jsx'
import ProblemList from './ProblemList.jsx'
import { cardLabel, activityLine } from '../lib/messages.js'
import { downloadFile } from '../lib/filesApi.js'

// Closer to the bottom than this counts as "following the conversation".
const FOLLOW_THRESHOLD_PX = 80

const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const PROMPT_STATUS = {
  open: 'waiting for you', sent: 'answer sent', invalid: 'answer did not fit',
  allowed: 'allowed', denied: 'denied', answered: 'answered', expired: 'expired',
}

// How Live took a line of his that was not for Nandi (lib/liveLog.js).
const LIVE_TAKEN = { ignored: 'not for Nandi', skip: 'skipped', error: 'not understood' }

function Line({ m, onOpen }) {
  if (m.role === 'live') {
    // A line Live heard or said (Nandi Live): the screen showed it for a moment, kept here.
    const taken = m.who === 'you' && m.to !== 'nandi' ? LIVE_TAKEN[m.to] || m.to : ''
    return (
      <>
        <b className={`tr__who${m.who === 'you' ? ' tr__who--user' : ''}`}>{m.who === 'you' ? 'You' : 'Nandi'}</b>
        <span className={`tr__text${m.who === 'you' ? ' tr__text--user' : ''}${taken ? ' tr__text--aside' : ''}`}>
          {m.text}
          <span className="tr__via" title="Heard or said through Nandi Live">live</span>
          {taken && <span className="tr__via">{taken}</span>}
        </span>
      </>
    )
  }
  if (m.role === 'user') {
    return (
      <>
        <b className="tr__who tr__who--user">You</b>
        <span className="tr__text tr__text--user">
          {m.text}
          {m.voice && <span className="tr__via" title="Said in voice mode">voice</span>}
          {m.history && <span className="tr__via" title="From an earlier visit (kept by Nandi)">earlier</span>}
          {m.attachments?.map((a, i) => (
            <button key={i} type="button" className="tr__tag tr__tag--link" title="Download"
              onClick={() => downloadFile(a.file_id, a.filename).catch(err => console.warn('[files] download failed', err))}>
              📎 {a.filename}
            </button>
          ))}
        </span>
      </>
    )
  }
  if (m.role === 'ai') {
    return (
      <>
        <b className="tr__who">Nandi</b>
        <span className="tr__text">
          {m.voice && <span className="tr__via tr__via--lead" title="Said in voice mode">voice</span>}
          {m.history && <span className="tr__via tr__via--lead" title="From an earlier visit (kept by Nandi)">earlier</span>}
          {onOpen && m.id && !m.thinking && m.text && (
            <button type="button" className="tr__open" onClick={() => onOpen(m)}
              title="Show this answer on the screen again">Open</button>
          )}
          {m.thinking ? <i className="msg__thinking">{m.progress || 'Thinking…'}</i>
            : m.isError && !m.fromServer ? <span className="msg__error-text">{m.text}</span>
            : <div className={m.isError ? 'msg__error-text' : undefined}><Markdown>{m.text}</Markdown></div>}
          {m.errors?.length > 0 && <ProblemList errors={m.errors} />}
        </span>
      </>
    )
  }
  const what = m.role === 'prompt' ? `${m.title || m.message} · ${PROMPT_STATUS[m.status] || m.status}`
    : m.role === 'activity' ? activityLine(m)
    : m.text
  return (
    <>
      <b className="tr__who tr__who--card">{cardLabel(m)}</b>
      <span className="tr__text">
        {/* A short notification only toasted: its card (and its thumbs) come up from here. */}
        {onOpen && m.role === 'notification' && m.id && (
          <button type="button" className="tr__open" onClick={() => onOpen(m)}
            title="Show this notification on the screen again">Open</button>
        )}
        {what}
      </span>
    </>
  )
}

/**
 * The whole conversation, as a log in the console — including the recent
 * conversation the brain keeps (marked "earlier"). Every answer and every
 * notification has "Open", which brings its card back on the stage (onOpen).
 */
export default function Transcript({ messages, onOpen }) {
  const ref = useRef(null)
  const followRef = useRef(true)

  useEffect(() => {
    const el = ref.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [messages])

  const onScroll = () => {
    const el = ref.current
    followRef.current = el.scrollHeight - el.clientHeight - el.scrollTop < FOLLOW_THRESHOLD_PX
  }

  return (
    <div className="console__pane" ref={ref} onScroll={onScroll}>
      {messages.length === 0 && <div className="console__empty">Nothing said yet. Ctrl+L clears the conversation.</div>}
      {messages.map((m, i) => (
        <div key={m.id || `${m.role}-${m.ts}-${i}`} className="tr">
          <time className="tr__time">{time(m.ts)}</time>
          <Line m={m} onOpen={onOpen} />
        </div>
      ))}
    </div>
  )
}
