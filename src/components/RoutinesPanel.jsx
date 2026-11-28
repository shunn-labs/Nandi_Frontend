import React, { useCallback, useEffect, useState } from 'react'
import {
  createRoutine, deleteRoutine, listRoutines, routineRuns, runRoutine, updateRoutine,
} from '../lib/filesApi.js'
import { whenText } from '../lib/taskText.js'

/**
 * Routines: the things you taught Nandi once and now trigger by saying them —
 * "pack up", "activate working mode". The scheduler tab is about *when*
 * something runs; this is about *what* is done and how you want it done.
 *
 * Each row says what starts it, what it does, and whether it asks first. The
 * long text lives here rather than in chat because `instructions` is the part
 * that is painful to dictate — that is the whole reason this tab exists.
 *
 * active   the tab is visible: (re)load then.
 * version  bumped by the brain's `routines_changed` frames, so a routine saved
 *          by voice appears here without a refresh.
 */
export default function RoutinesPanel({ active, version }) {
  const [routines, setRoutines] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState(null)      // routine_id, or 'new'
  const [history, setHistory] = useState(null)      // routine_id whose runs are shown
  const [running, setRunning] = useState('')        // routine_id being carried out now

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setRoutines(await listRoutines())
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { if (active) load() }, [active, version, load])

  const run = async (routine) => {
    setNotice('')
    setRunning(routine.routine_id)
    try {
      const result = await runRoutine(routine.routine_id)
      const failed = result?.status && result.status !== 'ok'
      setNotice(`${routine.name}: ${failed ? `${result.status} — ` : ''}${result?.output || 'done'}`)
    } catch (err) {
      setNotice(`Could not run "${routine.name}": ${err.message}`)
    } finally {
      setRunning('')
      load()
    }
  }

  const toggle = async (routine) => {
    setNotice('')
    try {
      await updateRoutine(routine.routine_id, { enabled: !routine.enabled })
      load()
    } catch (err) {
      setNotice(`Could not change "${routine.name}": ${err.message}`)
    }
  }

  const remove = async (routine) => {
    if (!window.confirm(`Delete "${routine.name}"? Saying it will do nothing after this.`)) return
    setNotice('')
    try {
      await deleteRoutine(routine.routine_id)
      setNotice(`"${routine.name}" deleted.`)
      load()
    } catch (err) {
      setNotice(`Could not delete "${routine.name}": ${err.message}`)
    }
  }

  const on = routines.filter(r => r.enabled)

  return (
    <div className="console__pane tasks">
      <div className="devices__stream files__bar">
        <span className="tasks__summary">
          {on.length ? `${on.length} routine${on.length === 1 ? '' : 's'}` : 'No routines yet'}
          {routines.length > on.length && ` · ${routines.length - on.length} off`}
        </span>
        <button className="devices__btn" onClick={() => setEditing('new')}>New routine</button>
        <button className="devices__btn" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {error && <div className="cams__error">{error}</div>}
      {notice && <div className="files__notice">{notice}</div>}
      {editing === 'new' && (
        <RoutineForm
          onCancel={() => setEditing(null)}
          onSaved={(saved) => { setEditing(null); setNotice(`"${saved.name}" saved.`); load() }}
        />
      )}
      {!error && !loading && routines.length === 0 && editing !== 'new' && (
        <div className="console__empty">
          Nothing taught yet. Tell Nandi how you want something done — “remember this as my
          pack-up routine: shut the PC down properly, then the lights and the fan” — or write
          one here.
        </div>
      )}
      {routines.length > 0 && (
        <table className="devices tasks__table">
          <tbody>
            {routines.map(r => (
              <React.Fragment key={r.routine_id}>
                <tr className={r.enabled ? '' : 'tasks__row--dim'}>
                  <td className="tasks__title">
                    <strong>{r.name}</strong>
                    <span className="tasks__what" title={r.when_to_use}>{r.when_to_use}</span>
                  </td>
                  <td title="What you say to start it">
                    {r.aliases?.length ? r.aliases.map(a => `“${a}”`).join(', ') : 'no phrase set'}
                  </td>
                  <td className={r.enabled ? 'devices__on' : 'devices__off'}>
                    {r.enabled ? (r.confirm ? 'asks first' : 'runs at once') : 'off'}
                  </td>
                  <td title={r.run_mode === 'job' ? 'Runs in the background on a live card' : 'Done in the turn you say it'}>
                    {r.run_mode === 'job' ? `job · ${(r.plan?.steps || []).length} steps` : 'inline'}
                  </td>
                  <td className="tasks__last" title={r.last_run_at ? new Date(r.last_run_at).toLocaleString() : ''}>
                    {r.last_run_at
                      ? `last ran ${whenText(r.last_run_at)} · ${r.run_count} time${r.run_count === 1 ? '' : 's'}`
                      : 'not run yet'}
                  </td>
                  <td className="files__actions">
                    <button className="devices__btn" onClick={() => run(r)}
                      disabled={!r.enabled || running === r.routine_id}
                      title="Carry it out now. Pressing this is the confirmation, so it does not ask.">
                      {running === r.routine_id ? 'Running…' : 'Run'}
                    </button>
                    <button className="devices__btn"
                      onClick={() => setEditing(e => (e === r.routine_id ? null : r.routine_id))}
                      aria-expanded={editing === r.routine_id}>Edit</button>
                    <button className="devices__btn"
                      onClick={() => setHistory(h => (h === r.routine_id ? null : r.routine_id))}
                      aria-expanded={history === r.routine_id}>History</button>
                    <button className="devices__btn" onClick={() => toggle(r)}>
                      {r.enabled ? 'Switch off' : 'Switch on'}
                    </button>
                    <button className="devices__btn" onClick={() => remove(r)}>Delete</button>
                  </td>
                </tr>
                {editing === r.routine_id && (
                  <tr><td colSpan={6}>
                    <RoutineForm routine={r} onCancel={() => setEditing(null)}
                      onSaved={(saved) => {
                        setEditing(null); setNotice(`"${saved.name}" saved.`); load()
                      }} />
                  </td></tr>
                )}
                {history === r.routine_id && (
                  <tr><td colSpan={6}><RunHistory routineId={r.routine_id} version={version} /></td></tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

/** Steps as text, one per line: "pc: shut the PC down safely". */
const DEVICES = ['pc', 'phone', 'tablet', 'nandi', 'web', 'home', 'other']

export function stepsToText(steps) {
  return (steps || []).map(s => `${s.device || 'other'}: ${s.action || ''}`).join('\n')
}

export function textToSteps(text) {
  return String(text || '').split('\n').map(line => line.trim()).filter(Boolean)
    .map((line, i) => {
      const at = line.indexOf(':')
      const head = at > 0 ? line.slice(0, at).trim().toLowerCase() : ''
      const known = DEVICES.includes(head)
      return {
        n: i + 1,
        device: known ? head : 'other',
        action: (known ? line.slice(at + 1) : line).trim(),
      }
    })
}

/**
 * Writing one by hand. The brain validates all of it and answers a bad routine
 * with a sentence saying what to fix (a phrase too common to be a trigger, a
 * job with no steps), so that sentence is what is shown — this form does not
 * try to re-implement those rules and get them subtly different.
 */
function RoutineForm({ routine, onCancel, onSaved }) {
  const [form, setForm] = useState({
    name: routine?.name || '',
    when_to_use: routine?.when_to_use || '',
    instructions: routine?.instructions || '',
    aliases: (routine?.aliases || []).join(', '),
    steps: stepsToText(routine?.plan?.steps),
    run_mode: routine?.run_mode || 'inline',
    confirm: !!routine?.confirm,
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const set = (key) => (e) => setForm(f => ({
    ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value,
  }))

  const save = async () => {
    setSaving(true)
    setError('')
    const body = {
      name: form.name.trim(),
      when_to_use: form.when_to_use.trim(),
      instructions: form.instructions.trim(),
      aliases: form.aliases.split(',').map(a => a.trim()).filter(Boolean),
      steps: textToSteps(form.steps),
      run_mode: form.run_mode,
      confirm: form.confirm,
    }
    try {
      onSaved(routine ? await updateRoutine(routine.routine_id, body) : await createRoutine(body))
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="routine-form">
      {error && <div className="cams__error">{error}</div>}
      <label>Name
        <input value={form.name} onChange={set('name')} placeholder="Pack up" />
      </label>
      <label>When you mean it
        <input value={form.when_to_use} onChange={set('when_to_use')}
          placeholder="when I am leaving the room for the night" />
      </label>
      <label>What you say to start it <span className="tasks__what">comma separated</span>
        <input value={form.aliases} onChange={set('aliases')} placeholder="pack up, packing up" />
      </label>
      <label>How you want it done
        <textarea rows={4} value={form.instructions} onChange={set('instructions')}
          placeholder="Shut the PC down properly and let it finish writing. Then the lights and the fan." />
      </label>
      <label>Steps <span className="tasks__what">one per line, “device: what happens” — {DEVICES.join(', ')}</span>
        <textarea rows={4} value={form.steps} onChange={set('steps')}
          placeholder={'pc: shut the PC down safely\nhome: turn the room light and the fan off'} />
      </label>
      <div className="routine-form__row">
        <label>Run as
          <select value={form.run_mode} onChange={set('run_mode')}>
            <option value="inline">inline — in the turn I say it</option>
            <option value="job">job — in the background, on a card</option>
          </select>
        </label>
        <label className="tasks__toggle">
          <input type="checkbox" checked={form.confirm} onChange={set('confirm')} />
          Say the plan and wait for my yes
        </label>
      </div>
      <div className="files__actions">
        <button className="devices__btn" onClick={save} disabled={saving || !form.name.trim()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button className="devices__btn" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </div>
  )
}

/**
 * The last runs. Only runs that went to the job engine, or that were started
 * here or by a scheduled task, are listed: a routine carried out inside a
 * conversation has no outcome the brain can honestly record, so it counts the
 * run and claims nothing about it.
 */
function RunHistory({ routineId, version }) {
  const [runs, setRuns] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    routineRuns(routineId).then(setRuns).catch(err => setError(err.message))
  }, [routineId, version])

  if (error) return <div className="cams__error">{error}</div>
  if (!runs) return <div className="console__empty">Loading…</div>
  if (!runs.length) {
    return (
      <div className="console__empty">
        No recorded runs. Runs inside a conversation are counted but not logged here.
      </div>
    )
  }
  return (
    <ul className="tasks__runs">
      {runs.map(r => (
        <li key={r.run_id}>
          <span className={r.status === 'ok' ? 'devices__on' : r.status === 'running' ? '' : 'devices__off'}>
            {r.status}
          </span>
          {' '}{whenText(r.started_at)} · started by {r.matched_by}
          {r.output && <div className="tasks__output">{r.output}</div>}
          {(r.errors || []).map((e, i) => (
            <div key={i} className="cams__error">
              {typeof e === 'string' ? e : e.message || e.error || JSON.stringify(e)}
            </div>
          ))}
        </li>
      ))}
    </ul>
  )
}
