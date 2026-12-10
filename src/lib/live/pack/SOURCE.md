# Live conversation pack

`conversation-pack.json` is copied unchanged from the agent repo
`shunn-labs/Nandi_Conversation_Agent` (`pack/conversation-pack.json`, commit 77151da on
`feature/pack-brain`, PR #7 into development; pack hash 124695894863, pack version 2 plus the
additive `brain` section: the brain-mode judge instructions and schema, the report prompt and
schema, the needs-you lines and the task timings). It holds the models, prices, timings,
thresholds, word lists, quick lines and the judge's instructions; the Kotlin port in
`core/live/` reads every number from it. Tune in the agent repo, run `bin/live pack` there, then
copy the file here (and `pack/rule-cases.json` to `core/src/test/resources/live/`, which
`LiveRulesTest` checks). The logic itself (mind/modes.py → Conductor.kt, act/brain.py →
TaskList.kt, mouth/report.py → Reporter.kt, echocheck.py → LiveEchoCheck.kt) is ported by hand,
with the agent's tests copied into ConductorTest, ConductorBrainTest, TaskListTest, ReporterTest
and LiveEchoCheckTest.
