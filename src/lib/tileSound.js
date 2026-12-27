// ═══════════════════════════════════════════════════════════
//  tileSound.js  –  the small decisions about the sound of a live view (no browser needed)
// ═══════════════════════════════════════════════════════════

/**
 * Is this screen most likely the very device whose microphone the view carries?
 * Then its speaker starts off: the microphone would hear it and the two would
 * whistle. Only a guess from the stream's id, so the sound button is one tap away.
 */
export function isOwnMicrophone(streamId, { clientId = '', ua = '', touch = false } = {}) {
  const id = String(streamId || '').toLowerCase()
  if (!id) return false
  if (clientId && id.startsWith(`${clientId.toLowerCase()}_`)) return true      // this browser's own camera
  // A big tablet's browser calls itself a Linux computer; its touch screen gives it away.
  if (/android/i.test(ua) || (touch && /linux/i.test(ua))) {
    const tablet = !/mobile/i.test(ua)
    return id.includes('phone') && tablet === id.startsWith('tab')              // phone_… / tab_phone_…
  }
  return /linux/i.test(ua) && id.startsWith('ubuntu_pc')
}

/** What the sound button of a view says: { on, text, title }. */
export function soundButton({ hear, blocked = false, own = false }) {
  if (blocked) return { on: false, text: 'Tap to hear', title: 'This browser plays sound only after a tap' }
  if (hear) return { on: true, text: 'Sound on', title: 'Turn the sound off on this screen' }
  if (own) {
    return { on: false, text: 'Muted, own microphone',
      title: 'This device is the microphone: with its speaker on, the two may whistle. Tap to hear it anyway.' }
  }
  return { on: false, text: 'Sound off', title: 'Turn the sound on for this screen' }
}

/** Why the microphone could not be added to this device's camera. */
export function microphoneError(err) {
  const rest = ' The picture goes on without sound.'
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
    return `Microphone blocked. Allow microphone access for this site, then try again.${rest}`
  }
  if (err?.name === 'NotFoundError') return `No microphone found on this device.${rest}`
  return `The microphone could not be added: ${err?.message || 'unknown error'}.${rest}`
}
