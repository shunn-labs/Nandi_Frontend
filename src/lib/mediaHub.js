// ═══════════════════════════════════════════════════════════
//  mediaHub.js  –  camera video to / from the media hub (mediamtx) over WebRTC
//
//  When the vision server has its media hub on, video no longer goes through
//  the vision server at all. The browser publishes its camera to the hub over
//  WebRTC (WHIP: one HTTP POST of an SDP offer) as H.264 from the device's
//  hardware encoder, and plays any stream from the hub the same way (WHEP).
//  The hub forwards the camera's own video without re-encoding, so a viewer
//  sees the camera's real resolution and frame rate, with WebRTC's congestion
//  control (a weak link lowers the bitrate instead of freezing). Annotated
//  views (<camera>_<task>) are streams the GPU backend publishes to the hub.
//  A camera can carry its microphone along: one stream, picture and sound together.
//
//  The hub is several relays: on the PC at home, on the PC for those outside, and on
//  the server. The vision server picks one for each call (mediaRoute.js has this side).
//
//  The vision server says whether to use this (GET /api/media/config ->
//  usable) and, per stream id, how to play it (GET /api/media/resolve/<id> ->
//  transport 'webrtc' | 'ws'). With the hub off, everything keeps using
//  visionFrames.js (JPEG over WebSocket).
//
//  publishCamera()  same API as visionFrames.startFrameProducer
//  playStream()     same API as visionFrames.startFrameConsumer, but it plays
//                   into a <video> element
// ═══════════════════════════════════════════════════════════

import { getVisionApiBase, visionHeaders, visionLoginToken } from './endpoints.js'
import { openCamera, switchFacing } from './cameraFacing.js'
import { bitrateFor, cameraWish, createLateWatch, createRouteMemory, hasRelayAddress, shortIceServers } from './mediaRoute.js'

const CONFIG_TTL_MS = 30000
const MAX_RECONNECT_DELAY = 15000
const STALL_MS = 2000                 // lost (the browser has waited some seconds by then), and still is -> reconnect
const QUICK_TRIES = 8                 // a view that starts, or starts again, is there within a second or two:
const QUICK_MS = 300                  // ask for it this often first
// A connection that isn't up after this never comes up. In the house it takes a
// fraction of a second; outside it may have to go through Cloudflare's relay first.
const CONNECT_TIMEOUT_MS = { home: 5000, outside: 10000, server: 10000 }
const ADDRESS_MS = 4000               // an address at Cloudflare's relay service: a third of a second, a few behind a strict firewall
// With sound, the browser keeps each picture at least this long. A sound needs about
// that long to be played, so the two fit from the start; without it the browser gets
// there by itself, but takes ten seconds.
const WITH_SOUND_MS = 60
const SOUND_BITRATE = 48000
const MEDIA_KEY_STORAGE = 'nandi_media_key'

const routes = createRouteMemory()
let configCache = null                // { at, value }
if (typeof navigator !== 'undefined') {
  navigator.connection?.addEventListener?.('change', () => { routes.reset(); configCache = null })
}

function backoff(attempt) {
  const base = Math.min(1000 * 2 ** Math.max(0, attempt - 1), MAX_RECONNECT_DELAY)
  return Math.round(base * (0.7 + Math.random() * 0.6))
}

/** What the hub checks: a stored media key if one was set by hand, else the owner's
 *  Nandi login (the vision server accepts it on the hub too since 2026-12-11). */
function mediaKey() {
  try {
    return localStorage.getItem(MEDIA_KEY_STORAGE) || import.meta.env.VITE_VISION_MEDIA_KEY || visionLoginToken()
  } catch {
    return import.meta.env.VITE_VISION_MEDIA_KEY || visionLoginToken()
  }
}

/** The vision server's media settings; { usable: false } when it can't be reached. */
export async function getMediaConfig(force = false) {
  if (!force && configCache && Date.now() - configCache.at < CONFIG_TTL_MS) return configCache.value
  let value = { enabled: false, usable: false }
  try {
    const r = await fetch(`${getVisionApiBase()}/api/media/config`, { cache: 'no-store', headers: visionHeaders() })
    if (r.ok) value = await r.json()
  } catch { /* an old vision server or offline: stay on the WebSocket path */ }
  configCache = { at: Date.now(), value }
  return value
}

