# Live conversation pack

`conversation-pack.json` is copied unchanged from the Nandi Android app
(`app/src/main/assets/live/conversation-pack.json` on its `development` branch, last changed in commit a1100b0), so the
web and the phone run the same pack. Pack version 3: version 2 plus the `brain` section and the `sleep`
section (the sleep words and fillers, the sleep timings and thresholds, the goodnight and "should I sleep?"
quick lines, and the judge's instructions and schemas for a device that can sleep).

Where it comes from: the agent repo `shunn-labs/Nandi_Conversation_Agent` writes the pack
(`pack/conversation-pack.json`, commit bbe1d0d on `feature/sleep-words`: pack hash 89eccf64141a). The phone
changed one line, and this copy keeps it: the goodnight line `clips.sleep` drops the Pi's "clap twice", because
neither the phone nor the web listens for a clap:

    "Okay sir, मैं सो रहा हूँ। ज़रूरत हो तो मेरा नाम लीजिए।"

So the `hash` field inside the file (89eccf64141a, the one Live shows) is still the agent's, while a hash of
this file's content, worked out the agent's way, gives 78d4f3a2932b. The `clap` section is in the file but
unused here (the sleep judge's `sleep.addendum` text still mentions a clap; it is the Pi's wording and harmless).

It holds the models, prices, timings, thresholds, word lists, quick lines and the judge's instructions. The
core in `src/lib/live/` reads every number from it (`pack.js`); nothing is tuned in this repo. A version 2 pack
still loads: no `sleep` section means Live never sleeps, and the sleep timings fall back to the Pi's defaults.

**To retune:** change it in the agent repo and run `bin/live pack` there, copy it into the Android app, then
copy the Android app's `app/src/main/assets/live/conversation-pack.json` here and the agent's
`pack/rule-cases.json` to `src/lib/live/test/rule-cases.json` (the current one is agent bbe1d0d's with one test sentence changed for this public repo: a person's name in "say bye to … for me" became "Mummy"; every expected value is unchanged).
`rules.test.js` runs every rule case and `pack.test.js` checks the hash string, so `npm test` shows at once
whether the logic still agrees with the new pack.

The logic is ported by hand from the Android app's Kotlin core, itself a port of the agent's Python
(under `nandi_live/` in the agent repo):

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
