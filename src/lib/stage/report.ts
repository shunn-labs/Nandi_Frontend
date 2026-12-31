// ═══════════════════════════════════════════════════════════
//  stage/report.ts  –  this screen tells the brain what is open on it
//
//    {type: 'screen_state', layout, w, h, front, cards: [{id, kind, title, n, state, locked, left_s}]}
//        after every registration, and whenever something changed (a clock that
//        only ran on is no change); while Dak is open also its board:
//        dak: {item, page, pages, items: [{id, n, title, locked}]} (lib/dak.js)
//    {type: 'card_done', command_id, done, left}
//        the answer to the brain's `card_do`: at once, with what really happened
//
//  A key is reported by its name only: the desk never has its value.
// ═══════════════════════════════════════════════════════════

import type { Line, Outcome } from './desk.ts'

export type Layout = 'large' | 'tablet' | 'phone'

/** This page has two: the stage, and a list on a narrow screen (App.css: 820 px). The tablet's is the app's. */
export const NARROW_PX = 820
export const layoutOf = (width: number): Layout => (width <= NARROW_PX ? 'phone' : 'large')

export interface DakBoardLine { id: string, n: number, title: string, locked: boolean }
export interface DakBoard { item: string, page: number, pages: number, items: DakBoardLine[] }
export interface ScreenState {
  type: 'screen_state', layout: Layout, w: number, h: number, front: string, cards: Line[], dak?: DakBoard
}

/** What a change is: everything but the seconds left (that a clock runs at all, counts). */
const mark = (s: ScreenState): string => JSON.stringify({ ...s, cards: s.cards.map(c => ({ ...c, left_s: c.left_s === null })) })

export interface Reporter {
  /** Something may have changed: said in a moment, if it did. */
  soon: () => void
  /** The brain knows nothing of this screen (just registered): the whole picture, now. */
  now: () => void
  stop: () => void
}

/**
 *   read()       the picture as it is
 *   send(frame)  → true when it went out
 */
export function createReporter({ read, send, wait = 150 }: {
  read: () => ScreenState, send: (frame: ScreenState) => boolean, wait?: number,
}): Reporter {
  let last = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = () => { if (timer !== null) clearTimeout(timer); timer = null }
  const go = () => {
    timer = null
    const state = read()
    const said = mark(state)
    if (said !== last && send(state)) last = said
  }
  return {
    soon: () => { if (timer === null) timer = setTimeout(go, wait) },
    now: () => { cancel(); last = ''; go() },
    stop: cancel,
  }
}

export const doneFrame = (commandId: string, outcome: Outcome) =>
  ({ type: 'card_done', command_id: commandId, done: outcome.done, left: outcome.left })
