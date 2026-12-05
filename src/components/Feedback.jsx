import React, { useState } from 'react'
import { IconThumbUp, IconThumbDown } from './Icons.jsx'

/**
 * Thumbs-up / thumbs-down under an answer or a notification: how the owner
 * tells Nandi it did well, or what to do instead (the brain turns a
 * thumbs-down with a note into a preference it follows from then on).
 *
 *   verdict                'up' | 'down' | undefined: what was sent for this card
 *   onSend(verdict, note)  sends it; returns false when it could not go out
 *
 * A thumbs-down is sent the moment it is pressed (the card may close before a
 * note is written) and opens one line for the note: Send sends it again with
 * the note, Skip leaves it at the thumbs-down. The other thumb changes the verdict.
 */
export default function Feedback({ verdict, onSend }) {
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState('')
  const [unsent, setUnsent] = useState(false)

  const send = (value, text = '') => {
    const ok = !!onSend(value, text)
    setUnsent(!ok)
    return ok
  }
  const up = () => {
    if (verdict !== 'up' && !send('up')) return
    setNoteOpen(false)
  }
  const down = () => {
    if (verdict !== 'down' && !send('down')) return
    setNoteOpen(true)
  }
  const submit = (e) => {
    e.preventDefault()
    const text = note.trim()
    if (text && !send('down', text)) return
    setNote('')
    setNoteOpen(false)
  }

  return (
    <div className="fb">
      <div className="fb__row">
        <button type="button" className={`fb__btn${verdict === 'up' ? ' fb__btn--on' : ''}`} onClick={up}
          aria-pressed={verdict === 'up'} aria-label="Good" title="Good">
          <IconThumbUp size={15} />
        </button>
        <button type="button" className={`fb__btn${verdict === 'down' ? ' fb__btn--on' : ''}`} onClick={down}
          aria-pressed={verdict === 'down'} aria-label="Not what I wanted" title="Not what I wanted">
          <IconThumbDown size={15} />
        </button>
        {unsent && <span className="fb__unsent" role="status">Not sent: Nandi is not connected.</span>}
      </div>
      {noteOpen && (
        <form className="fb__form" onSubmit={submit}>
          <input className="fb__input" type="text" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
            placeholder="What should Nandi do instead?" aria-label="What should Nandi do instead?" autoFocus />
          <button type="submit" className="devices__btn" disabled={!note.trim()}>Send</button>
          <button type="button" className="devices__btn" onClick={() => setNoteOpen(false)}>Skip</button>
        </form>
      )}
    </div>
  )
}
