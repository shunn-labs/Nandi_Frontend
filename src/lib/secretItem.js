// A show_secret frame (the brain's vault__key_show, after his Allow tap) → the key of a key card
// (components/SecretCard.jsx), or null when the frame is not usable:
//   { id, at (ms), name, where, value, life }
// `life`: the seconds it stays when he does not lock it, held between 5 s and 5 minutes. Locked or not,
// 5 minutes is the end (the rule book's row `key`, lib/stage/rules.ts).

const LIFE_S = 60
const MAX_LIFE_S = 300
// What is drawn: the first characters, so he sees which key it is, and always as many stars, so nobody
// sees how long it is. Of a short key even four characters would be too much.
const SHOWN = 4
const SHORT = 12
const STARS = '*'.repeat(16)

export function secretItem(f, now = Date.now()) {
  const name = typeof f?.name === 'string' ? f.name.slice(0, 120) : ''
  const value = typeof f?.value === 'string' ? f.value : ''
  if (!name || !value) return null
  return {
    id: typeof f.wid === 'string' && f.wid ? f.wid : `secret-${now}`,
    at: now,
    name,
    where: typeof f.where === 'string' ? f.where.slice(0, 200) : '',
    value,
    life: Math.min(Math.max(Number(f.ttl) || LIFE_S, 5), MAX_LIFE_S),
  }
}

/** The key as it is drawn: "sk-a****************". */
export const masked = (value) => (value.length < SHORT ? '' : value.slice(0, SHOWN).replace(/\s/g, '')) + STARS
