// ═══════════════════════════════════════════════════════════
//  micUse.js  –  does this page use the microphone right now?
//
//  On a PC the brain takes a recording browser for a call and keeps Nandi
//  quiet there (Brain: manager/pc_calls.py, spec L-034). A Nandi page in a
//  browser records too (Live, dictation, voice ID, a microphone stream), so
//  it says so in its presence frame, and the brain takes it off the count.
//
//  Every part of the page asks the browser itself for the microphone. This
//  one place watches the browser's answer instead of telling each of them to
//  report: the tracks that were given out and are still live. Nothing about
//  a recording is changed or kept.
// ═══════════════════════════════════════════════════════════

const live = new Set()
const subs = new Set()

function tell() {
  for (const fn of [...subs]) {
    try { fn() } catch (err) { console.warn('[mic] listener failed:', err) }
  }
}

function forget(track) {
  if (live.delete(track) && !live.size) tell()
}

/** Counts one sound track until it ends or is stopped. */
function follow(track) {
  live.add(track)
  const stop = track.stop
  track.stop = function () {                          // stopping a track fires no event
    try { return stop.apply(track, arguments) } finally { forget(track) }
  }
  track.addEventListener?.('ended', () => forget(track))
  if (live.size === 1) tell()
}

/** Starts watching (once per page). */
export function watchMic(md = globalThis.navigator?.mediaDevices) {
  if (!md || typeof md.getUserMedia !== 'function' || md.nandiWatched) return
  const ask = md.getUserMedia
  try {
    md.getUserMedia = async function (constraints) {
      const stream = await ask.call(md, constraints)
      try {
        for (const t of stream.getAudioTracks()) follow(t)
      } catch (err) {
        console.warn('[mic] not counted:', err)
      }
      return stream
    }
    md.nandiWatched = true
  } catch (err) {
    console.warn('[mic] this browser does not let the page watch its microphone:', err)
  }
}

export const micInUse = () => live.size > 0

/** fn() when the page starts to use the microphone, and when it no longer does. */
export function onMicUse(fn) {
  subs.add(fn)
  return () => { subs.delete(fn) }
}