/** How to play one stream id: { transport: 'webrtc' | 'ws', whep }. */
export async function resolveStream(streamId) {
  try {
    const r = await fetch(`${getVisionApiBase()}/api/media/resolve/${encodeURIComponent(streamId)}`,
      { cache: 'no-store', headers: visionHeaders() })
    if (r.ok) return await r.json()
  } catch { /* fall through */ }
  return { transport: 'ws', whep: '' }
}

function preferH264(transceiver) {
  // H.264 first: every phone and laptop encodes it in hardware, the GPU decodes
  // it with NVDEC, and every viewer can play it.
  try {
    const caps = RTCRtpSender.getCapabilities?.('video')?.codecs || []
    const h264 = caps.filter(c => /h264/i.test(c.mimeType))
    if (!h264.length) return
    const rank = (c) => (/packetization-mode=1/.test(c.sdpFmtpLine || '') ? 0 : 1)
      + (/profile-level-id=42e0/.test(c.sdpFmtpLine || '') ? 0 : 1)
    h264.sort((a, b) => rank(a) - rank(b))
    transceiver.setCodecPreferences([...h264, ...caps.filter(c => !/h264/i.test(c.mimeType))])
  } catch { /* setCodecPreferences missing (old Safari): the browser picks */ }
}

/**
 * Chrome's congestion control starts a new video sender at ~300 kbit/s and
 * climbs for ~20 s (480x270 -> 720p) even on a fast link. Starting from the
 * hub's answer with a higher start bitrate gets the full picture in a second
 * or two; congestion control still lowers it on a slow link.
 */
function withStartBitrate(sdp, kbps) {
  const lines = sdp.split('\r\n')
  const video = new Set()
  for (const l of lines) {
    const m = /^a=rtpmap:(\d+) (H264|VP8|VP9|AV1)\/90000/i.exec(l)
    if (m) video.add(m[1])
  }
  return lines.map((l) => {
    const m = /^a=fmtp:(\d+) (.*)$/.exec(l)
    if (!m || !video.has(m[1]) || /x-google-start-bitrate/.test(l)) return l
    return `${l};x-google-start-bitrate=${kbps}`
  }).join('\r\n')
}

/** Resolves when this device has its own address at Cloudflare's relay service, or after ADDRESS_MS. */
function ownAddress(pc) {
  return new Promise((resolve) => {
    const on = () => { if (hasRelayAddress(pc.localDescription?.sdp) || pc.iceGatheringState === 'complete') done() }
    const t = setTimeout(() => done(), ADDRESS_MS)
    function done() { clearTimeout(t); pc.removeEventListener('icecandidate', on); resolve() }
    pc.addEventListener('icecandidate', on)
  })
}

/**
 * POST the offer (WHIP or WHEP); returns { route: 'home' | 'outside' | 'server', location }
 * or throws {status}. The offer goes out at once, without this device's addresses
 * (RFC 9725, 4.3.2): the relay learns them from the first packet it gets. Only the relay
 * for those outside must know one before: Cloudflare lets in nobody it wasn't told about.
 */
async function exchange(url, pc, { startKbps = 0, said = '' } = {}) {
  await pc.setLocalDescription(await pc.createOffer())
  if (routes.likely(said) === 'outside') await ownAddress(pc)
  const headers = { 'Content-Type': 'application/sdp' }
  const key = mediaKey()
  if (key) headers.Authorization = `Bearer ${key}`
  let r
  try {
    r = await fetch(routes.url(url), { method: 'POST', headers, body: pc.localDescription.sdp })
  } catch (err) {
    // DNS, TLS or the network: name the host, so the reason means something
    // where it is shown (this device's Devices panel, the vision server's log).
    throw new Error(`could not reach the media hub at ${new URL(url).host} (${err.message})`)
  }
  if (r.status !== 201 && r.status !== 200) {
    const err = new Error(`media hub answered ${r.status}`)
    err.status = r.status
    throw err
  }
  let answer = await r.text()
  if (startKbps) answer = withStartBitrate(answer, startKbps)
  const loc = r.headers.get('Location')
  const location = loc ? new URL(loc, url).toString() : null
  try {
    await pc.setRemoteDescription({ type: 'answer', sdp: answer })
  } catch (err) {
    // closed meanwhile: tell the relay, or it takes this for a way that doesn't work here
    hangUp(location, pc)
    throw err
  }
  const way = r.headers.get('X-Media-Route')
  return { location, route: CONNECT_TIMEOUT_MS[way] ? way : 'server' }
}

