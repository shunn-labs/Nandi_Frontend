// ═══════════════════════════════════════════════════════════
//  mediaRoute.js  –  the small decisions behind mediaHub.js (no browser needed)
//
//  Video can take three ways: "home" (a relay on the PC, inside the house), "outside"
//  (a relay on the PC too, reached through Cloudflare) and "server" (the relay on the
//  server, when the PC is off). Sanjay picks one for every call and says which in the
//  answer (X-Media-Route). Whether it really works from this device only shows when it
//  tries: a way that doesn't is left out for the next ten minutes.
// ═══════════════════════════════════════════════════════════

export const AWAY_MS = 10 * 60 * 1000

/** Remembers which ways didn't work from here. */
export function createRouteMemory(now = Date.now) {
  let until = {}
  const works = (way) => now() >= (until[way] || 0)
  return {
    /** The address to call: after a failed try it asks for the next way. */
    url(u) {
      const wish = !works('outside') ? 'server' : !works('home') ? 'outside' : ''
      return wish ? `${u}${u.includes('?') ? '&' : '?'}route=${wish}` : u
    },
    /** The way a new call will probably take, from what the server said about this device. */
    likely(said) {
      if (said === 'home' && works('home')) return 'home'
      return (said === 'home' || said === 'outside') && works('outside') ? 'outside' : 'server'
    },
    /** No connection came up. True = another try goes a different way, so try again right away. */
    failed(route) {
      if (route !== 'home' && route !== 'outside') return false
      until[route] = now() + AWAY_MS
      return true
    },
    /** This device changed networks: everything may be different now. */
    reset() { until = {} },
  }
}

/** Does an offer list this device's own address at Cloudflare's relay service? */
export const hasRelayAddress = (sdp) => /^a=candidate:.* typ relay\b/m.test(sdp || '')

const isRelay = (url) => /^turns?:/i.test(url)
const passesFirewalls = (url) => /^turns?:[^?]+:(443|80)\?transport=tcp$/i.test(url)

/**
 * Of Cloudflare's eight relay addresses only the two a college or an office lets out (all of them if
 * there is none like that): the others never answer there, and the browser tries them all before it
 * has an address. The phone app and the phone server use the same short list.
 */
export function shortIceServers(servers) {
  const list = (servers || []).map(s => ({ ...s, urls: [].concat(s.urls || []) }))
  if (!list.some(s => s.urls.some(passesFirewalls))) return servers || []
  return list.map(s => ({ ...s, urls: s.urls.filter(u => !isRelay(u) || passesFirewalls(u)) })).filter(s => s.urls.length)
}

const WAYS = { home: 'home network', outside: 'through Cloudflare', server: 'over the server' }

/** What to ask a camera for. The network at home carries full HD; outside it stays at 720p. */
export function cameraWish(route) {
  const [width, height] = route === 'home' ? [1920, 1080] : [1280, 720]
  return {
    width: { ideal: width },
    height: { ideal: height },
    aspectRatio: { ideal: 16 / 9 },        // a webcam without full HD: 1280x720, not 1280x960
    frameRate: { ideal: 30 },
  }
}

/** The most bits per second a camera may send: about 4 Mbit/s for 720p, 8 for full HD. */
export function bitrateFor(width, height, route) {
  const bits = 4e6 * ((width || 1280) * (height || 720)) / (1280 * 720)
  return Math.round(Math.min(route === 'home' ? 8e6 : 4e6, Math.max(1.5e6, bits)))
}

/** What was added to a number of getStats() between two looks; all of it after a new connection. */
function added(before, now, key) {
  const same = ['bytesReceived', 'framesDecoded'].every(k => (now[k] || 0) >= (before?.[k] || 0))
  return Math.max(0, (now[key] || 0) - (same ? before?.[key] || 0 : 0))
}

/** How long the browser held each picture back before it showed it, in ms; null when it showed none. */
export function heldBack(before, now) {
  const shown = now ? added(before, now, 'jitterBufferEmittedCount') : 0
  return shown ? 1000 * added(before, now, 'jitterBufferDelay') / shown : null
}

const LATE_MS = 400
const LATE_LOOKS = 4
const CALM_MS = 30000

/**
 * After a pause of a second or more (a weak network, a busy server) a browser plays from a longer
 * buffer, for up to a minute: everything arrives in time, but the picture stays far behind. A fresh
 * connection starts with a short buffer. This says when that is worth it: called once a second with
 * the stats, true = take a fresh one. On a way that really needs the longer buffer it asks less and
 * less often.
 */
export function createLateWatch(now = Date.now) {
  let seen = null, late = 0, notBefore = 0, calm = CALM_MS
  return (stats) => {
    const held = heldBack(seen, stats)
    const running = seen && added(seen, stats, 'framesDecoded') >= 5        // pictures do arrive again
    seen = stats
    late = running && held > LATE_MS ? late + 1 : 0
    if (late < LATE_LOOKS || now() < notBefore) return false
    notBefore = now() + calm
    calm = Math.min(2 * calm, 16 * CALM_MS)
    late = 0
    return true
  }
}

/**
 * Two looks at playStream().getStats() → what a tile says about its picture:
 * { short: '1080p · 30/s', long: 'home network · 4.9 Mbit/s · 38 ms · 0% lost' }, or null
 * while nothing has arrived. The milliseconds are the way from the relay to this
 * screen; the way from the camera to the relay is not in them.
 */
export function quality(before, now) {
  if (!now?.width || !now?.height) return null
  const secs = before?.at ? (now.at - before.at) / 1000 : 0
  const same = secs > 0.2 && ['bytesReceived', 'framesDecoded'].every(k => (now[k] || 0) >= (before[k] || 0))   // not a new connection
  const part = (key) => added(same ? before : null, now, key)
  const long = []
  if (WAYS[now.route]) long.push(WAYS[now.route])
  if (same) long.push(`${(part('bytesReceived') * 8 / secs / 1e6).toFixed(1)} Mbit/s`)
  const held = heldBack(same ? before : null, now)
  if (held !== null) long.push(`${Math.round(held + 500 * (now.roundTripTime || 0))} ms`)
  const got = part('packetsReceived')
  if (got) long.push(`${(100 * part('packetsLost') / (got + part('packetsLost'))).toFixed(1).replace('.0', '')}% lost`)
  const size = `${Math.min(now.width, now.height)}p`
  // counted over the time between the two looks: the browser's own number jumps at the start
  const rate = same ? Math.round(part('framesDecoded') / secs) : null
  return {
    short: rate === null ? size : rate ? `${size} · ${rate}/s` : 'the picture stands still',
    long: long.join(' · '),
  }
}
