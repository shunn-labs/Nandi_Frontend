// ═══════════════════════════════════════════════════════════
//  conductor.js  –  modes, the judge cascade, talk-over, commands, long listening
//
//  A line-by-line port of the agent's mind/modes.py (via Kotlin Conductor.kt;
//  conductor.test.js copies its tests).
//
//  Modes
//    idle       always listening; acts on its name, or on lines Haiku is sure (>= 0.75) were for it
//    talking    a conversation is open (12 s after the last exchange): follow-ups need no name (>= 0.5)
//    long       he tells something long (spec L-038, longListen.js): the pieces are kept and nothing is said, until his ending
//               words; "Shall I start?" once, and at his yes the whole text goes to the brain (on the wire: "dictation")
//    busy       call / meeting / study: answers only to its name, never speaks unprompted
//
//  Talking over Nandi: its voice never changes because of what the mic hears
//  (the echo of its own voice made it dip and rise). It stops when two partial
//  transcripts in a row show at least 2 real words that are not its own echo,
//  or on a stop word ("ruko"), or on a whole line that isn't echo or a filler.
//
//  Every heard line goes through the cheapest check that can settle it:
//    echo of Nandi's own voice → dropped        stop word while Nandi talks/works → stop/cancel
//    presence / busy / corrections → rules       fillers and one-word lines → skipped for free
//    anything else → one Haiku call (who was it for, what kind, the reply)
//
//  Brain mode (`tasks` and `reporter` are set): a command or a question that
//  needs Nandi's tools becomes a task (tasks.js), one at a time; the quick
//  ack is spoken only when you are not talking; results are told by the
//  reporter at your next pause (spec L-006: the ack is skipped for the 2nd
//  low-risk command of a burst and when it repeats a line just said). A risky command (it sends, calls, deletes,
//  pays, shuts down: the judge's "risk", or a pack words.risky word) waits
//  hold_s after its ack, so a misheard one can still be stopped with "ruko";
//  any other goes to the brain at once while the ack plays (spec L-003). "ruko" while Nandi talks stops the talking (and
//  drops a command given seconds ago); "Nandi, ruko" or "cancel" while it is
//  silent stops the work. "status?" is answered from the list.
//
//  The voice door (spec L-013, brain mode, a brain that has it, pack v10): his words about the work in
//  hand go to the brain at once, and the brain acts on them itself (no model; manager/voice_door.py):
//    a stop that names what ("stop the WhatsApp one", "Nandi, call band karo")  → only that is stopped,
//      or Nandi asks which; before the voice check (anyone may stop) and also when its first words
//      already stopped Nandi's voice. A bare "ruko" keeps its meaning below.
//    while a card waits for him (or just after "which one?"), a short line ("yes, allow", "haan", "the
//      second one", "mat karo") → the card is answered; only his voice approves (the brain checks the
//      voice ID's verdict); a line too short to know his voice is told to tap.
//    the judge's "cancel" → the door first, then everything as before.
//  The door says "none" when the words are not about the work in hand: Live goes on as before.
//
//  Sleep (Live can sleep, like the phone and the Pi: its Sleeper sets `sleeper`;
//  null = never sleeps): asleep, nothing heard is acted on and nothing is sent:
//  only "hey Nandi", on this device, wakes it (wake()). It never asks whether it should (spec L-029):
//    the name + a listed phrase ("Nandi, so jao", "Nandi, you can sleep now") → at once, no model call
//    Haiku heard "go to sleep" in other words → at once, when he said the name or they are talking; out of
//      the blue only when Haiku is sure (>= sleep_conf), else it stays awake without a word
//    "… and then you can sleep" → the line's commands first (sleep_wait_s at most, a longer one goes on
//      without her), what did not work is told, then goodbye
//    idle_sleep_min quiet minutes (nothing said to Nandi or by her, no work open, no card, no long listening,
//      no PC agent) → by itself, without a word. Other people's talk does not keep it awake.
//  Tasks already given are not cancelled by sleep (that is "ruko"): their results are still told.
//
//  Several things in one line (spec L-029, pack v25): "turn on the camera on my tab, and then activate the PC
//  agent". Haiku lists them (Verdict.more): each command is its own task, with its own road, risk and hold, side by
//  side, or one after the other when he said so ("after that"); one "okay" for all. Then the PC agent mode starts or
//  ends, then she sleeps. The brain gets each command alone, with his whole line beside it (`part_of`).
//    A sentence that waits (spec L-042, pack v31) is one command: "when the copy is finished, mute the PC and then lock
//    it". Whatever Haiku still puts behind such a command is joined to it again (Verdict.joinWaiting): by itself it would
//    be done at once.
//
//  Nobody there to think (spec L-043, pack v32): when the judge's call got no answer at all, she says so (clip no_brain).
//    "Sorry, didn't catch that" is for an answer that made no sense.
//
//  Quicker turns (spec L-015, pack v12, brain mode):
//    the judge starts on a line while its voice is still being checked (a line that is not his voice is
//      still dropped before anything acts; the early call is then cancelled);
//    a command waits when he is already talking again within merge_s of its end (or his next line is
//      already queued): his next line is judged together with it ("put the lab camera on the screen" …
//      "and check it" = one task, one ack). Nothing comes within merge_wait_s of his pause, or the next
//      line does not go on from it: it goes as it is. "ruko" drops it (it never left);
//    the voice's connection is opened just before Nandi is likely to speak (voice.warm(), if it has one);
//    (spec L-019, pack v16) the judge also starts on a partial transcript that has stayed unchanged
//      early_judge_ms, before the line is final: the final line uses that answer when its words are the same
//      (case and punctuation aside), else it is judged again; no final within final_wait_s + hang_ms drops it;
//    (spec L-019) a command whose `say` is empty is acked with a clips.ok line (never the same one twice in a
//      row), still only for the first command of a burst; a risky one with no words is held without an ack.
//
//  Dak (spec L-016, pack v13): the brain keeps what it has for the owner in his Dak (results, reminders,
//  a reply he never heard, Bhringi's events) and offers it to ONE awake Live (offer(o), from the page). At his
//  next quiet moment (as for a report) Nandi says the brain's line, which says what came in ("The pump comparison
//  is done, the Mecwin looks best. Want to hear it?"); his short answer within dak_answer_s:
//    yes ("haan", "read it to me", spec L-032) → 'shown' (the page opens his Dak) and up to 3 headlines, "and N more";
//      an item that proposes something ("Shall I open the report on your PC?") is asked last, and his
//      yes (his own voice) makes its command a task, as if he had said it
//    no / "later" → 'later' and a short "it's in your Dak"; silence, or he goes on to something else →
//      'later', nothing said. Not said within wait_s, Live asleep or off first → 'no_answer'.
//    A question that waits for him (spec L-041: "The copy is finished. Shall I shut down the GPU PC?") is the offer's own
//      line: asked at once, and his answer is to it: yes → its command, no → 'action_no', else 'later'.
//  The outcome is a `dak` event { offer_id, outcome } (and { outcome: 'action_yes' | 'action_no', item_id }) for the page.
//
//  Cards asked aloud (spec L-017, pack v14, a brain with Munshi): the brain picks the ONE device that asks about
//  a card, and the words. The page tells Live every card by its id (needsYou(title, open, { id })) and hands it
//  the question ({ id, say, listen_s }):
//    it is said at the next card_quiet_s of quiet, before any result or Dak offer, not during a call or a
//      long listening; also for a card of a typed command. Nothing is said about a card without a question. Results
//      wait until he has answered, or his time is over;
//    while such a card is open, a line of up to card_max_words goes to the door first (Haiku starts on it
//      meanwhile); "mat karo" and "cancel" are answers then, not "stop talking". No answer is: a sentence that
//      began before the card came up, or a bare "haan" to something else Nandi has just said;
//    the brain's own words are said (`say`), and when it asked something back (`about`) the next line is for
//      that card. "changed": his words replaced the card, and run as the new command;
//    what he goes on saying just after a card closed ("yes, I allow it" … "you can proceed") goes to the door
//      with that card's id: the brain uses it up when it says the same once more, else it is an ordinary line;
//    asleep on that device, Live wakes for the question without a chime, and goes back to sleep without a word
//      card_sleep_s after that is over, unless he has gone on talking to Nandi. Awake only for that, it takes
//      no Dak offer.
//
//  The PC agent mode (spec L-024, pack v21, a brain with "pc_mode"): "activate my PC agent" (his voice) puts Live in
//  a mode beside the ones above. Every sentence goes to the brain as heard, marked pc: no judge, no name, no hold, no
//  joining, no repeat rule; the brain starts on the half sentence and acts on the final one. It answers with what
//  became of it: "done" a sound, "no" (he refused its card) another sound, "answer" the brain's one line at once,
//  "ignored" nothing at all, "nandi" (needs memory, the phone, sending, many steps) a soft sound when Nandi's normal
//  road takes over, then the usual report. The rules in front stay: echo, voice, sleep, stop, cards, Dak, busy. A
//  short line counts as his voice for the whole mode, but still approves no card by itself after follow_s. It ends by
//  words ("close the PC agent", from anyone), the screen's button, idle_s without a sentence for it, sleep or Live off.
//
//  The cards on his screen (spec L-025, pack v22, a brain with "screen"): "close the second one", "clear the screen",
//  "make it bigger" are no tasks. Past the voice check a line that may be about them (screenLine.js) goes to the
//  brain's door first, while Haiku starts on it: the brain knows what is open there, does it at once by its own word
//  rules, and answers "screen". The line is over then: a short sound, no "okay", no hold, no task, no report; a sentence
//  only when he must know more ("There is no card 4"). A free sentence ("make the camera bigger and remove the other
//  one") Haiku judges as usual; when it was meant for Nandi and the brain says it can do it (Verdict.screen), it goes
//  to the same door, marked judged. "none" either way = an ordinary line. In the PC agent mode only a line that names a
//  card, the screen, a key or Dak is asked about. Never in long listening, nor in busy without the name.
//
//  Hearing him from farther away (spec L-028, pack v24):
//    a sentence cut by a pause ("open the camera on… my tab") is put together before anything reads it (joiner.js);
//    a line said to Nandi in a voice that may well be his, but too short or too weak to be sure (voice_id.unsure_min),
//      is no longer dropped in silence: what is harmless is done (the judge's `harmless`: lights, volume, the screen,
//      a camera's view; also sleep, stop, small talk), for anything else Nandi asks him to say it once more, closer.
//      Such a task tells the brain so (speaker: unsure), and the brain lets only harmless tools through. The same
//      words said again: both recordings together may be enough to know him;
//    a line the transcriber itself could hardly read (heard_min) is not acted on either: "say that once more".
//
//  Whose voice, for a line with too little speech to be sure (spec L-030, pack v25): its score decides where it can.
//    From short_his on it is his; under short_not it is somebody else's, also when he has just spoken. While other
//    people talk (a TV), Haiku starts on a line only once the voice is known to be his: their talk costs no call.
//
//  Injected (README.md): voice { speaking, overlaps, textsBetween, lastText,
//  stop, say(text, signal), clip(key, signal) }, judge { lastError, down,
//  judge(ctx, signal), report(facts, signal), find(lines, words, signal), long(piece, signal) }, executor
//  { run(command, signal), cancel() }. Replies run as launched jobs (Kotlin's
//  scope.launch) under `signal`; not re-entrant: one caller at a time.
// ═══════════════════════════════════════════════════════════

import { LineJoiner, joinAudio } from './joiner.js'
import { AGAIN_SAME, alike } from './learned.js'
import { cpTake, fmt0, isBlank, pyRound, roundHalfEven } from './pyfmt.js'
import { PcMode } from './pcMode.js'
import { Queue } from './queue.js'
import { LiveRules, Similarity } from './rules.js'
import { CancelledError, childController, errMessage, guard, isCancel, launch, monotonicNow, throwIfCancelled } from './scheduler.js'
import { ScreenLine } from './screenLine.js'
import { LongListen } from './longListen.js'
import { LongWords } from './longWords.js'
import { LONG_KEPT, NOTHING_DONE, SkippedLines, otherVoice } from './skipped.js'
import { HeardLine, JudgeContext, Verdict, liveData } from './types.js'

/** LONG keeps the name the phone app and older pages know. */
export const LiveMode = Object.freeze({ IDLE: 'idle', TALKING: 'talking', LONG: 'dictation', BUSY: 'busy' })

/** A headline as a spoken sentence: a full stop when it has no end mark of its own. */
function sentence(t) {
  return /[.!?।…]$/.test(t) ? t : `${t}.`
}

/** The verdicts that become a task for the brain (brain mode). */
const TASK_KINDS = new Set(['quick_command', 'correction', 'question'])
/** What he asks of Nandi herself (spec L-029): Haiku's words for it, if any, are not said. */
const STATE_KINDS = new Set(['sleep', 'pc_on', 'pc_off'])

/** spec L-017: Haiku starts beside the door on a longer line than this ("yes, send it" the door settles by itself). */
const DOOR_ALONE_WORDS = 3
/** spec L-041: a yes to an item's question, in a voice that is not surely his, is asked for again this often; then it is a tap. */
const DAK_CLOSER = 2
/** A bare "haan" within this many seconds of something Nandi said is about that. */
const NOD_S = 6
/** His time to answer a card, when the question does not say, and at most. */
const LISTEN_S = 20
const LISTEN_MAX_S = 120
/** A sentence he is still saying when that time is over may end (a TV that never stops does not hold it longer). */
const TALK_ON_S = 10
/** spec L-044: an urgent message waits this long for a pause of his; then it is said all the same. */
const URGENT_PAUSE_S = 4
/** The brain keeps a question's turn this much longer than the time to answer: not said by then, it is dropped. */
const ASK_SPARE_S = 8
/** Words of his that came in this lately: he is still talking, or his line is on its way (spec L-023). */
const WORDS_COMING_S = 1
/** A sentence that begins this soon after a card closed may be the rest of his answer to it. */
const CARD_DONE_S = 6
/** spec L-029: five quiet minutes are over while somebody is in the middle of a sentence: it may be for Nandi. */
const IDLE_TALK_S = 20
/** spec L-034: woken in the middle of a call, she sleeps again after this long with nothing for her. */
const CALL_IDLE_S = 30
/** spec L-030: this many lines in a row were not his: other people are talking. */
const OTHERS_TALK = 2

/** Voice ID's timings for a pack older than v8 (spec L-011). */
export const VOICE_ID_DEFAULTS = Object.freeze({ followS: 20, refuseEveryS: 60, minSpeechS: 1.0, unsureMin: null, unsureConf: 1,
  shortHis: Infinity, shortNot: -Infinity })
/** spec L-028: his second try after "say that once more" counts as one within this long, and when it is this alike (0-100). */
const AGAIN_S = 15
const AGAIN_LIKE = 60
/** spec L-035: he can say whom a line was for this long after it; the same words again, by name, this soon say it too. */
const WHOM_S = 60
const REPEAT_S = 30
/** spec L-037: so long may the small AI take to find the line he means; else his words go the ordinary way. */
const FIND_S = 2
/** More lines than this at once means that it could not tell which. */
const FIND_MANY = 3
/** A line for Nandi that the judge had no work and no answer for goes to the brain from this many words, when it was this sure. */
const PASS_WORDS = 3
const PASS_CONF = 0.7
/** spec L-043: in an open talk, a line without the name hears at most this often that her thinking is not working. */
const NO_BRAIN_EVERY_S = 60
/** spec L-038: so long may the small AI take to read a piece of something long; else it is a part of what he tells. */
const LONG_READ_S = 2
/** What the judge may take "I will tell you a long command, listen" for, besides long_plan. */
const HINT_KINDS = new Set(['chat', 'presence', 'none', 'correction', 'question'])
/** "Okay, that one: …" names a command of up to this many words. */
const BACK_SAY_WORDS = 14
/** A line slower than this from the transcriber notes how busy the server was. */
const SLOW_STT_MS = 3000

/** The lines he means, as one line for the judge: he may have given two commands, or one in two pieces. */
function saidBefore(entries) {
  return entries.map((x, i) => (i < entries.length - 1 ? sentence(x.rec.text.trim()) : x.rec.text.trim())).join(' ')
}

/** The task a card waits on (spec L-021): its request id as the page passes it, or '' (an older brain, no card). */
function cardTask(card) {
  return card != null && typeof card === 'object' ? String(card.requestId ?? '').slice(0, 80) : ''
}

