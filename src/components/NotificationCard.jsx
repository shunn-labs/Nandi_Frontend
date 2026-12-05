import React, { useState } from 'react'
import Markdown from './Markdown.jsx'
import Feedback from './Feedback.jsx'
import { deliverFile } from '../lib/filesApi.js'
import { getClientId } from '../lib/clientId.js'

/**
 * A notification Nandi sent on its own — a reminder, a scheduled task's
 * result — as a card. Files it came with are opened by asking the brain to
 * show them on this screen (they arrive as a frame or file card).
 *
 * onFeedback(msg, verdict, note) → bool: optional; with it the card ends in a
 * thumbs-up / thumbs-down about this notification (msg.feedback = what was sent).
 */
export default function NotificationCard({ msg, onFeedback }) {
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
      {onFeedback && msg.notificationId && (
        <Feedback verdict={msg.feedback} onSend={(verdict, note) => onFeedback(msg, verdict, note)} />
      )}
    </div>
  )
}
