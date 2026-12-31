import React, { memo, useEffect, useState } from 'react'
import Markdown from './Markdown.jsx'
import { roman } from '../lib/roman.js'
import { LIVE_WORDS_MAX, LONG_NOTE, LONG_WORDS_MAX, NOT_SENT, liveWordsMemory, liveWordsStep } from '../lib/liveWords.js'

const FADE_AFTER_MS = 8000
// Live's lines go sooner: a conversation, not a reply to read. The whole of it is in the
// console's Transcript (lib/liveLog.js).
export const LIVE_FADE_MS = 4000

/**
 * Subtitles: what you last said, and Nandi's reply. A long reply opens as a
 * window instead, so here it is cut to its first sentence.
 *
 * In the middle (nothing on the stage) they fade out a while after the reply,
 * unless `hold` is set (Nandi is still thinking or speaking).
 *
 * Docked (windows on the stage) they sit in the bottom dock, right of the
 * core, as the latest command → response pair: one line for what you said,
 * at most two for the reply, and they stay until the next exchange.
 *
 * What was said (his line, her spoken line) shows in English letters (lib/roman.js).
 *
 * caption  { key, echo, text, isError, short } or null; short: `text` is a spoken line
 * fadeMs   how long they stay after the last change (in the middle)
 */
function Captions({ caption, hold, docked, fadeMs = FADE_AFTER_MS }) {
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (!caption) return undefined
    setShown(true)
    if (hold || docked) return undefined
    const t = setTimeout(() => setShown(false), fadeMs)
    return () => clearTimeout(t)
  }, [caption, hold, docked, fadeMs])

  if (!caption) return null
  return (
    <div className={`captions${shown || docked ? ' captions--on' : ''}${docked ? ' captions--docked' : ''}`} aria-live="polite">
      {caption.echo && <div className="captions__echo" title={roman(caption.echo)}>{roman(caption.echo)}</div>}
      {caption.text && (
        <div className={`captions__text${caption.isError ? ' captions__text--error' : ''}`}>
          {caption.short ? roman(caption.text) : <Markdown>{caption.text}</Markdown>}
        </div>
      )}
    </div>
  )
}

export default memo(Captions)

/**
 * What he is saying right now through Live, in full-strength words just above the typing box (the
 * place the owner chose; ChatView puts it in the chat bar). They stay while he speaks. When Live
 * sends the line to Nandi they clear at once: the Nandi box at the top right shows it from then
 * on. A line Live did not send (room talk, skipped) stays LIVE_FADE_MS, marked, then goes.
 * While he tells something long (spec L-038) all of it stays, its newest end in view.
 *
 * client  the Live client (lib/live.js)
 */
export const LiveWords = memo(function LiveWords({ client }) {
  const [words, setWords] = useState(null)
  useEffect(() => {
    if (!client) { setWords(null); return undefined }
    const mem = liveWordsMemory()
    let last = null
    const on = (s) => {
      const next = liveWordsStep(last, s, mem)
      if (next === last) return
      last = next
      setWords(next)
    }
    on(client.getState())
    return client.subscribe(on)
  }, [client])
  useEffect(() => {
    if (!words || !words.final) return undefined
    const t = setTimeout(() => setWords(w => (w === words ? null : w)), LIVE_FADE_MS)
    return () => clearTimeout(t)
  }, [words])
  if (!words) return null
  const all = roman(words.text)
  const max = words.long ? LONG_WORDS_MAX : LIVE_WORDS_MAX
  const text = all.length > max ? `…${all.slice(-max)}` : all
  return (
    <div className={`live-words${words.final ? ' live-words--final' : ''}${words.long ? ' live-words--long' : ''}`} aria-live="polite">
      <span className="live-words__text">
        <span>
          {text}
          {!words.final && <i className="live-words__caret" aria-hidden="true" />}
        </span>
      </span>
      {words.long && <span className="live-words__note">{LONG_NOTE}</span>}
      {words.final && <span className="live-words__note">{NOT_SENT[words.to] || 'not sent'}</span>}
    </div>
  )
})