/** Resolves when the connection to the relay is up, rejects if it doesn't come up in time. */
function connected(pc, route) {
  if (pc.connectionState === 'connected') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { off(); reject(new Error('no media connection to the hub')) }, CONNECT_TIMEOUT_MS[route])
    const on = () => {
      if (pc.connectionState === 'connected') { off(); resolve() }
      else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        off(); reject(new Error(`media connection ${pc.connectionState}`))
      }
    }
    const off = () => { clearTimeout(t); pc.removeEventListener('connectionstatechange', on) }
    pc.addEventListener('connectionstatechange', on)
  })
}

/**
 * Calls `gone` as soon as the relay ends this connection (the camera's sender started again, or the relay
 * did). The browser goes on calling it 'connected' for about seven seconds; only the encryption layer of
 * its sender or receiver knows at once.
 */
function whenEnded(end, gone) {
  const layer = end?.transport
  layer?.addEventListener('statechange', () => { if (layer.state === 'closed' || layer.state === 'failed') gone() })
}

/**
 * End a WHIP/WHEP session: DELETE it first, then close the peer connection.
 * Closing first makes the hub drop the session on its own, so the DELETE
 * that follows is answered 404 (and the browser logs it as an error).
 */
function hangUp(location, pc) {
  const shut = () => { try { pc?.close() } catch { /* already closed */ } }
  if (!location) { shut(); return }
  const key = mediaKey()
  const req = fetch(location, { method: 'DELETE', headers: key ? { Authorization: `Bearer ${key}` } : {} })
    .catch(() => {})
  Promise.race([req, new Promise(r => setTimeout(r, 1000))]).then(shut)
}

// ════════════════════════ PUBLISHER ════════════════════════

/**
 * Publish this device's camera to the hub as `streamId`.
 * Same shape as startFrameProducer: getStream, getFacingMode, switchCamera,
 * onStreamChange, close, getStats. On top of that the microphone: `sound` starts with
 * it, setSound(on) adds or removes it later, hasSound() tells; onSound(on, error) is
 * called whenever that changes, or with the error when it could not be added.
 */
