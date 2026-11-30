import { useEffect, useState } from 'react'
import { API_BASE, authHeaders } from '../lib/endpoints.js'

/**
 * Whether the signed-in user is the owner (GET /api/me): the setup from before
 * accounts (and its cameras on an older vision server) is theirs. It decides what is shown; the servers enforce it. False until known;
 * a brain without the route (an older one) shows everything, as before.
 */
export default function useIsOwner() {
  const [isOwner, setIsOwner] = useState(false)
  useEffect(() => {
    let live = true
    let timer = null
    const ask = async () => {
      try {
        const r = await fetch(`${API_BASE}/api/me`, { headers: authHeaders(), cache: 'no-store' })
        if (!live) return
        if (r.status === 404) return setIsOwner(true)
        if (r.ok) {
          const me = await r.json()
          if (live) setIsOwner(Boolean(me.is_owner))
          return
        }
        if (r.status === 401) return     // signed out: the chat socket sends them to sign in
      } catch { /* offline: ask again */ }
      if (live) timer = setTimeout(ask, 5000)
    }
    ask()
    return () => { live = false; clearTimeout(timer) }
  }, [])
  return isOwner
}
