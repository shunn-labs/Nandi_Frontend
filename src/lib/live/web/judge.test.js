// Claude as the judge (the app's ClaudeJudge): the exact Messages request handed to the SDK client.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CancelledError } from '../scheduler.js'
import { JudgeContext, judgeRequest } from '../types.js'
import { ClaudeJudge, MAX_RETRIES, TIMEOUT_MS, WARM_AFTER_S, errorText, messageParams, textOf, usageOf } from './judge.js'
import { FakeClaude, message, pack } from './test/fakes.js'

function meter() {
  const calls = []
  return { calls, llm: (u, ms) => calls.push([u, ms]) }
}

const ctx = new JudgeContext({ mode: 'listening', line: 'Nandi, turn off the lights.' })
const brainCtx = new JudgeContext({ mode: 'listening', line: 'Nandi, status?', tasks: 'none open' })

test('judge: one line → the exact request, and the verdict', async () => {
  const fake = new FakeClaude(() => message('{"to":"nandi","kind":"quick_command","confidence":0.93,"say":"","command":"turn off the lights","lang":"en"}'))
  const m = meter()
  let t = 5
  const judge = new ClaudeJudge({ apiKey: 'unused', pack, meter: m, client: fake, now: () => (t += 0.4) })
  const ctl = new AbortController()
  const v = await judge.judge(ctx, ctl.signal)

  assert.equal(fake.calls.length, 1)
  const { params, options } = fake.calls[0]
  assert.deepEqual(params, {
    model: 'claude-haiku-5-5',
    max_tokens: 600,
    system: [{ type: 'text', text: pack.judge.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content:
      'mode: listening\nnandi_last_spoke: never\ncommand_running: no\nrecent:\n(nothing)\nNEW LINE: "Nandi, turn off the lights."' }],
    thinking: { type: 'disabled' },
    output_config: { effort: 'low', format: { type: 'json_schema', schema: pack.judge.verdictSchema } },
  })
  assert.deepEqual(Object.keys(params), ['model', 'max_tokens', 'system', 'messages', 'thinking', 'output_config'])
  assert.equal(params.system[0].text.length, 7859)                // pack v7: +216 (a command naming where is not dictation); v16: +86 (the quick_command rule)
  assert.equal(options.signal, ctl.signal)

  assert.equal(v.to, 'nandi')
  assert.equal(v.kind, 'quick_command')
  assert.equal(v.command, 'turn off the lights')
  assert.equal(Math.round(v.ms), 400)
  const usage = { in: 900, out: 40, cache_read: 800, cache_write: 0 }
  assert.deepEqual(v.tokens, usage)
  assert.equal(m.calls.length, 1)
  assert.deepEqual(m.calls[0][0], usage)
  assert.equal(Math.round(m.calls[0][1]), 400)
})

test('a brain look-alike that takes the line gets the judged words in the options', async () => {
  // spec L-019: Chetana's judge goes through the brain, which prepares his memory for these words meanwhile. The
  // words travel in the request OPTIONS (the Messages body is unchanged: the real SDK would reject an extra field),
  // only for a judge call, and only to a client that says so (takesLine).
  const answer = () => message('{"to":"nandi","kind":"quick_command","confidence":0.93,"say":"","command":"turn off the lights","lang":"en"}')
  const fake = new FakeClaude(answer)
  fake.takesLine = true
  const judge = new ClaudeJudge({ apiKey: 'unused', pack, meter: meter(), client: fake })
  const ctl = new AbortController()
  const v = await judge.judge(ctx, ctl.signal)
  assert.equal(v.command, 'turn off the lights')
  assert.deepEqual(fake.calls[0].options, { signal: ctl.signal, line: 'Nandi, turn off the lights.' })
  assert.deepEqual(Object.keys(fake.calls[0].params), ['model', 'max_tokens', 'system', 'messages', 'thinking', 'output_config'])
  assert.equal(fake.calls[0].params.messages[0].content, ctx.render())
  await judge.judge(brainCtx)
  assert.deepEqual(fake.calls[1].options, { line: 'Nandi, status?' }, 'no signal: the line alone')
  await judge.long({ now: 'telling', piece: 'pack the bag' })
  await judge.report({ finished: [] })
  await judge.ping()
  assert.equal(fake.calls.length, 5)
  for (const c of fake.calls.slice(2)) assert.equal(c.options, undefined, 'long, report and ping carry no line')

  // spec L-025: the same client says that the brain can do his words on the screen; only the boolean true counts
  assert.equal(v.screen, false)
  fake.answer = () => ({ ...answer(), screen: true })
  assert.equal((await judge.judge(ctx)).screen, true)
  fake.answer = () => ({ ...answer(), screen: 'yes' })
  assert.equal((await judge.judge(ctx)).screen, false)

  const plain = new FakeClaude(answer)                            // the SDK path: never a line
  await new ClaudeJudge({ apiKey: 'unused', pack, meter: meter(), client: plain }).judge(ctx, ctl.signal)
  assert.deepEqual(plain.calls[0].options, { signal: ctl.signal })
  const notTrue = new FakeClaude(answer)
  notTrue.takesLine = 'yes'                                       // only the boolean true counts
  await new ClaudeJudge({ apiKey: 'unused', pack, meter: meter(), client: notTrue }).judge(ctx)
  assert.equal(notTrue.calls[0].options, undefined)
})