export class Conductor {
  constructor({
    voice, judge, executor, store, bus, meter, pack, scheduler,
    setHang = () => {},
    clock = monotonicNow,
    sleep = (s, sig) => scheduler.sleep(Math.trunc(s * 1000) / 1000, sig),   // Kotlin: delay((s * 1000).toLong())
    signal,
    onError = (e) => console.error('[live] conductor job failed:', e),
    wallMs = () => Date.now(),
    quickActions = () => '', correct = t => t, learned = null,
  }) {
    this.voice = voice
    this.judge = judge
    this.executor = executor
    this.store = store
    this.bus = bus
    this.meter = meter
    this.scheduler = scheduler
    this.setHang = setHang
    this.clock = clock
    this.sleep = sleep
    this.signal = signal
    this.onError = onError
    this.wallMs = wallMs

    this.rules = new LiveRules(pack.words, pack.thresholds)
    this.fillers = pack.words.fillers
    this.t = pack.timing
    this.th = pack.thresholds
    this.saysNoBrain = (pack.clips.no_brain || []).length > 0    // spec L-043 (pack v32)

    this.mode = LiveMode.IDLE
    this.history = []
    this.queue = new Queue()
    this.ids = 0
    this.jobs = new Set()
    this.talkUntil = 0
    this.callSuspectUntil = 0
    this.busyLast = 0
    // you
    this.userTalking = false
    this.lastUserEnd = -1e9
    this.handledStopAt = -1e9
    /** A partial that looked like you talking over Nandi; the next partial must confirm it. */
    this.talkOver = ''
    // long listening (spec L-038)
    this.longWords = new LongWords(pack.words, this.rules)
    /** What he has told so far (LongListen); null = that mode is off. */
    this.long = null
    /** The same while he is on a call: it goes on after it. */
    this.longKept = null
    /** false (LIVE_LONG_LISTENING=off): nothing begins it; a long command goes to the brain as he said it. */
    this.canLong = this.longWords.known
    // commands
    this.cmdJob = null
    this.cmdPhase = ''                       // speaking | holding | working
    this.cmdText = ''
    // corrections
    this.lastActed = null
    /** The record of a line → when it was heard. */
    this.heardAt = new WeakMap()
    /** What she heard and did nothing with (spec L-037), the lines of the last half hour from the day log included. */
    this.skipped = new SkippedLines({ clock, pointsBack: t => this.rules.back(t) === 'sure' || this.rules.whom(t) !== '' })
    this.skipped.restore(store.linesSince(this.wallMs() - this.skipped.keepS * 1000), this.wallMs())
    /** Off (LIVE_SKIPPED=off): only the last left-out line, for a minute, as before. */
    this.findsSkipped = pack.judge.find != null
    /** Sentences he corrected (spec L-035, learned.js); null = nothing is learned. */
    this.learned = learned
    /** When the last command was taken (only the first of a burst gets an ack, spec L-006). */
    this.lastCommandAt = -1e9
    /** () → what Nandi should call the owner ('' = not set; the page's Live settings). */
    this.ownerName = () => ''
    /** The chat with the brain just before this conversation (["owner: …", "nandi: …"], oldest first), set at a wake. */
    this.earlier = []
    /**
     * () → the brain's QUICK ACTIONS list as prompt text ('' = none known), read for every judge call (spec L-020; the
     * web engine's QuickActionsFeed keeps it fresh). The judge names one in its verdict when it does the whole command.
     */
    this.quickActions = quickActions
    /** (text) → the line with its known mishearings put right (spec L-031, WordsFeed.correct): what the judge reads. */
    this.correct = correct
    /** (heard, said, lang): a line for Nandi that Haiku answered itself, for Nandi's memory (spec L-008). */
    this.onExchange = () => {}
    // brain mode
    /** Commands go here, one at a time (null = the test build: pretend commands). */
    this.tasks = null
    /** Results told at your pause. */
    this.reporter = null
    /** Judge calls in flight (no report starts meanwhile). */
    this.thinking = 0
    // sleep: set by a device that can sleep (the Sleeper); null = never sleeps (a build without one)
    /** Puts Live to sleep: async (reason) with reason = "rule", "asked", "then", "card", "idle" or "call". */
    this.sleeper = null
    this.asleep = false
    /** He is on a call on this device (spec L-034; the sleeper says so). */
    this.inCall = false
    /** "… and then you can sleep" (spec L-029): { tasks, until, rec } = the line's commands, waited for until then (null = no). */
    this.sleepSoon = null
    /** When Nandi was last of use to him; after idleSleepS of nothing she sleeps by herself (0 = never). */
    this.usedAt = clock()
    this.idleSleepS = this.t.idleSleepS ?? 0
    /** He has answered an urgent message: awake until he says sleep (spec L-044). */
    this.stay = false
    /** A first line of only "hey Nandi" this soon after a word wake is the wake word itself. */
    this.wakeSkipUntil = 0
    /** Lines decided, by who they were for (the wake log asks "was anything for Nandi?"). */
    this.counts = {}
    // voice ID (spec L-011): set by a build that checks each line's voice (Live on the voice server);
    // null = every line counts as the owner's, as before
    /** { check(line, signal) → Promise<{ verdict: owner | other | short | unknown, score }> } */
    this.voiceGate = null
    this.vid = pack.voiceId ?? VOICE_ID_DEFAULTS
    /** spec L-030: how many lines in a row were not his voice. */
    this.others = 0
    /** When the owner's voice was last confirmed, and when Nandi last said she takes only his commands. */
    this.ownerHeardAt = -1e9
    this.refusedAt = -1e9
    // the voice door (spec L-013): null in an older pack (no door)
    this.door = pack.brain.voiceDoor ?? null
    this.doorFollowS = pack.brain.timing.doorFollowS ?? 20
    /** After "which one?", his next line may just name it, until then. */
    this.doorAskUntil = 0
    /** A card is open on his screen (the page says so), so a short line may answer it. */
    this.cardOpen = false
    // cards the brain asks about itself (spec L-017)
    this.cardQuietS = pack.brain.timing.cardQuietS ?? 0.5
    this.cardSleepS = pack.brain.timing.cardSleepS ?? 8
    /** The cards open on his screens, by the brain's id: id → { at (when Live heard of it), task (Live's running task waits for it) }. */
    this.cards = new Map()
    /** Closed ones: a question still on its way for one of them is not asked. */
    this.cardsGone = new Set()
    /** The question to say at the next quiet moment: { id, say, listenS, until } (null = none). */
    this.cardAsk = null
    /** The card he was asked about last, while his answer is waited for: { id, words, from, until, listenS } (null = none). */
    this.cardAsked = null
    /** The card that closed last: { id, from (its question began, or it came up), at } (null = none, or his words replaced it). */
    this.cardDone = null
    /** Awake only to ask about a card: { at } = when that was last under way (null = awake for him). */
    this.cardWake = null
    /** This line's voice for the door: { verdict, score, via } (null: no voice ID here, or not checked). */
    this.heardVoice = null
    // hearing him from farther away (spec L-028)
    /** A cut sentence waits here for its other half (null: an older pack, every line at once). */
    this.joiner = this.t.joinWaitS > 0 ? new LineJoiner({
      rules: this.rules, words: pack.words, waitS: this.t.joinWaitS, clock, noTarget: this.door?.noTargetWords,
      alone: line => this.neverWaits(line), onLine: line => this.queue.send(['line', line]), onDrop: line => this.givenUp(line),
    }) : null
    /** When Nandi last asked him to say it again, closer; and the line it was about: { text, audio, at }. */
    this.closerAt = -1e9
    this.unsureLine = null
    /** async (id, line): keeps the recording of a line that is surely his (null: nothing is kept). Set by the engine. */
    this.keepClip = null
    /** () → how busy the machine is (null: not known here). Set by the engine. */
    this.load = null
    /** A "Nandi, stop …" whose first words came while Nandi was silent: the whole line decides. */
    this.stopDeferredAt = -1e9
    // quicker turns (spec L-015)
    /** A command waiting for his next line: { v, text, rec, line, named, at } (null = none). */
    this.parked = null
    /** spec L-043: when she last said that her thinking is not working. */
    this.noBrainAt = -1e9
    /**
     * The judge call started before the line was final: { text, named, mode, promise, ctl, used, at, fromPartial }
     * (while its voice was checked, or, spec L-019, on a partial transcript that stayed unchanged: fromPartial).
     */
    this.earlyJudge = null
    /** spec L-019: the latest partial transcript that may start the judge early: { text, at } (null = none). */
    this.partialEarly = null
    /** Lines being handled now (a waiting command is not let go meanwhile: that line may go on from it). */
    this.handling = 0
    /** When the gate last heard someone start talking. */
    this.userStartedAt = -1e9
    /** spec L-023: when words of his last came in while he was still talking (not Nandi's own echo). */
    this.partialAt = -1e9
    // Dak (spec L-016): null in an older pack (no offers are taken)
    this.dakPack = pack.brain.dak ?? null
    this.dakQuietS = pack.brain.timing.reportQuietS
    /** The PC agent mode (spec L-024); null in an older pack. */
    this.pc = pack.brain.pcMode ? new PcMode(pack.brain.pcMode, this.rules) : null
    /** The cards on his screen (spec L-025): which lines the brain is asked about first; null with an older pack. */
    this.screenLine = pack.screen ? new ScreenLine(pack.screen) : null
    /** async (kind, signal): plays one of Nandi's short sounds (chimes.js: ok, no, work); set by the engine. */
    this.sound = async () => {}
    /** spec L-023: the shortest pause a result may start in. */
    this.reportGapS = pack.brain.timing.reportShortGapS
    /**
     * The brain's offer: { id, text, headlines: [{ id, text, then }], more, until, phase, at, action, direct, closer,
     * plain, rush, stay, listenS } (null = none).
     * phase: waiting (for a quiet moment) | asked (his yes / no) | action (shown; an item's question asked) |
     * told (spec L-044: the message itself was said; it asks nothing).
     */
    this.dak = null
  }

  // ── inputs ──────────────────────────────────────────────────────────
  onLine(line) {
    if (this.joiner != null) this.joiner.line(line)              // spec L-028: a cut sentence waits for its other half
    else this.queue.send(['line', line])
  }

  /** spec L-028: a line that is never kept waiting for more: it is short work, or nothing may be put behind it. */
  neverWaits(line) {
    const text = line.text
    if (this.asleep || this.mode === LiveMode.LONG) return true
    if (this.rules.isStop(text) || this.rules.isSleep(text) || this.rules.isPresence(text)) return true
    if (this.pcReady && this.pc.wants(text) !== '') return true
    return this.voice.overlaps(line.started, line.ended) && this.rules.isEcho(text, this.voice.textsBetween(line.started, line.ended))
  }

  /** What he had begun when he said "no, stop" (spec L-028). */
  givenUp(line) {
    this.done({ id: `${this.wallMs()}-${++this.ids}`, text: line.text, lang: line.lang, mode: this.mode }, 'skip', 'he gave it up half way', 'rule')
  }

  /** Half a sentence of his waits for the rest. */
  get halfSaid() {
    return this.joiner != null && this.joiner.waiting
  }

  /**
   * The gate's "someone started / stopped talking". Only timers use it: Nandi's own echo trips it
   * too, so it never changes Nandi's voice (words do, in onPartial).
   */
  onUserTalking(on) {
    if (on && !this.userTalking) this.userStartedAt = this.clock()
    this.userTalking = on
    if (!on) this.lastUserEnd = this.clock()
  }

  onPartial(text) {
    if (this.asleep) return
    if (this.joiner != null) text = this.joiner.partial(text)    // spec L-028: with the half before it
    const now = this.clock()
    this.bus.emit('partial', { text: this.long != null ? this.long.shown(text) : text })
    const speaking = this.voice.speaking
    this.notePartial(text, now, speaking)                        // spec L-019: it may start the judge early
    if (!speaking) this.partialAt = now
    if (!(speaking || this.commandActive)) return
    if (speaking && this.rules.isEcho(text, this.voice.textsBetween(now - 6, now))) {
      this.talkOver = ''
      return
    }
    this.partialAt = now
    if (this.rules.isStop(text) && this.long == null) {          // (spec L-038: "stop" is a word like any other in it)
      this.handledStopAt = now
      const named = this.rules.hasName(text)
      // spec L-013: with the voice door, "Nandi, stop …" heard while Nandi is silent stops no work yet:
      // the whole line may name one task ("Nandi, stop the WhatsApp one")
      const wait = named && !speaking && this.doorReady
      if (wait) this.stopDeferredAt = now
      this.spawn(() => this.stopAll(named && !wait))
      return
    }
    if (speaking) {                                              // talked over: real words stop Nandi
      const real = this.rules.withoutName(text).filter(w => !this.fillers.has(w))
      if (real.length < 2) {
        this.talkOver = ''
      } else if (!this.talkOver) {
        this.talkOver = text                                     // the next partial must confirm it
      } else if (text !== this.talkOver) {                       // (an identical repeat is no confirmation)
        this.talkOver = ''
        this.voice.stop()
      }
    }
  }

  onVoiceChange(speaking) {
    if (!speaking) {
      this.usedAt = this.clock()
      this.talkOver = ''
      if ((this.mode === LiveMode.IDLE || this.mode === LiveMode.TALKING) && !this.asleep) this.openTalk()
    }
    this.state()
  }

  onSaid(text, how) {
    if (how !== 'error') this.remember({ t: this.clock(), who: 'nandi', label: 'said', text })
    const a = this.cardAsked                                     // spec L-017: from here on he can have heard the question
    if (a != null && how !== 'error' && LiveRules.norm(text) === a.words) a.from = this.clock()
    this.bus.emit('said', { text, how })
  }

  // ── sleep and wake (a device that can sleep) ────────────────────────
  /** Live woke up ("word" or a button): a conversation is open, so the next line needs no name. */
  wake(reason) {
    const now = this.clock()
    this.asleep = false
    this.sleepSoon = null
    this.usedAt = now
    this.others = 0
    this.wakeSkipUntil = reason === 'word' ? now + this.t.wakeSkipS : 0
    this.cardWake = reason === 'card' ? { at: now } : null       // spec L-017
    this.talkOver = ''
    this.openTalk()
    const kept = this.longKept                                   // spec L-038: he was telling something when the call came
    this.longKept = null
    if (kept != null && reason === 'call') this.resumeLong(kept)
    else if (kept != null) this.keepLong(kept)
    this.state()
  }

  /**
   * Live goes to sleep (its sleeper calls this). Lines still queued are dropped; tasks already given are NOT cancelled
   * (sleep is not "ruko"). A long command he is telling goes on after a call (forCall); else it stays among the lines
   * she left out (spec L-038).
   * told: what she was just saying of a result counts as told; else it is told after a call (spec L-034).
   */
  async fallAsleep({ stopVoice = true, told = true, forCall = false } = {}) {
    this.endPc('sleep', true)                                    // spec L-024: awake again is the ordinary Live
    this.releaseParked(false)                                    // a command he gave still goes (sleep is not "ruko")
    this.closeOffer()                                            // spec L-016: an offer not said yet goes back to the brain
    this.cardAsk = null                                          // spec L-017: the cards stay on the screen
    this.cardAsked = null
    this.cardWake = null
    this.stay = false
    this.asleep = true
    this.sleepSoon = null
    this.wakeSkipUntil = 0
    this.talkOver = ''
    this.queue.clear()                                           // dropped
    if (this.joiner != null) this.joiner.drop()
    this.unsureLine = null
    this.partialEarly = null                                     // spec L-019: so is a call started on a partial
    if (this.earlyJudge != null && this.earlyJudge.fromPartial && !this.earlyJudge.used) this.dropEarly()
    if (stopVoice && this.voice.speaking) {
      this.voice.stop()
      if (told && this.reporter) this.reporter.hush()
    }
    const long = this.long ?? this.longKept
    this.long = null
    this.longKept = forCall ? long : null
    if (long != null && !forCall) this.keepLong(long)
    this.talkUntil = 0
    this.switchMode(LiveMode.IDLE)
    this.onUserTalking(false)
    this.state()
  }

  // ── controls from the screen ────────────────────────────────────────
  setBusy(on) {
    if (on) {
      this.switchMode(LiveMode.BUSY)
      this.busyLast = this.clock()
    } else if (this.mode === LiveMode.BUSY) {
      this.switchMode(LiveMode.IDLE)
    }
  }

  label(lineId, label, how = 'page') {
    this.store.label(lineId, label, how)
    this.meter.mark(lineId, label)
    this.bus.emit('label', { id: lineId, label })
  }

  /** Was this line heard at most `s` seconds ago? */
  lately(rec, s) {
    const now = this.clock()
    return rec != null && now - (this.heardAt.get(rec) ?? now) <= s
  }

  /**
   * spec L-035: he has said whom a line was for. When it was the judge that got it wrong, that sentence goes his way from
   * now on. One that Nandi wrongly took in an open conversation does not: "turn that off" there is for her the next time.
   */
  corrects(rec, label, how) {
    this.label(rec.id, label, how)
    if (this.learned == null || (rec.source !== 'judge' && rec.source !== 'learned')) return
    if (label === 'nandi' || rec.mode === LiveMode.IDLE) this.learned.add(rec.text, label, rec.mode)
  }

  /** Whom this sentence is for, when he has corrected it before: nandi | not_nandi | ''. */
  whose(text) {
    return this.learned != null ? this.learned.whose(text, this.mode) : ''
  }

  /** Does he begin something long with this line (LongWords.begins)? Its name is enough; the wish needs her name or an open conversation. */
  wantsLong(text, named) {
    if (!this.canLong || this.whose(text) === 'not_nandi') return null
    const r = this.longWords.begins(text)
    return r != null && (r.byName || named || this.mode === LiveMode.TALKING) ? r : null
  }

  /** The long command he told before and that was not started, when he asks for it: its entry in the skipped list, or null. */
  keptLong(text, named) {
    if (!(named || this.mode === LiveMode.TALKING) || !this.longWords.wantsKept(text)) return null
    return this.skipped.list().filter(x => x.rec.long).at(-1) ?? null
  }

