import { useEffect, useState } from 'react'
import { fetchPresence } from '../lib/filesApi.js'

const REFRESH_MS = 20000

/**
 * Where the brain thinks the owner is (GET /api/presence): one entry per
 * place, see fetchPresence. Asked when `active` turns true (the Devices tab
 * opens) and every 20 s while it stays so.
 *
 * Returns the list, or null when there is nothing to show: not asked yet, or a
 * brain that does not keep track of this (404) — then it is not asked again
 * until the tab is opened the next time. A request that fails some other way
 * keeps what is shown; the next round tries again.
 */
export default function usePresence(active) {
  const [places, setPlaces] = useState(null)

  useEffect(() => {
    if (!active) return undefined
    let live = true
    let timer = null
    const load = async () => {
      try {
        const next = await fetchPresence()
        if (!live) return
        setPlaces(next)
        if (next === null) clearInterval(timer)
      } catch { /* keep what is shown */ }
    }
    load()
    timer = setInterval(load, REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [active])

  return places
}
