import React, { createContext, useContext, useLayoutEffect, useRef } from 'react'
import { COL_GAP, UNEVEN } from '../lib/stage/layout.ts'

/**
 * How the text of a card on the stage stands in its box: { s, col, cols, w, measure }, w is the card's width.
 * The stage says it (lib/stage/layout.ts lettersIn). null: nobody lays this card out (the list on a narrow
 * screen).
 */
export const FitContext = createContext(null)

const TABLE_MIN = 240          // a table narrower than this still leaves its heading this much
const GROWN = [1, 1.3, 1.6]    // letters do not get wider exactly as they grow: a table is measured at all of these

const px = (v) => parseFloat(v) || 0

/** The widest table's own width, with no cell squeezed; 0 without a table. */
function tableWidth(el) {
  const tables = [...el.querySelectorAll('table')]
  if (!tables.length) return 0
  const { width, zoom } = el.style
  el.style.width = 'max-content'
  let wide = 0
  for (const grown of GROWN) {
    el.style.zoom = grown
    wide = Math.max(wide, ...tables.map(t => t.offsetWidth))
  }
  el.style.width = width
  el.style.zoom = zoom
  return Math.max(TABLE_MIN, wide + 2)
}

/**
 * A text that fills its card: its letters are as large as the box allows, a long one stands in columns, a
 * short one in the middle. It tells the stage how high it is at the width it has, and the stage gives each
 * card its box by that. Its parent is what scrolls, when even the normal letters do not fit.
 *
 *   line    its longest line in px, and cols: in how many columns it may stand; when the card's type does not
 *           say (lib/stage/looks.ts)
 *   table   it is read as a table: its letters grow only while every column stays as wide as it likes
 *
 * Every size here is in px at normal letters: the browser gives offsetWidth and offsetHeight of a zoomed
 * element in its own px.
 */
export default function Fit({ line = 0, cols: most = 0, table = false, className = '', children }) {
  const fit = useContext(FitContext)
  const ref = useRef(null)
  const last = useRef({})                 // { fit, children, h }: what was measured last
  const natural = useRef({})              // { children, w }: a table's own width

  useLayoutEffect(() => {
    if (!fit) return undefined
    const el = ref.current
    const scroller = el.parentElement
    const win = el.closest('.win')
    const { cols } = fit
    const wanted = fit.col * cols + COL_GAP * (cols - 1)
    const report = () => {
      if (!el.offsetHeight) return          // small, or not drawn yet
      if (el.offsetWidth < wanted - 1 && win.offsetWidth < fit.w - 1) return      // its card still glides to its width
      if (table && natural.current.children !== children) natural.current = { children, w: tableWidth(el) }
      const wide = table ? natural.current.w : 0
      const high = el.offsetHeight + 1      // +1: it is rounded
      const was = last.current
      // The same letters and another height, or new content: the text itself changed.
      const fresh = was.children !== children || (was.fit === fit && Math.abs(was.h - high) > 1)
      last.current = { fit, children, h: high }
      const cs = getComputedStyle(scroller)
      fit.measure(
        { w: (el.offsetWidth - COL_GAP * (cols - 1)) / cols, h: cols > 1 ? high * cols / UNEVEN : high, cols },
        {
          rigid: wide > 0,
          line: wide || line,
          cols: most,
          // What of the card is not this text: its title bar, tools, padding, the line at the edge.
          trimW: win.offsetWidth - scroller.offsetWidth + px(cs.paddingLeft) + px(cs.paddingRight),
          trimH: win.offsetHeight - scroller.offsetHeight + px(cs.paddingTop) + px(cs.paddingBottom),
        },
        fresh,
      )
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit, children, line, most, table])

  const style = fit ? {
    width: `${fit.col * fit.cols + COL_GAP * (fit.cols - 1)}px`, zoom: fit.s, '--letters': fit.s,
    columnCount: fit.cols > 1 ? fit.cols : undefined, columnGap: fit.cols > 1 ? `${COL_GAP}px` : undefined,
  } : undefined
  return (
    <div ref={ref} className={`fit${fit ? ' fit--on' : ''}${className ? ` ${className}` : ''}`} style={style}>
      {children}
    </div>
  )
}
