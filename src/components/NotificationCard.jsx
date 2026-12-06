import React, { useState } from 'react'
import Markdown from './Markdown.jsx'
import Feedback from './Feedback.jsx'
import { deliverFile } from '../lib/filesApi.js'
import { getClientId } from '../lib/clientId.js'
import { talkOutcomeText } from '../lib/talk.js'

/**
 * A notification Nandi sent on its own — a reminder, a scheduled task's
 * result — as a card. Files it came with are opened by asking the brain to
 * show them on this screen (they arrive as a frame or file card).
 *
 * onFeedback(msg, verdict, note) → bool: optional; with it the card ends in a
 * thumbs-up / thumbs-down about this notification (msg.feedback = what was sent).
 *
 * Talk mode: a card Nandi also says out loud somewhere (msg.talkId) has a
 * "Got it" button — onTalkAck(msg) — until the talk is over (msg.talkOutcome,
 * from talk_closed); then one line says how it ended ("Answered on Phone",
 * "Sent to WhatsApp", "Saved for later", or nothing when it was dropped).
 */
export default function NotificationCard({ msg, onFeedback, onTalkAck }) {
  const [state, setState] = useState({})

  const show = async (id) => {
    setState(s => ({ ...s, [id]: 'opening' }))
    try {
      await deliverFile(id, { type: 'client', client_id: getClientId() })
      setState(s => ({ ...s, [id]: 'shown' }))
    } catch (err) {
      setState(s => ({ ...s, [id]: err.message || 'failed' }))
    }
  }

  const outcome = msg.talkOutcome ? talkOutcomeText(msg.talkOutcome) : ''

  return (
    <div className={`answer${msg.level === 'error' ? ' msg__error-text' : ''}`}>
      {msg.body ? <Markdown>{msg.body}</Markdown> : <p>{msg.title}</p>}
      {msg.fileIds.length > 0 && (
        <div className="fbox__actions notif__files">
          {msg.fileIds.map((id, i) => {
            const st = state[id]
            return (
              <button key={id} className="devices__btn" onClick={() => show(id)} disabled={st === 'opening'}
                title={st && st !== 'opening' && st !== 'shown' ? st : 'Show it on this screen'}>
                {st === 'opening' ? 'Opening…' : st === 'shown' ? `File ${i + 1} shown`
                  : st ? `File ${i + 1}: failed` : `Show file ${i + 1}`}
              </button>
            )
          })}
        </div>
      )}
      {msg.talkId && !msg.talkOutcome && onTalkAck && (
        <div className="fbox__actions notif__talk">
          <button className="devices__btn" onClick={() => onTalkAck(msg)} disabled={msg.talkAck === 'sent'}
            title="Tell Nandi you have seen this, so she stops trying to reach you">
            {msg.talkAck === 'sent' ? 'Got it ✓' : 'Got it'}
          </button>
          {msg.talkAck === 'failed' && <span className="notif__talk-note">Not sent: Nandi is not connected</span>}
        </div>
      )}
      {outcome && <p className="notif__outcome">{outcome}</p>}
      {onFeedback && msg.notificationId && (
        <Feedback verdict={msg.feedback} onSend={(verdict, note) => onFeedback(msg, verdict, note)} />
      )}
    </div>
  )
}
