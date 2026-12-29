import React, { useCallback, useEffect, useState } from 'react'
import {
  deleteFile, deleteForGood, deliverFile, downloadFile, fileLink, humanSize, listClients, listDeleted, listFiles,
  restoreFile, updateFile, SOURCE_LABEL,
} from '../lib/filesApi.js'
import { getClientId } from '../lib/clientId.js'

const KINDS = [
  ['', 'All'], ['image', 'Images'], ['document', 'Documents'], ['audio', 'Audio'],
  ['video', 'Video'], ['other', 'Other'],
]

const when = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

/**
 * Nandi's files: everything that reached Nandi (uploads, camera frames,
 * phone/PC screenshots, recordings, a job's results), newest first. Each can
 * be shown on this or another of your screens, downloaded, shared as a link,
 * sent on WhatsApp or by email or to the PC, phone or tablet, kept (automatic
 * captures are deleted after 7 days otherwise) or deleted. A deleted file waits
 * a week in "Recently deleted", where it can be put back or removed for good.
 *
 * active  the tab is visible: (re)load then, not while folded.
 */
export default function FilesPanel({ active }) {
  const [files, setFiles] = useState([])
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [sending, setSending] = useState(null)   // file being sent (the inline form)
  const [bin, setBin] = useState(false)          // "Recently deleted" is open
  const [undo, setUndo] = useState(null)         // the file just deleted: Put back beside the notice

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await (bin ? listDeleted() : listFiles({ q: q.trim(), kind, limit: 100 }))
      setFiles(Array.isArray(data?.files) ? data.files : [])
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [q, kind, bin])

  useEffect(() => { if (active) load() }, [active, kind, bin])   // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (label, fn) => {
    setNotice('')
    setUndo(null)
    try {
      const out = await fn()
      if (out) setNotice(out)
    } catch (err) {
      setNotice(`${label} failed: ${err.message}`)
    }
  }

  const drop = (f) => setFiles(list => list.filter(x => x.file_id !== f.file_id))
  const show = (f) => run('Show', async () => {
    const res = await deliverFile(f.file_id, { type: 'client', client_id: getClientId() })
    return `${f.filename}: ${res.message}`
  })
  const copyLink = (f) => run('Link', async () => {
    const url = await fileLink(f.file_id)
    try {
      await navigator.clipboard.writeText(url)
      return `Link to ${f.filename} copied (valid for an hour).`
    } catch {
      window.prompt('Download link (valid for an hour):', url)
      return ''
    }
  })
  const keep = (f) => run('Keep', async () => {
    const updated = await updateFile(f.file_id, { keep: true })
    setFiles(list => list.map(x => (x.file_id === f.file_id ? updated : x)))
    return `${f.filename} will be kept.`
  })
  const remove = (f) => run('Delete', async () => {
    await deleteFile(f.file_id)
    drop(f)
    setUndo(f)
    return `${f.filename} deleted. It waits a week in Recently deleted.`
  })
  const putBack = (f) => run('Put back', async () => {
    const back = await restoreFile(f.file_id)
    if (bin) drop(f)
    else await load()
    return `${back.filename} is back${back.records?.length ? `, also in ${back.records.join(', ')}` : ''}.`
  })
  const forGood = (f) => run('Delete', async () => {
    if (!window.confirm(`Delete ${f.filename} for good? This cannot be undone.`)) return ''
    await deleteForGood(f.file_id)
    drop(f)
    return `${f.filename} is gone.`
  })

  const submit = (e) => { e.preventDefault(); load() }
  // The rows of one view never show under the buttons of the other while it loads.
  const openBin = (on) => { setFiles([]); setNotice(''); setUndo(null); setSending(null); setBin(on) }

  return (
    <div className="console__pane files">
      <form className="devices__stream files__bar" onSubmit={submit}>
        {bin ? <span className="files__title">Recently deleted</span> : <>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, caption, camera, device…" aria-label="Search files" />
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind">
            {KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <button className="devices__btn" type="submit" disabled={loading}>{loading ? 'Loading…' : 'Search'}</button>
        </>}
        <button className="devices__btn" type="button" onClick={() => openBin(!bin)}>{bin ? '← All files' : 'Recently deleted'}</button>
      </form>
      {error && <div className="cams__error">{error}</div>}
      {notice && <div className="files__notice">{notice}{' '}
        {undo && <button className="devices__btn" onClick={() => putBack(undo)}>Put back</button>}</div>}
      {!error && !loading && files.length === 0 && (
        <div className="console__empty">{bin ? 'Nothing was deleted in the last week.' : `No files${q || kind ? ' match' : ' yet'}.`}</div>
      )}
      {bin && files.length > 0 && (
        <table className="devices files__table">
          <tbody>
            {files.map(f => (
              <tr key={f.file_id}>
                <td className="files__name" title={f.caption || f.filename}>{f.filename}</td>
                <td>{[f.kind, humanSize(f.size)].join(' · ')}</td>
                <td>deleted {when(f.deleted_at)}</td>
                <td className="devices__off" title={new Date(f.restore_until).toLocaleString()}>gone after {when(f.restore_until)}</td>
                <td className="files__actions">
                  <button className="devices__btn" onClick={() => putBack(f)}>Put back</button>
                  <button className="devices__btn" onClick={() => forGood(f)}>Delete for good</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!bin && files.length > 0 && (
        <table className="devices files__table">
          <tbody>
            {files.map(f => (
              <React.Fragment key={f.file_id}>
                <tr>
                  <td className="files__name" title={f.caption || f.filename}>{f.filename}</td>
                  <td>{[f.kind, humanSize(f.size)].join(' · ')}</td>
                  <td>{[SOURCE_LABEL[f.source] || f.source, f.source_ref?.camera].filter(Boolean).join(' · ')}</td>
                  <td>{when(f.created_at)}</td>
                  <td className={f.kept ? 'devices__on' : 'devices__off'}
                    title={f.kept ? 'Kept until you delete it' : `Deleted automatically on ${new Date(f.expires_at).toLocaleDateString()}`}>
                    {f.kept ? 'kept' : `until ${when(f.expires_at)}`}
                  </td>
                  <td className="files__actions">
                    <button className="devices__btn" onClick={() => show(f)}>Show</button>
                    <button className="devices__btn" onClick={() => run('Download', () => downloadFile(f.file_id, f.filename))}>Download</button>
                    <button className="devices__btn" onClick={() => copyLink(f)}>Link</button>
                    <button className="devices__btn" onClick={() => setSending(s => (s === f.file_id ? null : f.file_id))}
                      aria-expanded={sending === f.file_id}>Send…</button>
                    {!f.kept && <button className="devices__btn" onClick={() => keep(f)}>Keep</button>}
                    <button className="devices__btn" onClick={() => remove(f)}>Delete</button>
                  </td>
                </tr>
                {sending === f.file_id && (
                  <tr><td colSpan={6}>
                    <SendForm file={f} onDone={(msg) => { setSending(null); setNotice(msg) }} />
                  </td></tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

// Fixed places a file can go, besides another open screen ("client:<id>").
// An empty WhatsApp number or email address means your own (the brain's
// NANDI_OWNER_WHATSAPP / NANDI_OWNER_EMAIL).
const TARGETS = [
  ['whatsapp', 'WhatsApp'], ['email', 'Email'], ['pc', 'PC'], ['android:phone', 'Phone'], ['android:tab', 'Tablet'],
]

/** Send one file on WhatsApp, by email, to the PC, phone or tablet, or to another open screen. */
function SendForm({ file, onDone }) {
  const [clients, setClients] = useState([])
  const [target, setTarget] = useState('whatsapp')
  const [number, setNumber] = useState('')
  const [email, setEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [caption, setCaption] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    listClients()
      .then(list => setClients(list.filter(c => c.display_connected && c.client_id !== getClientId())))
      .catch(() => setClients([]))
  }, [])

  // What the brain's POST /api/files/{id}/deliver takes as `target`.
  const deliveryTarget = () => {
    switch (target) {
      case 'whatsapp': return { type: 'whatsapp', chat_id: number.trim(), caption }
      case 'email': return { type: 'email', email: email.trim(), subject: subject.trim(), caption }
      case 'pc': return { type: 'pc' }
      case 'android:phone': return { type: 'android', device: 'phone' }
      case 'android:tab': return { type: 'android', device: 'tab' }
      default: return { type: 'client', client_id: target.replace(/^client:/, '') }
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      // A refusal (the brain answers 422) rejects with the brain's own message.
      const res = await deliverFile(file.file_id, deliveryTarget())
      onDone(`${file.filename}: ${res.message}`)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="devices__stream files__send" onSubmit={submit}>
      <select value={target} onChange={(e) => { setTarget(e.target.value); setError('') }} aria-label="Send to">
        {TARGETS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        {clients.map(c => <option key={c.client_id} value={`client:${c.client_id}`}>Screen: {c.device_name}</option>)}
      </select>
      {target === 'whatsapp' && (
        <>
          <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Country code + number (empty = to me)" aria-label="WhatsApp number" />
          <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Message (optional)" aria-label="Caption" />
        </>
      )}
      {target === 'email' && (
        <>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email (empty = to me)" aria-label="Email address" />
          <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject (optional)" aria-label="Subject" />
          <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Message (optional)" aria-label="Message" />
        </>
      )}
      <button className="devices__btn" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button>
      {error && <span className="cams__error files__inline-error">{error}</span>}
    </form>
  )
}
