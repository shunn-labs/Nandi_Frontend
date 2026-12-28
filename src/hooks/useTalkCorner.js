import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { cornerHeight, cornerStep } from '../lib/stage/looks.ts'

const FRAME = 60            // the Nandi box without what is said in it: its title bar, the lines at its edge, some air

/**
 * The corner of the stage the Nandi box takes (lib/stage/layout.ts Room.corner): enough for the newest
 * exchange, which is on top. Its height goes in a few steps and only grows while the box is up, so the cards
 * do not move with every line that is said.
 *
 * The box fits the cards in turn (--talk-h, TalkWindow.css): with cards under it, it has just the corner's
 * height and scrolls inside; with cards only beside it, it runs down the whole side; without cards it is as
 * high as what is said in it.
 *
 *   up                  the box is up beside the stage
 *   mainRef, dockRef    the main area; the box's place in it (ChatView's .talk-dock)
 *
 * → corner        { w, h } or null
 *   cardsUnder    tell it where the cards stand: true, false, or null for none (components/Stage.jsx onUnder)
 */
export default function useTalkCorner(up, mainRef, dockRef) {
  const [corner, setCorner] = useState(null)           // { w, h, side }: side is the whole height of the stage
  const under = useRef(null)

  useLayoutEffect(() => {
    const dock = dockRef.current
    const list = dock?.querySelector('.talk__list')
    const stage = mainRef.current?.querySelector('.stage')
    if (!up || !list || !stage) { setCorner(null); return undefined }
    let step = 0
    const measure = () => {
      const w = dock.offsetWidth, side = stage.clientHeight
      if (!w || !side) return
      const newest = list.firstElementChild
      step = cornerStep((newest ? newest.offsetHeight : 0) + FRAME, side, step)
      const h = cornerHeight(step, side)
      setCorner(was => (was && was.w === w && was.h === h && was.side === side ? was : { w, h, side }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    for (const el of [dock, list, stage]) ro.observe(el)
    return () => ro.disconnect()
  }, [up, mainRef, dockRef])

  const fit = useCallback(() => {
    const style = mainRef.current?.style
    if (corner && under.current !== null) style?.setProperty('--talk-h', `${under.current ? corner.h : corner.side}px`)
    else style?.removeProperty('--talk-h')
  }, [corner, mainRef])
  useLayoutEffect(fit, [fit])
  const cardsUnder = useCallback((yes) => { under.current = yes; fit() }, [fit])
  return { corner, cardsUnder }
}
