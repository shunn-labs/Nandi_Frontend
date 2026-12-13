import { useEffect, useState } from 'react'
import './SecretCard.css'

export { secretItem } from '../lib/secretItem.js'

/*
 * A key's value, shown after the owner tapped Allow (the brain's vault__key_show
 * → a `show_secret` frame to this screen only). The value lives only in this
 * card's state: it is not a chat message, so it is in no transcript, stage
 * window, console list or saved state, and it is never read aloud. The card
 * removes itself (and the value) after `ttl` seconds, or at once on Hide.
 */

function SecretCard({ item, onHide }) {
  const [now, setNow] = useState(Date.now())
  const [copied, setCopied] = useState('')
  const left = Math.max(0, Math.ceil((item.until - now) / 1000))

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])
  useEffect(() => { if (left <= 0) onHide(item.id) }, [left, item.id, onHide])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(item.value)
      setCopied('copied — clear your clipboard after pasting')
    } catch {
      setCopied('could not copy here: select the text instead')
    }
  }

  return (
    <div className="secret-card" role="dialog" aria-label={`Key ${item.name}`}>
      <div className="secret-card__head">
        <span className="secret-card__name">{item.name}</span>
        <span className="secret-card__timer" title="The card and the value go away then">hides in {left}s</span>
      </div>
      {item.where && <div className="secret-card__where">from {item.where}</div>}
      <code className="secret-card__value" aria-live="off">{item.value}</code>
      <div className="secret-card__foot">
        <span className="secret-card__note">{copied || 'Only this screen got it. Not kept in the chat.'}</span>
        <span className="secret-card__actions">
          <button className="prompt-card__btn" onClick={copy}>Copy</button>
          <button className="prompt-card__btn" onClick={() => onHide(item.id)}>Hide now</button>
        </span>
      </div>
    </div>
  )
}

/** The open key cards, top-right over everything. */
export default function SecretCards({ items, onHide }) {
  if (!items.length) return null
  return (
    <div className="secret-cards">
      {items.map(it => <SecretCard key={it.id} item={it} onHide={onHide} />)}
    </div>
  )
}
