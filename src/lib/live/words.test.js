// His word list for speech-to-text (spec L-031): what is kept of the brain's answer, the limits ElevenLabs sets on one
// connection, and a line with its known mishearings put right. When it is fetched (login, timer, 404, network):
// quickActions.test.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TERMS_CHARS, TERMS_MAX, WordsFeed } from './words.js'

const OWN = ['Nandi']
const BODY = {
  focus: ['Nandi', 'Dak', 'PC agent'], context: 'Nandi, मेरा Dak खोलो।',
  pairs: [['Brinki', 'Bhringi'], ['cloud', 'Claude'], ['cloud code', 'Claude Code'], ['भिंगी', 'Bhringi'], ['SP32', 'ESP32'], ['robo.in', 'robu.in']],
  count: 40, version: 'v1',
}

/** A feed whose brain answers `r.body` with `r.status`. */
function rig(body = BODY) {
  const r = { calls: [], status: 200, body, token: 'jwt-test' }
  r.feed = new WordsFeed({
    fetch: async (url, init) => {
      r.calls.push({ url, auth: init.headers.authorization })
      return { ok: r.status === 200, status: r.status, json: async () => r.body }
    },
    httpUrl: 'https://brain.example.invalid/', getToken: () => r.token, setRepeat: () => 1, clearRepeat: () => {},
  })
  return r
}

test('fetched_with_the_login_the_key_words_the_sentence_and_the_pairs_are_kept', async () => {
  const r = rig()
  assert.deepEqual([r.feed.terms(OWN), r.feed.context, r.feed.correct('open Brinki'), r.feed.version], [OWN, '', 'open Brinki', ''], 'nothing yet: the pack\'s own')
  await r.feed.refresh()
  assert.deepEqual(r.calls, [{ url: 'https://brain.example.invalid/api/live/words', auth: 'Bearer jwt-test' }])
  assert.deepEqual([r.feed.terms(OWN), r.feed.context, r.feed.version], [BODY.focus, BODY.context, 'v1'])
  assert.equal(r.feed.correct('Open Brinki.'), 'Open Bhringi.')
})

test('signed_out_an_older_brain_or_an_empty_list_the_packs_own_key_words', async () => {
  const none = [OWN, '', 'open Brinki']
  const now = f => [f.terms(OWN), f.context, f.correct('open Brinki')]
  const r = rig()
  await r.feed.refresh()
  r.status = 403                                                  // somebody else's login: asked, not given; the last list stays
  await r.feed.refresh()
  assert.deepEqual(now(r.feed), [BODY.focus, BODY.context, 'open Bhringi'])
  r.status = 404                                                  // an older brain
  await r.feed.refresh()
  assert.deepEqual(now(r.feed), none)
  r.status = 200
  await r.feed.refresh()
  assert.deepEqual(r.feed.terms(OWN), BODY.focus)
  r.token = ''
  await r.feed.refresh()
  assert.deepEqual(now(r.feed), none, 'signed out')
  for (const body of [{}, { focus: 'Nandi', context: 7, pairs: 'x' }, { focus: [null, 3, ' '], context: 'x'.repeat(201), pairs: [null, ['a'], [1, 2], ['', 'x'], ['!', 'x'], ['dak', 'Dak'], ['Brinki', ' ']] }]) {
    const o = rig(body)
    await o.feed.refresh()
    assert.deepEqual(now(o.feed), none, JSON.stringify(body).slice(0, 60))
    assert.equal(o.feed.wrong, null)
  }
})

test('never_more_than_one_connection_takes', async () => {        // one word too many and ElevenLabs refuses the whole connection
  const many = rig({ focus: Array.from({ length: 150 }, (_, i) => `w${i}`) })
  await many.feed.refresh()
  assert.equal(many.feed.terms(OWN).length, TERMS_MAX)
  const long = rig({ focus: Array.from({ length: 40 }, (_, i) => `${i}`.padEnd(45, 'x')) })
  await long.feed.refresh()
  const got = long.feed.terms(OWN)
  assert.equal(got.length, Math.floor(TERMS_CHARS / 45))
  assert.ok(got.join('').length <= TERMS_CHARS)
  const odd = rig({ focus: ['x'.repeat(51), '  Bhringi '] })
  await odd.feed.refresh()
  assert.deepEqual(odd.feed.terms(OWN), ['Bhringi'], 'a word too long is left out, the rest stays')
})

test('a_line_with_its_known_mishearings_put_right_whole_words_in_either_script_the_longest_first', async () => {
  const r = rig()
  await r.feed.refresh()
  const fix = t => r.feed.correct(t)
  assert.equal(fix('Open Cloud Code, please.'), 'Open Claude Code, please.', 'not "Claude Code Code", and not only "cloud"')
  assert.equal(fix('cloud-code and the CLOUD'), 'Claude Code and the Claude')
  assert.equal(fix("Brinki's page, brinki?"), "Bhringi's page, Bhringi?")
  assert.equal(fix('मेरा भिंगी खोलो।'), 'मेरा Bhringi खोलो।')
  assert.equal(fix('SP32 from robo.in.'), 'ESP32 from robu.in.')
  for (const same of ['It is cloudy, ESP32.', 'Put the robo in the box', 'Brinkin', '', 'क़लम का रंग'.normalize('NFD')]) assert.equal(fix(same), same, 'only whole words, as they are listed')
  assert.equal(fix(null), '')
  const twice = rig({ pairs: [['one', 'two'], ['two', 'three'], ['one', 'four']] })
  await twice.feed.refresh()
  assert.equal(twice.feed.correct('one two'), 'two three', 'each word once, the first right word counts')
})
