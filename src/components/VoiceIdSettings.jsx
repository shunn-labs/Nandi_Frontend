import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AUDIO_BASE } from '../lib/endpoints.js'
import { authHeaders } from '../lib/audioApi.js'
import { recordLine, voiceIdClient } from '../lib/voiceId.js'

const VERDICTS = {
  owner: 'Your voice',
  other: 'Not your voice',
  short: 'Too short to tell',
  unknown: 'Not enrolled yet',
}

/**
 * Settings › Voice ID: enroll the owner's voice on the voice server (read the prompted lines),
 * check a line, delete the voiceprint. Hidden when the voice server has no voice ID.
 * lib/voiceId.js does the recording and the calls; the voiceprint never leaves the server.
 */
export default function VoiceIdSettings() {
  const api = useMemo(() => voiceIdClient({ base: AUDIO_BASE, headers: () => authHeaders() }), [])
  const [status, setStatus] = useState(undefined)       // undefined: loading · null: no voice ID here
  const [index, setIndex] = useState(0)
  const [recording, setRecording] = useState(null)      // { mode: 'enroll' | 'check', stop }
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [check, setCheck] = useState(null)
  const alive = useRef(true)

  const refresh = useCallback(async () => {
    try {
      const s = await api.status()
      if (!alive.current) return
      setStatus(s)
      if (s && s.prompts?.length) setIndex(i => (i ? i : s.enrolled % s.prompts.length))
    } catch (err) {
      if (alive.current) { setStatus(null); console.warn('[voice id]', err) }
    }
  }, [api])

  useEffect(() => {
    alive.current = true
    refresh()
    return () => { alive.current = false }
  }, [refresh])

  if (!status) return null

  const prompts = status.prompts || []
  const line = prompts.length ? prompts[index % prompts.length] : ''

  async function record(mode) {
    if (recording) { recording.stop(); return }
    setNote('')
    if (mode === 'check') setCheck(null)
    let session
    try {
      session = await recordLine()
    } catch (err) {
      setNote(err.userMessage || 'The microphone could not be opened.')
      return
    }
    setRecording({ mode, stop: session.stop })
    try {
      const { blob, mic } = await session.done
      setRecording(null)
      setBusy(true)
      if (mode === 'enroll') {
        const r = await api.enroll(blob, mic)
        if (r.accepted) {
          setNote(`Saved${r.quality != null ? ` — matches your other lines ${Math.round(r.quality * 100)}%` : ''}.`)
          setIndex(i => i + 1)
        } else {
          setNote(`Not saved: ${r.reason}.`)
        }
      } else {
        setCheck(await api.verify(blob, mic))
      }
      await refresh()
    } catch (err) {
      setRecording(null)
      setNote(err.userMessage || err.message || 'Something went wrong.')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  async function forget() {
    if (!window.confirm('Delete your voiceprint and every line you read? Nandi will not know your voice until you enroll again.')) return
    setBusy(true)
    try {
      await api.deleteAll()
      setNote('Your voiceprint is deleted.')
      setCheck(null)
      setIndex(0)
      await refresh()
    } catch (err) {
      setNote(err.userMessage || 'Deleting failed.')
    } finally {
      setBusy(false)
    }
  }

  const need = status.min_clips
  const mics = Object.entries(status.mics || {})
  return (
    <div>
      <div className="settings-section__label">Voice ID</div>
      <div className="settings-row settings-row--stack">
        <span className="settings-row__label">
          Your voiceprint
          <span className="settings-row__hint">
            {status.enabled
              ? `Nandi takes commands only in your voice. Read each line aloud in a quiet room, at your usual distance. ${status.enrolled} line${status.enrolled === 1 ? '' : 's'} saved; ${status.ready ? 'ready' : `${Math.max(0, need - status.enrolled)} more needed`}. It stays on the voice server.`
              : `Voice ID is off on the voice server (${status.off_because || 'not running'}).`}
          </span>
          {mics.length > 0 && (
            <span className="settings-row__hint">{mics.map(([m, n]) => `${m}: ${n}`).join(' · ')}</span>
          )}
        </span>
      </div>
      {status.enabled && (
        <>
          <div className="settings-row settings-row--stack">
            <span className="settings-row__label">
              Read this line ({(index % Math.max(prompts.length, 1)) + 1} of {prompts.length})
              <span className="settings-row__hint" lang={/[ऀ-ॿ]/.test(line) ? 'hi' : 'en'}
                style={{ fontSize: '1.05em', whiteSpace: 'normal' }}>“{line}”</span>
            </span>
            <div className="settings-url">
              <button type="button" className="settings-url__btn" disabled={busy || (recording && recording.mode !== 'enroll')}
                onClick={() => record('enroll')}>
                {recording?.mode === 'enroll' ? 'Stop' : 'Record line'}
              </button>
              <button type="button" className="settings-url__btn" disabled={busy || !!recording}
                onClick={() => { setNote(''); setIndex(i => i + 1) }}>Skip line</button>
            </div>
          </div>
          <div className="settings-row settings-row--stack">
            <span className="settings-row__label">
              Check my voice
              <span className="settings-row__hint">
                {check
                  ? `${VERDICTS[check.verdict] || check.verdict}${check.score != null ? ` — ${Math.round(check.score * 100)}% alike (it needs ${Math.round(check.threshold * 100)}%)` : ''} · ${check.speech_s} s of speech`
                  : 'Say anything for 2–5 seconds, then press Stop.'}
              </span>
            </span>
            <div className="settings-url">
              <button type="button" className="settings-url__btn" disabled={busy || !status.ready || (recording && recording.mode !== 'check')}
                onClick={() => record('check')}>
                {recording?.mode === 'check' ? 'Stop' : 'Check'}
              </button>
              {status.enrolled > 0 && (
                <button type="button" className="settings-url__btn" disabled={busy || !!recording} onClick={forget}>
                  Delete voiceprint
                </button>
              )}
            </div>
          </div>
        </>
      )}
      {recording && <span className="settings-row__hint" role="status">Recording… press Stop when you finish the line.</span>}
      {note && <span className="settings-row__hint" role="status">{note}</span>}
    </div>
  )
}
