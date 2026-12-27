import React, { useEffect, useRef, useState } from 'react'
import LogPanel from './LogPanel.jsx'
import Transcript from './Transcript.jsx'
import ActivityCard from './ActivityCard.jsx'
import { WorkCard } from './WorkStack.jsx'
import FilesPanel from './FilesPanel.jsx'
import TasksPanel from './TasksPanel.jsx'
import RoutinesPanel from './RoutinesPanel.jsx'
import CameraEventsPanel from './CameraEventsPanel.jsx'
import TalkPanel from './TalkPanel.jsx'
import useCameras from '../hooks/useCameras.js'
import usePresence from '../hooks/usePresence.js'
import { getMediaConfig } from '../lib/mediaHub.js'

const TABS = [
  { key: 'transcript', label: 'Transcript' },
  { key: 'logs', label: 'Logs' },
  { key: 'activity', label: 'Activity' },
  { key: 'devices', label: 'Devices' },
  { key: 'files', label: 'Files' },
  { key: 'tasks', label: 'Tasks' },
  { key: 'routines', label: 'Routines' },
  { key: 'events', label: 'Camera events' },
]
const DOMAIN_LABEL = { android: 'Phone', ubuntu_control: 'PC' }
// "Where you are": the brain's word for each place, and how it is coloured.
const PLACE_CLASS = { here: 'devices__on', idle: 'devices__off', away: 'devices__off', offline: 'devices__off' }

/**
 * The console at the bottom, like VS Code's terminal. Folded, it is one line
 * showing the latest log; open, it has tabs for the transcript, the brain's
 * logs, running jobs, connected devices, Nandi's files, scheduled tasks and the
 * routines you have taught Nandi, plus the camera-events demo (vision server
 * only, not Nandi). Drag its top edge to resize. Devices starts
 * with talk mode's device order and what Nandi said by herself (TalkPanel).
 *
 * Every pane stays mounted while folded, so the log socket keeps collecting.
 *
 * The Transcript is the conversation turn by turn, newest first (turns, lib/turns.js). Activity
 * shows what runs now — the brain's task cards (workNow, lib/work.js) and device jobs — and, behind
 * "Past activity", what finished (workHistory, done jobs); it is back on the live view whenever the
 * console is closed or another tab was shown.
 */
