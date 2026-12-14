# Live conversation pack

`conversation-pack.json` holds the models, prices, timings, thresholds, word lists, quick lines and the
judge's instructions. The core in `src/lib/live/` reads every number from it (`pack.js`); nothing is tuned in
the code. The same pack runs on the web, the desktop app (which loads this web app), the Android app and the
Pi.

**The web leads.** A change to Live is made and tested here first, then carried into the reference repo
`shunn-labs/Nandi_Conversation_Agent`, folder `spec/`: the canonical pack, the shared test cases, a state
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
