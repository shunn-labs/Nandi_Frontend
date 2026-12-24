import React, { useSyncExternalStore } from 'react'
import { answerRow, listenSeconds, munshiView } from '../lib/munshiView.js'

/**
 * The line on an open card that says how to answer it with words, and what Nandi is doing about it right
 * now (asking, listening, understanding). With Live off it starts with a mic button: listen for my answer
 * now; again: stop. Under it, the question as she says it. The words come from lib/munshiView.js.
 */
export default function AnswerRow({ msg }) {
  const view = useSyncExternalStore(munshiView.subscribe, munshiView.get)
  const { phase, mic, text, said } = answerRow(msg, view)
  const label = mic === 'stop' ? 'Stop listening' : 'Answer by voice'
  return (
    <div className={`prompt-card__voice${phase ? ` prompt-card__voice--${phase}` : ''}`}>
      {mic ? (
        <button type="button" className="prompt-card__mic" title={label} aria-label={label}
          onClick={() => view.listen?.(msg.id, listenSeconds(msg))}>
          <MicIcon />
        </button>
      ) : <MicIcon />}
      <span className="prompt-card__how">
        <span role="status">{text}</span>
        {said && <q className="prompt-card__said">{said}</q>}
      </span>
    </div>
  )
}

const MicIcon = () => (
  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v3" />
  </svg>
)
