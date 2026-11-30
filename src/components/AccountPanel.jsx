import React, { useCallback, useEffect, useState } from 'react'
import {
  getMe, inviteUser, listDevices, listUsers, pairingCode, removeDevice, renameDevice, userAction,
} from '../lib/accountApi.js'

const KINDS = [
  { key: 'android', label: 'Android phone or tablet' },
  { key: 'pc', label: 'PC' },
  { key: 'audio', label: 'Microphone or speaker' },
  { key: 'camera', label: 'Camera' },
  { key: 'home', label: 'Home Assistant' },
]
const kindLabel = (key) => KINDS.find(k => k.key === key)?.label || key

/**
 * The signed-in account: its devices, and for an administrator the people who
 * may use Nandi. An administrator sees who has an account, never what is in it.
 *
 * active  the tab is visible: (re)load then.
 */
export default function AccountPanel({ active }) {
  const [me, setMe] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!active) return
    getMe().then((m) => { setMe(m); setError('') }).catch((err) => setError(err.message))
  }, [active])

  return (
    <div className="console__pane">
      {error && <div className="cams__error">{error}</div>}
      {me?.emails?.length > 0 && <div className="console__empty">Signed in as {me.emails.join(', ')}</div>}
      <Devices active={active} />
      {me?.is_admin && <People active={active} myId={me.user_id} />}
    </div>
  )
}

function Devices({ active }) {
  const [devices, setDevices] = useState([])
  const [kind, setKind] = useState('android')
  const [code, setCode] = useState(null)
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    try { setDevices(await listDevices()) } catch (err) { setNotice(err.message) }
  }, [])

  useEffect(() => { if (active) load() }, [active, load])

  // While a code is waiting, look for the device it enrolls; drop it when it expires.
  useEffect(() => {
    if (!code || !active) return undefined
    const id = setInterval(() => {
      if (Date.parse(code.expires_at) <= Date.now()) setCode(null)
      else load()
    }, 5000)
    return () => clearInterval(id)
  }, [code, active, load])

  const act = async (work) => {
    setNotice('')
    try { await work() } catch (err) { setNotice(err.message) }
    load()
  }

  const rename = (d) => {
    const name = window.prompt('New name for this device', d.name)
    if (name?.trim()) act(() => renameDevice(d.device_id, name.trim()))
  }

  const remove = (d) => {
    if (window.confirm(`Remove "${d.name}"? It will have to be paired again.`)) {
      act(() => removeDevice(d.device_id))
    }
  }

  return (
    <>
      <div className="cams__head">
        My devices
        <button className="logs__clear" onClick={load}>Refresh</button>
      </div>
      {devices.length === 0 && <div className="console__empty">No devices paired with your account yet.</div>}
      {devices.length > 0 && (
        <table className="devices">
          <tbody>
            {devices.map(d => (
              <tr key={d.device_id}>
                <td>{d.name}</td>
                <td className="devices__off">{kindLabel(d.kind)}</td>
                <td className="devices__off">
                  {d.last_seen_at ? `last seen ${new Date(d.last_seen_at).toLocaleString()}` : 'never connected'}
                </td>
                <td>
                  <button className="devices__btn" onClick={() => rename(d)}>Rename</button>{' '}
                  <button className="devices__btn" onClick={() => remove(d)}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="devices__stream">
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of device">
          {KINDS.map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
        </select>
        <button className="devices__btn" onClick={() => act(async () => setCode(await pairingCode(kind)))}>
          Get pairing code
        </button>
      </div>
      {code && (
        <div>
          Pairing code <code className="cams__id">{code.code}</code> — works once, until{' '}
          {new Date(code.expires_at).toLocaleTimeString()}.
          {/* Say so while no device app can redeem it. */}
          <div className="console__empty">Device apps cannot use pairing codes yet; that comes with each kind of device.</div>
        </div>
      )}
      {notice && <div className="cams__error">{notice}</div>}
    </>
  )
}

function People({ active, myId }) {
  const [users, setUsers] = useState([])
  const [email, setEmail] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    try { setUsers(await listUsers()) } catch (err) { setNotice(err.message) }
  }, [])

  useEffect(() => { if (active) load() }, [active, load])

  const act = async (work, done = '') => {
    setNotice('')
    try { await work(); setNotice(done) } catch (err) { setNotice(err.message) }
    load()
  }

  const invite = (e) => {
    e.preventDefault()
    const address = email.trim()
    if (!address) return
    act(async () => { await inviteUser(address); setEmail('') },
      `${address} can now sign in with Google.`)
  }

  const disable = (u) => {
    const name = u.emails[0] || u.user_id
    if (window.confirm(`Disable ${name}? They are signed out and their tasks stop. Nothing is deleted.`)) {
      act(() => userAction(u.user_id, 'disable'))
    }
  }

  return (
    <>
      <div className="cams__head">
        People
        <button className="logs__clear" onClick={load}>Refresh</button>
      </div>
      <table className="devices">
        <tbody>
          {users.map(u => (
            <tr key={u.user_id}>
              <td>{u.emails.join(', ') || u.user_id}</td>
              <td className="devices__off">{[u.is_owner ? 'owner' : '', u.role === 'admin' ? 'admin' : ''].filter(Boolean).join(' · ')}</td>
              <td className={u.status === 'active' ? 'devices__on' : 'devices__off'}>{u.status}</td>
              <td>
                {u.user_id !== myId && !u.is_owner && (u.status === 'disabled'
                  ? <button className="devices__btn" onClick={() => act(() => userAction(u.user_id, 'enable'))}>Enable</button>
                  : <button className="devices__btn" onClick={() => disable(u)}>Disable</button>)}
                {' '}
                {u.user_id !== myId && u.status === 'active' && (
                  <button className="devices__btn"
                    onClick={() => act(() => userAction(u.user_id, 'sign-out'), 'Signed out everywhere.')}>Sign out</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="devices__stream" onSubmit={invite}>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
          placeholder="Invite by e-mail" aria-label="E-mail to invite" />
        <button className="devices__btn" type="submit" disabled={!email.trim()}>Invite</button>
      </form>
      {notice && <div className="console__empty">{notice}</div>}
    </>
  )
}