test('brain mode: the brain instructions and schema', async () => {
  const fake = new FakeClaude(() => message('{"to":"nandi","kind":"question","confidence":0.9,"say":"","command":"status","lang":"en"}'))
  await new ClaudeJudge({ apiKey: 'unused', pack, meter: meter(), client: fake }).judge(brainCtx)
  const p = fake.calls[0].params
  assert.equal(p.system[0].text, pack.brain.system)
  assert.equal(p.output_config.format.schema, pack.brain.verdictSchema)
  assert.ok(p.messages[0].content.includes('brain: connected\ntasks: none open\n'))
  assert.equal(fake.calls[0].options, undefined, 'no signal, no request options')
})

test('warm: the request of a line with an answer of one token; only for a client that wants it, after a quiet while (spec L-031)', async () => {
  let t = 1000
  const answer = () => message('{"to":"nandi","kind":"chat","confidence":0.9,"say":"","command":"","lang":"en"}', { usage: { cache_read_input_tokens: 0, cache_creation_input_tokens: 13000 } })
  const fake = new FakeClaude(answer)
  fake.warms = true
  const m = meter()
  const judge = new ClaudeJudge({ apiKey: 'unused', pack, meter: m, client: fake, now: () => t })
  const nothing = new JudgeContext({ mode: 'talking', line: '', tasks: 'none' })
  assert.equal(await judge.warm(nothing), true)
  const { params, options } = fake.calls[0]
  assert.equal(params.max_tokens, 1)
  const his = messageParams(judgeRequest(pack, brainCtx))
  assert.deepEqual([params.model, params.system, params.output_config], [his.model, his.system, his.output_config], 'as his line will send them')
  assert.equal(options, undefined)
  assert.deepEqual([m.calls.length, m.calls[0][0].cache_write, m.calls[0][1]], [1, 13000, 0], 'counted as cost, not as a speed')

  t += WARM_AFTER_S - 1
  assert.equal(await judge.warm(nothing), false, 'woken twice in a row: still loaded')
  await judge.judge(brainCtx)
  t += WARM_AFTER_S - 1
  assert.equal(await judge.warm(nothing), false, 'he just talked with her')
  t += 2
  assert.equal(await judge.warm(nothing), true)
  assert.equal(fake.calls.length, 3)

  t += WARM_AFTER_S
  fake.answer = () => { throw new Error('HTTP 503') }
  assert.equal(await judge.warm(nothing), true, 'a failure is nobody\'s business: his line tells it if it lasts')
  assert.equal(judge.lastError, '')

  for (const warms of [undefined, 'yes']) {                       // the SDK path, an older server
    const plain = new FakeClaude(answer)
    plain.warms = warms
    assert.equal(await new ClaudeJudge({ apiKey: 'unused', pack, meter: meter(), client: plain }).warm(nothing), false)
    assert.equal(plain.calls.length, 0)
  }
})

test('report: its own instructions, schemas and token limits', async () => {
  const fake = new FakeClaude(() => message('{"say":"  Both are done, sir.  "}'))
  const m = meter()
  const judge = new ClaudeJudge({ apiKey: 'unused', pack, meter: m, client: fake })

  const facts = { finished: [{ task: 'lights off', ok: true }] }
  const said = await judge.report(facts)
  assert.deepEqual(fake.calls[0].params, {
    model: 'claude-haiku-5-5',
    max_tokens: 400,
    system: [{ type: 'text', text: pack.brain.reportSystem, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: '{\n "finished": [\n  {\n   "task": "lights off",\n   "ok": true\n  }\n ]\n}' }],
    thinking: { type: 'disabled' },
    output_config: { effort: 'low', format: { type: 'json_schema', schema: { type: 'object', properties: { say: { type: 'string' } }, required: ['say'], additionalProperties: false } } },
  })
  assert.equal(said, 'Both are done, sir.')
  assert.deepEqual(m.calls.map(c => c[1]), [0], 'a report does not count toward the judge speed')
})

