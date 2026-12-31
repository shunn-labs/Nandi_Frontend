# Nandi Live core (in the page)

Plain JavaScript, no browser APIs: the always-listening agent's logic, ported line by line from the
Android app's Kotlin core (`core/live/`, itself a port of the agent's Python,
`shunn-labs/Nandi_Chetana`). Every number, word list and prompt comes from
`pack/conversation-pack.json` (see `pack/SOURCE.md`). The tests are the Kotlin tests, test for test
(`npm test`).

| module | what it is (Kotlin / Python original) |
|---|---|
| `pack.js` | reads the pack; throws on a missing value (LivePack / pack.py) |
| `pyfmt.js` | Python's habits: spaces, `\w`, code-point slicing, half-even rounding, `f"{x:.nf}"` |
| `rules.js` | free checks: name, fillers, stop words, presence, busy, echo score (LiveRules / rules.py); `whom(text)`: a line that only says whom another one was for ("that wasn't for you", spec L-035) |
| `types.js` | HeardLine, Verdict, Tidy, JudgeContext, the judge's request builders (LiveTypes / judge.py) |
| `level.js` | the automatic volume, before the speech detector: a quiet or distant voice at a normal level, never louder while Nandi talks (spec L-028); the typing box's dictation uses it too (`../dictation.js`) |
| `gate.js` | speech gate (LiveGate / gate.py) |
| `ears.js` | Scribe sessions per stretch of speech (LiveEars / scribe.py); a line also says how loud he was, what was added and which words were unclear (spec L-028) |
| `joiner.js` | a sentence cut by a pause ("switch on the light and …") waits for its other half (spec L-028) |
| `voice.js` | LiveVoice, LiveClips, PretendExecutor (LiveVoice / voice.py, clips.py, pretend.py) |
| `conductor.js` | modes, judge cascade, talk-over; long listening (`beginLong`, `longLine`, `longTick`, spec L-038); quicker turns: the early judge and a sentence split by a pause joined (spec L-015); the brain's Dak offers (spec L-016); the judge started on a partial transcript that stays unchanged, an `ok` clip for an ack without words (spec L-019); several things in one line, sleep without asking and by itself after quiet minutes (`act`, `actRest`, `sleepTick`, `idleTick`, spec L-029); a short line's voice score (`whoSpoke`, spec L-030) (Conductor / modes.py) |
| `tasks.js` | brain-mode task list (TaskList / brain.py); a task carries the judge's quick-action pick to the brain as `quick` (spec L-020; only a pick that covers his whole line, spec L-022) and its effort level as `effort`; up to `brain.timing.max_running` tasks run at once, each in its own job, a held one never blocking the others; a card names its task by request id (spec L-021); of several commands in one line one may wait for the one before it (`after`), and the brain gets the whole line beside each (`partOf`, spec L-029) |
| `feed.js` | a list the brain keeps for Live, fetched with the login at start, every 5 min and at a new sign-in; the two below |
| `quickActions.js` | the brain's quick actions (the one-step commands it runs by rule), from `GET /api/live/quick-actions`, for the judge's context (spec L-020) |
| `learned.js` | sentences he corrected ("that wasn't for you", "I was talking to you", or the same words again with her name): the same one again goes his way without a guess (spec L-035; `conductor.js` `corrects`, `whose`, `notForHer`, `tookSkipped`) |
| `skipped.js` | the lines she left out: the newest 40 of the last half hour, read back from the day log after a new start; "the previous command was for you" has the one he means done (spec L-037; `rules.js` `back`, `conductor.js` `pointsBack`, `findSkipped`, `judge.find`) |
| `longWords.js`, `longListen.js` | long listening (spec L-038): the words that begin it, end it and answer "Shall I start?", by lists alone; and what he has told so far, with the moment the question is due |
| `words.js` | his word list, from `GET /api/live/words` (spec L-031): key words and one sentence for the transcriber, and `correct(text)`, a line with its known mishearings put right ("Brinki" → "Bhringi"): the judge reads that one, the brain still gets his words as heard. The dictation button uses it too |
| `reporter.js` | one spoken report at your pause (Reporter / report.py) |
| `screenLine.js` | may this line be about the cards on his screen? (spec L-025): the pack's `screen` words, no decision. The rest is in `conductor.js` (`aboutScreen`, `askDoor`, `screenDone`: the brain does it at once, the line is finished with a sound) and `tasks.js` (`screen`, `onScreen`: a task that turned out to be one gets no report and no answer card); the word rules and the small AI are in the brain (`manager/client_control/`) |
| `pcMode.js` | the PC agent mode (spec L-024): is it on, and the fixed words that switch it. The rest is in `conductor.js` (the mode's own block: no judge, a sound for an answer), `tasks.js` (`pc`, `onPc`: what became of a sentence; each step goes to the screen as a `pc_line` event with the brain's short line, spec L-027) and `brainLink.js` (`pc_prepare`, `pc` in the frames); the small AI and its PC buttons are in the brain (`claude_engine/pcmode.py`) |
| `sleeper.js` | asleep / awake: the order of things at a wake and at a sleep, the wake log (Sleeper / sleep.py); a call on this device (`call()`, spec L-034): quiet while it rings, asleep while he talks, awake again after it if she was; one device answers (`mayWake`, reason `moved`, spec L-040) |
| `asleepEars.js` | asleep: the mic feeds only the wake word, keeps 6 s, hands Live the 2 s before "hey Nandi" (AsleepEars / asleep.py) |
| `chimes.js` | the wake and sleep chimes, and the PC agent's three sounds, made in code (LiveChimes / chime.py) |
| `brainLink.js` | `/ws/chat`, one kept connection while awake; tasks, notes and the voice door's `control` frames (BrainLink, ChatProtocol), also for the cards on the screen when the brain offers "screen" (spec L-025); several tasks share the connection, each frame sorted to its task by `request_id` (spec L-021) |
| `echoCheck.js`, `testRun.js`, `meter.js`, `store.js`, `bus.js` | echo check, test lines, cost meter, records, events |
| `scheduler.js`, `queue.js` | time and jobs without page timers; Kotlin's Channel |
| `web/` | the browser half: mic, Silero VAD, Scribe tokens, the voice, the speaker, the Claude judge, the keys, and `engine.js` that wires it all (LiveEngine.kt). The browser-only files are loaded with `import()`, never by the tests |

