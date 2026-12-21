// ═══════════════════════════════════════════════════════════
//  conversationApi.js  –  the conversation the brain already keeps
//
//  The brain saves every turn in its database (Postgres): what was said and
//  the screen text of every answer. Windows close by themselves now, so the
//  transcript loads the recent conversation from there at start — an answer
//  that left the screen, or one from an earlier visit, can be opened again.
//  Nothing is stored in the browser and nothing goes to file storage.
//
//    GET /api/conversation/recent?limit=60
//      → { session_id, messages: [{ role: "human"|"assistant", content,
//                                   turn_id, request_id, client_id, created_at,
//                                   steps? }] }  oldest first
//  request_id joins a turn to its Live task and its card (lib/turns.js); `steps`
//  (on an answer: [{label, call, ok, result, ms?}]) are the tool calls it made,
//  which the Transcript shows (lib/work.js cardFromSteps).
// ═══════════════════════════════════════════════════════════

import { API_BASE } from './endpoints.js'

const LIMIT = 60

/** What the brain added to a command Live sent ("… (His exact words: …)"): not part of what was said. */
const EXACT_WORDS = /\s*\(His exact words: [\s\S]*\)\s*$/

/**
 * The recent conversation as transcript messages, marked `history` (they never
 * open a window or get read out by themselves). [] when the brain has no such
 * endpoint (an older one answers 404) or anything else goes wrong.
 */
export async function loadRecentConversation(limit = LIMIT) {
  let token = ''
  try { token = localStorage.getItem('user_token') || '' } catch { /* site data blocked */ }
  if (!token) return []
  try {
    const res = await fetch(`${API_BASE}/api/conversation/recent?limit=${limit}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return []
    const data = await res.json()
    const list = Array.isArray(data?.messages) ? data.messages : []
    return list
      .filter(m => m && (m.role === 'human' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .map((m, i) => {
        const ts = Date.parse(m.created_at) || 0
        const id = `hist-${m.turn_id || ts}-${m.role}-${i}`
        const requestId = typeof m.request_id === 'string' ? m.request_id : ''
        if (m.role === 'human') {
          // A Live command carries his exact words for the brain; the Transcript shows the command.
          const text = m.content.replace(EXACT_WORDS, '').trim() || m.content
          return { role: 'user', id, text, ts, history: true, requestId }
        }
        const ai = { role: 'ai', id, text: m.content, ts, history: true, fromServer: true, errors: [], panel: false, requestId }
        if (Array.isArray(m.steps) && m.steps.length) ai.steps = m.steps
        return ai
      })
  } catch {
    return []
  }
}

/**
 * The last `n` lines of the conversation for Live's judge, oldest first: [{ who: "owner"|"nandi", text }],
 * each cut to 200 characters. [] when signed out, on an older brain, or on any error.
 */
export async function loadRecentLines(n) {
  const list = await loadRecentConversation(Math.max(1, Math.min(20, n)))
  return list.slice(-n).map(m => ({
    who: m.role === 'user' ? 'owner' : 'nandi',
    text: String(m.text).replace(EXACT_WORDS, '').replace(/\s+/g, ' ').trim().slice(0, 200),
  })).filter(l => l.text)
}
