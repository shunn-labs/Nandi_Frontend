// Vision and audio had an address each (vision., audio., media.shunnlabs.in, on staging with dev- in front)
// until 25 Dec 2026. Now both are Sanjay: sanjay.shunnlabs.in and dev-sanjay.shunnlabs.in. An old address that
// this browser saved in its settings is read as the new one; anything else comes back unchanged.
const OLD_HOST = /^((?:https?|wss?):\/\/)(dev-)?(?:vision|audio|media)\.shunnlabs\.in(?=[:/?#]|$)/i

export function movedAddress(address) {
  return (address || '').trim().replace(OLD_HOST, (_, scheme, dev) => `${scheme}${dev || ''}sanjay.shunnlabs.in`)
}
