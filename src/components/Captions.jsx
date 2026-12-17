import React, { memo, useEffect, useState } from 'react'
import Markdown from './Markdown.jsx'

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
 * caption  { key, echo, text, isError, short } or null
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
      {caption.echo && <div className="captions__echo" title={caption.echo}>{caption.echo}</div>}
      {caption.text && (
        <div className={`captions__text${caption.isError ? ' captions__text--error' : ''}`}>
          {caption.short ? caption.text : <Markdown>{caption.text}</Markdown>}
        </div>
      )}
    </div>
  )
}

export default memo(Captions)

/**
 * The captions while Nandi Live is on: two lines only — his words (live while he speaks, then the
 * last line Live sent to Nandi) and what Nandi last said — gone LIVE_FADE_MS after the last change.
 * A chat reply newer than Live's last line shows instead (typing still works with Live on). Lines
 * Live skipped or ignored never show here.
 *
 * client  the Live client (lib/live.js); caption: the chat's caption (as for Captions)
 */
export const LiveCaptions = memo(function LiveCaptions({ client, caption, docked }) {
  const [live, setLive] = useState(null)
  useEffect(() => {
    let last = { heard: '', partial: '', said: '' }
    const on = (s) => {
      const next = { heard: (s.lastHeard || '').trim(), partial: (s.partial || '').trim(), said: (s.said || '').trim(), speaking: !!s.speaking }
      if (next.heard === last.heard && next.partial === last.partial && next.said === last.said && next.speaking === last.speaking) return
      const words = next.partial !== last.partial || next.heard !== last.heard || next.said !== last.said
      last = next
      setLive(prev => ({
        key: words || !prev ? Date.now() : prev.key,
        echo: next.partial ? `“${next.partial}…”` : next.heard,
        text: next.said,
        short: true,
        speaking: next.speaking,
      }))
    }
    on(client.getState())
    return client.subscribe(on)
  }, [client])
  const useChat = caption && (!live || (caption.key || 0) > (live.key || 0))
  const shown = useChat ? caption : live && (live.echo || live.text) ? live : null
  return <Captions caption={shown} hold={!useChat && !!live?.speaking} docked={docked} fadeMs={LIVE_FADE_MS} />
})
