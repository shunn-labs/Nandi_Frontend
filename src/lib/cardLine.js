// ═══════════════════════════════════════════════════════════
//  cardLine.js  –  may a typed line be about the cards on the screen?
//
//  The page's copy of Live's question (spec L-025): the same words, from the
//  same rule pack. The page only waits a moment longer before it opens the
//  conversation box for such a line; the brain decides what it really was.
//  Loaded with import() once the page is up, because the pack is 110 kB.
// ═══════════════════════════════════════════════════════════

import packJson from './live/pack/conversation-pack.json'
import { parsePack } from './live/pack.js'
import { ScreenLine } from './live/screenLine.js'

const line = new ScreenLine(parsePack(packJson).screen)

export const mayBeAboutCards = text => line.may(text)
