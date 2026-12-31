# Live conversation pack

`conversation-pack.json` holds the models, prices, timings, thresholds, word lists, quick lines and the
judge's instructions. The core in `src/lib/live/` reads every number from it (`pack.js`); nothing is tuned in
the code. The same pack runs on the web, the desktop app (which loads this web app), the Android app and the
Pi.

**The web leads.** A change to Live is made and tested here first, then carried into the reference repo
`shunn-labs/Nandi_Chetana`, folder `spec/`: the canonical pack, the shared test cases, a state
diagram, one change card per change (`spec/changes/L-NNN-*.md`) and a ledger of which device has which change.
The Android and Pi copies are ported from there later. `spec.lock.json` (next to the pack) says which change
cards this copy has, its pack stamp, and the reference repo commit that `spec/` was last equal to.

**The stamp** (the `hash` field) is worked out from the file's exact text, the same way in every copy
(`src/lib/live/test/packStamp.js`). `pack.test.js` recomputes it, so a pack edited without re-stamping fails.

**To change the pack:** edit `conversation-pack.json` (keep its layout: one-space indent, keys in place), then
run `node scripts/live-pack-stamp.mjs`, which writes the new stamp into the pack and `spec.lock.json`, and
`npm test`. Then carry the change into the reference repo.

Version history:
- **3** (2026-12-11): the `sleep` section (sleep words and fillers, timings and thresholds, the goodnight and
  "should I sleep?" lines, the judge's instructions and schemas for a device that can sleep). The goodnight
  line has no "clap twice": neither the phone nor the web listens for a clap. The `clap` section is unused here.
- **4** (2026-12-14): the brain-mode verdict gains `risk` (low/high) with its instruction and examples, and
  `words.risky` (call, send, delete, pay, shut down…) forces high: a low-risk command goes to the brain at once
  (`timing.hold_low_s`), a risky one keeps the hold for "ruko" (`timing.hold_s`). `brain.timing.link_ping_s`,
  `link_pong_s`, `link_fresh_s`, `link_check_s`: the one brain link kept open while Live is awake is checked
  with a ping when quiet, and before a task when nothing came from the brain for a while.
- **5** (2026-12-14): `persona` (the text of Nandi's one personality, the same words as the brain's spoken
  rules; `voice_tags`; `recent_chat_lines`), in every judge, report and tidy prompt instead of "Jarvis… sir";
  example lines rewritten (no "sir"); `clips` with 6 to 12 versions each, none saying the wake word;
  `timing.ack_burst_s` and `thresholds.ack_repeat_lines` (fewer acks); `brain.needs_you` without "sir".
- **6** (2026-12-14): the judge's live-data rule for a build without the brain no longer says "this test
  build cannot reach"; it now names its condition (the context does not show "brain: connected"), and the brain
  part no longer needs the sentence that overrode it (spec L-009).
- **7** (2026-12-14): the `long_plan` kind in every judge prompt says that a line already naming what to do
  and where ("add … to my pending task sheet", "send this to Rahul") is a quick_command, however long. The
  dictation hand-off to the brain starts with his own opening words (`dictationHandoff` in `conductor.js`)
  instead of a fixed "Save this plan in my notes" (spec L-010).
- **8** (2026-12-16): `voice_id` (`follow_s`, `refuse_every_s`, `min_speech_s`) and the `not_owner` lines: with
  voice ID only the owner's voice acts (spec L-011).
- **9** (2026-12-17): short reports: `brain.report_verbatim_max_words` and `brain.timing.report_hold_open_s`, and
  the report prompt's word limit; results that worked are told together, nothing about what is still open.
- **10** (2026-12-18): the voice door (spec L-013). `brain.voice_door`: what Nandi says after the brain acted on
  his words (`lines`: stopped, allowed, denied, chose, which, tap_voice, tap_card and the "or" of a list, in en
  and hi), `answer_max_words` (a longer line is a new command, not an answer to a card) and `no_target_words`
  (words that never name what to stop: "stop it" stays Live's own stop). `brain.timing.door_s` (how long Live
  waits for the brain's answer before it goes on as before) and `door_follow_s` (after "which one?", how long
  his next line may just name it). A pack without them loads with no voice door.
- **11** (2026-12-18): dictation ends when he says so (spec L-014). `thresholds.dictation_end_max_words` 5 → 12, with
  `words.dictation_end_tail`: the closers allowed around an end phrase ("please", "complete it", "note that", "for
  now", "बोलना था"), so "No, that's it. इतना ही बोलना था" and "Yeah, that's it complete. Please note that." end the
  dictation; new end phrases ("this much", "that's it for now", "aur kuch nahi"). A longer line that opens with an
  end phrase (`thresholds.dictation_ask_max_words` 20) is kept and gets the clip `end_ask` ("Is that all?"); within
  `timing.dictation_end_answer_s` (10 s) "yes" or an end word finishes, `words.more` ("more", "aur", "not yet") goes
  on. An older pack without the two lists keeps the short-line rule.
- **12** (2026-12-19): quicker turns (spec L-015). `timing.merge_s` (2.0) and `timing.merge_wait_s` (1.5): in
  brain mode a command waits when he is already talking again within `merge_s` of its end (or his next line is
  already queued); a next line that starts within `merge_s` is judged together with it, as one task with one
  ack. With nothing to join, it goes as it is `merge_wait_s` after his pause, and never later than
  `merge_s + merge_wait_s` after it began to wait. "ruko" drops it. `brain.system` (and `sleep.brain_system`)
  gain one bullet: the NEW LINE may join two pieces said with a short pause. `brain.report_system`: at most 12
  words (was 20), a task that simply worked may be just "Done." / "हो गया।", up to 30 (was 35) for a failure or
  "status?". A pack without the two timings never waits (0 = off). Not in the pack: the judge starts while
  the voice is checked, the voice's connection is opened ahead (`warmTts`, the voice server), and Live's tasks
  carry `source: "live"` so the brain keeps the spoken line to 12 words.
- **13** (2026-12-20): Dak offers (spec L-016). The brain keeps what it has for the owner in his Dak and offers
  it to ONE awake Live (`dak_offer`, through the page). `brain.dak`: `answer_max_words` (6), `yes` ("dikhao",
  "show me"…) and `later` ("baad mein", "not now"…) besides `words.yes` / `words.no`, and `more.en` / `more.hi`
  ("And {n} more in your Dak."). `brain.timing.dak_answer_s` (10: his answer after the question) and
  `dak_wait_s` (60: an offer not said by then goes back as "no_answer"). `clips.dak_later` (6 versions, English
  and Hindi): "it's in your Dak" after his no. The offer's own line and headlines come from the brain, not the
  pack. An older pack has no `brain.dak`: Live takes no offers.
- **14** (2026-12-23): cards asked aloud (spec L-017). The brain picks the one device that asks about a card and
  the words; Live says them and hands his answer over. `brain.voice_door.card_max_words` (40: a whole sentence may
  answer a card, not only a short one), `brain.timing.card_quiet_s` (0.5: the quiet a question waits for),
  `card_sleep_s` (8: a Live that woke only to ask goes back to sleep this long after it is over) and `door_s` 3 → 4
  (the brain's small model may need 2.3 s to read an unusual answer). `brain.needs_you` is said only for a brain
  without Munshi. An older pack gets the same numbers as defaults, and 3 s for `door_s`.
- **15** (2026-12-26): three roads, day 1 (spec L-018). `words.risky` loses `phone` and `whatsapp`: naming the device
  or the app is not risky by itself ("open WhatsApp on my phone" goes at once); the verbs stay (call, send, message,
  delete, pay, shut down …). Not in the pack: the `speed` event carries each finished task's own marks.
- **16** (2026-12-26): early judge, short acks (spec L-019). `timing.early_judge_ms` (300): the judge starts on a
  partial transcript that has stayed unchanged this long, before the line is final; the final line reuses that
  call when its words are the same (case and punctuation aside), else it is judged again; no final within
  `final_wait_s` + `hang_ms` drops the call. 0 = only on the final line (an older pack). The quick_command rule in
  all four judge prompts: `say` is "" or 1 to 3 words, never the command's content or his words read back; a
  risky one names its target in at most 4 words; an empty `say` plays a `clips.ok` line instead (never the same
  one twice in a row), still only for the first command of a burst. `clips.job_started` (8 versions, English and
  Hindi, each naming the screen): the long road's "your job has started" line, reserved for the ports (no code
  plays it yet). `brain.report_verbatim_max_words` 15 → 12: a brain line of 13 words or more goes through the
  report call. Not in the pack: a judge client that declares `takesLine` gets the judged words in the request
  options (Chetana's brain look-alike hands them to the brain, which prepares his memory meanwhile).
- **17** (2026-12-26): Chetana picks the quick action (spec L-020). The brain keeps a short list of one-step device
  commands it runs at once, by rule, without a model call (its quick road: open an app, the volume, media, a timer, a
  light). The brain-mode verdict gains `action` (`brain.verdict_schema` and `sleep.brain_verdict_schema`, both required):
  null, or `{tool, device, args}` with `tool` exactly as listed (`domain.tool`), `device` one of pc | phone | tab | home and
  `args` as `[{name, value}]` text pairs (structured outputs allow no free-form object). Both brain prompts get the field
  text ("7. action": only when kind is quick_command, risk is low and exactly ONE listed action does the WHOLE command
  with every required argument in his words; otherwise null) and two examples (a PC volume line with the action filled,
  a two-part "shut down the PC and lights off" with null); the brain-connected examples carry `"action":null`. The list
  itself is NOT in the pack: it changes, and the system text is cached, so the judge reads it in its user context
  (`quick_actions:` before `recent:`, `JudgeContext.quickActions`), fetched from the brain's `GET /api/live/quick-actions`
  with the login token at each Live start, every 5 min and at a new sign-in (`quickActions.js`, `QuickActionsFeed`; the
  web engine gets the brain's http base as `brain.httpUrl`). A low-risk quick_command carries the pick to the brain as
  `quick {tool, device, args, confidence}` in the query frame (`task.quick`, `ChatProtocol.query`); a risky verdict, a
  pack risky word, a question or a correction never does. The brain re-checks everything and runs it by rule ("Done." /
  "हो गया।"), or goes its normal way. An older brain ignores `quick`; a brain without the route (404) leaves the list empty.
- **18** (2026-12-26): four tasks at once, and how hard the brain should work (spec L-021). `brain.timing.max_running` (4):
  the task list hands the brain up to this many tasks at the same time over the one kept connection, each task's frames
  sorted to it by `request_id` (the brain runs up to four turns of one connection at once; an older brain still answers
  them one after another). A task in its hold waits while others run; bare "ruko" / cancel stops every running task. An
  older pack has no `max_running`: one at a time, as before. The brain-mode verdict gains `effort` (`brain.verdict_schema`
  and `sleep.brain_verdict_schema`, both required): `quick` when he asks for speed (jaldi, quickly, abhi), `deep` when he
  asks for care or calls it a big job (think deeply, achhe se socho, dhyan se, बड़ा काम), else `auto`; from his words only.
  Both brain prompts get the rule ("8. effort", after the action rule) and two examples (a quick fan, a deep report); the
  brain-connected examples carry `"effort":"auto"`. The task carries it to the brain in the query frame as `effort` (the
  brain's roads: quick = low effort, few steps, no climb; deep = the long road); '' (an older pack) = auto. Not in the
  pack: the page passes a card's `request_id` to Live, so the right one of several running tasks is marked "needs you".
- **19** (2026-12-26): a quick action only for his whole line (spec L-022). A replay of past commands showed the judge picking
  an action for a part of what was said ("open YouTube and play a song" → open YouTube) or guessing a device or a level.
  Both brain prompts get a stricter rule 7 (exactly one thing, every argument said in this line, the device he named, else
  null; "When unsure, null"), three examples, and the brain-mode verdict gains `covers` (`brain.verdict_schema` and
  `sleep.brain_verdict_schema`, required, right after `action`): `all` when that one action does everything the line says,
  `part`, or `none` with no action. The core sends the pick to the brain only on `all`; '' (an older pack) = as before. A
  command without a pick takes the brain's normal road, so nothing is lost but a few seconds.
- **20** (2026-12-26): one command after another, and the long road by the work (spec L-023).
  `brain.report_plain_max_words` (6): a command that simply worked is a plain result; several are told in one line from
  `brain.report_many` ("Both done.", "All {n} done.") without a report call, and one he talked over is not told again. An
  answer or a failure he talked over is told once more, in `brain.report_again_max_words` (8) and not before
  `brain.timing.report_again_s` (4 s). Two commands within `brain.timing.burst_s` (8 s) are a burst: their results wait for
  `report_burst_quiet_s` (3.5 s) of quiet. `thresholds.ack_max_words` (4) and `ack_risky_max_words` (7): a longer ack from
  the judge becomes a saved `ok` line. Both brain prompts: rule 8 (`effort`) says "deep" by the size of the work or his
  words, never by the number of words; a question about Nandi itself goes to the brain; the brain's own screen is a
  `device` of a quick action (`screen`, in both verdict schemas); the example acks keep to 4 words. The report prompt gets
  `told_again`. An older pack loads with all of it off.
- **21** (2026-12-27): the PC agent mode (spec L-024). `brain.pc_mode`: the word lists that switch it (`device`,
  `agent`, `start`, `stop`, and `small`, the words that may stand around them: anything else makes the line an
  ordinary one), `idle_s` (180: it ends after this long without a sentence for the PC) and `hang_ms` (500: the pause
  that ends a sentence in the mode). `clips.pc_on` and `clips.pc_off`. An older pack has no such mode.
- **22** (2026-12-29): his words about the cards on the screen (spec L-025). `screen`: four word lists (`act` 185,
  `carry` 46, `number` 104, `named` 27 words, English, Hindi and Hinglish) and `max_words` (16). A line with such a word
  goes to the brain's client control first, through the voice door, with `screen` and `only`: "close the second card",
  "screen saaf karo", "make it bigger" are done there at once, by rules, and the line is finished with a soft sound (or one
  sentence when it could not be done). Nothing in the pack decides that: the lists only say which lines are worth asking
  about, and "none" comes back in a few milliseconds. A free sentence ("the picture can go now") is read by a small model
  of the brain beside the judge; when the judge is done and the brain has an act for exactly these words (`screen: true` in
  the judge's answer), the line goes to the door once more (`judged`) instead of becoming a task. In the PC agent mode only
  a `named` word counts, because "close this window" is about the PC there. An older pack has no `screen`, and a brain that
  does not offer "screen" is never asked: both as before.
- **23** (2026-12-29): a dictated plan's title and points are written in English, whatever language he spoke
  (`brain.tidy_system`; spec L-026).
- **24** (2026-12-30): hearing him from farther away (spec L-028).
  - `audio.level` (`target_db` -26, `max_gain_db` 30, `start_db` -38): the automatic volume (`level.js`), before the speech
    gate. `models.stt_languages` (`hi`, `en`, `bn`; the first is the main one): the transcriber no longer guesses among all
    languages, and gives each word's certainty.
  - `timing.join_wait_s` (1.6) with `unfinished_last` and `unfinished_open` (word lists): a line that ends in the middle of a
    thought ("and", "then", "और", "फिर", a dash …) waits that long for the rest before it is judged; both halves are then one line.
  - `voice_id.unsure_min` (0.3) and `unsure_conf` (0.7): a line too short to know the voice, or just under the voice check's
    limit, is no longer dropped when it has her name or a conversation is open. `harmless` in both verdict schemas (with a
    rule in both brain prompts): such a line may switch the lights, change what a screen shows, put her to sleep. For the
    rest she asks once: `clips.closer` ("Say that once more, a bit closer?"), at most every `timing.closer_every_s` (20) s
    unless he said her name.
  - `thresholds.heard_min` (-1.1): a line whose words the transcriber was this unsure of counts as misheard; the same rule.
  An older pack has none of these fields: everything as before.
- **25** (2026-12-30): several things in one line, and sleep without asking (spec L-029); whose voice a short line was (spec L-030).
  - Both brain verdict schemas: `parts` (how many commands the line gives, written before the first one), `more` (up to three
    further commands or questions, each with its own `after`, `risk`, `harmless`, `action`, `covers` and `effort`) and `then` (what
    the line asks of Nandi itself: `pc_on`, `pc_off`, on a device that can sleep also `sleep`). New kinds `pc_on` and `pc_off`. `more`
    has one flat shape on purpose: a choice between two shapes made every answer a quarter of a second slower. `then_sleep` stays
    only in the test build's schema (`sleep.verdict_schema`).
  - `brain.system`: section 9 for these fields, "decide `to` first", "a line that makes no sense is unclear", and commands in the
    first person ("my room"). `sleep.brain_addendum` (new) is the sleep part of `sleep.brain_system`; `sleep.addendum` is the test
    build's. `judge.max_tokens` 600.
  - `clips.sleep`: short goodbyes, none of them a question. `clips.sleep_ask`, `timing.sleep_confirm_s` and
    `thresholds.sleep_answer_max_words` are read by no web engine any more; ports that still ask keep them.
  - `timing.idle_sleep_min` (5; 0 = never) and `timing.sleep_wait_s` (8.0): by itself after quiet minutes; how long "…, then sleep"
    waits for the results. `words.sleep_phrases` and `brain.pc_mode.small` got more of what he says.
  - `voice_id.short_his` (0.5) and `short_not` (0.12): the voice check's number for a line too short to be sure of it.
  An older pack has none of these fields: one command per line, no sleep by itself.

`src/lib/live/test/rule-cases.json` is the reference repo's rule cases (`spec/cases/rule-cases.json`);
`rules.test.js` runs every one.

The code started as a hand port of the Android app's Kotlin core, itself a port of the reference repo's
Python (under `nandi_live/`). The modules still line up one for one, which keeps porting a change easy:

| Python (agent) | Kotlin (Android) | here |
|---|---|---|
| `mind/modes.py` | `Conductor.kt` | `conductor.js` |
| `act/brain.py` | `TaskList.kt` | `tasks.js` |
| `mouth/report.py` | `Reporter.kt` | `reporter.js` |
| `echocheck.py` | `LiveEchoCheck.kt` | `echoCheck.js` |
| `ears/gate.py`, `ears/scribe.py` | `LiveGate.kt`, `LiveEars.kt` | `gate.js`, `ears.js` |
| `mind/sleep.py` | `Sleeper.kt` | `sleeper.js` |
| `ears/asleep.py` | `AsleepEars.kt` | `asleepEars.js` |
| `mouth/chime.py` | `LiveChimes.kt` | `chimes.js` |

The agent's tests come along one for one (`*.test.js` next to each module); the sleep tests follow the
phone's `ConductorSleepTest`, `SleeperTest` and `AsleepEarsTest`. The double clap of the Pi is left out, as on
the phone.
