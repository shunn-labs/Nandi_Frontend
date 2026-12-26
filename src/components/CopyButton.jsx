import React, { useEffect, useRef, useState } from 'react'
import { copyText } from '../lib/clipboard.js'

/** "Copy" → "Copied". what(): the text, or [text, html]. */
export default function CopyButton({ what, label = 'Copy', title, className = 'md__tool' }) {
  const [state, setState] = useState('')
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    clearTimeout(timer.current)
    try {
      const [text, html] = [].concat(what())
      await copyText(text, html)
      setState('Copied ✓')
    } catch {
      setState('Not copied')
    }
    timer.current = setTimeout(() => setState(''), 1800)
  }
  return <button type="button" className={className} onClick={copy} title={title} aria-live="polite">{state || label}</button>
}