export async function publishCamera({ streamId, facingMode = 'environment', sound = false, callbacks = {} } = {}) {
  const { onState, onLog, onSound } = callbacks
  const log = (text, type = 'info') => onLog?.(text, type)
  const cfg = await getMediaConfig()
  if (!cfg.usable || !cfg.whip) throw new Error('the media hub is not available')
  const url = cfg.whip.replace('{stream}', encodeURIComponent(streamId))

  let currentStream = null
  let currentFacing = facingMode
  let pc = null
  let sender = null
  let location = null
  let closed = false
  let attempts = 0
  let reconnectTimer = null
  let route = routes.likely(cfg.route)
  let mic = null                                // the microphone's track while it goes along
  const streamListeners = []

  const VIDEO = cameraWish(route)

  function tune(stream) {
    const track = stream.getVideoTracks()[0]
    if (track && 'contentHint' in track) track.contentHint = 'motion'   // keep the frame rate
    return stream
  }

  async function acquire(mode) {
    return tune(await openCamera(mode, VIDEO))
  }

  /** Sanjay takes sound only from its owner's devices: a stream with sound is a microphone. */
  async function openMicrophone() {
    if ((await getMediaConfig(true)).sound !== true) throw new Error('Sanjay takes no sound from this login')
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
    const track = s.getAudioTracks()[0]
    track.addEventListener('ended', () => { if (mic === track) setSound(false) })     // unplugged, or access withdrawn
    return track
  }

  function scheduleReconnect(why) {
    if (closed || reconnectTimer) return
    attempts += 1
    const delay = backoff(attempts)
    log(`Publish ${why} — reconnecting in ${Math.round(delay / 1000)}s`, 'warn')
    onState?.('disconnected')
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connect() }, delay)
  }

  async function connect(throwOnFail = false) {
    if (closed) return
    hangUp(location, pc)
    pc = null
    location = null
    const me = new RTCPeerConnection({ iceServers: shortIceServers(cfg.ice_servers), bundlePolicy: 'max-bundle' })
    pc = me
    const track = currentStream.getVideoTracks()[0]
    const s = track?.getSettings?.() || {}
    const bits = bitrateFor(s.width, s.height, routes.likely(cfg.route))
    const tr = me.addTransceiver(track, {
      direction: 'sendonly',
      streams: [currentStream],
      sendEncodings: [{ maxBitrate: bits, maxFramerate: 30 }],
    })
    sender = tr.sender
    preferH264(tr)
    if (mic) {
      me.addTransceiver(mic, { direction: 'sendonly', streams: [currentStream], sendEncodings: [{ maxBitrate: SOUND_BITRATE }] })
    }
    let up = false                              // before that, `connected` below decides
    me.addEventListener('connectionstatechange', () => {
      if (pc !== me) return
      const st = me.connectionState
      if (st === 'connected') { up = true; attempts = 0; onState?.('live'); log(`Publishing to the media hub (${route})`, 'ok') }
      else if (!up) return
      else if (st === 'failed' || st === 'closed') scheduleReconnect(st)
      else if (st === 'disconnected') {
        setTimeout(() => { if (pc === me && me.connectionState === 'disconnected') scheduleReconnect('lost') }, STALL_MS)
      }
    })
    try {
      onState?.('connecting')
      const res = await exchange(url, me, { startKbps: Math.round(bits * 0.6 / 1000), said: cfg.route })
      if (pc !== me) { hangUp(res.location, me); return }
      location = res.location
      route = res.route
      whenEnded(sender, () => { if (pc === me && up) scheduleReconnect('ended by the relay') })
      // The SDP exchange worked, but media also has to flow (this network may block
      // the relay's ports, or it is not the one at home).
      await connected(me, route)
    } catch (err) {
      if (pc === me && !err.status && location && routes.failed(route)) {
        log(`No connection on the way "${route}", trying the next one`, 'warn')
        await connect(throwOnFail)
        return
      }
      if (throwOnFail) {
        hangUp(location, me)
        location = null
        pc = null
        throw err
      }
      if (pc === me) scheduleReconnect(`failed (${err.message})`)
    }
  }

  currentStream = await acquire(currentFacing)
  log(`Got camera (${currentFacing})`, 'ok')
  let micError = null
  if (sound) {
    try { mic = await openMicrophone() } catch (err) { micError = err }     // then the picture alone
  }
  try {
    // The first attempt must work, so the caller can fall back to the
    // WebSocket producer if the hub can't be reached from this network.
    await connect(true)
  } catch (err) {
    currentStream.getTracks().forEach(t => t.stop())
    mic?.stop()
    throw err
  }
  if (sound) onSound?.(!!mic, micError)

  /** Adds or removes the microphone. That takes a new connection, about a second: the
   *  relay learns what a stream carries only at its start, and "off" must really be off. */
  async function setSound(on) {
    if (closed || on === !!mic) return !!mic
    let error = null
    if (on) {
      let track = null
      try { track = await openMicrophone() } catch (err) { error = err }
      if (closed || mic) { track?.stop(); return !!mic }
      mic = track
    } else {
      mic.stop()
      mic = null
    }
    if (!error) {
      log(`Microphone ${on ? 'on' : 'off'}`, 'ok')
      await connect()
    }
    onSound?.(!!mic, error)
    streamListeners.forEach(cb => cb(currentStream))
    return !!mic
  }

  async function use(stream) {
    currentStream = tune(stream)
    // Same WebRTC session, new camera: no reconnect, viewers keep playing.
    try { await sender?.replaceTrack(stream.getVideoTracks()[0]) } catch { connect() }
    streamListeners.forEach(cb => cb(stream))
  }

  async function switchCamera() {
    // The old camera is stopped before the other one opens (Android: one at a time).
    let res
    try {
      res = await switchFacing(currentStream, currentFacing, VIDEO)
    } catch (err) {
      if (err.restored) await use(err.restored)
      throw err
    }
    currentFacing = res.facing
    await use(res.stream)
    log(`Switched to ${res.facing}`, 'ok')
    return res.facing
  }

  function onStreamChange(cb) {
    streamListeners.push(cb)
    return () => {
      const i = streamListeners.indexOf(cb)
      if (i >= 0) streamListeners.splice(i, 1)
    }
  }

  function close() {
    closed = true
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    currentStream?.getTracks().forEach(t => t.stop())     // the camera goes off right away
    mic?.stop()
    mic = null
    hangUp(location, pc)
    location = null
    pc = null
  }

  async function getStats() {
    const out = { transport: 'webrtc', state: pc?.connectionState || 'closed' }
    try {
      const report = await sender?.getStats()
      report?.forEach((s) => {
        if (s.type === 'outbound-rtp' && s.kind === 'video') {
          Object.assign(out, { fps: s.framesPerSecond, width: s.frameWidth, height: s.frameHeight,
            bytesSent: s.bytesSent, limitation: s.qualityLimitationReason })
        }
      })
    } catch { /* no stats yet */ }
    return out
  }

  return {
    transport: 'webrtc',
    path: 'hub',
    getRoute: () => route,
    getStream: () => currentStream,
    getFacingMode: () => currentFacing,
    switchCamera,
    onStreamChange,
    canSound: () => cfg.sound === true,
    hasSound: () => !!mic,
    setSound,
    close,
    getStats,
  }
}