  /** Is it said by name, for the judge? With her name, going on from a line with it, or one he has said is for her. */
  byName(text, named, joined) {
    return named || (joined != null && joined.named) || this.whose(text) === 'nandi'
  }

  /**
   * Does this line only say whom another one was for: nandi | not_nandi | ''? Without her name it counts in an open
   * conversation, and "not you" only when she did or said something just now: he may be telling somebody else.
   */
  saysWhom(text, named, now) {
    const whom = this.rules.whom(text)
    if (named || whom === '') return whom
    if (this.mode !== LiveMode.TALKING) return ''
    return whom === 'nandi' || this.lately(this.lastActed, WHOM_S) || (this.sinceNandi(now) ?? Infinity) <= WHOM_S ? whom : ''
  }

  /** These lines that were left out are for Nandi after all: they are being done, or were said again. */
  tookSkipped(entries, how) {
    this.skipped.take(entries)
    for (const x of entries) this.corrects(x.rec, 'nandi', how)
  }

  /** The words of a line that was just left out, said again with her name: that one was for Nandi too. */
  noteRepeat(text) {
    const missed = this.skipped.last(REPEAT_S)
    if (missed == null) return
    const like = alike(this.rules.withoutName(missed.rec.text).join(' '), this.rules.withoutName(text).join(' '))
    if (like >= AGAIN_SAME) this.tookSkipped([missed], 'repeat')
  }

  // ── the line he means (spec L-037) ──────────────────────────────────
  /**
   * Does he point back to a line she left out: 'sure' | 'maybe' | '' (LiveRules.back; "I was talking to you" counts as
   * sure)? Without her name only in an open conversation, like every such word of his; and only while there is one.
   */
  pointsBack(text, named, whom) {
    if (!(named || this.mode === LiveMode.TALKING) || !this.skipped.list().length) return ''
    if (whom === 'nandi') return 'sure'
    return this.findsSkipped ? this.rules.back(text) : ''
  }

  /**
   * The left-out lines he means, as entries of `skipped` ([] = none). "I was talking to you" within a minute is the last one.
   * Otherwise the only one there is, when he is sure to mean one; else a small AI call reads the list. Can that not be asked:
   * the newest of the last minute, when he is sure to mean one.
   */
  async findSkipped(text, sure, plain, signal) {
    const lately = this.skipped.last(WHOM_S)
    if ((plain || !this.findsSkipped) && lately != null) return [lately]
    if (!this.findsSkipped) return []
    const list = this.skipped.list()
    if (sure && list.length === 1 && lately != null) return list
    const now = this.clock()
    const lines = list.map(x => ({ text: cpTake(x.rec.text, 300), ago: now - x.at, other: otherVoice(x.rec) }))
    const ctl = childController(signal)
    let found = null
    this.thinking++                                              // no report starts meanwhile
    this.warmVoice()
    try {
      found = await Promise.race([this.judge.find(lines, text, ctl.signal), this.sleep(FIND_S, ctl.signal).then(() => null)])
    } catch (e) {
      if (signal.aborted) throw e
    } finally {
      this.thinking--
      ctl.controller.abort(new CancelledError('not needed'))
      ctl.dispose()
    }
    this.meter.add('looked_back')
    if (found == null) return sure && lately != null ? [lately] : []
    if (found.length > FIND_MANY) return []                      // it could not tell
    return found.map(i => list[i])
  }

  /** "That wasn't for you": the last line was not; what it began is stopped, and Nandi no longer takes part. */
  async notForHer(rec) {
    this.releaseParked()
    const last = this.lastActed
    if (this.lately(last, WHOM_S)) {
      this.lastActed = null
      this.corrects(last, 'not_nandi', 'voice')
      if (this.tasks != null) await this.tasks.cancelAll(t => t.lineId === last.id)
    }
    this.clip('my_mistake')
    this.closeTalk()
    return this.done(rec, 'nandi', 'not for you', 'rule')
  }

  /** "Stop all" / "Cancel command" on the screen. */
  async cancelCommand() {
    const tl = this.tasks
    if (tl != null) {                                            // brain mode: every task
      if ((await tl.cancelAll()) > 0) this.clip('cancelled')
      return
    }
    this._cancelCommand(true)
  }

  /** Is Nandi speaking now (for the echo check's "not now")? */
  get speaking() {
    return this.voice.speaking
  }

  /** End the talking window now (the echo check's own lines opened it). */
  closeTalk() {
    if (this.mode === LiveMode.TALKING) this.talkUntil = 0
  }

  // ── the loop ────────────────────────────────────────────────────────
  /** Handles queued lines and timer events until `signal` aborts (then rejects with CancelledError). */
  async run(signal = this.signal) {
    for (;;) {
      const item = await this.queue.receiveOrNull(signal)
      if (item == null) return
      const [kind, line] = item
      try {
        if (kind === 'line') await this.handle(line, signal)
      } catch (e) {
        if (isCancel(e)) throw e
        this.bus.emit('notice', { text: `Internal error while handling a ${kind}: ${errMessage(e)}` })
      }
    }
  }

  /** Timers; called every 250 ms. */
  tick() {
    const now = this.clock()
    if (this.joiner != null) this.joiner.tick(now, this.userTalking, this.lastUserEnd)   // spec L-028: nobody went on
    this.partialTick(now)                                        // spec L-019: the judge on a partial that settled
    if (this.mode === LiveMode.TALKING && now > this.talkUntil && !this.voice.speaking && !this.commandActive) this.switchMode(LiveMode.IDLE)
    if (this.long != null) this.longTick(now)                    // spec L-038
    if (this.mode === LiveMode.BUSY && now - Math.max(this.busyLast, this.lastUserEnd) > this.t.busyTimeoutS) {
      this.switchMode(LiveMode.IDLE)
    }
    const p = this.parked                                        // spec L-015: no next line went on from it
    if (p != null && this.handling === 0 && !this.lineQueued() && !this.halfSaid) {
      const quiet = !this.userTalking && now - Math.max(this.lastUserEnd, p.at) >= this.t.mergeWaitS
      if (quiet || now - p.at >= this.t.mergeS + this.t.mergeWaitS) this.releaseParked()
    }
    if (this.pcOn && this.long == null) this.pcTick(now)                              // spec L-024: nothing said to the PC agent for long
    this.cardTick(now)                                           // spec L-017: a card's question before any result
    if (this.sleepSoon != null) this.sleepTick(now)              // spec L-029: "… and then you can sleep"
    if (this.reporter) {                                         // brain mode: results, at your pause
      this.reporter.tick(this.userTalking, this.lastUserEnd, this.reportHold)
    }
    if (this.dak != null) this.dakTick(now)                      // spec L-016: after the results, never over them
    if (this.cardWake != null) this.cardRest(now)
    else if (this.sleeper != null && !this.asleep) this.idleTick(now)   // spec L-029: quiet for long
  }

  /** No result is told now: a card asks, a line of his is being decided or waits for its next half, or it is not the time. */
  get reportHold() {
    return this.asking || this.thinking > 0 || this.handling > 0 || this.parked != null || this.halfSaid || this.lineQueued() ||
      this.mode === LiveMode.BUSY || this.mode === LiveMode.LONG
  }

  /** spec L-023: is it still a pause? The reporter asks just before a report's first sound: writing it took a moment. */
  quietForReport() {
    const now = this.clock()
    return !this.userTalking && !this.reportHold && now - this.lastUserEnd >= this.reportGapS &&
      now - this.partialAt >= WORDS_COMING_S
  }

  // ── one line ────────────────────────────────────────────────────────
  async handle(line, signal = this.signal) {
    this.handling++
    try {
      return await this.handleLine(line, signal)
    } finally {
      this.handling--
      this.dropEarly()                                           // an early judge call this line did not use
    }
  }

  async handleLine(line, signal) {
    if (this.asleep) return                                      // nothing heard while asleep is acted on (none should arrive)
    this.partialEarly = null                                     // spec L-019: the final text is here (a call already started stays)
    const now = this.clock()
    const text = line.text
    this.heardVoice = null
    const rec = { id: `${this.wallMs()}-${++this.ids}`, text, lang: line.lang, mode: this.mode, stt_ms: roundHalfEven(line.sttMs),
      ...this.howHeard(line) }
    this.heardAt.set(rec, now)

    if (this.voice.overlaps(line.started, line.ended) && this.rules.isEcho(text, this.voice.textsBetween(line.started, line.ended))) {
      this.meter.add('echo_dropped')
      this.done(rec, 'echo', "Nandi's own voice", 'rule')
      return this.showLong()
    }
    const voiceCheck = this.checkVoice(line, signal)              // spec L-011: starts now, awaited only before acting
    if (this.parked != null && !this.mergeable(line)) this.releaseParked()    // spec L-015: this line does not go on from it

    const sl = this.sleeper
    if (sl != null) {                                            // a device that can sleep
      const closing = this.long != null && (this.long.asked || this.long.ending != null)   // "that's it … you can sleep now": after it
      if (this.rules.isSleep(text) && !closing) {                // "Nandi, so jao": at once
        this.done(rec, 'nandi', 'sleep', 'rule')
        await sl('rule')
        return
      }
      if (now < this.wakeSkipUntil) {                            // the wake word itself, heard again
        this.wakeSkipUntil = 0
        if (this.rules.hasName(text) && this.rules.withoutName(text).every(w => this.fillers.has(w))) {
          return this.done(rec, 'skip', 'the wake word (the chime answered it)', 'rule')
        }
      }
    }

    if (this.long != null) return this.longLine(line, rec, voiceCheck, signal)         // spec L-038

    if (this.pcOn && this.pc.wants(text) === 'off') {            // spec L-024: before the stop words ("stop the PC agent")
      if (this.voice.speaking) this.hush()
      this.endPc('asked')
      return this.done(rec, 'nandi', 'pc agent off', 'rule')
    }

    const named = this.rules.hasName(text)
    const stop = this.rules.isStop(text)
    const speaking = this.voice.speaking
    /** spec L-017: his words replaced a card (the brain closed it): they run as the command, whoever Haiku takes them for. */
    let replaced = false
    // spec L-017: "mat karo" or "cancel" to a card's question is the answer to it, once his voice is known
    const stopCard = stop && this.cardAnswer(line)
    /** spec L-041: so is "cancel" or "nahi nahi" to an item's question in his Dak. */
    const stopDak = stop && this.dak != null && this.dak.phase === 'action' && this.dakYesNo(text) === false
    if ((stopCard || stopDak) && speaking) this.hush()
    if (stop && !stopCard && !stopDak) {
      const s = await this.stopLine(line, rec, named, speaking, now, signal)
      if (s === 'done') return undefined
      replaced = s === 'replaced'
    }

    // spec L-015: Haiku starts on the line now, while its voice is still being checked
    if (voiceCheck != null && !replaced && !this.sameEarly(line, named) && this.mayJudgeEarly(line, named, stop, now)) {
      this.startEarly(line, named, now)
    }

    // spec L-011: past the stop and sleep words (anyone may say those), only the owner's voice acts
    /** spec L-028: it may well be his voice, but that is not sure: only what is harmless is done. */
    let unsure = false
    if (voiceCheck != null) {
      const who = await this.whoSpoke(voiceCheck, rec, now, line, signal)
      if (who !== 'owner' && !replaced) {
        unsure = this.maybeHis(who, named)
        const near = who === 'short' || unsure
        // the brain's door is told so: his cards move for such a voice, and to a question it may only say no
        if (unsure && who === 'other') this.heardVoice = { ...this.heardVoice, verdict: 'unsure' }
        if (!near) this.dropEarly()
        this.releaseParked()                                     // not his voice: his waiting command goes as it is
        if (!near && named && !stopCard && this.heardVoice.verdict === 'other') return this.refuse(rec)
        if (near && this.doorAnswerable(text, now, line)) {      // spec L-013: "no" still counts, "yes" is told to tap
          const r = await this.askDoor(text, line.lang, this.heardVoice, signal, line)
          if (r != null && r.status !== 'none') {
            if (unsure && r.status === 'ask') this.unsureLine = { text: line.text, audio: line.audio ?? null, at: this.clock() }
            return this.doorDone(r, rec)                         // ("once more, a bit closer?": both tries count together)
          }
          replaced = r != null
        } else if (near && this.aboutScreen(text, named)) {      // spec L-025: "next", "clear screen": nothing it could harm
          const r = await this.askDoor(text, line.lang, this.heardVoice, signal, line, { only: true })
          if (r != null && r.status === 'screen') return this.doorDone(r, rec)
        }
        if (replaced) unsure = false                             // (the brain read his answer to the card: it decided)
        else {
          if (!unsure) this.dropEarly()
          if (stopCard && await this.stopLine(line, rec, named, speaking, now, signal, false) === 'done') return undefined
          // spec L-016: a bare "haan" to "Shall I show you?" is too short to know the voice; it only shows his Dak
          if (near && this.dak != null && this.dak.phase !== 'waiting' && this.dakNear(text, rec, line, unsure)) return undefined
          if (!unsure) {
            this.others++
            this.meter.add('voice_skipped')
            return this.done(rec, 'skip', who === 'other' ? "not the owner's voice" : 'too short to know the voice', 'voice id')
          }
          rec.unsure = true
          this.meter.add('voice_unsure')
        }
      }
    }

    if (!unsure && this.dak != null && this.dak.phase !== 'waiting' && this.dakAnswer(text, rec)) return undefined   // spec L-016

    if (this.voice.speaking) {                                   // you talked over Nandi
      const nod = this.rules.isFiller(text) && !named            // ("haan" over a card's own question answers it: L-017)
      if (nod && !(this.cardKnown(line) && !this.nodsElsewhere(line))) return this.done(rec, 'skip', 'filler while Nandi talks', 'rule')
      this.voice.stop()
    }

    if (this.rules.isPresence(text)) {
      this.clip('presence')
      this.openTalk()
      return this.done(rec, 'nandi', 'presence', 'rule')
    }
    if (this.rules.isBusyOn(text)) {
      this.switchMode(LiveMode.BUSY)
      this.busyLast = now
      this.clip('busy_on')
      return this.done(rec, 'nandi', 'busy on', 'rule')
    }
    if (this.mode === LiveMode.BUSY) {
      this.busyLast = now
      if (this.rules.isBusyOff(text)) {
        this.switchMode(LiveMode.TALKING)
        this.clip('busy_off')
        this.openTalk()
        return this.done(rec, 'nandi', 'busy off', 'rule')
      }
      if (!named) {
        this.meter.add('skipped_free')
        return this.done(rec, 'skip', 'busy: name needed', 'rule')
      }
    }
    const long = this.wantsLong(text, named)                     // spec L-038: "I want to tell you a big task, listen carefully"
    if (long != null) return this.beginLong(rec, line, long.rest)
    const pcWants = this.pcReady ? this.pc.wants(text) : ''       // spec L-024: past the voice check: his voice only
    if (pcWants !== '') {
      if (pcWants === 'on' && unsure) return this.askCloser(rec, line, named)
      if (pcWants === 'on') this.startPc()
      else this.clip('pc_off')                                   // it was off already
      return this.done(rec, 'nandi', `pc agent ${pcWants}`, 'rule')
    }
    const whom = this.saysWhom(text, named, now)
    if (whom === 'not_nandi') return this.notForHer(rec)

    let judgedText = text
    let forced = replaced
    /** spec L-037: the lines left out before that he wants done now. */
    let missed = []
    const back = forced ? '' : this.pointsBack(text, named, whom)
    const kept = forced ? null : this.keptLong(text, named)       // spec L-038: "do that long command"
    if (kept != null) missed = [kept]
    else if (back !== '') {
      missed = await this.findSkipped(text, back === 'sure', whom === 'nandi' && this.rules.back(text) === '', signal)
      if (this.asleep) return this.done(rec, 'skip', 'asleep before the answer came', 'rule')
    }
    if (missed.length) {
      const long = missed.find(x => x.rec.long)                  // spec L-038: what he told her at length and she never began
      if (long != null) {
        if (unsure) return this.askCloser(rec, line, true)
        this.dropEarly()
        this.tookSkipped([long], 'voice')
        rec.back = [long.rec.id]
        this.giveLong(long.rec.text, rec, line, long.rec.lang)
        this.done(rec, 'nandi', 'quick_command', 'rule')
        this.lastActed = rec
        return undefined
      }
      judgedText = saidBefore(missed)
      forced = true
    }

    // spec L-013: while a card waits for him (or just after "which one?"), a short line may answer it,
    // a bare "haan" too: the brain's voice door decides (only his voice approves there); an unsure one asked it above
    if (!unsure && !forced && this.doorAnswerable(text, now, line) && (named || !this.cardKnown(line) || !this.nodsElsewhere(line))) {
      // spec L-017: the brain may need a second to read it; should it say "not about a card", Haiku's answer is there
      if (this.earlyJudge == null && !stop && !this.pcOn && this.cardLine(line) && this.rules.wordCount(text) > DOOR_ALONE_WORDS) {
        this.startEarly(line, named, now)
      }
      const r = await this.askDoor(text, line.lang, this.heardVoice, signal, line)
      if (r != null && r.status !== 'none') return this.doorDone(r, rec)
      if (r != null) forced = replaced = true
      else if (stopCard && await this.stopLine(line, rec, named, speaking, now, signal, false) === 'done') return undefined
    } else if (!unsure && !forced && !stop && this.aboutScreen(text, named)) {
      // spec L-025: about the cards on his screen? The brain knows at once; Haiku is at work meanwhile, in case it is not
      if (this.earlyJudge == null && this.mayJudgeEarly(line, named, stop, now)) this.startEarly(line, named, now)
      const r = await this.askDoor(text, line.lang, this.heardVoice, signal, line, { only: true })
      if (r != null && r.status === 'screen') return this.doorDone(r, rec)
    }

    if (this.pcOn && !forced && !this.rules.isFiller(text)) return this.pcLine(line, rec)   // spec L-024: no judge

    // brain mode: a bare "cancel"/"ruko" while tasks are open is not skipped; the judge decides
    // (it sees the task list) whether it was meant for Nandi or for someone in the room
    const stopForTasks = stop && this.tasks != null && this.tasks.everywhere().some(t => !t.finished)
    if (!named && !forced) {
      if (this.rules.isFiller(text) || (this.mode === LiveMode.IDLE && this.rules.wordCount(text) < 2 && !stopForTasks)) {
        this.meter.add('skipped_free')
        return this.done(rec, 'skip', 'filler / one word', 'rule')
      }
    }

    if (!named && !forced && this.whose(text) === 'not_nandi') { // spec L-035: he said so the last time
      return this.done(rec, 'person', 'not for Nandi: he said so before', 'learned')
    }

    // spec L-015: a line that goes on from a command still waiting for it is judged together with it
    const joined = forced ? null : this.mergeable(line)
    if (joined != null) judgedText = `${joined.text} ${text}`
    const namedJ = this.byName(text, named, joined)

    let v = await this.askJudge(judgedText, namedJ, now, signal)
    if (this.asleep) return this.done(rec, 'skip', 'asleep before the answer came', 'rule')   // put to sleep while Haiku was thinking
    // spec L-037: "no, that one was meant for you": the judge sees a correction, but not of what
    if (back === '' && !forced && joined == null && v != null && v.kind === 'correction' && !v.command && !v.commands.length &&
      this.findsSkipped && this.skipped.list().length && this.directed(v, named, now, unsure)) {
      missed = await this.findSkipped(text, false, false, signal)
      if (missed.length) {
        judgedText = saidBefore(missed)
        forced = true
        v = await this.askJudge(judgedText, namedJ, now, signal)
      }
      if (this.asleep) return this.done(rec, 'skip', 'asleep before the answer came', 'rule')
    }
    if (joined != null && this.parked !== joined) {               // "ruko" dropped it while this line was judged
      return this.done(rec, 'skip', 'its command was stopped meanwhile', 'rule')
    }
    if (joined != null) {
      if (v != null && this.makesTask(v) && this.directed(v, namedJ || forced, now)) {
        this.parked = null                                       // one command now: the first piece is part of it
        rec.text = judgedText
        rec.merged = joined.rec.id
        this.meter.add('merged')
        this.done(joined.rec, 'merged', 'joined with the next line', 'merge')
      } else {
        this.releaseParked()                                     // the first piece stays its own command
        judgedText = text
      }
    }
    // the card is gone for these words, or he has said that they are for Nandi (spec L-035): they do run, whatever Haiku thinks
    const his = missed.length > 0 || (joined == null && this.whose(text) === 'nandi')
    if ((replaced || his) && (v == null || v.kind === 'none' || !this.directed(v, true, now))) {
      v = new Verdict('nandi', 'quick_command', 1, '', judgedText, line.lang === 'en' ? 'en' : 'hi', v?.ms ?? 0, v?.tokens ?? {})
    }
    if (v == null) {
      this.noVerdict(named, namedJ || forced, now)
      return this.done(rec, 'error', cpTake(this.judge.lastError, 80), 'judge')
    }
    const read = this.corrected(judgedText)
    if (read !== judgedText) rec.read = read                     // spec L-031: a word of it was put right
    rec.conf = pyRound(v.confidence, 2)
    const since = this.sinceNandi(now)
    if (since != null) rec.since = roundHalfEven(since)
    rec.llm_ms = roundHalfEven(v.ms)
    rec.tokens = v.tokens
    if (!this.directed(v, namedJ || forced, now, unsure)) {
      if (v.to === 'phone' && v.confidence >= this.th.callSuspectConf && this.mode === LiveMode.IDLE) {
        this.callSuspectUntil = now + this.t.callSuspectS
        this.bus.emit('notice', { text: "Looks like a phone call: I'll need my name for a while. " +
          'Say "Nandi, I\'m on a call" to make me quiet.' })
      }
      return this.done(rec, v.to, v.kind, 'judge')
    }
    // spec L-025: the brain knows what to do with the cards (with more commands in the line, each goes its own way: L-029)
    if (v.screen && this.tasks != null && this.tasks.canScreen && !v.commands.length) {
      const r = await this.askDoor(judgedText, line.lang, this.heardVoice, signal, line, { only: true, judged: true })
      if (r != null && r.status === 'screen') {
        this.applyDoor(r, rec)
        return this.actRest(v, judgedText, rec, line, [], 'screen', 'door')
      }
    }
    // spec L-038: something long: he only says that it is coming, or here it is
    if (v.kind === 'long_plan' || (HINT_KINDS.has(v.kind) && !v.command && this.canLong && this.longWords.hints(judgedText))) {
      const r = this.canLong ? await this.readLong('not begun', judgedText, signal) : null
      if (this.asleep) return this.done(rec, 'skip', 'asleep before the answer came', 'rule')
      if (r != null ? r.is === 'announces' : v.kind === 'long_plan' && this.canLong && this.longWords.announces(judgedText)) {
        return this.beginLong(rec, line)
      }
      if (v.kind === 'long_plan') {
        v = new Verdict('nandi', 'quick_command', v.confidence, '', judgedText, v.lang, v.ms, v.tokens, false, this.rules.isRisky(judgedText) ? 'high' : 'low')
        v.dictated = true
      }
    }
    if (this.nothingFor(v)) {                                    // spec L-037: a line for her never just vanishes
      if (!this.passOn(v, judgedText, named || forced)) {
        this.openTalk()
        return this.done(rec, 'nandi', NOTHING_DONE, 'judge')
      }
      v = new Verdict('nandi', v.kind === 'question' ? 'question' : 'quick_command', v.confidence, '', judgedText, v.lang, v.ms, v.tokens, false,
        this.rules.isRisky(judgedText) ? 'high' : v.risk)
    }
    // spec L-028: not surely his voice, or hardly readable: harmless things are done, for the rest he says it once more
    const garbled = !forced && joined == null && line.sure != null && line.sure < this.th.heardMin
    if ((unsure || garbled) && !this.harmless(v)) {
      if (garbled) rec.garbled = true
      return this.askCloser(rec, line, namedJ || forced)
    }
    if (missed.length) {
      this.tookSkipped(missed, 'voice')
      rec.back = missed.map(x => x.rec.id)
    } else if (named && !forced) this.noteRepeat(judgedText)
    this.skipped.settled(judgedText)                             // the same words left out before are done with this
    this.unsureLine = null
    this.meter.add('acted')
    await this.act(v, judgedText, rec, line, namedJ || forced || this.mode === LiveMode.TALKING)
  }

