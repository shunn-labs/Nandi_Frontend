import React, { useCallback, useEffect, useRef, useState } from 'react'
import { FALLBACKS, getRecentTalks, getTalkSettings, putTalkSettings } from '../lib/talkApi.js'
import { movePlace, orderedPlaces } from '../lib/talk.js'

const REFRESH_MS = 20000

/**
 * Console ▸ Devices, talk mode (Brain: api/talk.py): which device Nandi tries
 * first when she has something to say — the owner's order, with ↑ / ↓ — what
 * happens when nobody answers anywhere, whether each place could take a talk
 * right now (and the brain's plain reason when not), and what she said lately.
 *
 * Asked when `active` turns true (the tab opens) and every 20 s while it stays
 * so. A brain without talk mode answers 404: then nothing is shown at all.
 */
export default function TalkPanel({ active }) {
  const [settings, setSettings] = useState(null)
  const [talks, setTalks] = useState(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const liveRef = useRef(true)

  const load = useCallback(async () => {
    try {
      const next = await getTalkSettings()
      if (!liveRef.current) return
      setSettings(next)
      setError('')
      if (!next) return
      const recent = await getRecentTalks(20).catch(() => null)
      if (liveRef.current) setTalks(recent)
    } catch (err) {
      if (liveRef.current) setError(`Could not load: ${err.message || err}`)
    }
  }, [])

  useEffect(() => {
    liveRef.current = true
    if (!active) return () => { liveRef.current = false }
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      liveRef.current = false
      clearInterval(timer)
    }
  }, [active, load])

  const save = async (patch) => {
    setSaving(true)
    try {
      const next = await putTalkSettings(patch)
      if (next && liveRef.current) setSettings(next)
      if (liveRef.current) setError('')
    } catch (err) {
      if (liveRef.current) setError(`Not saved: ${err.message || err}`)
    } finally {
      if (liveRef.current) setSaving(false)
    }
  }

  if (!settings) return error ? <div className="cams__error">{error}</div> : null

  const list = orderedPlaces(settings)
  const order = list.map(p => p.place)

  return (
    <div className="talk">
      <div className="cams__head">
        Who Nandi talks to first
        {!settings.enabled && <span className="devices__note">talk mode is off on the brain</span>}
      </div>
      {list.length === 0 && <div className="console__empty">No devices known yet.</div>}
      {list.length > 0 && (
        <table className="devices talk__order">
          <tbody>
            {list.map((p, i) => (
              <tr key={p.place}>
                <td>{i + 1}. {p.label}</td>
                <td className={p.eligible ? 'devices__on' : 'devices__off'}>
                  {p.eligible ? (p.busy ? 'ready · busy now' : 'ready') : (p.online ? 'not now' : 'offline')}
                </td>
                <td>{p.eligible ? '' : p.why}</td>
                <td className="talk__move">
                  <button className="devices__btn" disabled={saving || i === 0} onClick={() => save({ order: movePlace(order, i, -1) })}
                    aria-label={`Move ${p.label} up`} title="Try it earlier">↑</button>
                  <button className="devices__btn" disabled={saving || i === list.length - 1} onClick={() => save({ order: movePlace(order, i, 1) })}
                    aria-label={`Move ${p.label} down`} title="Try it later">↓</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <label className="talk__fallback">
        If nobody answers
        <select value={settings.fallback} disabled={saving} onChange={(e) => save({ fallback: e.target.value })}>
          {FALLBACKS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
      </label>
      {error && <div className="cams__error">{error}</div>}

      {talks && (
        <>
          <div className="cams__head">What Nandi said by herself</div>
          {talks.length === 0 && <div className="console__empty">Nothing yet.</div>}
          {talks.length > 0 && (
            <table className="devices talk__recent">
              <tbody>
                {talks.map(t => (
                  <tr key={t.id}>
                    <td>{when(t.createdAt)}</td>
                    <td className="talk__line" title={t.speech}>{t.title || t.speech}</td>
                    <td className={t.state === 'acked' ? 'devices__on' : 'devices__off'}>{result(t)}</td>
                    <td>{t.attempts.map(a => `${a.label}: ${a.reason || a.state}`).join(' · ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  )
}

function result(t) {
  switch (t.state) {
    case 'acked': return `answered${t.ackedOn ? ` on ${t.ackedOn}` : ''}`
    case 'fallback': return t.fallback === 'whatsapp' ? 'sent to WhatsApp' : t.fallback === 'digest' ? 'saved for later' : 'not answered'
    case 'dropped': return 'dropped'
    case 'waiting': return 'waiting'
    case 'active': return 'trying now'
    default: return t.state
  }
}

function when(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
}
