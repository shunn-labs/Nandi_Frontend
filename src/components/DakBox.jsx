import React, { useState } from 'react'
import Markdown from './Markdown.jsx'
import { dakGroups, fileVerb, sizeText, sourceLabel, whenLabel } from '../lib/dak.js'
import { isReport } from '../lib/report.js'
import './DakBox.css'

/**
 * The Dak box: one window on the stage with everything the brain kept for the owner (lib/dak.js;
 * Brain: manager/dak.py). Opened by the bell beside the clock, or by his "yes" when Live offers it.
 * New items first, then those he saw in the last 7 days (muted).
 *
 *   dak         { items, loaded, error } (lib/dak.js)
 *   onShowFile  (fileId) → Promise: the brain shows the file on this screen
 *   onAnswer    (item, yes): an item that proposes something; yes runs its command as his own
 *   onClear     (ids | null): out of his Dak (null: every item)
 *   onRetry     (): load the list again
 */
export default function DakBox({ dak, onShowFile, onAnswer, onClear, onRetry }) {
  const [files, setFiles] = useState({})        // file id → 'opening' | 'shown' | why it failed
  const [sure, setSure] = useState(false)       // "Clear all" asks once

  const show = async (id) => {
    setFiles(s => ({ ...s, [id]: 'opening' }))
    try {
      await onShowFile(id)
      setFiles(s => ({ ...s, [id]: 'shown' }))
    } catch (err) {
      setFiles(s => ({ ...s, [id]: err?.message || 'failed' }))
    }
  }

  if (!dak.loaded) {
    return (
      <div className="dak">
        {dak.error
          ? <p className="dak__empty">Could not open your Dak: {dak.error} <button className="devices__btn" onClick={onRetry}>Try again</button></p>
          : <p className="dak__empty">Opening your Dak…</p>}
      </div>
    )
  }
  if (!dak.items.length) {
    return <div className="dak"><p className="dak__empty">Nothing in your Dak. New results, reminders and replies you missed will wait here.</p></div>
  }

  return (
    <div className="dak">
      {dak.error && <p className="dak__error">{dak.error}</p>}
      {dakGroups(dak.items).map(g => (
        <section key={g.key} className={`dak__group dak__group--${g.key}`} aria-label={g.label}>
          <h4 className="dak__head">{g.label}</h4>
          {g.items.map(it => (
            <article key={it.id} className={`dak__item dak__item--${it.level}${it.seen ? ' dak__item--seen' : ''}`}>
              <header className="dak__top">
                <span className="dak__chip">{sourceLabel(it)}</span>
                <span className="dak__when">{whenLabel(it.at)}</span>
                <button className="dak__clear" onClick={() => onClear([it.id])} title="Clear: take it out of your Dak" aria-label={`Clear ${it.title}`}>×</button>
              </header>
              <h5 className="dak__title">{it.action ? (it.action.say || it.title) : it.title}</h5>
              {it.body && <div className="dak__body"><Markdown>{it.body}</Markdown></div>}
              {it.files.length > 0 && (
                <ul className="dak__files">
                  {it.files.map((f, i) => {
                    const st = files[f.id]
                    const name = f.name || `File ${i + 1}`
                    return (
                      <li key={f.id}>
                        <span className="dak__file" title={f.mime || undefined}>{name}{f.size ? <small> · {sizeText(f.size)}</small> : null}</span>
                        <button className={`devices__btn${isReport(f) ? ' dak__yes' : ''}`} onClick={() => show(f.id)} disabled={st === 'opening'}
                          title={st && st !== 'opening' && st !== 'shown' ? st : 'Show it on this screen'}>
                          {st === 'opening' ? 'Opening…' : st === 'shown' ? 'Shown' : st ? 'Failed: try again' : fileVerb(f.mime, f.name)}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
              {it.action && (
                <div className="dak__ask">
                  <p className="dak__then" title="What Nandi will do when you say yes">If yes: <q>{it.action.then}</q></p>
                  <div className="fbox__actions">
                    <button className="devices__btn dak__yes" onClick={() => onAnswer(it, true)}>Yes, do it</button>
                    <button className="devices__btn" onClick={() => onAnswer(it, false)}>No</button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </section>
      ))}
      <footer className="dak__foot">
        {sure ? (
          <>
            <span>Clear all {dak.items.length}?</span>
            <button className="devices__btn" onClick={() => { setSure(false); onClear(null) }}>Clear all</button>
            <button className="devices__btn" onClick={() => setSure(false)}>Keep</button>
          </>
        ) : (
          <button className="devices__btn" onClick={() => setSure(true)}>Clear all</button>
        )}
      </footer>
    </div>
  )
}