  /** One call to the judge about these words (the one started early on them, when there is one). */
  async askJudge(text, named, now, signal) {
    this.thinking++
    try {
      const early = this.takeEarly(text, named)
      if (early == null) this.warmVoice()
      const v = await guard(early ?? this.judge.judge(this.judgeContext(text, named, now), signal), signal)
      return v == null ? v : v.joinWaiting(c => this.rules.waits(c))   // spec L-042: nothing behind a waiting is done at once
    } finally {
      this.thinking--
      this.dropEarly()
      this.meter.add('judged')
    }
  }

  /** The judge took a line for Nandi and gave neither work nor an answer for it (spec L-037). */
  nothingFor(v) {
    return this.tasks != null && TASK_KINDS.has(v.kind) && !v.command && !v.more.length && !v.screen && isBlank(v.say)
  }

  /** … and it is worth the brain's time: whole enough to be understood, and surely enough for her. */
  passOn(v, text, named) {
    return (named || v.confidence >= PASS_CONF) && this.rules.wordCount(text) >= PASS_WORDS && !/[-–—…,]\s*$/.test(text)
  }

  /** How a line was heard (spec L-028), for its record: loudness as the mic gave it, what was added, how readable it was. */
  howHeard(line) {
    const out = {}
    if (line.db != null) out.db = roundHalfEven(line.db)
    if (line.gainDb != null) out.gain = roundHalfEven(line.gainDb)
    if (line.sure != null) out.sure = pyRound(line.sure, 2)
    if (line.unclear != null && line.unclear.length) out.unclear = line.unclear.slice(0, 6)
    if (line.pieces > 1) out.pieces = line.pieces
    if (line.sttMs > SLOW_STT_MS && this.load != null) out.load = this.load()
    return out
  }

  /** What the judge is told about a line (its words, and whether the name was said). */
  judgeContext(text, named, now) {
    return new JudgeContext({
      mode: this.mode + (named ? ' (you said the name)' : ''),
      sinceNandiSpoke: this.sinceNandi(now),
      nandiLastSaid: this.voice.lastText(),
      commandRunning: this.commandActive,
      recent: this.recent(now),
      line: text,
      tasks: this.tasks ? this.tasks.summary() : null,
      canSleep: this.sleeper != null,
      ownerName: this.ownerName(),
      earlier: this.earlier,
      quickActions: this.quickText(),
      read: this.corrected(text),
    })
  }

  /** The line with the right words in it, as far as the word list knows them; as it was heard when that fails. */
  corrected(text) {
    try {
      return this.correct(text) || text
    } catch {
      return text
    }
  }

  /** The brain's quick-actions text for the judge: '' when none is known, or when the getter fails (never a lost line). */
  quickText() {
    try {
      return String(this.quickActions() ?? '')
    } catch {
      return ''
    }
  }

  // ── quicker turns (spec L-015) ──────────────────────────────────────
  /**
   * Will this line go to the judge if it is his voice? The same cheap rules handle() applies after the
   * voice check; a line one of them settles never starts an early call.
   */
  mayJudgeEarly(line, named, stop, now) {
    const text = line.text
    if (stop || this.mode === LiveMode.LONG) return false
    if (!named && this.whose(text) === 'not_nandi') return false
    if (!named && this.others >= OTHERS_TALK) return false       // spec L-030: a TV is on: the voice check first
    if (this.pcOn || (this.pcReady && this.pc.wants(text) !== '')) return false      // spec L-024
    if (this.sleeper != null && this.rules.isSleep(text)) return false
    if (this.rules.isPresence(text) || this.rules.isBusyOn(text) || this.wantsLong(text, named) != null) return false
    if (this.mode === LiveMode.BUSY && (!named || this.rules.isBusyOff(text))) return false
    const whom = this.saysWhom(text, named, now)
    if (whom === 'not_nandi' || this.pointsBack(text, named, whom) === 'sure') return false
    if (this.doorAnswerable(text, now, line) && !(this.cardLine(line) && this.rules.wordCount(text) > DOOR_ALONE_WORDS)) return false
    if (!named && (this.rules.isFiller(text) || (this.mode === LiveMode.IDLE && this.rules.wordCount(text) < 2))) return false
    return true
  }

  /**
   * Starts the judge on the line (joined to a waiting command it goes on from) before its voice is known, or
   * (spec L-019, fromPartial) on a partial transcript that stayed unchanged, before the line is final.
   */
  startEarly(line, named, now, fromPartial = false) {
    this.dropEarly()
    const p = this.mergeable(line)
    const text = p != null ? `${p.text} ${line.text}` : line.text
    const namedJ = this.byName(line.text, named, p)
    const ctl = childController(this.signal)
    const promise = Promise.resolve().then(() => this.judge.judge(this.judgeContext(text, namedJ, now), ctl.signal))
    promise.catch(() => {})                                      // cancelled when not needed
    this.thinking++                                              // no report starts meanwhile
    this.earlyJudge = { text, named: namedJ, mode: this.mode, promise, ctl, used: false, at: now, fromPartial }
    this.warmVoice()
  }

  /**
   * The early call's answer when it judged these same words (case and punctuation aside: a partial and its
   * final differ in those) in this same mode, else null.
   */
  takeEarly(text, named) {
    const e = this.earlyJudge
    if (e == null || LiveRules.norm(e.text) !== LiveRules.norm(text) || e.named !== named || e.mode !== this.mode) return null
    e.used = true
    return e.promise
  }

  /** An unused early call already judged this line's words (joined as it would be), in this mode: keep it, do not start another. */
  sameEarly(line, named) {
    const e = this.earlyJudge
    if (e == null || e.used || e.mode !== this.mode) return false
    const p = this.mergeable(line)
    const text = p != null ? `${p.text} ${line.text}` : line.text
    return e.named === this.byName(line.text, named, p) && LiveRules.norm(e.text) === LiveRules.norm(text)
  }

  // ── the judge on a partial transcript (spec L-019, pack v16) ────────
  /**
   * A partial transcript (cumulative within one stretch of speech). The latest different one is kept with its
   * time; partialTick() starts the judge once it has stayed unchanged early_judge_ms, so Haiku's answer is
   * ready when the final line comes hang_ms + the transcriber's commit later. A partial that changes drops a
   * call started on the words before. Not while Nandi speaks (his words then are about talking over her, above),
   * nor Nandi's own voice transcribed just after she stopped (the echo check onPartial uses: its final is
   * dropped as echo, so a call on it could only be wasted), not in long listening, not a stop
   * word (a rule settles it), and never in an older pack (0).
   */
  notePartial(text, now, speaking) {
    if (!(this.t.earlyJudgeMs > 0) || speaking || this.mode === LiveMode.LONG || this.rules.isStop(text)) return
    if (this.rules.isEcho(text, this.voice.textsBetween(now - 6, now))) return
    const p = this.partialEarly
    if (p != null && LiveRules.norm(p.text) === LiveRules.norm(text)) return
    this.partialEarly = { text, at: now }
    const e = this.earlyJudge
    if (e != null && e.fromPartial && !e.used && LiveRules.norm(e.text) !== LiveRules.norm(text)) this.dropEarly()   // the words changed
  }

  /** Every tick: a call started on a partial that no final followed is dropped; a partial that settled starts one. */
  partialTick(now) {
    const e = this.earlyJudge
    if (e != null && e.fromPartial && !e.used && this.handling === 0 && !this.lineQueued() &&
      now - e.at > this.t.finalWaitS + this.t.hangMs / 1000) {
      this.dropEarly()                                           // no final came: thinking must not stay > 0
    }
    const p = this.partialEarly
    if (p == null || this.earlyJudge != null || this.asleep || this.voice.speaking || this.handling > 0) return
    if (Math.round((now - p.at) * 1000) < this.t.earlyJudgeMs) return
    this.partialEarly = null
    if (this.pcOn) return this.pcEarly(p.text)                   // spec L-024: the brain starts on it, no judge
    // the line as the final will most likely come: his words, begun when the gate heard him start
    const began = this.halfSaid ? this.joiner.held.line.started : this.userStartedAt > 0 ? this.userStartedAt : now
    const line = new HeardLine(p.text, '', began, now, 0, null)
    const named = this.rules.hasName(p.text)
    if (this.mayJudgeEarly(line, named, false, now)) this.startEarly(line, named, now, true)
  }

  /** Cancels an early call nobody used (the line was not his voice, a rule settled it, the words changed). */
  dropEarly() {
    const e = this.earlyJudge
    if (e == null) return
    this.earlyJudge = null
    if (!e.used) e.ctl.controller.abort(new CancelledError('not needed'))
    e.ctl.dispose()
    this.thinking--
  }

  /** Nandi is likely to speak in a moment: the voice's connection is opened now (a voice without warm(): nothing). */
  warmVoice() {
    if (typeof this.voice.warm === 'function') this.voice.warm()
  }

  makesTask(v) {
    return !!v.command && TASK_KINDS.has(v.kind)
  }

  /** The waiting command this line goes on from: it started within merge_s of that command's end. */
  mergeable(line) {
    const p = this.parked
    return p != null && this.t.mergeS > 0 && line.started - p.line.ended < this.t.mergeS ? p : null
  }

  lineQueued(pred = () => true) {
    return this.queue.items.some(x => x[0] === 'line' && pred(x[1]))
  }

  /** Should this command wait for his next line? He is already talking again (or that line is queued). */
  shouldPark(v, line) {
    const m = this.t.mergeS
    if (!(m > 0) || line == null || v.more.length || this.parked != null) return false
    if (this.lineQueued(l => l.started - line.ended < m)) return true
    return this.userTalking && !this.voice.speaking && this.userStartedAt > line.ended && this.userStartedAt - line.ended < m
  }

  /** The waiting command goes to the brain as it is (ack: whether its "okay" may be said now). */
  releaseParked(ack = true) {
    const p = this.parked
    if (p == null) return false
    this.parked = null
    p.rec.waited_ms = roundHalfEven((this.clock() - p.at) * 1000)
    this.addTask(p.v, p.text, p.rec, p.line, ack)
    this.done(p.rec, 'nandi', p.v.kind, 'judge')
    return true
  }

