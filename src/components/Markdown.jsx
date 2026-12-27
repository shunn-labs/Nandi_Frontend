import React, { memo, useEffect, useState } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import CopyButton from './CopyButton.jsx'
import { fileLink } from '../lib/filesApi.js'
import { copyBoxOf, fileIdOf, fileKindOf, rowsOf, textOf, toHtmlTable, toTsv } from '../lib/report.js'
import { showFileHere } from '../lib/showFile.js'
import './Markdown.css'

/**
 * Markdown for assistant replies.
 *
 * The transcript used to render `msg.text` as a bare string, so the markdown
 * the model emits constantly — **bold**, bullet lists, fenced code — reached
 * the user as literal asterisks and backticks.
 *
 * Safety: react-markdown builds React elements rather than an HTML string, and
 * raw HTML in the source is NOT parsed because `rehype-raw` is deliberately not
 * installed. So a reply containing `<img onerror=...>` renders as visible text,
 * not as an element. Do not add rehype-raw here without a sanitiser.
 *
 * Beyond plain Markdown (lib/report.js): a fenced block is a copy box, a table
 * can be copied as cells, and a nandi-file link is a file or a picture from
 * Nandi's file store.
 *
 * Only assistant text goes through this. What the user typed is shown verbatim,
 * so nobody's message is silently restyled by stray punctuation.
 */
// Module constants, not inline props: an inline `components` object hands
// react-markdown brand-new component types on every render, so every link and
// code span in a card was unmounted and mounted again whenever anything on the
// screen changed (a progress frame, a caption) — part of the "blinking" cards.
const PLUGINS = [remarkGfm]
// react-markdown empties every address of a scheme it does not know; ours names a file, not a page.
const urls = (url) => (fileIdOf(url) ? url : defaultUrlTransform(url))
const COMPONENTS = {
  // Links leave the app, so drop the opener reference with them.
  a: ({ node, ...props }) => {
    const id = fileIdOf(props.href)
    return id ? <FileCard id={id} name={textOf(node)} /> : <a {...props} target="_blank" rel="noopener noreferrer" />
  },
  img: ({ node, ...props }) => {
    const id = fileIdOf(props.src)
    return id ? <Picture id={id} alt={props.alt || ''} /> : <img {...props} loading="lazy" referrerPolicy="no-referrer" />
  },
  pre: ({ node, children }) => <CopyBox node={node}>{children}</CopyBox>,
  table: ({ node, children }) => (
    <div className="md__table">
      <CopyButton title="Copy the table: it pastes into Excel, Sheets or a document" what={() => { const r = rowsOf(node); return [toTsv(r), toHtmlTable(r)] }} />
      <table>{children}</table>
    </div>
  ),
  // react-markdown v9+ no longer passes `inline`; a fenced block is
  // wrapped in <pre>, so let the CSS distinguish the two instead of
  // guessing here.
  code: ({ node, className, children, ...props }) => (
    <code className={className} {...props}>{children}</code>
  ),
}

/** A fenced block: what it is, a Copy button, and exactly its text. */
function CopyBox({ node, children }) {
  const lang = /language-([\w+#.-]+)/.exec([].concat(node?.children?.[0]?.properties?.className || []).join(' '))?.[1]
  const { label, words } = copyBoxOf(lang)
  return (
    <div className={`md__box${words ? ' md__box--words' : ''}`}>
      <div className="md__box-head"><span>{label}</span><CopyButton what={() => textOf(node).replace(/\n$/, '')} /></div>
      <pre>{children}</pre>
    </div>
  )
}

/** A file from the file store: a tap opens it in a window on this screen. */
function FileCard({ id, name }) {
  const [state, setState] = useState('')
  const open = async () => {
    setState('Opening…')
    try { await showFileHere(id); setState('') } catch (err) { setState(err?.message || 'Could not open it') }
  }
  return (
    <button type="button" className="md__file" onClick={open} disabled={state === 'Opening…'} title={`Open ${name}`}>
      <span className="md__file-kind">{fileKindOf(name)}</span>
      <span className="md__file-name">{name || 'File'}</span>
      <span className="md__file-open">{state || 'Open'}</span>
    </button>
  )
}

/** A picture from the file store, by a link that is asked for when it is shown. A tap opens it large. */
function Picture({ id, alt }) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    setSrc(''); setFailed(false)
    fileLink(id, 12 * 3600).then(url => { if (live) setSrc(url) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [id])
  if (failed) return <span className="md__missing">Picture not found{alt ? `: ${alt}` : ''}</span>
  return (
    <button type="button" className="md__picture" onClick={() => showFileHere(id).catch(() => {})} title={alt ? `Open: ${alt}` : 'Open'}>
      {src ? <img src={src} alt={alt} onError={() => setFailed(true)} /> : <span className="md__missing">Loading the picture…</span>}
      {alt && <span className="md__caption">{alt}</span>}
    </button>
  )
}

function Markdown({ children }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS} urlTransform={urls}>
        {children}
      </ReactMarkdown>
    </div>
  )
}

// Same text, same output: skip the parse when only the parent re-rendered.
export default memo(Markdown)
