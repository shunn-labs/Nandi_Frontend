// ═══════════════════════════════════════════════════════════
//  munshiView.js  –  what the cards show about Munshi (lib/munshi.js) on this page
//
//  ChatView writes the store; every open card reads it for its answer row (components/AnswerRow.jsx),
//  and so does a task card that waits on one (WorkStack.jsx). Plain logic, tests in munshiView.test.js.
// ═══════════════════════════════════════════════════════════

import { roman } from './roman.js'
import { createStore } from './store.js'
import { answerKind, voiceHint } from './messages.js'

/**
 *   on         the brain has Munshi: his own words answer a card
 *   canListen  this page can open its own mic for an answer (Live off): the row gets its mic button
 *   id, phase, hearing, note, say   the card in hand and what is going on with it (munshi.js onState)
 *   listen(id, seconds)        the mic button
 */
export const NOTHING = { on: false, canListen: false, id: '', phase: '', hearing: false, note: '', say: '', listen: null }
export const munshiView = createStore(NOTHING)

/** A summary or a plan takes longer to answer than a yes. */
export const listenSeconds = (msg) => (msg.memoryPlan || msg.jobPlan || msg.plan ? 45 : 20)

const NOTES = {
  failed: 'That did not work. Tap the mic to try again, or tap an answer',
  no_mic: 'No microphone here: tap or type your answer',
  offline: 'Not connected: your answer was not sent',
}

/** A card's answer row: { phase, text, mic, said }; mic: '' (no button) | 'start' | 'stop'; said: what she asked. */
export function answerRow(msg, view = NOTHING) {
  const mine = !!msg.id && view.id === msg.id
  const phase = mine ? view.phase : ''
  const spoken = view.on && view.canListen && (answerKind(msg) !== 'tap' || !!msg.byVoice)
  const mic = !spoken || phase === 'waiting' || phase === 'speaking' ? '' : phase ? 'stop' : 'start'
  return { phase, mic, text: rowText(msg, view, phase, mine), said: phase ? roman(view.say) : '' }
}

function rowText(msg, view, phase, mine) {
  switch (phase) {
    case 'waiting': return 'Nandi asks you in a moment'
    case 'speaking': return 'Nandi is asking'
    case 'listening':
      if (view.hearing) return 'Listening…'
      return view.note === 'other' ? 'That was another voice. Still listening for you' : 'Listening: just say it'
    case 'thinking': return 'Understanding…'
    default: return (mine && NOTES[view.note]) || voiceHint(msg, view.on)
  }
}