  /** "ruko" right after: the waiting command never left, so it is simply dropped. */
  dropParked() {
    const p = this.parked
    if (p == null) return 0
    this.parked = null
    this.done(p.rec, 'nandi', 'cancelled before it was sent', 'rule')
    return 1
  }

  // ── voice ID (spec L-011) ───────────────────────────────────────────
  /** The voice check of a line, started at once (null: no voice ID here, or no audio kept). */
  checkVoice(line, signal) {
    if (this.voiceGate == null || line.audio == null || !line.audio.length) return null
    const t0 = this.clock()
    let ms = null
    const took = () => { ms = roundHalfEven((this.clock() - t0) * 1000) }
    const check = Promise.resolve().then(() => this.voiceGate.check(line, signal))
      .then(r => { took(); return r }, e => { took(); throw e })
    check.catch(() => {})                                        // a failed check counts as unknown (whoSpoke)
    check.ms = () => ms                                          // spec L-015: how long the check took (the record's vid_ms)
    return check
  }

  /**
   * owner (go on as before), other (someone else) or short (too little speech to tell, and the owner was
   * not confirmed in the last follow_s). Unknown (not enrolled, voice ID off, the check failed) counts as
   * the owner: without a voiceprint Live behaves as before. spec L-030: a short line's score decides where it can.
   */
  async whoSpoke(check, rec, now, line = null, signal = this.signal) {
    let r = null
    const t0 = this.clock()
    try {
      r = await check
    } catch (e) {
      if (isCancel(e)) throw e
      this.meter.add('voice_check_failed')
    }
    if (typeof check.ms === 'function' && check.ms() != null) rec.vid_ms = check.ms()
    rec.vid_wait_ms = roundHalfEven((this.clock() - t0) * 1000)   // how long the line waited for it here
    let verdict = r && typeof r.verdict === 'string' ? r.verdict : 'unknown'
    let score = r && typeof r.score === 'number' ? r.score : null
    rec.voice = score != null ? `${verdict} ${pyRound(score, 2)}` : verdict
    if ((verdict === 'short' || verdict === 'other') && line != null) {
      const both = await this.bothTries(line, now, signal)       // spec L-028: he said it again, closer
      if (both != null) {
        ({ verdict, score } = both)
        rec.voice += ` → owner ${pyRound(score ?? 0, 2)} (both tries)`
      }
    }
    const short = verdict === 'short'
    if (short && score != null && score < this.vid.shortNot) {    // spec L-030: a few words, and nothing like his voice
      this.heardVoice = { verdict, score, via: 'voice' }
      return 'other'
    }
    // for the voice door (spec L-013): a short line inherits a recent owner match; "unknown" stays
    // unknown there, so the brain approves nothing on it (Live itself acts on it, as before)
    const follows = short && now - this.ownerHeardAt <= this.vid.followS
    // spec L-024: "next tab" is too short to know the voice; in the PC agent mode it still counts as his (not for a card).
    // spec L-030: so does a short line that sounds like him: "Nandi, are you there?"
    if (short && !follows && (this.pcOn || (score != null && score >= this.vid.shortHis))) {
      this.heardVoice = { verdict, score, via: 'voice' }
      this.others = 0
      return 'owner'
    }
    this.heardVoice = { verdict: follows ? 'owner' : verdict, score, via: follows ? 'follow' : 'voice' }
    if (verdict === 'owner') {
      this.ownerHeardAt = now
      this.others = 0
      if (this.keepClip != null && line != null && line.raw != null) {      // spec L-028: only what is surely his voice
        const keep = this.keepClip
        this.spawn(async () => keep(rec.id, line))
      }
      return 'owner'
    }
    if (verdict === 'other') return 'other'
    if (verdict === 'short') return follows ? 'owner' : 'short'
    return 'owner'
  }

  /**
   * spec L-028: the same words again, soon after Nandi asked for them: the two recordings together, when they are
   * enough to know his voice (a short command stays short however close he comes), else null.
   */
  async bothTries(line, now, signal) {
    const before = this.unsureLine
    if (before == null || now - before.at > AGAIN_S || before.audio == null || line.audio == null) return null
    if (Similarity.partialRatio(LiveRules.norm(before.text), LiveRules.norm(line.text)) < AGAIN_LIKE) return null
    this.unsureLine = null
    try {
      const r = await this.voiceGate.check({ audio: joinAudio(before.audio, line.audio) }, signal)
      return r != null && r.verdict === 'owner' ? { verdict: 'owner', score: typeof r.score === 'number' ? r.score : null } : null
    } catch (e) {
      if (isCancel(e)) throw e
      this.meter.add('voice_check_failed')
      return null
    }
  }

  /**
   * spec L-028: not surely his voice, yet it may well be (too little speech to tell, or a score just under the mark),
   * and it was said to Nandi: by name, or while they talk. Never in the PC agent mode, whose sentences no judge reads,
   * nor with an older brain, which would not check once more what such a voice may do.
   */
  maybeHis(who, named) {
    const min = this.vid.unsureMin
    if (min == null || this.pcOn || !(named || this.mode === LiveMode.TALKING)) return false
    if (this.tasks != null && !this.tasks.canUnsure) return false
    return who === 'short' || (this.heardVoice.score != null && this.heardVoice.score >= min)
  }

  /**
   * spec L-028: may this be done for a voice that is not surely his? Answers and Nandi's own state yes; work only when
   * harmless, every part of it (spec L-029); the PC agent mode is never switched on for it.
   */
  harmless(v) {
    const work = this.makesTask(v) ? [v, ...v.commands] : v.commands
    return v.kind !== 'long_plan' && this.pcState(v) !== 'pc_on' &&
      work.every(x => x.harmless && x.risk === 'low' && !this.rules.isRisky(x.command))
  }

  /** "Say that once more, a bit closer?" (spec L-028): always when he said her name, else at most every closer_every_s. */
  askCloser(rec, line, named) {
    const now = this.clock()
    this.unsureLine = { text: line.text, audio: line.audio ?? null, at: now }
    if (!named && now - this.closerAt < this.t.closerEveryS) {
      return this.done(rec, 'skip', 'not sure enough to act (asked lately)', 'voice id')
    }
    this.lastActed = rec
    this.closerAt = now
    this.meter.add('asked_closer')
    this.clip('closer')
    this.openTalk()
    return this.done(rec, 'nandi', 'not sure enough to act: asked to say it again', 'voice id')
  }

  /** Someone else said the name: one short line that Nandi takes only the owner's commands, at most every refuse_every_s. */
  refuse(rec) {
    const now = this.clock()
    if (now - this.refusedAt < this.vid.refuseEveryS) {
      this.meter.add('voice_skipped')
      return this.done(rec, 'skip', "not the owner's voice (told lately)", 'voice id')
    }
    this.refusedAt = now
    this.meter.add('voice_refused')
    this.clip('not_owner')
    return this.done(rec, 'skip', "refused: not the owner's voice", 'voice id')
  }

  directed(v, named, now, unsure = false) {
    if (named) return !(v.to !== 'nandi' && v.to !== 'unclear' && v.confidence >= this.th.nameOverrideConf)
    if (v.to !== 'nandi' || now < this.callSuspectUntil) return false
    if (unsure && v.confidence < this.vid.unsureConf) return false            // spec L-028: a weaker voice needs a surer judge
    if (this.mode === LiveMode.TALKING || this.commandActive) return v.confidence >= this.th.talkingConf
    return v.confidence >= this.th.idleConf
  }

  /**
   * What Haiku understood is done, in this order (spec L-029): the line's commands (tasks of their own), a stop, an answer;
   * then the PC agent mode; then sleep. open: he said the name, or they are talking (sleep needs no more than that).
   */
  async act(v, text, rec, line = null, open = true) {
    const rest = v.kind === 'long_plan' ? [] : v.more
    const commands = rest.filter(x => x.do === 'command')
    if (v.kind === 'sleep' && !rest.length && this.sleeper != null) {
      this.lastActed = rec
      if (!this.maySleep(v, open)) {
        this.bus.emit('notice', { text: 'Did you ask me to sleep? Say "Nandi, so jao" to be sure.' })
        return this.done(rec, 'nandi', 'sleep: not sure, stays awake', 'judge')
      }
      this.done(rec, 'nandi', 'sleep', 'judge')
      return this.sleeper('asked')
    }
    const pc = this.pcState(v)
    const own = this.tasks != null ? this.makesTask(v) : (v.kind === 'quick_command' || v.kind === 'correction') && !!v.command
    this.openTalk()
    rec.say = v.say
    if (own && this.tasks != null && pc === '' && this.shouldPark(v, line)) {   // spec L-015: he is saying more: decided with
      rec.command = v.command                                      // his next line, or when he stops
      this.parked = { v, text, rec, line, named: this.rules.hasName(text), at: this.clock() }
      this.lastActed = rec
      return undefined
    }
    if (!own) await this.actKind(v, text, rec, line)
    // (Haiku may write "activate the PC agent" down as a command too: Nandi does that herself)
    const all = (own ? [v, ...commands] : commands).filter(x => !this.pcReady || this.pc.wants(x.command) === '')
    let tasks = []
    if (all.length && this.tasks != null) {
      // what Nandi says next answers a low-risk command too: the PC agent's line at once, goodbye once it is done
      const next = pc === 'pc_on' ? 'pc' : this.sleeper != null && v.wants('sleep') ? 'sleep' : ''
      tasks = this.addTasks(all, v, text, rec, line, { noAck: own ? '' : 'said already', next })
    } else if (all.length) {                                       // the test build: one pretend command
      rec.command = all.map(x => x.command).join('; ')
      this.startCommand(own ? v.say : '', rec.command)             // spec L-019: no say → a clips.ok line
    }
    return this.actRest(v, text, rec, line, tasks, v.kind, 'judge', open)
  }

  /** Does the line switch the PC agent mode: 'pc_on', 'pc_off' or ''? As its kind, beside commands, or written as one. */
  pcState(v) {
    if (v.kind === 'long_plan') return ''
    const state = ['pc_on', 'pc_off'].find(x => v.kind === x || v.wants(x))
    if (state != null || !this.pcReady) return state ?? ''
    const word = [v, ...v.commands].map(x => this.pc.wants(x.command)).find(w => w !== '')
    return word ? `pc_${word}` : ''
  }

  /** What a line asks of Nandi herself besides (spec L-029): the PC agent mode on or off, then sleep. tasks: its commands. */
  async actRest(v, text, rec, line, tasks, what, source, open = true) {
    if (v.more.length) rec.more = v.more.map(x => x.command ?? x.do)
    const sleeps = this.sleeper != null && (v.kind === 'sleep' || v.wants('sleep')) && this.maySleep(v, open)
    const pc = this.pcState(v)
    if (pc === 'pc_off') {
      if (!this.endPc('asked', sleeps) && !sleeps) this.clip('pc_off')       // it was off already (one goodbye is enough)
    } else if (pc === 'pc_on' && this.pcReady) this.startPc(tasks.length > 0)
    else if (pc === 'pc_on' && this.tasks != null) {             // a brain without the mode: it says so itself
      this.addTasks([{ command: 'Activate the PC agent', risk: 'low' }], v, '', rec, line, { noAck: tasks.length ? 'said already' : '' })
    }
    this.done(rec, 'nandi', what, source)
    this.lastActed = rec
    const soon = this.sleepSoon
    if (sleeps) this.sleepAfter(tasks, rec)
    else if (soon != null && tasks.length) {                     // one more command before she sleeps: that one too
      this.sleepSoon = { tasks: [...soon.tasks, ...tasks], until: this.clock() + this.t.sleepWaitS, rec }
    }
  }

  /** What is not a command: an answer, how the work goes, a stop, a plan to write down. */
  async actKind(v, text, rec, line) {
    const tl = this.tasks
    if (v.kind === 'status' && tl != null && this.reporter != null) {
      const rep = this.reporter
      this.spawn(sig => rep.statusNow(v.lang, sig))
    } else if (v.kind === 'presence') {
      this.clip('presence')
    } else if (v.kind === 'cancel') {
      if (tl == null) {
        if (this.commandActive) this._cancelCommand(true)
        else this.clip('ok')
        return
      }
      if (this.doorReady) {                                      // spec L-013: "cancel the WhatsApp one"
        const r = await this.askDoor(text, v.lang, this.heardVoice, this.signal, line)
        if (r != null && r.status !== 'none') return void this.applyDoor(r, rec)
      }
      const n = await tl.cancelAll()
      // spec L-042: nothing of his was open, and he says what to give up ("cancel the job that waits for Manish"): the brain
      // keeps such jobs, so it gets the line. An "okay" here would say something that is not so.
      if (n === 0 && !v.more.length && this.rules.stopTarget(text, this.door?.noTargetWords).length) {
        this.addTask(new Verdict('nandi', 'quick_command', v.confidence, '', v.command || text, v.lang, v.ms, v.tokens, false, 'low'), text, rec, line)
        return
      }
      this.clip(n > 0 ? 'cancelled' : 'ok')
    } else if (v.say && !STATE_KINDS.has(v.kind)) {
      this.say(v.say)
      if (v.kind === 'chat' || v.kind === 'question') {
        try { this.onExchange(text, v.say, v.lang) } catch (e) { this.onError(e) }
      }
    }
  }

  // ── sleep (spec L-029) ──────────────────────────────────────────────
  /** Haiku heard "sleep": by name, or while they talk, that is enough; out of the blue it must be sure. */
  maySleep(v, open) {
    return v.to === 'nandi' && (open || v.confidence >= this.th.sleepConf)
  }

  /** "… and then you can sleep": at once when nothing is open, else once the line's commands are done (sleepTick). */
  sleepAfter(tasks, rec) {
    this.sleepSoon = { tasks, until: this.clock() + this.t.sleepWaitS, rec }
    if (!tasks.length) this.sleepTick(this.clock())
  }

  /**
   * The commands before "… then you can sleep" are done (or sleep_wait_s is over: a long one goes on without her, and
   * its result is told all the same). A failure or an answer is told first; while a card asks him, she waits for that.
   */
  sleepTick(now) {
    const s = this.sleepSoon
    if (this.dak != null && this.dak.listenS > 0 && this.dak.phase !== 'waiting') return      // spec L-044: his answer first
    if (this.asking) s.until = Math.max(s.until, now + this.t.sleepWaitS)
    const untold = this.reporter != null && this.reporter.settle(s.tasks)
    if ((untold || s.tasks.some(t => !t.finished)) && now < s.until) return
    if (s.tasks.length && (this.voice.speaking || this.asking || this.handling > 0 || this.thinking > 0 || this.halfSaid || this.lineQueued())) return
    if (s.tasks.length && this.userTalking && now < s.until + TALK_ON_S) return
    this.sleepSoon = null
    this.spawn(() => this.sleeper('then'))
  }

  /** Nothing was said to Nandi or by her for idle_sleep_min, and nothing is open: she sleeps, without a word. */
  idleTick(now) {
    const idleS = this.inCall ? CALL_IDLE_S : this.idleSleepS
    if (!(idleS > 0)) return
    const rep = this.reporter
    if (this.stay || this.voice.speaking || this.workOpen || this.parked != null || this.asking || this.dak != null ||
      this.sleepSoon != null || this.pcOn || (rep != null && (rep.busy || rep.box.length > 0)) ||
      !(this.mode === LiveMode.IDLE || this.mode === LiveMode.TALKING)) {
      this.usedAt = now
      return
    }
    const quiet = now - this.usedAt
    if (quiet < idleS) return
    if ((this.userTalking || this.handling > 0 || this.halfSaid || this.lineQueued()) && quiet < idleS + IDLE_TALK_S) return
    this.usedAt = now
    this.spawn(() => this.sleeper(this.inCall ? 'call' : 'idle'))
  }

  // ── brain mode ──────────────────────────────────────────────────────
  /** Something you asked for still waits or runs (brain mode), or the pretend command runs. */
  get workOpen() {
    return this.tasks ? this.tasks.hasOpen() : this.commandActive
  }

  /** A command becomes a task, with its ack (mayAck false: no ack now, e.g. going to sleep). */
  addTask(v, text, rec, line, mayAck = true) {
    return this.addTasks([v], v, text, rec, line, { noAck: mayAck ? '' : 'asleep' })[0] ?? null
  }

