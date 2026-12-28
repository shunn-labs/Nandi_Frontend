import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import useDesk from './useDesk.js'
import useStageItems from './useStageItems.js'
import { sendDisplay } from '../lib/clientControl.js'
import { copySecret } from '../lib/clipboard.js'
import { secretItem } from '../lib/secretItem.js'
import { doneFrame } from '../lib/stage/report.ts'
import { actsIn, dakActsOf, isClear } from '../lib/stage/rules.ts'
import { dakCard, factOf, isLiveBox, keyCard, talkFact, taskFacts, taskOf } from '../lib/stageItems.js'

const FADE_MS = 180        // a closed card fades this long before it is taken away (App.css .win--leaving)
const ANSWERS_MAX = 3      // answers open at once by themselves; one he opened again from the transcript is his choice
const KEYS_MAX = 3

const now = () => Date.now() / 1000

/**
 * The cards of this page, and the one way to do something with them.
 *
 * What there is comes from the page: its boxes, its messages, Dak, the conversation box and the task cards.
 * The keys live here only, never in the messages, so a value is in no transcript and no saved state. Where a card
 * stands and when it goes is the desk's (lib/stage/desk.ts, by the rule book lib/stage/rules.ts). This hook joins
 * the two: every ✕, key press, spoken or typed command ends in act().
 *
 *   page  vision (useVisionBoxes), aspects, messages, dak and dakOpenAt, work (lib/work.js), speaking, stageRef,
 *         talk { up, at }        the conversation box
 *         setMessages, openDak(), closeDak(), foldTalk(), foldTasks(ids)
 *         dakDo(acts)            Dak's board does what the brain asks of it: { done, left, opens } (lib/dak.js dakActs)
 *         dakReport()            its board for the brain while it is open, else null
 *         cleared()              the screen was cleared: the captions, the box and the task cards go too
 *         hush(requestId)        this command was about the cards: it opens no conversation box, and no task card
 *
 * → items, view              for the stage; chips: the questions that wait, shrunk (a Set of ids)
 *   act(acts), clear(), back()        lib/stage/rules.ts Act; "bring back what closed"
 *   fromBrain(frame)         card_do, or an older brain's close_cards and window; answered with card_done
 *   show(id), reopen(message)         in front again; the transcript's "Open"
 *   newTurn(requestId), noTurn(requestId), replied(requestId)     what a new command makes room for
 *   addKey(frame), copyKey(id)
 *   leaveFull(), closeTop()           Esc
 */
