# Live conversation pack

`conversation-pack.json` is copied unchanged from the agent repo `shunn-labs/Nandi_Conversation_Agent`
(`pack/conversation-pack.json` on `development`, last changed in commit 77151da, merged with PR #7
`feature/pack-brain`): pack hash 124695894863, pack version 2, plus the additive `brain` section: the
brain-mode judge instructions and schema, the report prompt and schema, the needs-you lines and the task
timings. The Android app carries the same file.

It holds the models, prices, timings, thresholds, word lists, quick lines and the judge's instructions. The
core in `src/lib/live/` reads every number from it (`pack.js`); nothing is tuned in this repo.

**To retune:** change it in the agent repo and run `bin/live pack` there. Then copy
`pack/conversation-pack.json` here and `pack/rule-cases.json` to `src/lib/live/test/rule-cases.json`.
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

The agent's tests come along one for one (`*.test.js` next to each module).