  /**
   * The commands of one line become tasks, in his order, with one ack for all of them. parts: the line's own verdict and
   * its further commands (spec L-029); v: that verdict (its say, its language); text: the words. noAck: why no "okay"
   * is said now ('' = it may be); next: what Nandi says next anyway ('pc' | 'sleep' | ''). → the tasks (a repeat of
   * one still open gives none).
   */
  addTasks(parts, v, text, rec, line, { noAck = '', next = '' } = {}) {
    const tl = this.tasks
    const hv = this.heardVoice
    // spec L-028: a voice that is not surely his: the brain checks once more what such a command may do
    const speaker = rec.unsure ? { verdict: 'unsure', score: hv ? hv.score : null, via: hv ? hv.via : 'voice' } : null
    const partOf = (v.more ?? []).length ? text : ''              // spec L-029: the brain does only this part of it
    const given = []
    const held = []
    let risky = false
    let quickOnes = true
    for (const p of parts) {
      const high = p.risk !== 'low' || this.rules.isRisky(p.command)    // missing = held, to be safe
      // spec L-020: the judge's pick of a listed quick action rides to the brain only on a low-risk quick_command. A risky
      // verdict or a pack risky word drops it even when the judge filled one; a question or a correction never carries
      // one. The brain checks the pick again (the row, the arguments, the device, his hard rules) before it runs it by rule.
      // spec L-022: only the judge knows whether the action does the WHOLE command, so it says so itself (`covers`); a pick
      // that does a part of it is dropped, and the full brain does the command. '' = an older pack without the field.
      const whole = !p.covers || p.covers === 'all'
      const kind = p === v ? v.kind : p.ask ? 'question' : 'quick_command'
      const quick = !high && whole && kind === 'quick_command' && p.action != null && p.action.tool
        ? { tool: p.action.tool, device: p.action.device || '', args: p.action.args || {}, confidence: v.confidence } : null
      // spec L-021: how hard the brain should work, from the judge's reading of his words; '' (an older pack, a Dak action) = auto
      const effort = p.effort || ''
      if (p === parts[0]) {
        rec.command = p.command
        rec.risk = high ? 'high' : 'low'
        rec.quick = quick ? quick.tool : ''
        rec.effort = effort || 'auto'
      }
      risky ||= high
      quickOnes &&= quick != null
      const task = tl.add(p.command, text, v.lang, { lineId: rec.id, holdS: high ? this.t.holdS : this.t.holdLowS,
        heardAt: line ? line.ended : 0, quick, effort, kind, speaker, partOf, dictated: p.dictated === true, after: p.after ? given[given.length - 1] ?? null : null })
      if (task == null) continue
      given.push(task)
      if (high) held.push(task)
    }
    // the ack (spec L-006): never while you talk; a risky one always (it names what will happen; with no words
    // from the judge it is simply held); a low-risk one only for the first command of a burst, and never the
    // same words as a line just said. spec L-019: a low-risk one with no words gets a clips.ok line (LiveClips
    // never picks one of the last two used, so it is never the same twice in a row). spec L-023: so does one with
    // too many words, and none starts while he is talking again. spec L-029: nor when Nandi's next line answers it
    // (goodbye does so only for quick actions: the others take seconds).
    const now = this.clock()
    const burst = this.t.ackBurstS > 0 && now - this.lastCommandAt < this.t.ackBurstS
    this.lastCommandAt = now
    if (!given.length) return given
    const long = this.rules.wordCount(v.say || '') > (risky ? this.th.ackRiskyMaxWords : this.th.ackMaxWords)
    const back = rec.back != null                                // spec L-037: she says which line she is doing now
    const say = back ? this.backSay(given, risky && !long ? v.say : '') : long ? '' : v.say || ''
    const repeated = !risky && !!say && this.saidLately(say)
    const answered = !risky && (next === 'pc' || (next === 'sleep' && quickOnes))
    const ack = !noAck && !this.userTalking && (back || (!answered && (risky ? !!v.say : (!burst && !repeated))))
    if (!ack && (v.say || !risky)) {
      rec.ack = `skipped: ${noAck || (answered ? 'answered next' : this.userTalking ? 'talking' : burst ? 'burst' : 'repeat')}`
    }
    if (ack) {
      if (risky) {
        for (const t of held) t.readyAt = Infinity               // its hold starts after the ack
        this.spawn(sig => this.ack(say, held, sig))
      } else {
        this.spawn(sig => this.sayAck(say, sig))                 // the brain starts now; the ack plays meanwhile
      }
      if (!say) rec.ack = long ? 'clip: too long' : 'clip'
    }
    return given
  }

  /** "Okay, that one: turn on the lab light." ('' = too long to say; own: the judge's words for something risky). */
  backSay(tasks, own) {
    if (own) return own
    const what = tasks.map(t => t.text.trim().replace(/[\s.!।]+$/u, '')).join(', and ')
    return this.rules.wordCount(what) <= BACK_SAY_WORDS ? sentence(`Okay, that one: ${what.charAt(0).toLowerCase()}${what.slice(1)}`) : ''
  }

  /** The ack, or a saved short line ('' = no words); not said when he is talking again by then (spec L-023). */
  sayAck(say, signal) {
    const opts = { hold: () => this.userTalking }
    return say ? this.voice.say(say, signal, opts) : this.voice.clip('ok', signal, opts)
  }

  /** The ack of a risky command (of a line with several: of all of them), then their hold. */
  async ack(say, tasks, signal) {
    try {
      if (tasks.some(t => t.status === 'waiting')) await guard(this.sayAck(say, signal), signal)
    } finally {
      if (this.tasks) for (const t of tasks) this.tasks.release(t)
    }
  }

  /**
   * From the screen: a card that waits for him came up, or closed. With card.id (spec L-017: { id, say?, listen_s? })
   * each card counts by itself, and Nandi says only what the brain hands her (`say`); without one, as before.
   * card.requestId (spec L-021): the task the card waits on, so with several running the right one is marked.
   */
  needsYou(title, open = true, card = null) {
    const id = card != null && typeof card === 'object' ? String(card.id ?? '').slice(0, 80) : ''
    if (id !== '') {
      if (open) this.cardOpened(id, title, card)
      else this.cardClosed(id, card.outcome)
      return
    }
    this.cardOpen = !!open                                       // spec L-013: a short line may answer it
    const tl = this.tasks
    if (tl == null) return
    if (!open) {
      tl.answered(cardTask(card))
      return
    }
    const task = tl.needsYou(title, cardTask(card))
    if (task == null) return
    if (this.reporter) this.reporter.needsYou(title, task.lang)
  }

  // ── cards asked aloud (spec L-017) ──────────────────────────────────
  cardOpened(id, title, card) {
    if (this.cardsGone.has(id)) return                           // its question crossed its closing on the way
    const now = this.clock()
    if (!this.cards.has(id)) {
      const requestId = cardTask(card)
      this.cards.set(id, { at: now, task: this.tasks != null && this.tasks.needsYou(title, requestId) != null, requestId })
    }
    const say = String(card.say ?? '').trim().slice(0, 400)
    if (say === '') return
    const asked = Number(card.listen_s)
    const listenS = asked > 0 ? Math.min(asked, LISTEN_MAX_S) : LISTEN_S
    this.cardAsk = { id, say, listenS, until: now + listenS + ASK_SPARE_S }
  }

  /** Answered or gone, here or on any other screen: nothing more is asked about it. */
  cardClosed(id, outcome = '') {
    this.cardsGone.add(id)
    if (this.cardsGone.size > 50) this.cardsGone.delete(this.cardsGone.values().next().value)
    const c = this.cards.get(id)
    this.cards.delete(id)
    if (outcome === 'changed') this.cardDone = null              // what he goes on saying belongs to his new command
    else if (c != null) this.cardDone = { id, from: this.cardAsked?.id === id ? this.cardAsked.from : c.at, at: this.clock() }
    if (this.cardAsk != null && this.cardAsk.id === id) this.cardAsk = null
    if (this.cardAsked != null && this.cardAsked.id === id) {
      const over = this.voice.speaking && LiveRules.norm(this.voice.lastText()) === this.cardAsked.words
      this.cardAsked = null
      if (over) this.voice.stop()                                // he tapped while it was being asked
    }
    if (this.cardWake != null) this.cardWake.at = this.clock()
    this.usedAt = this.clock()                                   // spec L-029: the quiet minutes begin again
    // its task runs on, unless another open card is still that task's (spec L-021: by request id; '' = an older brain's cards)
    if (c != null && c.task && this.tasks != null && ![...this.cards.values()].some(x => x.task && x.requestId === c.requestId)) {
      this.tasks.answered(c.requestId)
    }
  }

  /** A card's question waits to be said, or his answer to it is waited for. */
  get asking() {
    return this.cardAsk != null || this.cardAsked != null
  }

  cardTick(now) {
    const q = this.cardAsk
    if (q != null) {
      if (now > q.until) this.cardAsk = null
      else if (this.cardQuiet(now)) {
        this.cardAsk = null
        this.askCard(q.id, q.say, q.listenS)
      }
    }
    const a = this.cardAsked
    if (a == null) return
    if (this.voice.speaking) a.until = now + a.listenS           // his time counts from the end of her line
    else if (now > a.until + (this.userTalking ? TALK_ON_S : 0) && this.handling === 0) this.cardAsked = null
  }

  /** A moment to ask: nobody talks, nothing he said is being decided, no other line of Nandi's is on its way. */
  cardQuiet(now) {
    if (this.asleep || this.voice.still || !(this.mode === LiveMode.IDLE || this.mode === LiveMode.TALKING)) return false
    if (this.voice.speaking || this.userTalking || this.thinking > 0 || this.handling > 0 || this.parked != null || this.halfSaid) return false
    if (this.lineQueued()) return false
    if (this.reporter != null && this.reporter.busy) return false
    return now - this.lastUserEnd >= this.cardQuietS
  }

  /** Nandi says it, and his next line (within listenS of its end) is about that card. */
  askCard(id, say, listenS) {
    const now = this.clock()
    this.cardAsked = { id, words: LiveRules.norm(say), from: now, until: now + listenS, listenS }
    this.openTalk()                                              // his answer needs no name
    this.say(say)
  }

  /** A card the brain asks about itself was open when this sentence began. */
  cardKnown(line) {
    for (const c of this.cards.values()) if (line == null || c.at <= line.started) return true
    return false
  }

  /** He went on talking just after a card closed, and no other card waits: this may be the rest of his answer. */
  cardJust(line) {
    const d = this.cardDone
    return d != null && line != null && line.started >= d.from && line.started <= d.at + CARD_DONE_S && !this.cardKnown(line)
  }

  /** A line the brain may have to read for a card, open or just closed. */
  cardLine(line) {
    return this.cardKnown(line) || this.cardJust(line)
  }

  /** This sentence began after a card's question did, and that card is still open. */
  cardAnswer(line) {
    const a = this.cardAsked
    return a != null && this.doorReady && this.cards.has(a.id) && line != null && line.started >= a.from &&
      (this.mode === LiveMode.IDLE || this.mode === LiveMode.TALKING)
  }

  /** A bare "haan" just after Nandi said something else ("Papa को call हो गया") is about that, not about a card. */
  nodsElsewhere(line) {
    if (!this.rules.isFiller(line.text)) return false
    let since = line.started - NOD_S                             // (what she said before the card came up does not count)
    for (const c of this.cards.values()) if (c.at <= line.started) since = Math.max(since, c.at)
    const heard = this.voice.textsBetween(since, line.ended)
    if (!heard.length) return false
    return this.cardAsked == null || LiveRules.norm(heard[heard.length - 1]) !== this.cardAsked.words
  }

  /** Awake only for a card, or a message of hers (spec L-044): that is over and he said nothing more to Nandi, so back to sleep, without a word. */
  cardRest(now) {
    if (this.asleep || this.sleeper == null) return
    if (this.voice.speaking || this.asking || this.commandActive || this.dak != null) {
      this.cardWake.at = now
      return
    }
    if (this.thinking > 0 || this.handling > 0 || this.lineQueued() || now - this.cardWake.at < this.cardSleepS) return
    if (this.userTalking && now - this.cardWake.at < 2 * this.cardSleepS) return      // (a TV does not keep it awake)
    this.cardWake = null
    this.spawn(() => this.sleeper('card'))
  }

  // ── the PC agent mode (spec L-024) ──────────────────────────────────
  get pcOn() {
    return this.pc != null && this.pc.on
  }

  /** Brain mode, with a brain that has the mode, and a pack that has its words. */
  get pcReady() {
    return this.pc != null && this.tasks != null && this.tasks.canPc
  }

  /** after: commands of the same line were just given (spec L-029): their "okay" may be under way. */
  startPc(after = false) {
    const pc = this.pc
    this.releaseParked(false)
    this.dropEarly()
    pc.usedAt = this.clock()
    pc.prepared = ''
    if (!pc.on) {
      pc.on = true
      this.tasks.prepare('')                                     // the brain looks at the windows and warms its small AI up
      this.bus.emit('pc_mode', { on: true, why: 'asked' })
    }
    if (this.voice.speaking && !after) this.voice.stop()
    this.clip('pc_on')
    if (this.mode === LiveMode.BUSY) this.switchMode(LiveMode.TALKING)
    this.setHang(this.pauseMs)
    this.openTalk()
  }

  /** The mode ends (why: asked | button | idle | sleep | off); quiet: without Nandi's line. → false when it was not on. */
  endPc(why, quiet = false) {
    if (!this.pcOn) return false
    this.pc.on = false
    if (this.mode !== LiveMode.LONG) this.setHang(this.pauseMs)
    this.bus.emit('pc_mode', { on: false, why })
    if (!quiet && !this.asleep) this.clip('pc_off')
    return true
  }

  /** The silence that ends his sentence: a little shorter in the PC agent mode. */
  get pauseMs() {
    return this.pcOn ? this.pc.cfg.hangMs : this.t.hangMs
  }

  /** One sentence for the PC agent. Its record is decided when the brain says what became of it (pcOutcome). */
  pcLine(line, rec) {
    const pc = this.pc
    pc.prepared = ''
    this.meter.add('pc_agent')
    const task = this.tasks.add(rec.text, rec.text, line.lang || 'mixed', { lineId: rec.id, holdS: 0, heardAt: line.ended, pc: true })
    pc.lines.set(task.id, rec)
    this.bus.emit('partial', { text: '' })                       // the screen's half sentence goes; the line comes with its outcome
  }

  /** A half sentence stayed unchanged: the brain may start on it (it acts on nothing before the whole one). */
  pcEarly(text) {
    const pc = this.pc
    const key = LiveRules.norm(text)
    if (key === pc.prepared || this.mode === LiveMode.BUSY || this.mode === LiveMode.LONG) return
    if (this.rules.isFiller(text) || pc.wants(text) !== '' || this.asking || (this.sleeper != null && this.rules.isSleep(text))) return
    pc.prepared = key
    this.tasks.prepare(text)
  }

  /**
   * What became of a sentence of the mode (the task list's onPc): a sound, the brain's line, or nothing. The screen gets
   * each step as pc_line { id, state, line } (spec L-027): "doing" with the short line first, then its end.
   */
  pcOutcome(task, outcome, line = '') {
    const pc = this.pc
    if (pc == null) return
    this.bus.emit('pc_line', { id: task.id, state: outcome, line: cpTake(line, 80) })
    if (outcome === 'doing') return
    if (outcome !== 'ignored') pc.usedAt = this.clock()
    if (outcome === 'handed') return this.pcSound('work')
    const rec = pc.take(task.id)
    if (rec != null) {
      const forPc = outcome !== 'ignored'
      this.done(rec, forPc ? 'nandi' : 'person', forPc ? `pc agent: ${outcome}` : 'not for the PC', 'pc agent')
      if (forPc) this.lastActed = rec
    }
    // spec L-029: he also, or only, told Nandi to sleep or ended the mode
    if (task.then === 'off') this.endPc('asked')
    if (task.then === 'sleep' && this.sleeper != null && !this.asleep) this.sleepAfter([task], rec)
    if (outcome === 'done' && !task.then) this.pcSound('ok')
    else if (outcome === 'no') this.pcSound('no')
    else if (outcome === 'answer') this.pcSay(task)
  }

  pcSound(kind) {
    if (!this.asleep) this.spawn(sig => this.sound(kind, sig))
  }

  /** The answer to a question to the PC agent: at once in the brain's words; while he talks, at his next pause. */
  pcSay(task) {
    const text = (task.answer || task.shown).trim()
    if (text === '') return this.pcSound('ok')
    if (this.asleep) return
    this.spawn(async (sig) => {
      const said = await this.voice.say(text, sig, { hold: () => this.userTalking })
      if (said !== null || this.reporter == null) return
      task.kind = 'question'                                     // an answer he asked for: never cut to "done"
      task.told = false
      this.reporter.add(task)
    })
  }

  pcTick(now) {
    const pc = this.pc
    if (now - pc.usedAt < pc.cfg.idleS || this.userTalking || this.voice.speaking || this.handling > 0 || this.asking) return
    if (this.tasks != null && this.tasks.openTasks().some(t => t.pc)) return
    this.endPc('idle')
  }