// ════════════════════════ PLAYER ════════════════════════

/**
 * Play `streamId` from the hub into `video`. onState: 'connecting' | 'waiting'
 * (the hub has no such stream yet — retrying) | 'live' | 'offline' | 'refused' (it
 * carries sound and this login isn't its owner's). The sound comes into the same
 * element, so the two stay together; whether it is heard is up to `video.muted`.
 * onSound(true | false) says after every connection whether there is any; `sound:
 * false` doesn't ask for it. Returns { close, refresh, getStats }.
 */
export function playStream(streamId, video, { whep, onState, onSound, sound = true } = {}) {
  let closed = false
  let pc = null
  let location = null
  let attempts = 0
  let timer = null
  let stallTimer = null
  let route = ''
  let old = null                                // the connection that plays on until the fresh one shows a picture
  const isLate = createLateWatch()

  function dropOld() {
    if (old) hangUp(old.location, old.pc)
    old = null
  }

  function clearTimers() {
    if (timer) { clearTimeout(timer); timer = null }
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = null }
  }

  function retry(state, delay) {
    if (closed) return
    onState?.(state)
    clearTimers()
    timer = setTimeout(() => { timer = null; connect() }, delay)
  }

  /** fresh: only the browser's buffer is to blame, so the running connection stays until the new one shows something. */
  async function connect(fresh = false) {
    if (closed) return
    clearTimers()
    dropOld()
    if (fresh) old = { pc, location }
    else hangUp(location, pc)
    pc = null
    location = null

    const cfg = await getMediaConfig()
    if (closed) return
    const url = whep || (cfg.whep || '').replace('{stream}', encodeURIComponent(streamId))
    if (!url) { retry('offline', backoff(++attempts)); return }
    const me = new RTCPeerConnection({ iceServers: shortIceServers(cfg.ice_servers), bundlePolicy: 'max-bundle' })
    pc = me
    me.addTransceiver('video', { direction: 'recvonly' })
    if (sound) me.addTransceiver('audio', { direction: 'recvonly' })
    const media = new MediaStream()
    let audible = false
    me.addEventListener('track', (e) => {
      if (pc !== me) return
      media.addTrack(e.track)
      if (e.track.kind !== 'video') { audible = true; return }
      const show = () => {
        if (pc !== me) return
        video.srcObject = media
        video.play?.().catch(() => {})
        dropOld()
      }
      if (old) e.track.addEventListener('unmute', show, { once: true })
      else show()
      // No media for a while (the publisher went away): reconnect.
      e.track.addEventListener('mute', () => {
        if (stallTimer) clearTimeout(stallTimer)
        stallTimer = setTimeout(() => { if (pc === me) retry('offline', 500) }, STALL_MS)
      })
      e.track.addEventListener('unmute', () => {
        if (stallTimer) { clearTimeout(stallTimer); stallTimer = null }
        onState?.('live')
      })
    })
    let up = false                              // before that, `connected` below decides
    me.addEventListener('connectionstatechange', () => {
      if (pc !== me) return
      const st = me.connectionState
      if (st === 'connected') { up = true; attempts = 0; onState?.('live') }
      else if (!up) return
      else if (st === 'failed' || st === 'closed') retry('offline', backoff(++attempts))
      else if (st === 'disconnected') {
        stallTimer = setTimeout(() => { if (pc === me && me.connectionState === 'disconnected') retry('offline', 500) }, STALL_MS)
      }
    })
    try {
      if (!old) onState?.('connecting')
      const res = await exchange(url, me, { said: cfg.route })
      if (pc !== me) { hangUp(res.location, me); return }
      location = res.location
      route = res.route
      whenEnded(me.getReceivers()[0], () => { if (pc === me && up) retry('connecting', QUICK_MS) })
      if (audible) {
        const r = me.getReceivers().find(x => x.track?.kind === 'video')
        if (r && 'jitterBufferTarget' in r) r.jitterBufferTarget = WITH_SOUND_MS
      }
      onSound?.(audible)
      await connected(me, route)
    } catch (err) {
      if (pc !== me) return
      // 404: nobody publishes this stream (yet) — an annotated view takes a
      // second or two to start; a camera may still be connecting, or connect anew.
      if (err.status === 404 && ++attempts <= QUICK_TRIES) retry('connecting', QUICK_MS)
      else if (err.status === 404) retry('waiting', attempts <= QUICK_TRIES + 10 ? 1000 : 3000)
      else if (err.status === 403) retry('refused', 30000)                      // until its microphone is off
      else if (!err.status && location && routes.failed(route)) retry('connecting', 0)    // the next way
      else retry('offline', backoff(++attempts))
    }
  }

  async function getStats() {
    const out = { transport: 'webrtc', state: pc?.connectionState || 'closed', route, at: Date.now() }
    try {
      const report = await pc?.getStats()
      report?.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          Object.assign(out, { fps: s.framesPerSecond, width: s.frameWidth, height: s.frameHeight,
            bytesReceived: s.bytesReceived, packetsReceived: s.packetsReceived, packetsLost: s.packetsLost,
            jitterBufferDelay: s.jitterBufferDelay, jitterBufferEmittedCount: s.jitterBufferEmittedCount,
            framesDecoded: s.framesDecoded, framesDropped: s.framesDropped, jitter: s.jitter })
        } else if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime !== undefined) {
          out.roundTripTime = s.currentRoundTripTime
        }
      })
    } catch { /* no stats yet */ }
    return out
  }

  connect()
  const lateTimer = setInterval(async () => {
    const me = pc
    if (me?.connectionState === 'connected' && !old && isLate(await getStats()) && pc === me) connect(true)
  }, 1000)

  return {
    transport: 'webrtc',
    close() {
      closed = true
      clearInterval(lateTimer)
      clearTimers()
      dropOld()
      hangUp(location, pc)
      location = null
      pc = null
      if (video) video.srcObject = null
    },
    refresh() { attempts = 0; connect() },
    getStats,
  }
}
