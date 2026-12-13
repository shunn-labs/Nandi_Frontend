// A show_secret frame (the brain's vault__key_show, after his Allow tap) → a key card item
// for SecretCard, or null when the frame is not usable. `until` is when the card and its
// value go away: the frame's ttl, held between 5 s and 2 minutes.

const MAX_TTL_S = 120

export function secretItem(f, now = Date.now()) {
  const name = typeof f?.name === 'string' ? f.name.slice(0, 120) : ''
  const value = typeof f?.value === 'string' ? f.value : ''
  if (!name || !value) return null
  const ttl = Math.min(Math.max(Number(f.ttl) || 60, 5), MAX_TTL_S)
  return {
    id: typeof f.wid === 'string' && f.wid ? f.wid : `secret-${now}`,
    name,
    where: typeof f.where === 'string' ? f.where.slice(0, 200) : '',
    value,
    until: now + ttl * 1000,
  }
}
