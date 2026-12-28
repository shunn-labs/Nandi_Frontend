import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { masked } from '../lib/secretItem.js'
import './SecretCard.css'

/*
 * A key, after he tapped Allow (the brain's vault__key_show → a `show_secret` frame to this screen only).
 * It is a card on the stage like every other: ✕, minimise, its number, and a lock that holds it for five
 * minutes at most; by voice too.
 *
 * Drawn are its first four characters and stars, never the value. "Copy" (or "copy the key") puts the whole
 * key on the clipboard. The value lives only in ChatView's state, as long as the card does: it is in no
 * message, transcript or report to the brain, and it is never read aloud.
 */

const SAYS = {
  '': 'Copy gives you the whole key. It is not shown here, and not kept in the chat.',
  wiped: 'Copied. The clipboard is wiped in 5 minutes.',
  copied: 'Copied. This browser keeps it until you copy something else.',
  blocked: 'Not copied: the browser allows it only while this page is in front. Press Copy.',
}

const clock = (s) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`)

export default function SecretCard({ item, desk, onCopy }) {
  const locked = useSyncExternalStore(desk.subscribe, desk.view).seats.get(item.id)?.locked
  const [, look] = useState(0)
  useEffect(() => {
    const t = setInterval(() => look(n => n + 1), 500)
    return () => clearInterval(t)
  }, [])
  const left = desk.leftOf(item.id, Date.now() / 1000)
  const said = item.copied || ''

  return (
    <div className="secret-card">
      <div className="secret-card__row">
        <code className="secret-card__value" title="The key is hidden" aria-label={`${item.name}, hidden`}>{masked(item.value)}</code>
        <button className="prompt-card__btn secret-card__copy" onClick={() => onCopy(item.id)}>
          {said === 'wiped' || said === 'copied' ? 'Copy again' : 'Copy'}
        </button>
      </div>
      <div className="secret-card__foot">
        <span className={`secret-card__note${said === 'blocked' ? ' secret-card__note--blocked' : ''}`} role="status">{SAYS[said]}</span>
        {left !== null && (
          <span className="secret-card__timer" title={locked ? 'A key never stays longer than 5 minutes' : 'Lock it to keep it up to 5 minutes'}>
            {locked ? 'locked · ' : ''}closes in {clock(left)}
          </span>
        )}
      </div>
    </div>
  )
}
