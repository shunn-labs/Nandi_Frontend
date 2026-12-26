import test from 'node:test'
import assert from 'node:assert/strict'
import { AWAY_MS, bitrateFor, cameraWish, createLateWatch, createRouteMemory, hasRelayAddress, heldBack, quality, shortIceServers } from './mediaRoute.js'

test('a way that does not work is left alone for ten minutes, and the next one is asked for', () => {
  let t = 1000
  const m = createRouteMemory(() => t)
  assert.equal(m.url('https://s/cam/whep'), 'https://s/cam/whep')
  assert.equal(m.likely('home'), 'home')
  assert.equal(m.failed('server'), false)                    // there is no other way after it: no quick retry
  assert.equal(m.url('https://s/cam/whep'), 'https://s/cam/whep')
  assert.equal(m.failed('home'), true)
  assert.equal(m.url('https://s/cam/whep'), 'https://s/cam/whep?route=outside')
  assert.equal(m.likely('home'), 'outside')
  t += 60 * 1000
  assert.equal(m.failed('outside'), true)
  assert.equal(m.url('https://s/cam/whep?key=1'), 'https://s/cam/whep?key=1&route=server')
  assert.equal(m.likely('home'), 'server')
  t += AWAY_MS - 60 * 1000 + 1                               // home may be tried again, outside not yet
  assert.equal(m.likely('home'), 'home')
  assert.equal(m.likely('outside'), 'server')
  t += 60 * 1000
  assert.equal(m.url('https://s/cam/whep'), 'https://s/cam/whep')
  m.failed('home')
  m.failed('outside')
  m.reset()                                                  // the device changed networks
  assert.equal(m.likely('home'), 'home')
  assert.equal(m.likely('outside'), 'outside')
})

test('an offer with an address at Cloudflare is told from one without', () => {
  const line = (type) => `v=0\r\na=candidate:1 1 udp 41885695 104.30.1.2 50000 typ ${type} raddr 1.2.3.4 rport 5\r\na=mid:0\r\n`
  assert.equal(hasRelayAddress(line('relay')), true)
  assert.equal(hasRelayAddress(line('srflx')), false)
  assert.equal(hasRelayAddress('v=0\r\n'), false)
  assert.equal(hasRelayAddress(undefined), false)
})

test('an older Sanjay that says no route counts as the server', () => {
  assert.equal(createRouteMemory().likely(undefined), 'server')
  assert.equal(createRouteMemory().failed(null), false)
})

test('full HD at home, 720p outside', () => {
  assert.equal(cameraWish('home').width.ideal, 1920)
  assert.equal(cameraWish('server').height.ideal, 720)
  assert.equal(cameraWish('outside').height.ideal, 720)
  assert.equal(bitrateFor(1920, 1080, 'outside'), 4e6)
  assert.equal(bitrateFor(1920, 1080, 'home'), 8e6)
  assert.equal(bitrateFor(1920, 1080, 'server'), 4e6)
  assert.equal(bitrateFor(1280, 720, 'home'), 4e6)
  assert.equal(bitrateFor(640, 360, 'home'), 1.5e6)
  assert.equal(bitrateFor(0, 0, 'home'), 4e6)                // the browser didn't say
})

const look = (over = {}) => ({ at: 10_000, width: 1920, height: 1080, framesDecoded: 500, route: 'home', bytesReceived: 1_000_000,
  packetsReceived: 1000, packetsLost: 0, jitterBufferDelay: 3, jitterBufferEmittedCount: 100, roundTripTime: 0.004, ...over })

