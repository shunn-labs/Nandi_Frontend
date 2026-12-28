import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { onRegistered, sendDisplay, serverHas } from '../lib/clientControl.js'
import { createReporter, layoutOf } from '../lib/stage/report.ts'

const TICK_MS = 500            // how often the clocks are looked at
const MAX_CARDS = 40           // in one report

const now = () => Date.now() / 1000

/**
 * The page's side of the desk (lib/stage/desk.ts): it tells the desk which cards there are, runs its clock,
 * does what the desk says (take a card away, open one again), and reports to the brain what is open here.
 *
 *   facts()            every card of the page as it is now (lib/stageItems.js)
 *   held(id)           he has his hand on it (components/Stage.jsx)
 *   speaking           Nandi is talking: what she talks about counts from when she has stopped
 *   onClosed(facts)    these closed: fade them out, then take them away
 *   onBack(facts)      these are opened again ("bring it back")
 *   report()           more for the brain's picture of this screen ({dak}: Dak's board, while it is open)
 *   reportKey          changes when that does
 *
 * → the desk's view: each card's number, place, lock; the order; what fades out
 */
export default function useDesk(desk, page) {
  const view = useSyncExternalStore(desk.subscribe, desk.view)
  const pageRef = useRef(page)
  pageRef.current = page
  const reporterRef = useRef(null)

  // After every render, before it is painted: what there is now. The same cards again change nothing.
  useLayoutEffect(() => {
    desk.onClosed = (facts) => pageRef.current.onClosed(facts)
    desk.onBack = (facts) => pageRef.current.onBack(facts)
    desk.sync(page.facts(), now())
  })

  useEffect(() => {
    const t = setInterval(() => {
      const p = pageRef.current
      desk.sync(p.facts(), now())                // a task card may have folded by its own clock
      desk.tick(now(), { speaking: p.speaking, held: p.held })
    }, TICK_MS)
    return () => clearInterval(t)
  }, [desk])

  useEffect(() => {
    const reporter = createReporter({
      read: () => ({
        type: 'screen_state', layout: layoutOf(window.innerWidth), w: window.innerWidth, h: window.innerHeight,
        front: desk.view().front, cards: desk.lines(now()).slice(0, MAX_CARDS), ...(pageRef.current.report?.() || {}),
      }),
      send: (frame) => serverHas('cards') && sendDisplay(frame),
    })
    reporterRef.current = reporter
    const offs = [desk.subscribe(reporter.soon), onRegistered(reporter.now)]
    window.addEventListener('resize', reporter.soon)
    reporter.now()                               // registered already
    return () => {
      offs.forEach(off => off())
      window.removeEventListener('resize', reporter.soon)
      reporter.stop()
      reporterRef.current = null
    }
  }, [desk])
  useEffect(() => { reporterRef.current?.soon() }, [page.reportKey])

  return view
}