test('the client is made once, from the key, for a browser, with 15 s and one retry', async () => {
  const made = []
  class FakeAnthropic {
    constructor(opts) {
      made.push(opts)
      this.messages = { create: async () => message('{"to":"person","kind":"chat","confidence":0.8,"say":"","command":"","lang":"en"}') }
    }
  }
  let loads = 0
  const judge = new ClaudeJudge({ apiKey: 'sk-ant-test', pack, meter: meter(), loadSdk: async () => { loads++; return FakeAnthropic } })
  await judge.judge(ctx)
  await judge.judge(ctx)
  assert.equal(loads, 1)
  assert.deepEqual(made, [{ apiKey: 'sk-ant-test', dangerouslyAllowBrowser: true, timeout: 15000, maxRetries: 1 }])
  assert.equal(TIMEOUT_MS, 15000)
  assert.equal(MAX_RETRIES, 1)
})

test('a refusal, bad JSON and an API error are null with the reason in lastError', async () => {
  const refusal = new ClaudeJudge({ apiKey: 'x', pack, meter: meter(), client: new FakeClaude(() => message('', { stop: 'refusal' })) })
  assert.equal(await refusal.judge(ctx), null)
  assert.equal(refusal.lastError, 'refusal')
  assert.equal(refusal.down, false)

  const bad = new ClaudeJudge({ apiKey: 'x', pack, meter: meter(), client: new FakeClaude(() => message('not json')) })
  assert.equal(await bad.judge(ctx), null)
  assert.equal(bad.lastError, 'bad JSON from the judge')
  assert.equal(bad.down, false)

  class AuthenticationError extends Error {
    constructor(msg) { super(msg); this.name = 'AuthenticationError' }
  }
  const m = meter()
  const failing = new ClaudeJudge({ apiKey: 'x', pack, meter: m, client: new FakeClaude(() => { throw new AuthenticationError('401 invalid x-api-key') }) })
  assert.equal(await failing.judge(ctx), null)
  assert.equal(failing.lastError, 'AuthenticationError: 401 invalid x-api-key')
  assert.equal(failing.down, true)                                // spec L-043: no answer at all
  assert.equal(await failing.long({ now: 'telling', piece: 'a' }), null)
  assert.equal(await failing.report({}), null)
  assert.equal(m.calls.length, 0, 'nothing metered for a failed call')
})

test('a stop cancels the call: it rejects as a cancel, not a null verdict', async () => {
  let seen = null
  const fake = { messages: { create: (params, { signal }) => {
    seen = signal
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('Request was aborted.')), { once: true }))
  } } }
  const judge = new ClaudeJudge({ apiKey: 'x', pack, meter: meter(), client: fake })
  const ctl = new AbortController()
  const p = judge.judge(ctx, ctl.signal)
  await new Promise(r => setImmediate(r))
  ctl.abort(new CancelledError('stopped'))
  await assert.rejects(p, { name: 'AbortError', message: 'stopped' })
  assert.equal(seen, ctl.signal)
  assert.equal(judge.lastError, '')
})

test('Test keys: an 8-token "OK" ping', async () => {
  const fake = new FakeClaude(() => message(' OK\n'))
  const judge = new ClaudeJudge({ apiKey: 'x', pack, meter: meter(), client: fake })
  assert.deepEqual(await judge.ping(), [true, 'OK'])
  assert.deepEqual(fake.calls[0].params, {
    model: 'claude-haiku-5-5',
    max_tokens: 8,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: 'Reply with: OK' }],
  })
  const failing = new ClaudeJudge({ apiKey: 'x', pack, meter: meter(), client: new FakeClaude(() => { throw new TypeError('Failed to fetch') }) })
  assert.deepEqual(await failing.ping(), [false, 'TypeError: Failed to fetch'])
})