export default function useCards(desk, page) {
  const pageRef = useRef(page)
  pageRef.current = page
  const { vision, aspects, messages, dak, dakOpenAt, talk, work } = page

  // ── What there is ──────────────────────────────────────
  // Messages whose card was closed: they stay in the transcript, only their card goes.
  const [hidden, setHidden] = useState(() => new Set())
  const [keys, setKeys] = useState([])
  const keysRef = useRef(keys)
  keysRef.current = keys
  const extra = useMemo(() => [...(dakOpenAt ? [dakCard(dak, dakOpenAt)] : []), ...keys.map(keyCard)], [dak, dakOpenAt, keys])
  const items = useStageItems({ boxes: vision.boxes, aspects, messages, hidden, extra })
  const itemsRef = useRef(items)
  itemsRef.current = items

  const unhide = useCallback((id) => {
    setHidden((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    pageRef.current.setMessages(prev => prev.map(m => (m.id === id ? { ...m, reopenedAt: Date.now() } : m)))
  }, [])

  const takeAway = (f) => {
    const p = pageRef.current
    if (f.kind === 'dak') p.closeDak()
    else if (f.kind === 'key') setKeys(prev => prev.filter(k => k.id !== f.id))
    else if (p.vision.boxes.some(b => b.id === f.id)) p.vision.close(f.id)
    else setHidden(prev => new Set(prev).add(f.id))
  }

  // ── Where each one stands ──────────────────────────────
  const dakSaid = page.dakReport?.() || null
  const view = useDesk(desk, {
    report: () => { const d = pageRef.current.dakReport?.(); return d ? { dak: d } : {} },
    reportKey: JSON.stringify(dakSaid),
    // The task cards are in the conversation box while it is up.
    facts: () => [...items.map(factOf), ...(talk.up ? [talkFact(talk.at)] : taskFacts(work))],
    held: id => page.stageRef.current?.held(id),
    speaking: page.speaking,
    onClosed: (facts) => {
      const tasks = facts.map(f => taskOf(f.id)).filter(Boolean)
      if (tasks.length) page.foldTasks(tasks)
      if (facts.some(f => f.kind === 'talk')) page.foldTalk()
      const cards = facts.filter(f => f.kind !== 'talk' && f.kind !== 'task')
      // Shown again while it fades: then it stays.
      if (cards.length) setTimeout(() => cards.filter(f => desk.isClosing(f.id)).forEach(takeAway), FADE_MS)
    },
    onBack: (facts) => {
      for (const f of facts) {
        if (f.kind === 'dak') page.openDak()
        else if (f.own) vision.startCamera()
        else if (f.item) vision.reopen(f.item)
        else unhide(f.id)
      }
    },
  })
  const chipKey = [...view.seats].filter(([, s]) => s.state === 'chip').map(([id]) => id).join('\n')
  const chips = useMemo(() => new Set(chipKey ? chipKey.split('\n') : []), [chipKey])

  // ── What happens to them ───────────────────────────────
  // The commands that did something with the cards, by request id (the last few).
  const about = useRef([])
  const [asked, setAsked] = useState([])                         // frames from the brain, carried out after the draw
  const act = useCallback((acts, requestId = '') => {
    const out = desk.act(acts, now())
    const cleared = acts.some(isClear)
    if (cleared) pageRef.current.cleared()
    if (requestId) {
      about.current = [...about.current, requestId].slice(-20)
      if (cleared || out.done.length) pageRef.current.hush(requestId)
    }
    return out
  }, [desk])
  const clear = useCallback(() => act([{ do: 'clear' }]), [act])
  const back = useCallback(() => act([{ do: 'back' }]), [act])

  const copyKey = useCallback(async (id) => {
    const key = keysRef.current.find(k => k.id === id)
    const copied = (key && await copySecret(key.value)) || 'blocked'
    setKeys(prev => prev.map(k => (k.id === id ? { ...k, copied } : k)))
    return copied !== 'blocked'
  }, [])

  const carryOut = useCallback(async (frame) => {
    const requestId = typeof frame.request_id === 'string' ? frame.request_id : ''
    // Dak's board first ("open the second one and make it full screen"). When Dak has to open for it, the rest
    // waits until its card is drawn, and one answer goes back for all of it.
    const before = frame.dakDone || { done: [], left: [] }
    const board = frame.action === 'card_do' && !frame.dakDone ? dakActsOf(frame.acts) : []
    if (board.length) {
      const o = pageRef.current.dakDo(board)
      before.done.push(...o.done)
      before.left.push(...o.left)
      if (requestId && o.done.length) {
        about.current = [...about.current, requestId].slice(-20)
        pageRef.current.hush(requestId)
      }
      if (o.opens) {
        setAsked(prev => [...prev, { ...frame, dakDone: before }])
        return
      }
    }
    const cardActs = actsIn(frame)
    const out = cardActs.length ? act(cardActs, requestId) : { done: [], left: [] }
    const done = [...before.done], left = [...before.left, ...out.left]
    for (const d of out.done) {
      if (d.do !== 'copy' || await copyKey(d.id)) done.push(d)
      else left.push({ ...d, why: 'blocked' })
    }
    if (typeof frame.command_id === 'string' && frame.command_id) sendDisplay(doneFrame(frame.command_id, { done, left }))
  }, [act, copyKey])
  // What the brain asks comes after what it showed: "open the sheet and lock it" is one breath, and the desk knows
  // the sheet only once it is drawn (useDesk).
  const fromBrain = useCallback((frame) => setAsked(prev => [...prev, frame]), [])
  useEffect(() => {
    if (!asked.length) return
    setAsked(prev => prev.slice(asked.length))
    asked.forEach(carryOut)
  }, [asked, carryOut])

  const show = useCallback((id) => {
    desk.shown(id, now())
    setTimeout(() => pageRef.current.stageRef.current?.reveal(id), 60)
  }, [desk])

  const reopen = useCallback((m) => {
    if (!m?.id) return
    unhide(m.id)
    show(m.id)
  }, [unhide, show])

  const leaveFull = useCallback(() => {
    const id = desk.full()
    if (id) act([{ do: 'restore', ids: [id] }])
    return !!id
  }, [desk, act])
  const closeTop = useCallback(() => {
    const id = desk.top()
    if (id) act([{ do: 'close', ids: [id] }])
  }, [desk, act])

  // ── A new command (typed, or dictated) ─────────────────
  // The answers and notifications from before make room when its reply is here; not when the command was about the
  // cards themselves ("lock this", "close the second one"): then he wants the others, and it was no turn at all.
  const turns = useRef([])                                        // the last few commands: { id, at }, the newest last
  const turnAt = () => turns.current.at(-1)?.at || 0
  const newTurn = useCallback((requestId) => {
    turns.current = [...turns.current, { id: requestId, at: Date.now() }].slice(-20)
  }, [])
  const noTurn = useCallback((requestId) => { turns.current = turns.current.filter(t => t.id !== requestId) }, [])
  const replied = useCallback((requestId) => {
    const since = turnAt()
    if (!since || about.current.includes(requestId)) return
    desk.expire(itemsRef.current.filter(i => (i.rule === 'answer' || i.rule === 'note') && i.at < since).map(i => i.id))
  }, [desk])
  // Its pictures, files and clips take the place of older ones: until then a follow-up ("what does this bill say?")
  // still has them.
  const { boxes } = vision
  useEffect(() => {
    const since = turnAt()
    const media = boxes.filter(b => !isLiveBox(b))
    if (!since || !media.some(b => b.at >= since)) return
    desk.expire(media.filter(b => (b.backAt || b.at) < since).map(b => b.id))
  }, [desk, boxes])
  useEffect(() => {
    desk.expire(items.filter(i => i.rule === 'answer' && !i.data.reopenedAt).slice(0, -ANSWERS_MAX).map(i => i.id))
  }, [desk, items])

  // ── Keys ───────────────────────────────────────────────
  const addKey = useCallback((frame) => {
    const key = secretItem(frame)
    if (key) setKeys(prev => [...prev.filter(k => k.id !== key.id), key].slice(-KEYS_MAX))
  }, [])

  return {
    items, view, chips, act, clear, back, fromBrain, show, reopen, newTurn, noTurn, replied, addKey, copyKey, leaveFull, closeTop,
  }
}