export default function Console({
  open, onToggle, tab, onTab,
  turns = [], activities, onStopActivity, onWorkStop, onOpenAnswer, workNow = [], workHistory = [],
  showLogs, connected,
  capDevices, vision, tasksVersion = 0, routinesVersion = 0,
}) {
  const [latestLog, setLatestLog] = useState('')
  // Activity: 'now' (what runs) or 'past' (what finished); live again on leaving the console or the tab.
  const [actView, setActView] = useState('now')
  useEffect(() => { setActView('now') }, [tab, open])
  const runningActs = activities.filter(a => a.state !== 'done')
  const doneActs = [...activities].reverse().filter(a => a.state === 'done')
  const pastCount = workHistory.length + doneActs.length
  // The running cards' clocks tick while they are in view.
  const [now, setNow] = useState(Date.now())
  const ticking = open && tab === 'activity' && actView === 'now' && workNow.length > 0
  useEffect(() => {
    if (!ticking) return undefined
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking])
  const cams = useCameras(open && tab === 'devices')
  // Where the brain thinks the owner is; null from a brain that does not track it.
  const places = usePresence(open && tab === 'devices')
  // With the media hub usable, a camera on JPEG / WebRTC is on an old path (worth
  // flagging); without it, JPEG is simply how cameras are sent.
  const [hubUsable, setHubUsable] = useState(false)
  useEffect(() => {
    if (!(open && tab === 'devices')) return undefined
    let live = true
    getMediaConfig().then((c) => { if (live) setHubUsable(Boolean(c.usable)) })
    return () => { live = false }
  }, [open, tab, cams.cameras])
  const [height, setHeight] = useState(220)
  const drag = useRef(null)

  const onGripDown = (e) => {
    drag.current = { y: e.clientY, h: height }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onGripMove = (e) => {
    if (!drag.current) return
    setHeight(Math.max(90, Math.min(window.innerHeight * 0.6, drag.current.h + drag.current.y - e.clientY)))
  }
  const onGripUp = () => { drag.current = null }

  const deviceRows = Object.entries(capDevices).flatMap(([domain, list]) =>
    list.map(d => ({ key: `${domain}-${d.id}`, name: d.name || d.id, kind: DOMAIN_LABEL[domain] || domain,
      detail: [d.model, d.busy ? 'busy' : ''].filter(Boolean).join(' · ') })))

  return (
    <section className={`console${open ? '' : ' console--folded'}`} aria-label="Console">
      {open && <div className="console__grip" onPointerDown={onGripDown} onPointerMove={onGripMove} onPointerUp={onGripUp} />}
      <div className="console__bar">
        <button className="console__toggle" onClick={onToggle} aria-expanded={open} title="Console (Ctrl+`)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 9l6 6 6-6" /></svg>
          Console
        </button>
        {open ? (
          <div className="console__tabs" role="tablist">
            {TABS.map(t => (
              <button key={t.key} role="tab" aria-selected={tab === t.key}
                className={`console__tab${tab === t.key ? ' console__tab--on' : ''}`} onClick={() => onTab(t.key)}>
                {t.label}
              </button>
            ))}
          </div>
        ) : (
          <button className="console__latest" onClick={() => { onTab('logs'); onToggle() }} title="Open logs (L)">{latestLog}</button>
        )}
        <span className={`console__status${connected ? '' : ' console__status--off'}`}>
          <i />{connected ? 'connected' : 'offline'}
        </span>
      </div>

      <div className="console__body" style={{ height }}>
        <div hidden={tab !== 'transcript'}><Transcript turns={turns} onOpen={onOpenAnswer} /></div>
        <div hidden={tab !== 'logs'}>
          {showLogs ? <LogPanel onLatest={setLatestLog} active={open && tab === 'logs'} />
            : <div className="console__pane console__empty">Logs are switched off in Settings.</div>}
        </div>
        <div hidden={tab !== 'activity'} className="console__pane console__cards">
          <div className="activity__bar">
            <span>{actView === 'now' ? 'Running now' : 'Past activity'}</span>
            <button type="button" className="logs__clear" disabled={actView === 'now' && pastCount === 0}
              onClick={() => setActView(v => (v === 'now' ? 'past' : 'now'))}
              title={actView === 'now' ? 'What finished (the live view is back when you leave the console)' : 'Back to what runs now'}>
              {actView === 'now' ? `Past activity${pastCount ? ` (${pastCount})` : ''}` : 'Back to live'}
            </button>
          </div>
          {actView === 'now' ? (
            <>
              {workNow.length === 0 && runningActs.length === 0 && <div className="console__empty">Nothing running now.</div>}
              {workNow.length > 0 && (
                <div className="console__work" aria-label="Tasks running now">
                  {workNow.map(c => <WorkCard key={c.id} card={c} now={now} onStop={onWorkStop} hold />)}
                </div>
              )}
              {runningActs.map(a => <ActivityCard key={a.id} item={a} onStop={onStopActivity} />)}
            </>
          ) : (
            <>
              {pastCount === 0 && <div className="console__empty">Nothing finished yet.</div>}
              {workHistory.length > 0 && (
                <div className="console__work" aria-label="Finished tasks">
                  {workHistory.map(c => <WorkCard key={c.id} card={c} still />)}
                </div>
              )}
              {doneActs.map(a => <ActivityCard key={a.id} item={a} />)}
            </>
          )}
        </div>
        <div hidden={tab !== 'files'}><FilesPanel active={open && tab === 'files'} /></div>
        <div hidden={tab !== 'tasks'}><TasksPanel active={open && tab === 'tasks'} version={tasksVersion} /></div>
        <div hidden={tab !== 'routines'}><RoutinesPanel active={open && tab === 'routines'} version={routinesVersion} /></div>
        <div hidden={tab !== 'events'}><CameraEventsPanel active={open && tab === 'events'} vision={vision} /></div>
        <div hidden={tab !== 'devices'} className="console__pane">
          <TalkPanel active={open && tab === 'devices'} />
          {places && (
            <>
              <div className="cams__head">Where you are</div>
              {places.length === 0 && <div className="console__empty">Nandi has not seen you at any device yet.</div>}
              {places.length > 0 && (
                <table className="devices">
                  <tbody>
                    {places.map(p => (
                      <tr key={p.place}>
                        <td>{p.label}</td>
                        <td className={PLACE_CLASS[p.status] || ''}>{p.status}</td>
                        <td>{p.seenS != null ? `seen ${ago(p.seenS)} ago` : 'not seen yet'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
          <table className="devices">
            <tbody>
              <tr>
                <td>Vision link</td>
                <td className={vision.ctrlConnected ? 'devices__on' : 'devices__off'}>{vision.ctrlConnected ? 'connected' : 'not connected'}</td>
                <td>{vision.ctrlError ? `Refused: ${vision.ctrlError}` : 'camera frames and streams from Nandi'}</td>
              </tr>
              <tr>
                <td>This device's camera</td>
                <td className={vision.cameraOn ? 'devices__on' : 'devices__off'}>{vision.cameraOn ? 'sharing' : 'off'}</td>
                <td>
                  <button className="devices__btn" onClick={vision.toggleCamera}>{vision.cameraOn ? 'Stop sharing' : 'Share camera'}</button>
                  {vision.cameraOn && vision.cameraPath && (
                    <span className={`devices__note${vision.cameraPath.failed ? ' devices__warn' : ''}`}>
                      {ownCameraText(vision.cameraPath)}
                    </span>
                  )}
                </td>
              </tr>
              {deviceRows.map(d => (
                <tr key={d.key}><td>{d.name}</td><td className="devices__on">{d.kind} online</td><td>{d.detail}</td></tr>
              ))}
            </tbody>
          </table>

          <div className="cams__head">
            Cameras
            <button className="logs__clear" onClick={cams.refresh}>Refresh</button>
          </div>
          {cams.error && <div className="cams__error">{cams.error}</div>}
          {!cams.error && cams.cameras.length === 0 && <div className="console__empty">No cameras known yet.</div>}
          {cams.cameras.length > 0 && (
            <table className="devices cams">
              <tbody>
                {cams.cameras.map(c => {
                  const showing = vision.boxes.some(b => b.streamId === c.id)
                  return (
                    <tr key={c.id}>
                      <td>{c.name || c.id}</td>
                      <td><code className="cams__id" title="Stream ID">{c.id}</code></td>
                      <td className={c.live ? 'devices__on' : 'devices__off'}>
                        {c.live ? 'live' : c.last_seen_s_ago != null ? `seen ${ago(c.last_seen_s_ago)} ago` : 'offline'}
                      </td>
                      <td className={hubUsable && c.live && c.transport && c.transport !== 'hub' ? 'devices__warn' : 'devices__off'}
                        title={TRANSPORT_HELP[c.transport] || ''}>
                        {c.live ? transportText(c, hubUsable) : ''}
                      </td>
                      <td>
                        <button className="devices__btn" onClick={() => vision.openStream(c.id, c.name)}
                          title={c.live ? 'Show this camera' : 'Opens and waits until the camera starts sending'}>
                          {showing ? 'Show' : 'Open'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
          <StreamOpener onOpen={vision.openStream} />
        </div>
      </div>
    </section>
  )
}

function ago(s) {
  if (s < 90) return `${Math.round(s)} s`
  if (s < 5400) return `${Math.round(s / 60)} min`
  return `${Math.round(s / 3600)} h`
}

// How a camera reaches the vision server (the server's `transport` per camera).
// Anything but the hub is an old, slower path — worth seeing at a glance.
const TRANSPORT_HELP = {
  hub: "Media hub: the camera's own video (WebRTC / RTSP), full quality and frame rate",
  jpeg: 'JPEG frames over WebSocket: the old path (about 10 fps). A page not reloaded since the media hub release, or a network that cannot reach the hub',
  webrtc: 'WebRTC through the vision server: the old path (e.g. the Ubuntu PC before its media-hub release)',
}

function transportText(c, hubUsable) {
  if (c.transport === 'hub') {
    const m = c.media || {}
    return ['hub', m.codec, m.width && m.height ? `${m.width}×${m.height}` : ''].filter(Boolean).join(' · ')
  }
  const old = hubUsable ? ' · old path' : ''
  if (c.transport === 'jpeg') return `JPEG${old}`
  if (c.transport === 'webrtc') return `WebRTC${old}`
  return ''
}

/** This device's camera: which path it took, and why not the hub when it didn't. */
function ownCameraText(p) {
  const size = p.width && p.height ? `${p.width}×${p.height}${p.fps ? ` @${p.fps}` : ''}` : ''
  if (p.path === 'hub') return `via media hub${size ? ` · ${size}` : ''}${p.sound ? ' · with sound' : ''}`
  return `via JPEG frames${size ? ` · ${size}` : ''} — ${p.reason}`
}

/** Opens a stream that is not in the list, by its id (e.g. pc_cam). */
function StreamOpener({ onOpen }) {
  const [id, setId] = useState('')
  const submit = (e) => {
    e.preventDefault()
    if (!id.trim()) return
    onOpen(id.trim())
    setId('')
  }
  return (
    <form className="devices__stream" onSubmit={submit}>
      <input value={id} onChange={(e) => setId(e.target.value)} placeholder="Other stream ID, e.g. pc_cam" aria-label="Stream ID" />
      <button className="devices__btn" type="submit" disabled={!id.trim()}>Open stream</button>
    </form>
  )
}