  // ── Dak (spec L-016) ────────────────────────────────────────────────
  /**
   * The brain's Dak offer (a dak_offer frame, from the page): said at his next quiet moment, then his answer.
   * o = { offer_id, text, lang, headlines: [{ id, text, then }], more, wait_s }. → false when this Live cannot take
   * it (an older pack, asleep, awake only for a card, on a call, nothing to say): the page answers "no_answer" at once, and
   * the brain offers it at the next wake. A newer offer replaces one still open.
   *
   * spec L-044, she speaks first: wake 'middle' | 'urgent' (the engine woke her for it; awake only for a card will do, too),
   * plain (the line is the message itself and asks nothing), listen_s (how long his answer is waited for; then the
   * outcome is "silent"), stay (once he has answered she stays awake until he says sleep).
   */
  offer(o) {
    if (this.dakPack == null || this.asleep || this.inCall || o == null || typeof o !== 'object') return false
    const urgent = o.wake === 'urgent'
    if (this.cardWake != null && !urgent && o.wake !== 'middle') return false
    const id = String(o.offer_id ?? '').trim().slice(0, 80)
    const text = String(o.text ?? '').trim().slice(0, 300)
    if (!id || !text) return false
    this.closeOffer()
    const headlines = (Array.isArray(o.headlines) ? o.headlines : []).slice(0, 3)
      .filter(h => h != null && typeof h === 'object')
      .map(h => ({ id: String(h.id ?? ''), text: String(h.text ?? '').trim().slice(0, 300), then: String(h.then ?? '').trim().slice(0, 1000) }))
      .filter(h => h.text)
    const more = Math.max(0, Math.trunc(Number(o.more) || 0))
    const asked = Number(o.wait_s)
    const wait = asked > 0 ? Math.min(asked, this.dakPack.waitS) : this.dakPack.waitS
    // spec L-041: the line is an item's own question, and there is nothing else to show: it is asked at once
    const direct = headlines.length === 1 && more === 0 && headlines[0].then !== '' && headlines[0].text === text
    const listen = Number(o.listen_s)
    this.dak = { id, text, lang: String(o.lang ?? ''), headlines, more, until: this.clock() + wait, phase: 'waiting', at: 0, action: null, direct, closer: 0,
      plain: !direct && !!o.plain, rush: urgent ? this.clock() + URGENT_PAUSE_S : Infinity, stay: !!o.stay,
      listenS: listen > 0 ? Math.min(listen, LISTEN_MAX_S) : 0 }
    if (urgent) this.cardWake = null                             // she is there for him now, not only for the card
    return true
  }

  /** The offer ends without his answer (Live sleeps or goes off, a newer one came): told back unless he already heard it. */
  closeOffer() {
    const d = this.dak
    if (d != null) this.endOffer(d.phase === 'waiting' ? 'no_answer' : d.listenS > 0 ? 'silent' : 'later')
  }

  endOffer(outcome) {
    const d = this.dak
    this.dak = null
    if (d == null || (d.phase === 'action' && !d.direct)) return // answered already ('shown'): its question just closes
    this.tellOffer(d, outcome)
  }

  tellOffer(d, outcome, itemId = null) {
    if (d.stay && outcome !== 'no_answer' && outcome !== 'silent') this.stay = true            // spec L-044
    this.bus.emit('dak', { offer_id: d.id, outcome, ...(itemId != null ? { item_id: itemId } : {}) })
  }

  /** Nobody is talking or thinking, no result is waiting to be told: the same pause a report waits for. */
  dakQuiet(now) {
    if (this.asleep || this.voice.still || !(this.mode === LiveMode.IDLE || this.mode === LiveMode.TALKING)) return false
    if (this.voice.speaking || this.userTalking || this.thinking > 0 || this.handling > 0 || this.commandActive) return false
    if (this.sleepSoon != null || this.parked != null || now < this.doorAskUntil || this.lineQueued()) return false
    if (this.asking || this.halfSaid) return false               // spec L-017: one question at a time
    const r = this.reporter
    if (r != null && (r.busy || r.box.length || r.notes.length)) return false
    return now - this.lastUserEnd >= this.dakQuietS
  }

  /** spec L-044: urgent, and he had his time to finish. Only a question that is open, or something long he tells, still comes first. */
  dakRush(now) {
    return now >= this.dak.rush && !this.asleep && !this.voice.still && this.mode !== LiveMode.LONG && !this.asking && now >= this.doorAskUntil
  }

  dakTick(now) {
    const d = this.dak
    if (d.phase === 'waiting') {
      if (now > d.until) return this.endOffer('no_answer')
      const rush = this.dakRush(now)
      if (!rush && !this.dakQuiet(now)) return undefined
      if (rush && this.voice.speaking) this.hush()
      d.phase = d.direct ? 'action' : d.plain ? 'told' : 'asked'
      d.action = d.direct ? d.headlines[0] : null
      d.at = now
      this.say(d.text)
      this.openTalk()                                            // his answer needs no name
      return undefined
    }
    // his answer is waited for from the end of Nandi's line (and while he is still saying it)
    const busy = this.userTalking || this.handling > 0 || this.thinking > 0
    if (this.voice.speaking || (busy && d.listenS === 0)) {
      d.at = now
      return undefined
    }
    // spec L-044: the brain reaches him another way then, so a TV or a talk in the room holds it open for 10 s, no longer
    if (now - d.at < (d.listenS || this.dakPack.answerS) + (busy ? TALK_ON_S : 0)) return undefined
    return this.endOffer(d.listenS > 0 ? 'silent' : 'later')     // no answer: it stays in his Dak (offered again, or a tap answers it)
  }

  /**
   * "yes" / "dikhao" / "read it to me" → true, "no" / "later" → false, anything else → null. With other words in it the
   * line is his own (spec L-032): a yes may have one beside it, a no two, "open it" none ("open YouTube"); so is "no, you
   * can sleep now". An item's own question ("Shall I pay it?") takes a yes, never a "tell me".
   */
  dakYesNo(text) {
    if (this.rules.thenSleeps(text)) return null
    const p = this.dakPack
    const item = this.dak.phase === 'action'
    const no = item ? [...p.later, ...p.no] : p.later
    const own = this.rules.beyond(text, [...no, ...p.yes, ...p.show], p.beside)
    // spec L-041: "Yes, shut it down" says the question's own words; one other word in it ("the other PC") is a wish of his
    const its = new Set(item ? LiveRules.words(this.dak.action?.text ?? '') : [])
    const others = own.filter(x => !its.has(x)).length
    const yn = this.rules.yesNo(text)
    if (yn === false || this.rules.hasPhrase(text, no)) return others > 2 ? null : false
    if (yn === true || this.rules.hasPhrase(text, p.yes)) return own.length > 1 && others > 0 ? null : true
    return !item && own.length === 0 && this.rules.hasPhrase(text, p.show) ? true : null
  }

  /** His "no" to an item's question puts it off ("not now", "nahi, baad mein"); any other no is one (spec L-041). */
  dakPutsOff(text) {
    const p = this.dakPack
    return this.rules.hasPhrase(text, p.later.filter(x => !p.no.includes(x)))
  }

  /**
   * An answer in a voice that is not surely his. It may show his Dak. To an item's own question it may say no; a yes is
   * asked for once more, a bit closer (spec L-041), at most twice. → true when the line was one.
   */
  dakNear(text, rec, line, unsure) {
    const d = this.dak
    if (d.phase === 'asked' || d.phase === 'told') return this.dakAnswer(text, rec, false)
    const yn = this.rules.wordCount(text) > this.dakPack.answerMaxWords ? null : this.dakYesNo(text)
    if (yn === false) return this.dakAnswer(text, rec)
    if (yn == null || !unsure) return false
    if (++d.closer > DAK_CLOSER) {
      this.endOffer('later')
      this.clip('dak_later')
      this.done(rec, 'nandi', 'not sure enough to act: it waits in his Dak', 'voice id')
      return true
    }
    d.at = this.clock()
    this.askCloser(rec, line, true)
    return true
  }

  /**
   * His line while an offer's question is open. → true when it answered it. A line that is not a short yes
   * or no is his own: the offer waits in his Dak ('later') and the line goes on as usual. `owner` false: not surely his
   * voice (dakNear); a line that is no answer then changes nothing. With listen_s (spec L-044) the offer stays open until
   * that line turns out to be for Nandi (dakPassed): he may be talking to someone beside him.
   */
  dakAnswer(text, rec, owner = true) {
    const d = this.dak
    if (d.phase === 'told') return this.dakTold(text, rec)
    const yn = this.dakYesNo(text)
    if (yn == null || this.rules.wordCount(text) > this.dakPack.answerMaxWords) {
      if (owner && d.listenS === 0 && !(yn == null && this.rules.isFiller(text))) this.endOffer('later')   // ("hmm" while he thinks: still open)
      return false
    }
    if (this.voice.speaking) this.voice.stop()
    if (d.phase === 'asked') {
      if (yn) this.showOffer(rec)
      else {
        this.endOffer('later')
        this.clip('dak_later')
        this.done(rec, 'nandi', 'dak', 'rule (dak answer: no)')
      }
      return true
    }
    const a = d.action                                           // the item's own question ("Shall I open …?")
    if (!yn) {
      const no = d.direct && !this.dakPutsOff(text)              // spec L-041: this one hears his no
      if (no) {
        this.dak = null
        this.tellOffer(d, 'action_no', a.id)
      } else this.endOffer('later')
      this.clip(no ? 'dak_no' : 'dak_later')
      this.done(rec, 'nandi', 'dak', `rule (dak action: ${no ? 'no' : 'later'})`)
      return true
    }
    this.dak = null
    this.tellOffer(d, 'action_yes', a.id)
    if (this.tasks != null) {
      this.clip('ok')
      this.addTask({ command: a.then, say: '', lang: rec.lang || 'mixed' }, a.then, rec, null, false)   // no risk said: held
    } else {
      this.bus.emit('notice', { text: `Would do (no brain here): ${a.then}` })
    }
    this.done(rec, 'nandi', 'dak', 'rule (dak action: yes)')
    return true
  }

  /**
   * spec L-044: his line after a message that asked nothing. "Okay", a yes or a no: he heard it. "Show me", "read it to me":
   * his Dak opens, and she says it once more. "Not now", "later": it comes again. → false: a line of his own, and when it
   * was for Nandi he has heard her, too (dakPassed).
   */
  dakTold(text, rec) {
    const d = this.dak
    const yn = this.rules.wordCount(text) > this.dakPack.answerMaxWords ? null : this.dakYesNo(text)
    if (yn == null && !this.rules.isFiller(text)) return false
    const outcome = yn === true && this.rules.hasPhrase(text, this.dakPack.show) ? 'shown' : yn === false && this.dakPutsOff(text) ? 'later' : 'heard'
    if (this.voice.speaking) this.voice.stop()
    this.endOffer(outcome)
    if (outcome === 'later') this.clip('dak_later')
    if (outcome === 'shown') this.say(d.text)
    this.openTalk()
    this.done(rec, 'nandi', 'dak', `rule (dak message: ${outcome})`)
    return true
  }

  /** spec L-044: he went on to something else with Nandi: what she said was heard; a question of hers is put off, as by every line of his own. */
  dakPassed(what) {
    const d = this.dak
    if (d == null || d.phase === 'waiting') return
    if (d.phase === 'told') this.endOffer('heard')
    else if (d.listenS > 0 && what !== 'presence') this.endOffer('later')
  }

  /** His yes: the page opens his Dak; Nandi says the headlines, an item's question last. */
  showOffer(rec) {
    const d = this.dak
    this.tellOffer(d, 'shown')
    const action = d.headlines.find(h => h.then) ?? null
    const left = d.more + d.headlines.filter(h => h.then && h !== action).length
    const parts = d.headlines.filter(h => !h.then).map(h => sentence(h.text))
    if (left > 0) parts.push((this.dakPack.more[d.lang] ?? this.dakPack.more.en).split('{n}').join(String(left)))
    if (action != null) parts.push(sentence(action.text))
    this.dak = action != null ? { ...d, phase: 'action', action, at: this.clock() } : null
    if (parts.length) this.say(parts.join(' '))
    this.openTalk()
    this.done(rec, 'nandi', 'dak', 'rule (dak answer: yes)')
  }

  // ── the voice door (spec L-013) ─────────────────────────────────────
  /** Brain mode with a brain that has the door, and a pack that has its lines. */
  get doorReady() {
    return this.door != null && this.tasks != null && this.tasks.canControl
  }

  /** A card may be waiting for his answer, and this line is short enough to be one (spec L-017: a sentence may be long). */
  doorAnswerable(text, now, line = null) {
    if (!this.doorReady) return false
    const words = this.rules.wordCount(text)
    if (this.cardLine(line)) return words <= this.door.cardMaxWords
    if (words > this.door.answerMaxWords) return false
    return this.cardOpen || now < this.doorAskUntil ||
      (this.cards.size === 0 && this.tasks.openTasks().some(t => t.status === 'needs_you'))
  }

  /** May this line be about the cards on his screen, and may such a line act now (spec L-025)? */
  aboutScreen(text, named) {
    if (this.screenLine == null || !this.doorReady || !this.tasks.canScreen) return false
    if (this.mode === LiveMode.LONG || (this.mode === LiveMode.BUSY && !named)) return false
    return this.screenLine.may(text, this.pcOn)
  }

  /**
   * His words to the brain's voice door: its answer, or null ("none": not about the work in hand; no answer in
   * time). Status "none" with a card (spec L-017): his words replaced that card, and are the command now. A line that
   * may be about the cards on his screen says so (spec L-025); only: no card waits, nothing else can take it; judged:
   * Haiku took it for a command to Nandi.
   */
  async askDoor(text, lang, speaker, signal, line = null, { only = false, judged = false } = {}) {
    this.thinking++                                              // no report starts meanwhile
    let r = null
    try {
      const card = this.cardAnswer(line) ? this.cardAsked.id : this.cardJust(line) ? this.cardDone.id : ''
      const named = this.rules.hasName(text)
      const about = judged || this.aboutScreen(text, named)
        ? { only, judged, talk: named || this.mode === LiveMode.TALKING, pc: this.pcOn } : null
      r = await guard(this.tasks.control(text, lang === 'en' ? 'en' : 'hi', speaker, signal, card, about), signal)
    } catch (e) {
      if (isCancel(e)) throw e
      this.onError(e)
    } finally {
      this.thinking--
    }
    if (r == null) return null
    if (r.card != null && r.card.id) this.cardClosed(r.card.id, r.card.outcome)
    return r.status !== 'none' || (r.card != null && r.card.outcome === 'changed') ? r : null
  }

  /** Nandi is quiet at once, and what a report was telling counts as told. */
  hush() {
    this.voice.stop()
    if (this.reporter) this.reporter.hush()
  }

  /**
   * A stop line: what it names (spec L-013: the door first, unless it was asked already), else Nandi's voice, a
   * command given just now, or all the work. → 'done', 'replaced' (spec L-017: it is his new command instead of a
   * card) or '' (nothing to stop).
   */
  async stopLine(line, rec, named, speaking, now, signal, door = true) {
    const text = line.text
    // spec L-013: a stop that names what to stop goes to the brain's voice door first (anyone may stop)
    if (door && this.doorReady && this.rules.stopTarget(text, this.door.noTargetWords).length) {
      if (speaking) this.hush()
      const r = await this.askDoor(text, line.lang, null, signal, line)
      if (r != null && r.status === 'none') return 'replaced'
      if (r != null) {
        this.doorDone(r, rec)
        return 'done'
      }
    }                                                            // it names nothing that runs: Live's own stop
    if (now - this.handledStopAt < this.th.stopHandledWindowS) {
      if (named && now - this.stopDeferredAt < this.th.stopHandledWindowS) {    // its first words waited for this
        this.stopDeferredAt = -1e9
        await this.stopAll(true, speaking)
        this.done(rec, 'nandi', 'cancel', 'rule')
      } else {
        this.done(rec, 'nandi', 'cancel', 'rule (heard while you spoke)')
      }
      return 'done'
    }
    if (speaking || this.commandActive) {
      await this.stopAll(named, speaking)
      this.done(rec, 'nandi', 'cancel', 'rule')
      return 'done'
    }
    if (named && this.workOpen) {                                // brain mode: "Nandi, ruko" while tasks run
      await this.stopAll(true, speaking)
      this.done(rec, 'nandi', 'cancel', 'rule')
      return 'done'
    }
    return ''
  }

  /**
   * The door acted on a whole line: Nandi says what was done, and the line is decided. "screen" (spec L-025): it was
   * about the cards, so the page does not open its conversation box for it.
   */
  doorDone(r, rec) {
    this.applyDoor(r, rec)
    this.done(rec, 'nandi', r.status === 'screen' ? 'screen' : `door: ${r.status}`, 'door')
    // spec L-029: "yes, allow it, and then you can sleep", "clear the screen and go to sleep"
    if (this.sleeper != null && r.status !== 'ask' && this.rules.thenSleeps(rec.text)) {
      this.sleepAfter(r.status === 'screen' ? [] : this.tasks.openTasks(), rec)
    }
  }

  /** spec L-025: done on his screen: a short sound, or the one line he must hear; '' and '' = another device did it. */
  screenDone(say, sound) {
    if (say) this.say(say)
    else if (sound) this.pcSound(sound)
  }

