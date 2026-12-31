import React from 'react'
import Markdown from './Markdown.jsx'
import ProblemList from './ProblemList.jsx'
import { Mark } from './WorkStack.jsx'
import { cardLabel, activityLine } from '../lib/messages.js'
import { cardEnd, duration, sourceLabel } from '../lib/work.js'
import { downloadFile } from '../lib/filesApi.js'
import { roman } from '../lib/roman.js'

const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const PROMPT_STATUS = {
  open: 'waiting for you', sent: 'answer sent', invalid: 'answer did not fit',
  allowed: 'allowed', denied: 'denied', answered: 'answered', expired: 'expired',
}

// How Live took a line of his that was not for Nandi (lib/liveLog.js).
const LIVE_TAKEN = { ignored: 'not for Nandi', skip: 'skipped', error: 'not understood' }

/** One row of the grid: the time (or none), who, and the text. */
function Row({ ts, who, whoClass = '', textClass = '', children }) {
  return (
    <div className="tr">
      <time className="tr__time">{ts ? time(ts) : ''}</time>
      <b className={`tr__who${whoClass ? ` ${whoClass}` : ''}`}>{who}</b>
      <span className={`tr__text${textClass ? ` ${textClass}` : ''}`}>{children}</span>
    </div>
  )
}

function Attachments({ list }) {
  return (list || []).map((a, i) => (
    <button key={i} type="button" className="tr__tag tr__tag--link" title="Download"
      onClick={() => downloadFile(a.file_id, a.filename).catch(err => console.warn('[files] download failed', err))}>
      📎 {a.filename}
    </button>
  ))
}

/** This line was about the cards on the screen: no task, the brain's client control did it. */
const CardsTag = () => <span className="tr__via" title="About the cards on the screen">cards</span>

/** His line. */
function YouRow({ m, ts }) {
  return (
    <Row ts={ts} who="You" whoClass="tr__who--user" textClass="tr__text--user">
      {roman(m.text)}
      {m.live && <span className="tr__via" title="Said to Nandi Live">live</span>}
      {m.voice && <span className="tr__via" title="Said in voice mode">voice</span>}
      {m.cards && <CardsTag />}
      {m.history && <span className="tr__via" title="From an earlier visit (kept by Nandi)">earlier</span>}
      <Attachments list={m.attachments} />
    </Row>
  )
}

/** Her line: through Live, or the chat's reply (markdown; "Open" brings a long one back on the stage). */
function NandiRow({ m, ts, onOpen, note = '' }) {
  return (
    <Row ts={ts} who="Nandi">
      {m.live && <span className="tr__via tr__via--lead" title="Said through Nandi Live">live</span>}
      {m.voice && <span className="tr__via tr__via--lead" title="Said in voice mode">voice</span>}
      {m.history && <span className="tr__via tr__via--lead" title="From an earlier visit (kept by Nandi)">earlier</span>}
      {note && <span className="tr__via tr__via--lead">{note}</span>}
      {onOpen && m.id && !m.thinking && m.text && !m.live && (
        <button type="button" className="tr__open" onClick={() => onOpen(m)}
          title="Show this answer on the screen again">Open</button>
      )}
      {m.thinking ? <i className="msg__thinking">{m.progress || 'Thinking…'}</i>
        : m.live ? roman(m.text)
        : m.isError && !m.fromServer ? <span className="msg__error-text">{m.text}</span>
        : <div className={m.isError ? 'msg__error-text' : undefined}><Markdown>{m.text}</Markdown></div>}
      {m.errors?.length > 0 && <ProblemList errors={m.errors} />}
    </Row>
  )
}

/** One line of what a step gave back (the owner's choice: ✓ / ✗, how long, one short line). */
function resultLine(s) {
  switch (s.state) {
    case 'running': return 'running…'
    case 'failed': return s.error || s.result || 'failed'
    case 'stopped': return 'stopped by you'
    case 'unknown': return s.error || 'no word back'
    default: return s.result || 'done'
  }
}

/** The task card's steps: each call as the brain made it, its mark, its time and one result line. */
function Steps({ card }) {
  return (
    <div className="tr tr--steps">
      <time className="tr__time" />
      <b className="tr__who tr__who--card" title={sourceLabel(card.source)}>Steps</b>
      <ol className="tr__steps" aria-label="What Nandi did">
        {card.steps.map(s => (
          <li key={s.id} className={`trstep trstep--${s.state}`}>
            <Mark state={s.state} />
            <code className="trstep__call" title={s.call || s.title}>{s.call || s.title}</code>
            {s.state !== 'running' && s.ms != null && <span className="trstep__ms">{duration(s.ms)}</span>}
            <span className={`trstep__result trstep__result--${s.state}`} title={resultLine(s)}>{resultLine(s)}</span>
          </li>
        ))}
        <li className="trstep trstep__end">{card.state === 'running' ? (card.steps.length ? 'running' : 'thinking…') : cardEnd(card)}</li>
      </ol>
    </div>
  )
}

