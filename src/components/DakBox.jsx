import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown from './Markdown.jsx'
import { dakPageThings, dakPages, dakPer, dakRows, dakThings, fileVerb, sizeText, sourceLabel, whenLabel } from '../lib/dak.js'
import { isReport } from '../lib/report.js'
import './DakBox.css'

const NARROW_PX = 520           // narrower than this: short rows, one under the other (a phone-sized window)
const FOOT_PX = 44              // the row of buttons under the boxes

/**
 * Dak's board: everything the brain kept for the owner (lib/dak.js; Brain: manager/dak.py), one card on the stage.
 * A numbered box for each thing, filling the card in rows, with pages instead of a scroll; any box opens alone
 * (and full screen with the card's own button), and can be locked or cleared. He can say all of it too: "open the
 * second one", "clear the first and the third", "next", "bring it back" (Nandi_Brain_Server docs/client-control.md).
 * In a narrow window: short rows, one under the other; a tap opens one.
 *
 *   dak         { items, loaded, error, back, board } (lib/dak.js)
 *   onShowFile  (fileId) → Promise: the brain shows the file on this screen
 *   onAnswer    (item, yes): an item that proposes something; yes runs its command as his own
 *   onClear     (ids | null): out of his Dak (null: all but the locked ones)
 *   onLock      (ids, on): it stays through "clear all"
 *   onBack      (): what he cleared last comes back
 *   onBoard     ({ item } | { page } | { per }): the board's own changes
 *   onRetry     (): load the list again
 */
export default function DakBox({ dak, onShowFile, onAnswer, onClear, onLock, onBack, onBoard, onRetry }) {
  const [files, setFiles] = useState({})        // file id → 'opening' | 'shown' | why it failed
  const [sure, setSure] = useState(false)       // "Clear all" asks once
  const ref = useRef(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const seen = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }))
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  // A phone-sized window, or the page's list on a narrow screen (no height of its own to fill).
  const narrow = (size.w > 0 && size.w < NARROW_PX) || !!ref.current?.closest('.stage--list')
  const per = narrow ? 999 : dakPer(size.w, size.h - FOOT_PX)
  useEffect(() => {
    if (size.w && per !== dak.board.per) onBoard({ per })
  }, [per, size.w, dak.board.per, onBoard])

  const show = async (id) => {
    setFiles(s => ({ ...s, [id]: 'opening' }))
    try {
      await onShowFile(id)
      setFiles(s => ({ ...s, [id]: 'shown' }))
    } catch (err) {
      setFiles(s => ({ ...s, [id]: err?.message || 'failed' }))
    }
  }

  let body
  const things = dakThings(dak)
  const alone = things.find(t => t.id === dak.board.item)
  if (!dak.loaded) {
    body = dak.error
      ? <p className="dak__empty">Could not open your Dak: {dak.error} <button className="devices__btn" onClick={onRetry}>Try again</button></p>
      : <p className="dak__empty">Opening your Dak…</p>
  } else if (!things.length) {
    body = <p className="dak__empty">Nothing in your Dak. New results, reminders and replies you missed will wait here.</p>
  } else if (alone) {
    const at = things.indexOf(alone)
    body = (
      <div className="dak__alone">
        <nav className="dak__nav" aria-label="One thing">
          <button className="devices__btn" onClick={() => onBoard({ item: '' })} title="All of them (say: back to the list)">‹ All</button>
          <button className="dak__arrow" onClick={() => onBoard({ item: things[at - 1].id })} disabled={at === 0} aria-label="The one before">‹</button>
          <span className="dak__count">{at + 1} of {things.length}</span>
          <button className="dak__arrow" onClick={() => onBoard({ item: things[at + 1].id })} disabled={at === things.length - 1} aria-label="The next one">›</button>
        </nav>
        <Thing it={alone} alone files={files} show={show} onAnswer={onAnswer} onClear={onClear} onLock={onLock} />
      </div>
    )
  } else if (narrow) {
    body = (
      <ol className="dak__rows">
        {things.map(it => (
          <li key={it.id}>
            <button className={`dak__row dak__row--${it.level}${it.seen ? ' dak__row--seen' : ''}`} onClick={() => onBoard({ item: it.id })}>
              <span className="dak__n">{it.n}</span>
              <span className="dak__chip">{sourceLabel(it)}</span>
              <span className="dak__rowtitle">{it.action ? (it.action.say || it.title) : it.title}</span>
              {it.locked && <span className="dak__locked" aria-label="Locked">🔒</span>}
              <span className="dak__when">{whenLabel(it.at)}</span>
            </button>
          </li>
        ))}
      </ol>
    )
  } else {
    const page = dakPageThings(dak)
    const rows = dakRows(page.length, size.w || 800, Math.max(120, (size.h || 500) - FOOT_PX))
    let next = 0
    body = (
      <div className="dak__grid">
        {rows.map((count, r) => {
          const line = page.slice(next, next + count)
          next += count
          return (
            <div key={r} className="dak__line">
              {line.map(it => <Thing key={it.id} it={it} files={files} show={show} onAnswer={onAnswer} onClear={onClear} onLock={onLock}
                onOpen={() => onBoard({ item: it.id })} />)}
            </div>
          )
        })}
      </div>
    )
  }

  const pages = narrow || alone ? 1 : dakPages(dak)
  const kept = dak.items.filter(i => !i.locked).length
  return (
    <div className={`dak${narrow ? ' dak--narrow' : ''}`} ref={ref}>
      {dak.error && dak.loaded && <p className="dak__error">{dak.error}</p>}
      {body}
      {dak.loaded && (things.length > 0 || dak.back > 0) && (
        <footer className="dak__foot">
          {pages > 1 && (
            <span className="dak__pages">
              <button className="dak__arrow" onClick={() => onBoard({ page: dak.board.page - 1 })} disabled={dak.board.page <= 1} aria-label="The page before">‹</button>
              <span className="dak__count">{Math.min(dak.board.page, pages)} / {pages}</span>
              <button className="dak__arrow" onClick={() => onBoard({ page: dak.board.page + 1 })} disabled={dak.board.page >= pages} aria-label="The next page">›</button>
            </span>
          )}
          <span className="dak__space" />
          {dak.back > 0 && <button className="devices__btn" onClick={onBack} title="What you cleared last comes back (for 10 minutes)">Bring back {dak.back}</button>}
          {kept > 0 && (sure ? (
            <>
              <span>Clear {kept}{kept < things.length ? ' (not the locked ones)' : ''}?</span>
              <button className="devices__btn" onClick={() => { setSure(false); onClear(null) }}>Clear all</button>
              <button className="devices__btn" onClick={() => setSure(false)}>Keep</button>
            </>
          ) : (
            <button className="devices__btn" onClick={() => setSure(true)}>Clear all</button>
          ))}
        </footer>
      )}
    </div>
  )
}