test('what a tile says about its picture', () => {
  assert.equal(quality(null, null), null)
  assert.equal(quality(null, look({ width: 0 })), null)      // connected, no picture yet
  const now = look({ at: 12_000, bytesReceived: 2_250_000, packetsReceived: 1990, packetsLost: 10, framesDecoded: 560,
    jitterBufferDelay: 5.16, jitterBufferEmittedCount: 160 })
  assert.deepEqual(quality(look(), now), { short: '1080p · 30/s', long: 'home network · 5.0 Mbit/s · 38 ms · 1% lost' })
  assert.equal(quality(look(), look({ at: 12_000, width: 1080, height: 1920, framesDecoded: 530 })).short, '1080p · 15/s')   // upright phone
  assert.equal(quality(look(), look({ at: 12_000 })).short, 'the picture stands still')      // connected, nothing comes
  assert.equal(quality(null, look()).short, '1080p')         // the first look can't count yet
  assert.equal(quality(null, look({ route: 'server' })).long, 'over the server · 32 ms · 0% lost')
  assert.equal(quality(null, look({ route: 'outside' })).long, 'through Cloudflare · 32 ms · 0% lost')
})

test('a new connection starts counting again', () => {
  const now = look({ at: 12_000, bytesReceived: 5000, packetsReceived: 10, jitterBufferDelay: 0.1, jitterBufferEmittedCount: 5 })
  assert.equal(quality(look(), now).long, 'home network · 22 ms · 0% lost')
})

/** A player's stats, second by second: `run(held ms, pictures)` adds one second and returns them. */
function player() {
  const s = { bytesReceived: 0, framesDecoded: 0, jitterBufferDelay: 0, jitterBufferEmittedCount: 0 }
  return (held, pictures = 30) => {
    s.bytesReceived += 1000 * pictures; s.framesDecoded += pictures
    s.jitterBufferEmittedCount += pictures; s.jitterBufferDelay += pictures * held / 1000
    return { ...s }
  }
}

test('how long the browser holds a picture back', () => {
  const run = player(), a = run(30), b = run(1200)
  assert.equal(Math.round(heldBack(a, b)), 1200)
  assert.equal(Math.round(heldBack(null, a)), 30)
  assert.equal(Math.round(heldBack(b, a)), 30, 'smaller numbers are those of a new connection')
  assert.equal(heldBack(b, b), null, 'nothing was shown')
  assert.equal(heldBack(null, { state: 'closed' }), null)
})

test('a picture that stays late is worth a fresh connection, a short hiccup is not', () => {
  let t = 0
  const isLate = createLateWatch(() => t), run = player()
  const secs = (n, held, pictures) => { let yes = 0; for (let i = 0; i < n; i++) { t += 1000; yes += isLate(run(held, pictures)) } return yes }
  assert.equal(secs(20, 60), 0)
  assert.equal(secs(3, 900), 0, 'may pass by itself')
  assert.equal(secs(10, 60), 0)
  assert.equal(secs(10, 900, 0), 0, 'nothing arrives: that is a matter of the connection itself')
  assert.equal(secs(4, 900), 1)
  assert.equal(secs(29, 900), 0, 'it had its chance: not again for half a minute')
  assert.equal(secs(2, 900), 1)
  assert.equal(secs(58, 900), 0, 'then not for a minute')
  assert.equal(secs(2, 900), 1)
})

test('of the relay addresses only those that every firewall lets out', () => {
  const cloudflare = [
    { urls: ['stun:c:3478', 'stun:c:53'] },
    { urls: ['turn:c:3478?transport=udp', 'turn:c:3478?transport=tcp', 'turns:c:5349?transport=tcp', 'turn:c:53?transport=udp',
      'turn:c:80?transport=tcp', 'turns:c:443?transport=tcp'], username: 'u', credential: 'p' },
  ]
  assert.deepEqual(shortIceServers(cloudflare), [
    { urls: ['stun:c:3478', 'stun:c:53'] },
    { urls: ['turn:c:80?transport=tcp', 'turns:c:443?transport=tcp'], username: 'u', credential: 'p' },
  ])
  const own = [{ urls: 'turn:own:3478?transport=udp', username: 'u', credential: 'p' }]
  assert.deepEqual(shortIceServers(own), own)
  assert.deepEqual(shortIceServers(undefined), [])
})