/** One exchange: his line, what Nandi did (the steps, the cards it asked, the jobs it ran), her line. */
function Turn({ t, onOpen }) {
  const you = t.you
  const nandi = t.nandi
  return (
    <section className={`turn turn--${t.source || 'chat'}`} aria-label="One exchange">
      {you && <YouRow m={you} ts={you.ts || t.ts} />}
      {t.command && (
        <Row who="Command" whoClass="tr__who--cmd" textClass="tr__text--cmd">
          <span title="What Nandi Live took from your words and sent to the brain">{roman(t.command)}</span>
        </Row>
      )}
      {t.card && <Steps card={t.card} />}
      {t.prompts.map(p => (
        <Row key={p.id} who={cardLabel(p)} whoClass="tr__who--card">
          {p.title || p.message} · {PROMPT_STATUS[p.status] || p.status}{p.by === 'voice' ? ' · by voice' : ''}
        </Row>
      ))}
      {t.jobs.map(a => <Row key={a.id} who={cardLabel(a)} whoClass="tr__who--card">{activityLine(a)}</Row>)}
      {(t.lines || []).map((l, i) => (
        <Row key={`line-${i}`} ts={l.ts} who="Nandi" textClass="tr__text--aside">
          {roman(l.text)}<span className="tr__via" title="Said through Nandi Live while it worked">live</span>
        </Row>
      ))}
      {t.pending && !t.card && !you && <Row who="You">…</Row>}
      {t.pending && !t.card && <Row who="Nandi"><i className="msg__thinking">Thinking…</i></Row>}
      {nandi && <NandiRow m={nandi} ts={nandi.ts} onOpen={onOpen} />}
      {t.shown && <NandiRow m={t.shown} onOpen={onOpen} note="shown" />}
      {!you && !t.card && !nandi && !t.pending && !t.prompts.length && !t.jobs.length && !t.shown && (
        <Row ts={t.ts} who="Nandi">(nothing kept)</Row>
      )}
    </section>
  )
}

/** A message that is a turn of its own. */
function Single({ m, ts, onOpen }) {
  if (m.role === 'live') {
    // A line Live heard or said that belongs to no task: room talk, a quick line, "Is that all?".
    const taken = m.who === 'you' && m.to !== 'nandi' ? LIVE_TAKEN[m.to] || m.to : ''
    return (
      <Row ts={ts} who={m.who === 'you' ? 'You' : 'Nandi'} whoClass={m.who === 'you' ? 'tr__who--user' : ''}
        textClass={`${m.who === 'you' ? 'tr__text--user' : ''}${taken ? ' tr__text--aside' : ''}`}>
        {roman(m.text)}
        <span className="tr__via" title="Heard or said through Nandi Live">live</span>
        {m.who === 'you' && m.what === 'screen' && <CardsTag />}
        {taken && <span className="tr__via">{taken}</span>}
      </Row>
    )
  }
  if (m.role === 'user') return <YouRow m={m} ts={ts} />
  if (m.role === 'ai') return <NandiRow m={m} ts={ts} onOpen={onOpen} />
  const what = m.role === 'prompt' ? `${m.title || m.message} · ${PROMPT_STATUS[m.status] || m.status}`
    : m.role === 'activity' ? activityLine(m)
    : m.text
  return (
    <Row ts={ts} who={cardLabel(m)} whoClass="tr__who--card">
      {/* A short notification only toasted: its card (and its thumbs) come up from here. */}
      {onOpen && m.role === 'notification' && m.id && (
        <button type="button" className="tr__open" onClick={() => onOpen(m)}
          title="Show this notification on the screen again">Open</button>
      )}
      {what}
    </Row>
  )
}

/**
 * The whole conversation in the console, turn by turn, the newest on top (lib/turns.js): what he
 * said, the command Live took from it (when it differs), what Nandi did for it — each tool call as
 * the brain made it, ✓ or ✗, how long, one line of what came back — and what she said. A line between turns. Live's lines are in it too, and the
 * recent conversation the brain keeps (marked "earlier"). Every answer and every notification has
 * "Open", which brings its card back on the stage (onOpen).
 */
export default function Transcript({ turns, onOpen }) {
  return (
    <div className="console__pane console__pane--turns">
      {turns.length === 0 && <div className="console__empty">Nothing said yet. Ctrl+L clears the conversation.</div>}
      {turns.map((t, i) => (
        <React.Fragment key={t.id}>
          {i > 0 && <hr className="tr__sep" />}
          {t.single ? <Single m={t.single} ts={t.ts} onOpen={onOpen} /> : <Turn t={t} onOpen={onOpen} />}
        </React.Fragment>
      ))}
    </div>
  )
}