test('helpers: the first text block, usage with missing fields, error names', () => {
  assert.equal(textOf({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'hi' }] }), 'hi')
  assert.equal(textOf(null), '')
  assert.deepEqual(usageOf({ usage: { input_tokens: 3 } }), { in: 3, out: 0, cache_read: 0, cache_write: 0 })
  assert.equal(errorText('boom'), 'Error: boom')
  assert.deepEqual(messageParams({ model: 'm', maxTokens: 1, system: 's', user: 'u', schema: {}, effort: 'low', thinking: 'disabled' }).messages,
    [{ role: 'user', content: 'u' }])
})

test('find: which of the lines that were left out he means (spec L-037)', async () => {
  const lines = [{ text: 'turn on the lamp', ago: 1200, other: false }, { text: 'news at nine', ago: 62, other: true }, { text: 'show me the camera', ago: 3, other: false }]
  const HE = 'Nandi, do what I said about the lamp'
  const answers = ['{"about":"the lamp","asks":[1,3],"lines":[1]}', '{"lines":[3,1,1,7,0]}', '{"lines":[]}', '{"line":1}', 'no', '{"lines":["1"]}']
  const wants = [[0], [0, 2], [], null, null, []]
  const fake = new FakeClaude(() => message(answers[fake.calls.length - 1]))
  const m = meter()
  const judge = new ClaudeJudge({ apiKey: 'unused', pack, meter: m, client: fake })
  for (const want of wants) assert.deepEqual(await judge.find(lines, HE, new AbortController().signal), want)
  assert.equal(m.calls.length, wants.length)
  const { params } = fake.calls[0]
  assert.deepEqual([params.system[0].text, params.max_tokens, params.output_config.format.schema],
    [pack.judge.find.system, pack.judge.find.maxTokens, pack.judge.find.schema])
  assert.equal(params.messages[0].content, 'Lines that were left out:\n1. [20 min ago] "turn on the lamp"\n' +
    '2. [62 s ago, maybe not his voice] "news at nine"\n3. [just now] "show me the camera"\n\nHe says now: "Nandi, do what I said about the lamp"')

  const down = new ClaudeJudge({ apiKey: 'unused', pack, meter: m, client: new FakeClaude(() => { throw new Error('503') }) })
  assert.equal(await down.find(lines, HE, new AbortController().signal), null)
  const old = { ...pack, judge: { ...pack.judge, find: null } }
  assert.equal(await new ClaudeJudge({ apiKey: 'unused', pack: old, meter: m, client: fake }).find(lines, HE, new AbortController().signal), null)
  assert.equal(fake.calls.length, wants.length, 'an older pack asks nobody')
  const ctl = new AbortController()
  const gone = new ClaudeJudge({ apiKey: 'unused', pack, meter: m, client: new FakeClaude(() => new Promise(() => {})) }).find(lines, HE, ctl.signal)
  ctl.abort(new CancelledError('not needed'))
  await assert.rejects(gone, CancelledError)
})

test('long: what a piece of something long is (spec L-038), its own instructions and limit; null when it fails or the pack has none', async () => {
  const fake = new FakeClaude(() => message('{"is":"done","ending":"that wraps it up"}'))
  const m = meter()
  const judge = new ClaudeJudge({ apiKey: 'unused', pack, meter: m, client: fake })
  assert.deepEqual(await judge.long({ now: 'telling', before: 'Open the sheet.', piece: 'Mail it, that wraps it up' }), { is: 'done', ending: 'that wraps it up' })
  const p = fake.calls[0].params
  assert.deepEqual([p.model, p.max_tokens, p.system[0].text === pack.judge.long.system, p.thinking.type], ['claude-haiku-5-5', 120, true, 'disabled'])
  assert.deepEqual(p.output_config.format.schema, pack.judge.long.schema)
  assert.match(p.messages[0].content, /telling[\s\S]*Open the sheet\.[\s\S]*Mail it, that wraps it up/)
  assert.deepEqual(m.calls.map(c => c[1]), [0], 'it does not count toward the judge speed')
  for (const bad of ['{"is":"perhaps","ending":""}', 'no json']) {
    fake.answer = () => message(bad)
    assert.equal(await judge.long({ now: 'telling', piece: 'x' }), null, bad)
  }
  const old = new ClaudeJudge({ apiKey: 'unused', pack: { ...pack, judge: { ...pack.judge, long: null } }, meter: meter(), client: fake })
  const before = fake.calls.length
  assert.equal(await old.long({ now: 'telling', piece: 'x' }), null)
  assert.equal(fake.calls.length, before)
})
