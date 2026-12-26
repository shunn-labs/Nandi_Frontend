// The brain's quick actions for the judge (spec L-020): fetched with the login, kept as prompt text, refreshed on a
// timer and at a new sign-in; what happens when signed out, when the brain has no quick road, and when the network fails.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QUICK_MAX_CHARS, QUICK_REFRESH_MS, QuickActionsFeed } from './quickActions.js'

const TEXT = 'QUICK ACTIONS (one per line: domain.tool on devices — label; args):\n' +
  '- ubuntu_control.set_volume on pc — set the PC volume; args: percent int 0-100 (required)'

/** A page in small: fetch answers by hand (status, body, or a thrown network error), repeating timers the test fires. */
function rig({ token = 'jwt-test', refreshMs } = {}) {
  const r = { calls: [], repeats: new Map(), ids: 0, errors: [], token, status: 200, body: { text: TEXT, count: 1, version: 'v1' }, fail: false, hold: null }
  r.fetch = async (url, init) => {
    r.calls.push({ url, auth: init.headers.authorization })
    if (r.hold) await r.hold
    if (r.fail) throw new Error('offline')
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body }
  }
  r.feed = new QuickActionsFeed({
    fetch: r.fetch, httpUrl: 'https://brain.example.invalid/', getToken: () => r.token,
    setRepeat: (fn, ms) => { const id = ++r.ids; r.repeats.set(id, { fn, ms }); return id },
    clearRepeat: (id) => { r.repeats.delete(id) },
    onError: (e) => { r.errors.push(e) },
    ...(refreshMs ? { refreshMs } : {}),
  })
  r.tick = () => { for (const t of [...r.repeats.values()]) t.fn() }
  return r
}

test('fetches_the_list_with_the_login_and_keeps_text_count_and_version', async () => {
  const r = rig()
  assert.deepEqual([r.feed.text, r.feed.count, r.feed.version, r.feed.failed], ['', 0, '', ''])
  await r.feed.refresh()
  assert.deepEqual(r.calls, [{ url: 'https://brain.example.invalid/api/live/quick-actions', auth: 'Bearer jwt-test' }], 'one slash, the login as a Bearer')
  assert.deepEqual([r.feed.text, r.feed.count, r.feed.version, r.feed.failed], [TEXT, 1, 'v1', ''])
  assert.equal(r.feed.running, false, 'refresh() alone starts no timer')
  assert.equal(QUICK_REFRESH_MS, 300000)
})

test('start_fetches_now_then_every_five_minutes_a_second_start_is_a_no_op_and_stop_clears_the_timer', async () => {
  const r = rig()
  r.feed.start()
  assert.equal(r.repeats.size, 1)
  assert.equal([...r.repeats.values()][0].ms, QUICK_REFRESH_MS)
  assert.equal(r.calls.length, 1, 'fetched at once')
  r.feed.start()
  assert.equal(r.repeats.size, 1, 'still one timer')
  assert.equal(r.calls.length, 1)
  await r.feed.refresh()
  r.tick()
  await r.feed.refresh()
  assert.equal(r.calls.length, 2, 'the timer fetches again')
  r.feed.stop()
  assert.equal(r.repeats.size, 0)
  assert.equal(r.feed.running, false)
  assert.equal(r.feed.text, TEXT, 'the text stays for the next start')
  r.feed.stop()                                                   // twice is fine
  r.feed.start()
  assert.equal(r.repeats.size, 1)
  r.feed.stop()
})

test('signed_out_asks_nothing_and_empties_the_text', async () => {
  const r = rig()
  await r.feed.refresh()
  assert.equal(r.feed.text, TEXT)
  r.token = ''
  await r.feed.refresh()
  assert.equal(r.calls.length, 1, 'no call without a login')
  assert.deepEqual([r.feed.text, r.feed.count, r.feed.version], ['', 0, ''])
  r.token = null
  await r.feed.refresh()
  assert.equal(r.calls.length, 1)
  const blocked = rig()
  blocked.feed.getToken = () => { throw new Error('storage blocked') }
  await blocked.feed.refresh()
  assert.equal(blocked.calls.length, 0, 'a getter that throws counts as signed out')
  assert.equal(blocked.feed.text, '')
})

test('a_404_empties_the_text_any_other_failure_keeps_the_last_one', async () => {
  const r = rig()
  await r.feed.refresh()
  r.status = 500
  await r.feed.refresh()
  assert.deepEqual([r.feed.text, r.feed.failed], [TEXT, '500'], 'a brain in trouble: the last list stays')
  r.status = 401
  await r.feed.refresh()
  assert.deepEqual([r.feed.text, r.feed.failed], [TEXT, '401'])
  r.status = 404                                                  // an older brain: no quick road
  await r.feed.refresh()
  assert.deepEqual([r.feed.text, r.feed.count, r.feed.version, r.feed.failed], ['', 0, '', '404'])
  r.status = 200
  await r.feed.refresh()
  assert.deepEqual([r.feed.text, r.feed.failed], [TEXT, ''])
  r.body = 'not an object'
  await r.feed.refresh()
  assert.deepEqual([r.feed.text, r.feed.failed], [TEXT, 'body'], 'a body that is not the list: the last one stays')
  r.body = { count: 'x', version: 7 }
  await r.feed.refresh()
  assert.deepEqual([r.feed.text, r.feed.count, r.feed.version], ['', 0, '7'], 'no text means none')
  assert.deepEqual(r.errors, [], 'status failures are quiet')
})

test('a_network_error_is_told_once_per_streak_and_keeps_the_last_text', async () => {
  const r = rig()
  await r.feed.refresh()
  r.fail = true
  await r.feed.refresh()
  await r.feed.refresh()
  await r.feed.refresh()
  assert.equal(r.errors.length, 1, 'told once')
  assert.equal(r.errors[0].message, 'offline')
  assert.deepEqual([r.feed.text, r.feed.failed], [TEXT, 'network'])
  r.fail = false
  await r.feed.refresh()
  assert.equal(r.feed.failed, '')
  r.fail = true
  await r.feed.refresh()
  assert.equal(r.errors.length, 2, 'a new streak is told again')
})

test('one_fetch_at_a_time_and_a_long_text_is_cut', async () => {
  const r = rig()
  let release
  r.hold = new Promise((done) => { release = done })
  const a = r.feed.refresh()
  const b = r.feed.refresh()
  assert.equal(a, b, 'the second refresh shares the one under way')
  assert.equal(r.calls.length, 1)
  release()
  await a
  assert.equal(r.feed.text, TEXT)
  r.hold = null
  r.body = { text: 'x'.repeat(QUICK_MAX_CHARS + 5), count: 1, version: 'v2' }
  await r.feed.refresh()
  assert.equal(r.feed.text.length, QUICK_MAX_CHARS)
  assert.equal(r.calls.length, 2)
})

test('the_url_is_built_from_the_base_as_given', () => {
  const noSlash = new QuickActionsFeed({ fetch: async () => {}, httpUrl: 'http://127.0.0.1:8000', getToken: () => '', setRepeat: () => 1, clearRepeat: () => {} })
  assert.equal(noSlash.url, 'http://127.0.0.1:8000/api/live/quick-actions')
  const slashes = new QuickActionsFeed({ fetch: async () => {}, httpUrl: 'https://brain.example.invalid//', getToken: () => '', setRepeat: () => 1, clearRepeat: () => {} })
  assert.equal(slashes.url, 'https://brain.example.invalid/api/live/quick-actions')
})
