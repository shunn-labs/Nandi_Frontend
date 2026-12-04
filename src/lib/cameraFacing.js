// cameraFacing.js — open the front or the back camera reliably.
//
// Phones differ in how they answer "the front camera, please":
//   1. most honour facingMode {exact: 'user' | 'environment'};
//   2. some refuse `exact` (OverconstrainedError) but list their cameras with a
//      label that says front / back, so the camera is picked by its deviceId;
//   3. as a last resort the loose facingMode is a hint the browser may ignore.
// Android Chrome can have only ONE camera open at a time: callers must stop the
// old camera's tracks BEFORE asking for the other one, or getUserMedia fails
// with "Could not start video source" (NotReadableError).

const FRONT_RE = /front|user|face|selfie/i
const BACK_RE = /back|rear|environment|world/i

export const otherFacing = (mode) => (mode === 'user' ? 'environment' : 'user')

async function deviceIdFor(mode) {
  try {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput')
    if (!cams.length) return null
    const want = mode === 'user' ? FRONT_RE : BACK_RE
    const named = cams.find(d => want.test(d.label || ''))
    if (named) return named.deviceId || null
    // Unlabelled (no permission yet) or unusual names: phones list the front camera
    // first and the back camera last.
    if (cams.length < 2) return null
    return (mode === 'user' ? cams[0] : cams[cams.length - 1]).deviceId || null
  } catch {
    return null
  }
}

// video: extra video constraints (width, height, frameRate…).
export async function openCamera(mode, video = {}) {
  const tries = [
    async () => ({ video: { ...video, facingMode: { exact: mode } }, audio: false }),
    async () => {
      const id = await deviceIdFor(mode)
      return id ? { video: { ...video, deviceId: { exact: id } }, audio: false } : null
    },
    async () => ({ video: { ...video, facingMode: mode }, audio: false }),
  ]
  let lastErr = null
  for (const make of tries) {
    const constraints = await make()
    if (!constraints) continue
    try {
      return await navigator.mediaDevices.getUserMedia(constraints)
    } catch (err) {
      lastErr = err
      // Permission refused or the camera is busy: another constraint won't help.
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') throw err
    }
  }
  throw lastErr || new Error('No camera found')
}

// Stop the old stream first, then open the other side; if that fails, reopen the old
// side so sharing doesn't die. Returns { stream, facing } or throws the original error
// with `.restored` = the stream of the side that was reopened (or null).
export async function switchFacing(currentStream, currentFacing, video = {}) {
  const next = otherFacing(currentFacing)
  currentStream?.getTracks().forEach(t => t.stop())
  try {
    return { stream: await openCamera(next, video), facing: next }
  } catch (err) {
    let restored = null
    try { restored = await openCamera(currentFacing, video) } catch { /* no camera at all now */ }
    err.restored = restored
    throw err
  }
}
