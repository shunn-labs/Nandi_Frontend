// ═══════════════════════════════════════════════════════════
//  mediaRoute.js  –  the small decisions behind mediaHub.js (no browser needed)
//
//  There are two video relays: one on the PC at home, one on the server. Sanjay
//  picks one for every call and says which in the answer (X-Media-Route: home |
//  server). Whether this device can really reach the PC only shows when it tries:
//  if not, it asks for the server's relay for the next ten minutes.
// ═══════════════════════════════════════════════════════════

export const AWAY_MS = 10 * 60 * 1000

/** Remembers that the relay at home could not be reached from here. */
export function createRouteMemory(now = Date.now) {
  let until = 0
  return {
    /** The address to call, with the wish for the server's relay when that is needed. */
    url: (u) => (now() < until ? `${u}${u.includes('?') ? '&' : '?'}route=server` : u),
    /** The way a new call will probably take, from what the server said about this device. */
    likely: (said) => (now() < until || said !== 'home' ? 'server' : 'home'),
    /** No connection came up. True = another try goes a different way, so try again right away. */
    failed(route) {
      if (route !== 'home') return false
      until = now() + AWAY_MS
      return true
    },
    /** This device changed networks: everything may be different now. */
    reset() { until = 0 },
  }
}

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
  const part = (key) => Math.max(0, (now[key] || 0) - (same ? before[key] || 0 : 0))
  const long = []
  if (now.route) long.push(now.route === 'home' ? 'home network' : 'over the server')
  if (same) long.push(`${(part('bytesReceived') * 8 / secs / 1e6).toFixed(1)} Mbit/s`)
  const shown = part('jitterBufferEmittedCount')
  if (shown) {
    const waited = part('jitterBufferDelay') / shown + (now.roundTripTime || 0) / 2
    long.push(`${Math.round(waited * 1000)} ms`)
  }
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