  /**
   * What the brain did at his word, on Live's side: its waiting tasks the brain matched are dropped, a
   * task it stopped is not reported, an answered card is not announced again; then the brain's own line (spec
   * L-017), else the pack's. When it asked something back about a card, his next line is for that card.
   */
  applyDoor(r, rec) {
    const tl = this.tasks
    rec.door = r.status
    if (r.status === 'screen') {
      this.meter.add('screen')
      if (this.pcOn) this.pc.usedAt = this.clock()               // he is at work: the PC agent mode does not run out
      this.openTalk()
      this.screenDone(r.say, r.sound)
      return
    }
    if (r.cancelLive.length) tl.dropById(r.cancelLive)
    const whole = r.stopped.filter(x => !x.stepId).map(x => x.requestId)
    if (whole.length) {
      const early = tl.stoppedByVoice(whole)
      if (this.reporter) this.reporter.drop(early)
    }
    if (r.card && this.reporter) this.reporter.dropNeedsYou()
    const about = r.about && r.listenS > 0 && !this.cardsGone.has(r.about) ? r.about : ''
    this.doorAskUntil = r.status === 'ask' && !about ? this.clock() + this.doorFollowS : 0
    this.openTalk()
    const line = r.say || this.doorLine(r)
    if (about && line) {
      if (!this.cards.has(about)) this.cards.set(about, { at: this.clock(), task: false })
      this.askCard(about, line, Math.min(r.listenS, LISTEN_MAX_S))
    } else if (line) this.say(line)
  }

  /** The pack's line for the door's say_key, in his language, with what was stopped, answered or offered. */
  doorLine(r) {
    const lines = this.door.lines
    const set = lines[r.sayKey]
    if (!set) return ''
    const lang = r.lang === 'en' ? 'en' : 'hi'
    const pick = x => (x && (x[lang] ?? x.en)) || ''
    const plain = x => String(x ?? '').trim().replace(/[\s?.!।]+$/u, '')
    const args = r.sayArgs || {}
    const opts = (Array.isArray(args.options) ? args.options : []).map(plain).filter(x => x !== '')
    const options = opts.length > 1 ? `${opts.slice(0, -1).join(', ')}${pick(lines.or) || ' or '}${opts[opts.length - 1]}` : (opts[0] ?? '')
    return pick(set).split('{what}').join(plain(args.what) || '…').split('{option}').join(plain(args.option))
      .split('{options}').join(options)
  }

  // ── long listening (spec L-038) ─────────────────────────────────────
  /**
   * He wants to tell something long: from here on every piece is kept, nothing is decided and Nandi says nothing, until his
   * ending words and his yes. first: what he said of it already.
   */
  beginLong(rec, line, first = '') {
    this.releaseParked()
    this.dropEarly()
    this.long = new LongListen(this.clock())
    this.long.lang = line.lang
    this.long.sure = !rec.unsure
    this.meter.add('long_listening')
    this.switchMode(LiveMode.LONG)
    this.setHang(this.t.hangDictationMs)
    if (first !== '') this.longPiece(first, line.ended)
    if (this.long.ending == null) this.clip(first !== '' ? 'go_on' : 'dictation_start')
    this.done(rec, 'nandi', 'long listening on', 'rule')
    this.lastActed = rec
    this.showLong()
  }

  /** The call is over: he was telling something when it came. */
  resumeLong(kept) {
    const now = this.clock()
    this.long = kept
    kept.last = now
    if (kept.asked) {                                            // the question again
      kept.asked = false
      kept.ending = { at: now }
    }
    this.switchMode(LiveMode.LONG)
    this.setHang(this.t.hangDictationMs)
    this.showLong()
  }

  /** His words so far stay on the screen between two pieces. */
  showLong() {
    if (this.long != null) this.bus.emit('partial', { text: this.long.shown() })
  }

  /** The mode is over; an ordinary conversation again. → what he had told. */
  endLong() {
    const lt = this.long
    this.long = null
    this.switchMode(LiveMode.TALKING)
    this.openTalk()
    this.bus.emit('partial', { text: '' })
    return lt
  }

  /** One line of his while he tells something long. */
  async longLine(line, rec, check, signal) {
    const lt = this.long
    const text = line.text
    const now = this.clock()
    const asked = lt.asked
    if (check != null) {
      const who = await this.whoSpoke(check, rec, now, line, signal)
      const hv = this.heardVoice
      const answers = asked && hv.verdict === 'short'            // "yes" is too short to know a voice by; the text is his
      if (who === 'other' && !answers && !(this.vid.unsureMin != null && hv.score != null && hv.score >= this.vid.unsureMin)) {
        this.others++
        this.meter.add('voice_skipped')
        this.done(rec, 'skip', "not the owner's voice", 'voice id')
        return this.showLong()
      }
      if (this.asleep || this.long !== lt) return this.done(rec, 'skip', 'asleep before the answer came', 'rule')
      if (hv.verdict === 'owner') lt.sure = true
      this.others = 0
    } else lt.sure = true                                        // no voice check here: every line counts as his
    if (this.voice.speaking) this.voice.stop()
    if (line.lang) lt.lang = line.lang
    const w = this.longWords
    if ((asked || lt.ending != null) && (this.rules.isSleep(text) || this.rules.thenSleeps(text)) && w.ends(text)?.rest === '') lt.sleep = true

    if (asked) {
      let a = w.answer(text)
      if (a.is === '' && a.rest !== '') {
        const r = await this.readLong('asked', text, signal)
        if (this.asleep || this.long !== lt) return this.done(rec, 'skip', 'asleep before the answer came', 'rule')
        if (r != null && r.is !== 'task' && r.is !== 'announces') a = { is: { done: 'start', more: 'more', drop: 'cancel' }[r.is], rest: '', sleep: false }
      }
      if (a.sleep) lt.sleep = true
      if (a.is === 'cancel') return this.dropLong(rec)
      if (a.is === 'start') {
        if (a.rest !== '') lt.add(a.rest, line.ended)
        return this.startLong(rec, line)
      }
      if (a.is === 'more') {
        lt.asked = false
        lt.last = line.ended
        if (a.rest !== '') this.longPiece(a.rest, line.ended)
        else this.clip('go_on')
        this.done(rec, 'nandi', 'long listening: goes on', 'rule')
        return this.showLong()
      }
    }
    if (w.drops(text)) return this.dropLong(rec)
    if (w.removes(text)) {
      lt.removeLast()
      lt.last = line.ended
      this.clip('removed')
      this.done(rec, 'nandi', 'remove last', 'rule')
      return this.showLong()
    }
    if (w.nothing(text)) {                                       // "hmm", "one minute": he thinks
      lt.last = line.ended
      this.done(rec, 'nandi', 'long listening: thinks', 'rule')
      return this.showLong()
    }
    this.longPiece(text, line.ended)
    this.done(rec, 'nandi', 'long listening', 'rule')
    this.showLong()
  }

  /** One more piece: his ending words by the word lists, else a small AI call reads it meanwhile. */
  longPiece(text, at) {
    const lt = this.long
    const end = this.longWords.ends(text)
    const piece = lt.add(text, at, end ? end.rest : null)
    if (end != null) {
      if (end.sleep) lt.sleep = true
      return
    }
    const before = lt.pieces.at(-2)?.text ?? ''
    this.spawn(async (signal) => {
      lt.reading = true
      let r = null
      try {
        r = await this.readLong('telling', text, signal, before)
      } finally {
        if (piece === lt.pieces.at(-1)) lt.reading = false
      }
      if (this.long !== lt || piece !== lt.pieces.at(-1) || r == null) return
      if (r.is === 'done') lt.ends(piece, r.ending)
      else if (r.is === 'drop' && this.longWords.cancels(text)) { // "cancel this", and the AI has seen that it means all of it
        lt.removeLast()
        return this.dropLong()
      } else if (r.is === 'drop') lt.ending = { at: lt.last }    // other words for it: not dropped on a guess, she asks
      this.showLong()
    })
  }

  /** What a small AI call makes of one piece: { is, ending }, or null (it failed, took too long, or the pack has none). */
  async readLong(now, piece, signal, before = '') {
    const ctl = childController(signal)
    try {
      return await Promise.race([this.judge.long({ now, before: cpTake(before, 300), piece: cpTake(piece, 1000) }, ctl.signal),
        this.sleep(LONG_READ_S, ctl.signal).then(() => null)])
    } catch (e) {
      if (signal.aborted) throw e
      return null
    } finally {
      this.meter.add('long_read')
      ctl.controller.abort(new CancelledError('not needed'))
      ctl.dispose()
    }
  }

  /** What is due while he tells something long: the question, or the end of it after five quiet minutes. */
  longTick(now) {
    const lt = this.long
    if (this.handling > 0 || this.lineQueued() || this.voice.speaking) return
    const others = this.others > 0                               // a TV is on: what the room says does not count as his talking
    if (this.userTalking && !others) return
    const heard = !others && this.userStartedAt > lt.last ? this.lastUserEnd : lt.last
    const due = lt.when(now - heard, { endS: this.t.longEndS, askS: this.t.dictationTimeoutS, giveUpS: this.t.longGiveUpS })
    if (due === 'ask') {
      lt.ask()
      this.warmVoice()
      this.showLong()
      this.clip('end_ask')
    } else if (due === 'over') {
      this.endLong()
      this.clip('ok')
    } else if (due === 'give up') {
      this.keepLong(this.endLong())
      this.closeTalk()
    }
  }

  /** Not begun, and not lost: the text goes among the lines she left out ("do that long command" has it done). */
  keepLong(lt) {
    const text = lt.text
    if (text === '') return
    this.done({ id: `${this.wallMs()}-${++this.ids}`, text, lang: lt.lang, mode: LiveMode.LONG, long: true }, 'nandi', LONG_KEPT, 'rule')
    this.bus.emit('notice', { text: 'Your long command was not started. Say "do that long command" within half an hour to start it.' })
  }

  /** "Cancel it": kept all the same for half an hour, should that have been a mistake. */
  dropLong(rec = null) {
    if (rec != null) this.done(rec, 'nandi', 'long listening: dropped', 'rule')
    const lt = this.endLong()
    this.clip('discarded')
    this.keepLong(lt)
  }

  /** His yes: the whole text goes to the brain. */
  startLong(rec, line) {
    const lt = this.endLong()
    if (lt.text === '') {
      this.clip('ok')
      return this.done(rec, 'nandi', 'long listening: nothing said', 'rule')
    }
    rec.pieces = lt.pieces.filter(p => p.keep !== '').length
    const task = this.giveLong(lt.text, rec, line, lt.lang, lt.sure)
    this.done(rec, 'nandi', 'long listening: started', 'rule')
    this.lastActed = rec
    if (lt.sleep && this.sleeper != null) this.sleepAfter(task != null ? [task] : [], rec)
  }

  /** A long command in his own words, to be read like a typed one: the brain's normal or long way, never a quick one. */
  giveLong(text, rec, line, lang, sure = true) {
    rec.command = text
    this.meter.add('acted')
    if (this.tasks == null) {
      this.startCommand('', text)
      return null
    }
    const hv = this.heardVoice
    const speaker = sure ? null : { verdict: 'unsure', score: hv ? hv.score : null, via: hv ? hv.via : 'voice' }
    const task = this.tasks.add(this.corrected(text), text, lang, { lineId: rec.id, holdS: 0, heardAt: line ? line.ended : 0, kind: 'quick_command', speaker,
      dictated: true })
    this.lastCommandAt = this.clock()
    this.clip('ok')
    return task
  }

  // ── commands (pretend; brain mode uses the task list instead) ───────
  /** A command was just given: the pretend one runs, or (brain mode) a task is still in its hold. */
  get commandActive() {
    if (this.parked != null) return true                          // spec L-015: a command waiting for his next line
    return this.tasks ? this.tasks.hasHeld() : (this.cmdJob != null && this.cmdJob.isActive)
  }

  /** ack: the judge's words, or '' for a clips.ok line (spec L-019). */
  startCommand(ack, command) {
    if (this.commandActive) {
      this.executor.cancel()
      if (this.cmdJob) this.cmdJob.cancel()
    }
    this.cmdText = command
    this.cmdJob = this.spawn(sig => this.commandFlow(ack, command, sig))
  }

  async commandFlow(ack, command, signal) {
    try {
      this.phase('speaking')
      await guard(ack ? this.voice.say(ack, signal) : this.voice.clip('ok', signal), signal)
      this.phase('holding')
      await this.sleep(this.t.holdS, signal)
      throwIfCancelled(signal)
      this.phase('working')
      if (await guard(this.executor.run(command, signal), signal)) {
        this.phase('')
        await guard(this.voice.clip('done', signal), signal)
      }
    } finally {
      this.phase('')
    }
  }

  _cancelCommand(say) {
    const j = this.cmdJob
    if (j != null && j.isActive) {
      this.executor.cancel()
      j.cancel()
      this.bus.emit('command', { state: 'cancelled', command: this.cmdText })
      if (say) this.clip('cancelled')
    }
  }

  /** speaking: whether Nandi was talking when the stop was heard (the voice door may have stopped it since). */
  async stopAll(named = false, speaking = this.voice.speaking) {
    const tl = this.tasks
    if (tl != null) {
      // Brain mode. "ruko" while Nandi talks: stop talking (and drop a command given seconds
      // ago that has not started). "Nandi, ruko" while it is silent: stop the work too.
      if (speaking) {
        if (this.voice.speaking) this.voice.stop()
        if (this.reporter) this.reporter.hush()
      }
      let n = tl.cancelHeld() + this.dropParked()
      if (named && !speaking) n += await tl.cancelAll()
      if (n > 0) this.clip('cancelled')
      return
    }
    this.voice.stop()
    if (this.commandActive) this._cancelCommand(true)
  }

  phase(p) {
    this.cmdPhase = p
    if (p) this.bus.emit('command', { state: p, command: this.cmdText })
    this.state()
  }

  // ── helpers ─────────────────────────────────────────────────────────
  /** Kotlin's scope.launch: the reply runs on its own, under the conductor's signal. */
  spawn(block) {
    const job = launch(block, { signal: this.signal, onError: this.onError })
    this.jobs.add(job)
    job.join().then(() => { this.jobs.delete(job) }, () => {})
    return job
  }

  say(text) {
    this.spawn(sig => this.voice.say(text, sig))
  }

  /** Is `text` the same words as one of Nandi's last thresholds.ack_repeat_lines lines? */
  saidLately(text) {
    const n = this.th.ackRepeatLines ?? 0
    if (!n || typeof this.voice.recentTexts !== 'function') return false
    const k = LiveRules.norm(text)
    return k !== '' && this.voice.recentTexts(n).some(x => LiveRules.norm(x) === k)
  }

  /**
   * The judge gave no verdict. An answer that made no sense: "sorry, again?", when he said the name. No answer at all
   * (spec L-043: every AI is down, or the brain is): she heard him, so she says that her thinking is not working. To a
   * line with the name always, to one in an open talk once in NO_BRAIN_EVERY_S (others in the room speak, too).
   */
  noVerdict(named, his, now) {
    if (this.judge.down !== true || !this.saysNoBrain) {
      if (named) this.clip('sorry')
      return
    }
    const talk = this.mode === LiveMode.TALKING && now - this.noBrainAt >= NO_BRAIN_EVERY_S
    if (!his && !talk) return
    this.noBrainAt = now
    this.clip('no_brain')
  }

  clip(key) {
    this.spawn(sig => this.voice.clip(key, sig))
  }

  openTalk() {
    if (this.mode === LiveMode.IDLE || this.mode === LiveMode.TALKING) {
      if (this.mode === LiveMode.IDLE) this.switchMode(LiveMode.TALKING)
      this.talkUntil = this.clock() + this.t.talkWindowS
    }
  }

  switchMode(m) {
    if (m !== this.mode) {
      this.mode = m
      if (m !== LiveMode.LONG) this.setHang(this.pauseMs)
      this.state()
    }
  }

  state() {
    this.bus.emit('state', { mode: this.mode, speaking: this.voice.speaking, command: this.cmdPhase, draft: this.long != null ? this.long.pieces.length : 0,
      asleep: this.asleep })
  }

  remember(h) {
    this.history.push(h)
    while (this.history.length > 30) this.history.shift()
  }

  sinceNandi(now) {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const h = this.history[i]
      if (h.who === 'nandi') return now - h.t < 600 ? Math.max(0, now - h.t) : null
    }
    return null
  }

  recent(now) {
    return this.history.slice(-12).map((h) => {
      const ago = `[${fmt0(now - h.t)}s ago]`
      return h.who === 'nandi' ? `${ago} nandi said: "${h.text}"` : `${ago} heard → ${h.label}: "${h.text}"`
    })
  }

  done(rec, to, what, source) {
    // spec L-017: woken for a card, he has gone on talking to Nandi: awake for him now
    if (to === 'nandi' && source !== 'door' && what !== 'cancel') this.cardWake = null
    if (to === 'nandi') this.usedAt = this.clock()               // spec L-029: the quiet minutes begin again
    if (to === 'nandi' && what !== 'dak' && source !== 'voice id') this.dakPassed(what)
    // … and "then you can sleep" is off once he goes on talking to Nandi (an answer to a card is not that; one more
    // command is done first: actRest)
    if (to === 'nandi' && source !== 'door' && this.sleepSoon != null && rec !== this.sleepSoon.rec && !rec.command) this.sleepSoon = null
    rec.to = to
    rec.what = what
    rec.source = source
    this.skipped.add(rec, this.heardAt.get(rec))                 // spec L-037: when nothing comes of it
    this.counts[to] = (this.counts[to] ?? 0) + 1
    this.meter.decided(rec.id, to)
    this.remember({ t: this.clock(), who: 'heard', label: to, text: rec.text })
    const data = liveData(rec)
    this.store.log(data)
    this.bus.emit('line', data)
  }
}