/** One thing: a box on the board, or alone (all of its text). */
function Thing({ it, alone = false, files, show, onAnswer, onClear, onLock, onOpen }) {
  const title = it.action ? (it.action.say || it.title) : it.title
  return (
    <article className={`dak__item dak__item--${it.level}${it.seen ? ' dak__item--seen' : ''}${alone ? ' dak__item--alone' : ''}`}>
      <header className="dak__top">
        <span className="dak__n" title={`Number ${it.n}`}>{it.n}</span>
        <span className="dak__chip">{sourceLabel(it)}</span>
        <span className="dak__when">{whenLabel(it.at)}</span>
        <span className="dak__space" />
        <button className={`dak__icon${it.locked ? ' dak__icon--on' : ''}`} onClick={() => onLock([it.id], !it.locked)}
          title={it.locked ? 'Locked: it stays through "clear all". Unlock' : 'Lock: it stays through "clear all"'}
          aria-label={`${it.locked ? 'Unlock' : 'Lock'} ${it.title}`} aria-pressed={it.locked}>{it.locked ? '🔒' : '🔓'}</button>
        {!alone && <button className="dak__icon" onClick={onOpen} title="Open it alone" aria-label={`Open ${it.title}`}>⛶</button>}
        <button className="dak__icon" onClick={() => onClear([it.id])} title="Clear: take it out of your Dak" aria-label={`Clear ${it.title}`}>×</button>
      </header>
      <h5 className="dak__title">{title}</h5>
      {it.body && (
        alone
          ? <div className="dak__body dak__body--all"><Markdown>{it.body}</Markdown></div>
          : <div className="dak__body dak__body--cut" onClick={onOpen} role="button" tabIndex={0} title="Open it alone"
              onKeyDown={e => { if (e.key === 'Enter') onOpen() }}><Markdown>{it.body}</Markdown></div>
      )}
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
  )
}