## Time: the page drives it

No module calls `setTimeout`/`setInterval`. Make one scheduler and pump it:

```js
const sched = createScheduler({ now: () => performance.now() / 1000 })
// for every 10 ms mic frame:        sched.pump()
// when the mic is off (muted, Live off, a hidden tab): keep pumping from a slow page timer,
// or brain tasks, holds, retries and the sign-in limit stop moving
sched.every(0.25, () => conductor.tick())
```

Cancellation is `AbortSignal` (Kotlin's job cancellation): a cancelled wait rejects with
`CancelledError` (name `AbortError`), which every catch passes on. `launch(block, {signal})` is
Kotlin's `scope.launch`: it starts on a microtask and never leaves a rejected promise.

## What the page injects

| what | shape |
|---|---|
| clock | `() => seconds` (monotonic; usually `sched.now`) |
| VAD (Silero) | `{ feed(Int16Array) → probabilities[] (one per 512-sample window), reset() }` |
| Scribe session factory | `(multilang, onMessage) → { connectMs, isClosed, open(signal), send(Uint8Array), commit(), close() }`. URL: `ScribeProtocol.buildUrl(pack.models.stt, pack.models.sttKeyterms, multilang, pack.micRate)`; send `ScribeProtocol.chunkMessage(bytes)`, commit with `chunkMessage(empty, true)`; hand every JSON message to `onMessage`. A page's WebSocket cannot send the `xi-api-key` header, so each session carries a single-use token in its URL instead (`web/scribe.js`: `TokenPool`, `scribeFactory`) |
| speaker | `{ play(AsyncIterable<Int16Array>, signal) → Promise<boolean>, stop() }`; true = played to the end |
| TTS | `{ voiceId, model, stream(text, signal) → AsyncIterable<Int16Array> }` at `pack.voiceRate` |
| clip store | `{ get(path) → Int16Array or null, set(path, pcm), keys(), delete(path) }`, synchronous (`MemoryClipStore`; load saved clips into it at start). Paths are `<voice>/<model>/<key>_<n>_<text hash>.pcm`: a line reworded in the pack is made again and the old file dropped |
| wake word (asleep) | `{ feed(frame) → a score when it fires on this 10 ms frame, else null, reset() }` (`web/wake.js` adapts the openWakeWord detector) |
| his other devices (spec L-040; only a server that runs them all has them, a page has none) | `mayWake(wake) → true, or false when another device answers` (the audio is kept meanwhile; it fails: she wakes); `others() → the engines of his other devices`, whose open work the judge sees here and "ruko" stops (`TaskList.everywhere`); `elsewhere() → the engine he is talking with now, or null`: asleep here, what waits to be told goes there (`Reporter.take`), and so does each `answer` card |
| judge | `{ lastError, judge(ctx, signal) → Verdict or null, find(lines, words, signal) → places or null, long({ now, before, piece }, signal) → { is, ending } or null, report(facts, signal) → string or null }`. Build each call with `judgeRequest(pack, ctx)` / `findRequest(pack, lines, words)` / `longRequest(pack, ask)` / `reportRequest(pack, facts)` → `{ model, maxTokens, system, user, schema, effort, thinking }` (one Messages call, system cached, thinking off, the schema as the output format); read the answer with `Verdict.parse(text, ms, tokens)`, `parseFound(text, n)`, `parseLong(text)`, `parseReportSay(text)`; count with `meter.llm({in, out, cache_read, cache_write}, ms)` (ms 0 for reports). A check button can send "Reply with: OK" with 8 max tokens (the agent's `ping`). `judgeRequest` also returns `line`, the judged words: `web/judge.js` hands them in the request options to a client that declares `takesLine` (Chetana's brain look-alike), never to the SDK (spec L-019) |
| executor (no brain) | `PretendExecutor`, or `{ run(command, signal) → Promise<boolean>, cancel() → boolean }` |
| brain link | `new BrainLink({ url, getToken, clientId, deviceName, connectS: pack.brain.timing.brainConnectS, WebSocket, scheduler })`; `getToken()` is called for every task (null or "" = signed out), then `taskList.setLink(link)`. A card the page shows: `needsYou(title, open, { id?, requestId? })`, requestId = the brain frame's `request_id`, so the right one of several running tasks is marked (spec L-021) |
| quick actions (brain mode) | `new QuickActionsFeed({ fetch, httpUrl, getToken, setRepeat, clearRepeat })`, `start()` / `stop()` / `refresh()` at a new sign-in; give the conductor `quickActions: () => feed.text` so the judge sees the brain's list (spec L-020) |
| word list (brain mode) | `new WordsFeed({ … })`, the same five; the session factory's third argument `withWords` says whether to use it (`terms(own)` as key words, `context` as `previous_text` of the first sound message); give the conductor `correct: text => feed.correct(text)` (spec L-031) |
| storage | `{ getItem, setItem, removeItem? }` for `LiveMeter`, `LiveStore`, `LiveEchoCheck` (localStorage works; keys `nandi.live.*`; it holds about 5 MB, so keep `keep_days` short or pass a bigger store) |

Frames are `Int16Array`, 10 ms at 16 kHz, and a fresh array for every frame: the gate keeps the
last 600 ms of them for the pre-roll.

## Wiring (as the Android engine does)

```js
const voice = new LiveVoice({ speaker, tts, clips, meter, echoTailS: pack.timing.echoTailS, clock })
const gate = new LiveGate({ vad, prerollMs: pack.timing.prerollMs, hangMs: pack.timing.hangMs, echoTailS: pack.timing.echoTailS, clock })
const conductor = new Conductor({ voice, judge, executor, store, bus, meter, pack, scheduler: sched, setHang: ms => gate.setHang(ms), clock, signal })
voice.onChange = (on) => { gate.setBotActive(on); conductor.onVoiceChange(on) }
voice.onSaid = (text, how) => conductor.onSaid(text, how)
const ears = new LiveEars({ meter, timing: pack.timing, scheduler: sched, clock, signal, sessionFactory,
  onPartial: t => conductor.onPartial(t), onLine: l => conductor.onLine(l), onNotice: t => bus.emit('notice', { text: t }) })
// brain mode: conductor.tasks = taskList; conductor.reporter = reporter; launch(sig => taskList.run(sig), { signal })
launch(sig => conductor.run(sig), { signal }); ears.start()
// per frame (raw from the mic): const x = level.apply(raw); probabilities = vad(x); level.learn(probabilities, gate.guarding()); gate.gainDb = level.gainDb
//            meter.micFrame(); const out = gate.feed(x); if (gate.isOpen || out.end) meter.speechFrame()
//            if (out.talking != null) conductor.onUserTalking(out.talking); echo.onFrame(out.levelDb, out.talking); ears.feed(out); sched.pump()
```

Live that sleeps (the web engine, like the phone) adds `asleepEars = new AsleepEars({ word, prerollMs:
pack.timing.wakePrerollMs, ownVoiceTailS: pack.timing.ownVoiceTailS, clock })` and `sleeper = new Sleeper({
conductor, gate, ears, asleepEars, voice, clips: k => clips.pick(k), store, meter, bus, feedAwake, reporter,
scheduler, signal, onFirstWake, wakeOutcomeS: pack.timing.wakeOutcomeS })` (it sets `conductor.sleeper`), then
`await sleeper.startAsleep()` instead of `ears.start()`. Per frame, while `asleepEars.asleep`, the frame goes
only to `asleepEars.feed(frame, voice.speaking)`; a wake it returns goes to `sleeper.wake(w)`, which replays
the kept audio through `feedAwake` (the gate path above). Buttons: `sleeper.wake(sleeper.wakeNow('tap'))`,
`sleeper.sleep('tap')`.

**How sure it is that he spoke** (spec L-028; only with a voice check, `conductor.voiceGate`): surely him → everything;
surely someone else → dropped; between the two, with her name or in an open conversation → harmless things only, for
the rest she asks him to say it again, closer (with a brain that offers `unsure_voice`; with an older one such a line is
dropped, as before). The brain gets `speaker: { verdict: "unsure" }` with such a command and
holds the tools to the same rule. `deps.keepClip(id, line)` gets the recording (`line.raw`, as the mic gave it) of
lines that are surely his.

## Bus events (what the panel reads)

`bus.subscribe(fn)` gets flat events `{ kind, seq, ts, ...data }`, the same shape the PC service
sends, so each one can go straight into `liveReduce` in `../live.js`:

| kind | data |
|---|---|
| `state` | `{ mode, speaking, command, draft, asleep }` |
| `sleep` | `{ asleep, reason, score?, wakes? }`: Live fell asleep (reason start / rule / asked / then / idle / card / call / tap / moved …) or woke (word / tap / shortcut / call …). `asleep: true` while she sleeps already: the wake word was heard and is not for this device (spec L-036, L-040) |
| `call` | `{ state }`, state = ringing / on / '' (over): a call on this device (spec L-034; `engine.callState`), also in `hello_ok.call` |
| `partial` | `{ text }` |
| `said` | `{ text, how }`, how = voice / clip / error |
| `line` | `{ id, text, lang, mode, stt_ms, to, what, source, conf?, llm_ms?, tokens?, say?, command?, risk?, quick?, effort?, since?, db?, gain?, sure?, unclear?, pieces?, unsure?, garbled?, load?, back? }` (from `db` on: how it was heard, spec L-028); `to: "echo"` clears the partial; `since`: seconds since Nandi last spoke; `source: "learned"`: he had corrected that sentence before (spec L-035); `back`: the ids of the lines she had left out that were done with this one (spec L-037); `what: "nothing done"`: for her, but there was neither work nor an answer in it; `quick` names the quick action that went to the brain ('' = none, spec L-020 and L-022); `effort` is the judge's level for a command, quick / auto / deep (spec L-021) |
| `task` | `{ id, text, words, status, step, answer, shown, error, told }` |
| `link` | `{ state, why }`, state = none / ok / down / refused |
| `door` | `{ on }`: he can answer cards by voice here — the brain has the voice door and this Live has voice ID (spec L-013; sent by `web/engine.js`, also in `hello_ok.door`) |
| `pc_mode` | `{ on, why }`: the PC agent mode went on or off (asked / button / idle / sleep / off; spec L-024), also in `hello_ok.pc_mode` |
| `notice` | `{ text }` |
| `label`, `command` | extra detail (`liveReduce` ignores them) |

`state` and `partial` (and any `level` / `meter`) are not kept in `bus.history`. The core does not
make `listening {on}` or the `{type: hello_ok | control | error}` messages: the adapter that owns the
microphone and the sign-in sends those to `liveReduce` itself. The page's engine (`web/engine.js`) also
sends `hello_ok.asleep` (so a page that opens later knows), and `{ kind: level, db, open }` at most every
120 ms while awake (Kotlin's level bar): straight to its listeners, never through the bus, and
`liveReduce` ignores it so the panel does not re-render for it (`client.onLevel(fn)` in `../live.js`).
