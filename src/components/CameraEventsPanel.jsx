import React, { useCallback, useEffect, useState } from 'react'
import {
  activityStatus, describeSegment, getAccuracy, getSegment, listActivityCameras,
  listSegments, mediaUrl, setActivityCamera, setVerdict,
} from '../lib/activityApi.js'
import './CameraEventsPanel.css'

/**
 * Camera events (demo): what each switched-on camera saw, as a timeline.
 *
 * Left: cameras with a Watch switch (the vision server keeps the GPU's
 * "activity" task and a rolling recording running while the camera is live),
 * who is in view right now, and today's ✓/✗ accuracy per event type.
 * Right: segments (one visit or happening), newest first, with a snapshot,
 * Claude Haiku's title and a severity; open one for its clip, description and
 * every event, each with ✓ / ✗ so accuracy can be measured.
 *
 * Not wired into Nandi: it talks to the vision server only.
 *
 * active   the tab is visible: load then, and refresh every 10 s.
 * vision   useVisionBoxes(): "Live boxes" opens `<camera>_activity` on the stage.
 */
const SEV_LABEL = { normal: 'normal', notable: 'notable', alert: 'alert' }

export default function CameraEventsPanel({ active, vision }) {
  const [status, setStatus] = useState(null)
  const [cams, setCams] = useState([])
  const [segs, setSegs] = useState([])
  const [acc, setAcc] = useState([])
  const [camera, setCamera] = useState('')
  const [severity, setSeverity] = useState('')
  const [openId, setOpenId] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  const load = useCallback(async () => {
    try {
      const st = await activityStatus()
      setStatus(st)
      if (!st.enabled) { setError('Camera events are off on this vision server.'); return }
      const since = startOfToday()
      const [c, s, a] = await Promise.all([
        listActivityCameras(), listSegments({ camera, severity, limit: 60 }), getAccuracy({ since }),
      ])
      setCams(c)
      setSegs(s)
      setAcc(a)
      setError('')
    } catch (err) {
      setError(err.message)
    }
  }, [camera, severity])

  useEffect(() => {
    if (!active) return undefined
    load()
    const id = setInterval(load, 10000)
    return () => clearInterval(id)
  }, [active, load])

  const toggle = async (c) => {
    setBusy(c.camera)
    try {
      await setActivityCamera(c.camera, { enabled: !c.enabled })
      await load()
    } catch (err) {
      setError(`Could not switch ${c.name}: ${err.message}`)
    } finally {
      setBusy('')
    }
  }

  const names = Object.fromEntries(cams.map(c => [c.camera, c.name]))

  return (
    <div className="cev">
      <aside className="cev__side">
        <div className="cams__head">
          Cameras
          <button className="logs__clear" onClick={load}>Refresh</button>
        </div>
        {cams.length === 0 && !error && <div className="console__empty">No camera on the media hub yet.</div>}
        {cams.map(c => (
          <div key={c.camera} className={`cev__cam${c.enabled ? ' cev__cam--on' : ''}`}>
            <div className="cev__camrow">
              <label className="cev__switch" title="Watch this camera all the time">
                <input type="checkbox" checked={c.enabled} disabled={busy === c.camera} onChange={() => toggle(c)} />
                <span>{c.name}</span>
              </label>
              <span className={c.live ? 'devices__on' : 'devices__off'}>{c.live ? 'live' : 'offline'}</span>
            </div>
            <div className="cev__camnow">
              {camLine(c)}
              {c.enabled && c.live && (
                <button className="cev__link" onClick={() => vision?.openStream(c.view, `${c.name} · events`)}
                  title="Show this camera with boxes, names, posture and action">Live boxes</button>
              )}
            </div>
          </div>
        ))}

        <div className="cams__head">Accuracy today</div>
        {acc.length === 0 ? <div className="console__empty">Mark events ✓ or ✗ to measure it.</div> : (
          <table className="devices cev__acc">
            <tbody>
              {acc.map(r => (
                <tr key={r.type}>
                  <td>{r.type.replace(/_/g, ' ')}</td>
                  <td className="devices__on">✓{r.ok}</td>
                  <td className="cev__bad">✗{r.wrong}</td>
                  <td>{r.precision == null ? '–' : `${Math.round(r.precision * 100)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {status && (
          <div className="cev__status">
            Descriptions: {status.describer ? `${status.described_today ?? 0}/${status.describe_cap} today` : 'off'}
            {' · '}clips: {status.record ? `kept ${status.record_keep}` : 'off'}
            {Object.keys(status.errors || {}).length > 0 && (
              <div className="cev__bad" title={JSON.stringify(status.errors)}>
                problem: {Object.keys(status.errors).join(', ')}
              </div>
            )}
          </div>
        )}
      </aside>

      <main className="cev__main">
        {openId ? (
          <SegmentDetail id={openId} names={names} onBack={() => { setOpenId(null); load() }} />
        ) : (
          <>
            <div className="cev__filters">
              <select value={camera} onChange={e => setCamera(e.target.value)}>
                <option value="">All cameras</option>
                {cams.map(c => <option key={c.camera} value={c.camera}>{c.name}</option>)}
              </select>
              <select value={severity} onChange={e => setSeverity(e.target.value)}>
                <option value="">Everything</option>
                <option value="notable">Notable and alerts</option>
                <option value="alert">Alerts only</option>
              </select>
            </div>
            {error && <div className="cams__error">{error}</div>}
            {!error && segs.length === 0 && (
              <div className="console__empty">Nothing yet. Switch a camera on and walk in front of it.</div>
            )}
            <div className="cev__list">
              {segs.map(s => (
                <button key={s.id} className={`cev__seg cev__seg--${s.severity}`} onClick={() => setOpenId(s.id)}>
                  {s.thumb_key ? <img src={mediaUrl(s.thumb_key)} alt="" loading="lazy" /> : <div className="cev__nothumb" />}
                  <div className="cev__segtext">
                    <div className="cev__segtop">
                      <span className={`cev__sev cev__sev--${s.severity}`}>{SEV_LABEL[s.severity] || s.severity}</span>
                      <span className="cev__time">{timeRange(s)}</span>
                      <span className="cev__camname">{names[s.camera] || s.camera}</span>
                      {s.status === 'open' && <span className="cev__liveseg">now</span>}
                    </div>
                    <div className="cev__title">{s.title || fallbackTitle(s)}</div>
                    <div className="cev__meta">{segMeta(s)}</div>
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  )
}

function SegmentDetail({ id, names, onBack }) {
  const [seg, setSeg] = useState(null)
  const [error, setError] = useState('')
  const [big, setBig] = useState('')

  const load = useCallback(async () => {
    try { setSeg(await getSegment(id)); setError('') } catch (err) { setError(err.message) }
  }, [id])
  useEffect(() => {
    load()
    const t = setInterval(load, 8000)       // the clip and description arrive after closing
    return () => clearInterval(t)
  }, [load])

  const mark = async (ev, verdict) => {
    const next = ev.verdict === verdict ? null : verdict
    try {
      await setVerdict(ev.id, next)
      setSeg(s => ({ ...s, events: s.events.map(e => (e.id === ev.id ? { ...e, verdict: next } : e)) }))
    } catch (err) {
      setError(err.message)
    }
  }

  const redo = async () => {
    try { await describeSegment(id); load() } catch (err) { setError(err.message) }
  }

  if (!seg) return <div className="cev__detail">{error ? <div className="cams__error">{error}</div> : 'Loading…'}</div>
  return (
    <div className="cev__detail">
      <div className="cev__detailhead">
        <button className="devices__btn" onClick={onBack}>← Timeline</button>
        <span className={`cev__sev cev__sev--${seg.severity}`}>{seg.severity}</span>
        <span className="cev__time">{timeRange(seg)}</span>
        <span className="cev__camname">{names[seg.camera] || seg.camera}</span>
      </div>
      {error && <div className="cams__error">{error}</div>}
      <div className="cev__detailbody">
        <div className="cev__media">
          {seg.clip_key
            ? <video src={mediaUrl(seg.clip_key)} controls preload="metadata" playsInline />
            : <div className="cev__noclip">{clipText(seg)}</div>}
          {big && <img className="cev__big" src={mediaUrl(big)} alt="" onClick={() => setBig('')} />}
        </div>
        <div className="cev__about">
          <div className="cev__title">{seg.title || fallbackTitle(seg)}</div>
          <p className="cev__desc">{seg.description || describeText(seg)}</p>
          {seg.classification && <div className="cev__meta">Haiku: {seg.classification}</div>}
          <div className="cev__meta">{segMeta(seg)}</div>
          {['failed', 'cap', 'refused'].includes(seg.describe_status) &&
            <button className="devices__btn" onClick={redo}>Describe again</button>}
        </div>
      </div>
      <table className="devices cev__events">
        <tbody>
          {(seg.events || []).map(e => (
            <tr key={e.id}>
              <td className="cev__time">{clock(e.ts)}</td>
              <td>
                {e.snapshot_key
                  ? <img className="cev__snap" src={mediaUrl(e.snapshot_key)} alt="" loading="lazy" onClick={() => setBig(e.snapshot_key)} />
                  : null}
              </td>
              <td className={`cev__evtype cev__sev--${e.severity}`}>{e.type.replace(/_/g, ' ')}</td>
              <td>{e.text}{e.confidence != null ? <span className="cev__conf"> {Math.round(e.confidence * 100)}%</span> : null}</td>
              <td className="cev__marks">
                <button className={`cev__mark${e.verdict === 'ok' ? ' cev__mark--ok' : ''}`} onClick={() => mark(e, 'ok')} title="Right">✓</button>
                <button className={`cev__mark${e.verdict === 'wrong' ? ' cev__mark--wrong' : ''}`} onClick={() => mark(e, 'wrong')} title="Wrong">✗</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── wording ───────────────────────────────────────────────────────── //
function startOfToday() {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return Math.floor(d.getTime() / 1000)
}

function clock(ts) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function timeRange(s) {
  const a = new Date(s.started_at * 1000)
  const day = a.toDateString() === new Date().toDateString() ? '' : `${a.toLocaleDateString([], { day: 'numeric', month: 'short' })} `
  const from = a.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (!s.ended_at) return `${day}${from}`
  const secs = Math.max(0, Math.round(s.ended_at - s.started_at))
  const len = secs < 60 ? `${secs} s` : `${Math.round(secs / 60)} min`
  return `${day}${from} · ${len}`
}

function fallbackTitle(s) {
  const who = s.people?.length ? s.people.join(', ') : ''
  const unk = s.unknown_people ? `${s.unknown_people} unknown` : ''
  return [who, unk].filter(Boolean).join(' + ') || `${s.event_count} event(s)`
}

function segMeta(s) {
  const bits = []
  if (s.people?.length) bits.push(s.people.join(', '))
  if (s.unknown_people) bits.push(`${s.unknown_people} unknown`)
  if (s.actions?.length) bits.push(s.actions.join(', '))
  if (s.objects?.length) bits.push(s.objects.join(', '))
  bits.push(`${s.event_count} event${s.event_count === 1 ? '' : 's'}`)
  if (s.clip_key) bits.push('clip')
  return bits.join(' · ')
}

function camLine(c) {
  if (!c.enabled) return <span className="devices__off">not watched</span>
  if (!c.live) return <span className="devices__off">waiting for the camera</span>
  const st = c.session
  if (st && st.state && st.state !== 'live') return <span className="devices__warn">{st.state}{st.error ? `: ${st.error}` : ''}</span>
  if (!c.now) return <span className="devices__off">starting…</span>
  return <span title={`${c.now.fps ?? '?'} fps`}>{c.now.count ? c.now.text : `quiet (${c.now.mode || 'idle'})`}</span>
}

function clipText(s) {
  if (s.status === 'open') return 'The clip is cut when the segment ends.'
  return {
    off: 'Clips are off (no recording on this server).',
    none: 'No recording covers this moment.',
    error: 'The clip could not be made.',
    expired: 'The clip was deleted after its time.',
  }[s.clip_status] || 'Making the clip…'
}

function describeText(s) {
  if (s.status === 'open') return 'Described when the segment ends.'
  return {
    off: 'No describer on this server (no Anthropic key).',
    cap: 'Today’s description limit was reached.',
    refused: 'The describer declined this one.',
    failed: 'The description failed.',
  }[s.describe_status] || 'Describing…'
}
