// "Run test lines" beyond LiveEarsTest's scoring test: the report's exact text, and a transcriber that
// fails (the line is still judged, as "(nothing heard)").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveMeter } from './meter.js'
import { LiveStore } from './store.js'
import { LiveTestRun, TestLine, TestResult, TestRow } from './testRun.js'
import { FakeJudge, MemoryStorage, pack, runTest } from './test/testRig.js'

test('the_report_reads_like_the_kotlin_one', () => {
  const res = new TestResult(1, 2, 410, 880, 300, 0.00123456, [
    new TestRow('01_nandi', 'nandi', 'nandi', 'quick_command', 0.95, 'Nandi, lights off', 400, 900, true),
    new TestRow('02_person', 'person', 'nandi', 'question', 1, 'Rahul aa jana', 420, 860, false),
    new TestRow('03_quiet', 'person', 'skip', 'filler / one word', null, 'hmm', 0, null, true),
  ])
  assert.equal(res.report(),
    '✓ 01_nandi  expected nandi  → nandi   quick_command  conf 0.95  heard: Nandi, lights off\n' +
    '✗ 02_person  expected person → nandi   question       conf 1.0   heard: Rahul aa jana\n' +
    '✓ 03_quiet  expected person → skip    filler / one word conf None  heard: hmm\n' +
    '\nright 1/2 · median text 410 ms · median judge 880 ms · connect 300 ms · $0.0012\n')
  assert.equal(res.pct, 50)
  assert.equal(new TestResult(0, 0, null, null, null, 0, []).pct, null)
})

test('a_transcriber_failure_is_a_notice_and_the_line_is_still_judged', () => runTest(async (s) => {
  const factory = () => ({
    connectMs: 0,
    isClosed: true,
    async open() { throw new Error('HTTP 401') },
    async send() {},
    async commit() {},
    async close() {},
  })
  const judge = new FakeJudge(() => null)                         // "unclear", 0.2
  const rows = []
  const res = await s.drive(LiveTestRun.run([new TestLine('09_room', 'person', new Int16Array(1600))], pack, judge,
    new LiveMeter({ prices: pack.prices }), new LiveStore({ storage: new MemoryStorage() }), factory,
    { clock: s.clock, scheduler: s.sched, progress: (r) => { rows.push(r) } }))
  assert.equal(judge.calls[0].line, '(nothing heard)')
  assert.deepEqual([res.rows[0].decided, res.rows[0].heard, res.rows[0].conf, res.rows[0].ok], ['unclear', '', 0.2, true])
  assert.equal(rows.length, 1)
}))
