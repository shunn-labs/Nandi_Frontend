// ═══════════════════════════════════════════════════════════
//  pack.js  –  the conversation pack: every number, word list and prompt
//
//  pack/conversation-pack.json is copied unchanged from the agent repo
//  (shunn-labs/Nandi_Chetana, `bin/live pack`; see pack/SOURCE.md
//  for the commit and hash). Nothing here is typed twice: the core reads the
//  models, prices, timings, thresholds, word lists, quick lines and the
//  judge's instructions from it, like the Kotlin LivePack.
//
//  parsePack(textOrObject) throws when a section or a value is missing, so a
//  broken pack fails at start, not in the middle of a conversation. The
//  browser imports the JSON (Vite) and passes the object; the tests read the
//  file. The hash is the agent's own string: compared, never recomputed.
//
//  Pack v3 adds the sleep section (Live can sleep: asleep until "hey Nandi",
//  like the phone and the Pi). A v2 pack still loads, with `sleep` null and
//  the Pi's defaults for the sleep timings (Kotlin LivePack dOr / iOr / lOr).
// ═══════════════════════════════════════════════════════════

function need(o, k, path) {
  if (o == null || typeof o !== 'object' || !(k in o)) throw new Error(`conversation pack: missing ${path}${k}`)
  return o[k]
}

function obj(o, k, path) {
  const v = need(o, k, path)
  if (v == null || typeof v !== 'object' || Array.isArray(v)) throw new Error(`conversation pack: ${path}${k} is not an object`)
  return v
}

function str(o, k, path) {
  const v = need(o, k, path)
  if (v == null || typeof v === 'object') throw new Error(`conversation pack: ${path}${k} is not a value`)
  return String(v)
}

function dbl(o, k, path) {
  const raw = need(o, k, path)
  const v = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : NaN   // null / true are not 0 / 1
  if (!Number.isFinite(v)) throw new Error(`conversation pack: ${path}${k} is not a number`)
  return v
}

/** Kotlin's i(): the number, truncated (700.0 → 700). */
function int(o, k, path) {
  return Math.trunc(dbl(o, k, path))
}

function list(o, k, path) {
  const v = need(o, k, path)
  if (!Array.isArray(v)) throw new Error(`conversation pack: ${path}${k} is not a list`)
  return v.map(String)
}

// Kotlin dOr / iOr / lOr: a v3 key, or the Pi's default when an older pack has none.
const dblOr = (o, k, path, def) => (k in o ? dbl(o, k, path) : def)
const intOr = (o, k, path, def) => (k in o ? int(o, k, path) : def)
const listOr = (o, k, path) => (k in o ? list(o, k, path) : [])

function persona(root) {
  if (!('persona' in root)) return { text: '', voiceTags: false, recentChatLines: 0 }
  const ps = obj(root, 'persona', '')
  return { text: str(ps, 'text', 'persona.'), voiceTags: ps.voice_tags === true, recentChatLines: intOr(ps, 'recent_chat_lines', 'persona.', 0) }
}

/** The pack as the core uses it (the Kotlin LivePack's fields, camelCase). */
const LONG_LISTS = ['mode', 'act', 'me', 'tell', 'size', 'thing', 'you', 'listen', 'note', 'small', 'end', 'end_alone', 'end_anywhere', 'close', 'over',
  'start', 'yes', 'no', 'dont', 'wait', 'cancel', 'whole', 'remove', 'piece', 'sleep_lead', 'never', 'go_on', 'redo']

export function parsePack(input) {
  const root = typeof input === 'string' ? JSON.parse(input) : input
  if (root == null || typeof root !== 'object') throw new Error('conversation pack: not a JSON object')
  const m = obj(root, 'models', '')
  const p = obj(root, 'prices', '')
  const a = obj(root, 'audio', '')
  const t = obj(root, 'timing', '')
  const th = obj(root, 'thresholds', '')
  const w = obj(root, 'words', '')
  const j = obj(root, 'judge', '')
  const b = obj(root, 'brain', '')
  const bt = obj(b, 'timing', 'brain.')
  const clips = {}
  for (const [k, v] of Object.entries(obj(root, 'clips', ''))) {
    if (!Array.isArray(v) || !v.length) throw new Error(`conversation pack: clips.${k} has no lines`)
    clips[k] = v.map(String)
  }
  const needsYou = {}
  for (const [k, v] of Object.entries(obj(b, 'needs_you', 'brain.'))) needsYou[k] = String(v)
  if (!('en' in needsYou)) throw new Error('conversation pack: missing brain.needs_you.en')

  return {
    hash: str(root, 'hash', ''),
    version: int(root, 'pack_version', ''),
    models: {
      stt: str(m, 'stt', 'models.'),
      sttKeyterms: list(m, 'stt_keyterms', 'models.'),
      /**
       * v24 (spec L-028): the languages he speaks, his main one first; the transcriber chooses among these only ("Hi
       * Nandi" was written as Turkish, "Hello" as Italian). An older pack: none, any language as before.
       */
      sttLanguages: listOr(m, 'stt_languages', 'models.'),
      tts: str(m, 'tts', 'models.'),
      ttsFallback: str(m, 'tts_fallback', 'models.'),
      judge: str(m, 'judge', 'models.'),
      defaultVoice: str(m, 'default_voice', 'models.'),
    },
    prices: {
      sttPerHour: dbl(p, 'stt_per_hour', 'prices.'),
      ttsPer1kChars: dbl(p, 'tts_per_1k_chars', 'prices.'),
      haikuInPerM: dbl(p, 'haiku_in_per_m', 'prices.'),
      haikuOutPerM: dbl(p, 'haiku_out_per_m', 'prices.'),
      haikuCacheReadPerM: dbl(p, 'haiku_cache_read_per_m', 'prices.'),
      haikuCacheWritePerM: dbl(p, 'haiku_cache_write_per_m', 'prices.'),
      usdInr: dbl(p, 'usd_inr', 'prices.'),
    },
    micRate: int(a, 'mic_rate', 'audio.'),
    voiceRate: int(a, 'voice_rate', 'audio.'),
    frameMs: int(a, 'frame_ms', 'audio.'),
    /** v24 (spec L-028): the automatic volume (level.js); null in an older pack: the sound as the device sends it. */
    level: levelOf(a),
    timing: {
      prerollMs: int(t, 'preroll_ms', 'timing.'),
      hangMs: int(t, 'hang_ms', 'timing.'),
      hangDictationMs: int(t, 'hang_dictation_ms', 'timing.'),
      lingerS: dbl(t, 'linger_s', 'timing.'),
      finalWaitS: dbl(t, 'final_wait_s', 'timing.'),
      talkWindowS: dbl(t, 'talk_window_s', 'timing.'),
      dictationTimeoutS: dbl(t, 'dictation_timeout_s', 'timing.'),
      /** v29 (spec L-038): quiet after his ending words before "Shall I start?" (without them: dictationTimeoutS), and how long she waits for more. */
      longEndS: dblOr(t, 'long_end_s', 'timing.', 2.0),
      longGiveUpS: 60 * dblOr(t, 'long_give_up_min', 'timing.', 5),
      busyTimeoutS: dbl(t, 'busy_timeout_s', 'timing.'),
      callSuspectS: dbl(t, 'call_suspect_s', 'timing.'),
      holdS: dbl(t, 'hold_s', 'timing.'),
      /** v4: the hold of a low-risk command (lights, a question): 0 = it goes at once. */
      holdLowS: dblOr(t, 'hold_low_s', 'timing.', 0),
      /** v5: after a command, another low-risk one within this gets no ack (only the first of a burst); 0 = off. */
      ackBurstS: dblOr(t, 'ack_burst_s', 'timing.', 0),
      /**
       * v12 (spec L-015): a command waits for the next line when he is already talking again within merge_s
       * of its end; the two are judged as one. merge_wait_s: how long after he stops it waits for that line's
       * text. 0 = off (an older pack: each line is its own command, as before).
       */
      mergeS: dblOr(t, 'merge_s', 'timing.', 0),
      mergeWaitS: dblOr(t, 'merge_wait_s', 'timing.', 0),
      /** v16 (spec L-019): the judge starts on a partial transcript unchanged this long; 0 = only on the final line (older packs). */
      earlyJudgeMs: intOr(t, 'early_judge_ms', 'timing.', 0),
      /** v24 (spec L-028): how long a cut sentence ("open the camera on…") waits in quiet for its other half; 0 = not at all. */
      joinWaitS: dblOr(t, 'join_wait_s', 'timing.', 0),
      /** v24: "Say that once more, a bit closer?" at most this often, unless he said her name. */
      closerEveryS: dblOr(t, 'closer_every_s', 'timing.', 20),
      pretendWorkS: dbl(t, 'pretend_work_s', 'timing.'),
      echoTailS: dbl(t, 'echo_tail_s', 'timing.'),
      keepDays: int(t, 'keep_days', 'timing.'),
      /** Sleep and wake (pack v3; the Pi's config when an older pack has none). */
      wakePrerollMs: intOr(t, 'wake_preroll_ms', 'timing.', 2000),
      wakeSkipS: dblOr(t, 'wake_skip_s', 'timing.', 4.0),
      /** v25 (spec L-029): awake this long with nothing said to Nandi or by her, she goes to sleep by herself; 0 = never. */
      idleSleepS: 60 * dblOr(t, 'idle_sleep_min', 'timing.', 0),
      /** v25: "… and then you can sleep": how long the line's commands may still take before she sleeps. */
      sleepWaitS: dblOr(t, 'sleep_wait_s', 'timing.', 8),
      ownVoiceTailS: dblOr(t, 'own_voice_tail_s', 'timing.', 0.5),
      wakeOutcomeS: dblOr(t, 'wake_outcome_s', 'timing.', 30.0),
    },
    thresholds: {
      idleConf: dbl(th, 'idle_conf', 'thresholds.'),
      talkingConf: dbl(th, 'talking_conf', 'thresholds.'),
      nameOverrideConf: dbl(th, 'name_override_conf', 'thresholds.'),
      echoMatch: dbl(th, 'echo_match', 'thresholds.'),
      stopHandledWindowS: dbl(th, 'stop_handled_window_s', 'thresholds.'),
      stopMaxWords: int(th, 'stop_max_words', 'thresholds.'),
      presenceMaxWords: int(th, 'presence_max_words', 'thresholds.'),
      callSuspectConf: dbl(th, 'call_suspect_conf', 'thresholds.'),
      sleepConf: dblOr(th, 'sleep_conf', 'thresholds.', 0.85),
      /** v5: a low-risk ack equal to one of Nandi's last n lines is dropped; 0 = off. */
      ackRepeatLines: intOr(th, 'ack_repeat_lines', 'thresholds.', 0),
      /**
       * v20 (spec L-023): an ack from the judge with more words than this is not said; a saved short line is, instead
       * (a risky command's ack names its target, so it may be a little longer). An older pack: any length.
       */
      ackMaxWords: intOr(th, 'ack_max_words', 'thresholds.', Number.MAX_SAFE_INTEGER),
      ackRiskyMaxWords: intOr(th, 'ack_risky_max_words', 'thresholds.', Number.MAX_SAFE_INTEGER),
      /**
       * v24 (spec L-028): a line whose words the transcriber was less sure of than this (the mean of ln(probability))
       * is not acted on, he is asked to say it again. An older pack: every line counts.
       */
      heardMin: dblOr(th, 'heard_min', 'thresholds.', -Infinity),
    },
    words: {
      name: new Set(list(w, 'name', 'words.')),
      namePrefix: new Set(list(w, 'name_prefix', 'words.')),
      fillers: new Set(list(w, 'fillers', 'words.')),
      stopWords: new Set(list(w, 'stop_words', 'words.')),
      stopPhrases: list(w, 'stop_phrases', 'words.'),
      dictationEnd: list(w, 'dictation_end', 'words.'),
      /** Around the ending words of long listening ("please", "बोलना था"), and what asks for more time; see longWords.js. */
      dictationEndTail: listOr(w, 'dictation_end_tail', 'words.'),
      more: listOr(w, 'more', 'words.'),
      removeLast: list(w, 'remove_last', 'words.'),
      cancelPlan: list(w, 'cancel_plan', 'words.'),
      presence: list(w, 'presence', 'words.'),
      busyOn: list(w, 'busy_on', 'words.'),
      busyOff: list(w, 'busy_off', 'words.'),
      /** v27 (spec L-035): the words a line is made of that only says whom another line was for; see LiveRules.whom. */
      whom: Object.fromEntries(['you', 'you_alone', 'before', 'after', 'other', 'else', 'not', 'saying', 'said', 'was', 'small']
        .map(k => [k, listOr(w.whom ?? {}, k, 'words.whom.')])),
      /** v28 (spec L-037): the words that point back to an earlier line ("the previous command", "जो मैंने बोला"); see LiveRules.back. */
      back: Object.fromEntries(['which', 'order', 'line', 'that', 'said', 'about', 'past', 'mine', 'do', 'no', 'small'].map(k => [k, listOr(w.back ?? {}, k, 'words.back.')])),
      /** v29 (spec L-038): the words around a long command, see longWords.js; null in an older pack: no long listening. */
      long: 'long' in w ? Object.fromEntries(LONG_LISTS.map(k => [k, list(w.long, k, 'words.long.')])) : null,
      yes: new Set(list(w, 'yes', 'words.')),
      no: new Set(list(w, 'no', 'words.')),
      yesPhrases: list(w, 'yes_phrases', 'words.'),
      /** Going to sleep: the name + exactly one of these (fillers removed); see LiveRules.isSleep. */
      sleepPhrases: listOr(w, 'sleep_phrases', 'words.'),
      sleepFillers: listOr(w, 'sleep_fillers', 'words.'),
      /** v4: a command with one of these (sends, calls, deletes, pays, shuts down) is held, whatever the judge said. */
      risky: listOr(w, 'risky', 'words.'),
      /** v31 (spec L-042): a command that begins with one of these waits for something first (or for a time); see Verdict.joinWaiting. */
      waits: listOr(w, 'waits', 'words.'),
      /** v24 (spec L-028): a line that ends in one of these is half a sentence (joiner.js); the second list only without a full stop. */
      unfinishedLast: new Set(listOr(w, 'unfinished_last', 'words.')),
      unfinishedOpen: new Set(listOr(w, 'unfinished_open', 'words.')),
    },
    /** Quick lines by key (presence, ok, go_on, …), each with one or more variants. */
    clips,
    /**
     * v5: Nandi's one personality (the brain's spoken rules carry the same text), whether voice tags
     * ([laughs]) go to the voice, and how many lines of the chat with the brain the judge sees at a wake.
     * An older pack: no tags, no chat lines.
     */
    persona: persona(root),
    judge: {
      maxTokens: int(j, 'max_tokens', 'judge.'),
      /** v28 (spec L-037): which of the lines that were left out he means; null in an older pack. */
      find: 'find_system' in j ? { system: str(j, 'find_system', 'judge.'), schema: obj(j, 'find_schema', 'judge.'),
        maxTokens: int(j, 'find_max_tokens', 'judge.') } : null,
      /** v29 (spec L-038): what a piece of something long is, when the word lists do not know it; null in an older pack. */
      long: 'long_system' in j ? { system: str(j, 'long_system', 'judge.'), schema: obj(j, 'long_schema', 'judge.'),
        maxTokens: int(j, 'long_max_tokens', 'judge.') } : null,
      effort: str(j, 'effort', 'judge.'),
      thinking: str(j, 'thinking', 'judge.'),
      system: str(j, 'system', 'judge.'),
      verdictSchema: obj(j, 'verdict_schema', 'judge.'),
    },
    /** Brain mode: the judge's extra instructions, the reporter's prompt and the task timings. */
    brain: {
      system: str(b, 'system', 'brain.'),
      verdictSchema: obj(b, 'verdict_schema', 'brain.'),
      reportSystem: str(b, 'report_system', 'brain.'),
      reportSchema: obj(b, 'report_schema', 'brain.'),
      reportMaxTokens: int(b, 'report_max_tokens', 'brain.'),
      /**
       * v9: one finished task whose brain answer has at most this many words is said as the brain said it;
       * a longer one goes through the report call, which says it briefly. An older pack: always as said.
       */
      reportVerbatimMaxWords: intOr(b, 'report_verbatim_max_words', 'brain.', Number.MAX_SAFE_INTEGER),
      /**
       * v20 (spec L-023): a command that simply worked, with an answer of at most this many words ("Done."), is a
       * plain result: several of them are told in one line without a report call, and one that he talked over is not
       * told again. 0 = no result is plain (an older pack).
       */
      reportPlainMaxWords: intOr(b, 'report_plain_max_words', 'brain.', 0),
      /** v20: the most words of a line told a second time as the brain said it; a longer one is said shorter. */
      reportAgainMaxWords: intOr(b, 'report_again_max_words', 'brain.', Number.MAX_SAFE_INTEGER),
      /** v20: one line for several plain results, by how many (two, many: "{n}") and language; {} in an older pack. */
      reportMany: reportMany(b),
      /** "Sir, I need your OK on the screen: {title}", by language key (en, hi). */
      needsYou,
      timing: {
        reportQuietS: dbl(bt, 'report_quiet_s', 'brain.timing.'),
        reportBatchS: dbl(bt, 'report_batch_s', 'brain.timing.'),
        /**
         * v9: results that worked wait while another of his tasks is still open, at most this long after the
         * first of them finished, so they are told together (failures and Allow cards never wait). Older pack: 0.
         */
        reportHoldOpenS: dblOr(bt, 'report_hold_open_s', 'brain.timing.', 0),
        reportPatienceS: dbl(bt, 'report_patience_s', 'brain.timing.'),
        reportShortGapS: dbl(bt, 'report_short_gap_s', 'brain.timing.'),
        /**
         * v20 (spec L-023): two commands within burst_s of each other are a burst: he may well go on, so their results
         * wait for a pause of report_burst_quiet_s. What he talked over is told again report_again_s later at the
         * earliest. 0 in an older pack: no bursts, no extra wait.
         */
        burstS: dblOr(bt, 'burst_s', 'brain.timing.', 0),
        reportBurstQuietS: dblOr(bt, 'report_burst_quiet_s', 'brain.timing.', 0),
        reportAgainS: dblOr(bt, 'report_again_s', 'brain.timing.', 0),
        duplicateS: dbl(bt, 'duplicate_s', 'brain.timing.'),
        taskTimeoutS: dbl(bt, 'task_timeout_s', 'brain.timing.'),
        brainConnectS: dbl(bt, 'brain_connect_s', 'brain.timing.'),
        linkRetryS: dbl(bt, 'link_retry_s', 'brain.timing.'),
        linkTries: int(bt, 'link_tries', 'brain.timing.'),
        /**
         * v4, the kept connection: a ping after link_ping_s without traffic, given up when a ping goes
         * unanswered link_pong_s; before a task, checked with a ping (answer within link_check_s) when
         * nothing came for link_fresh_s.
         */
        linkPingS: dblOr(bt, 'link_ping_s', 'brain.timing.', 20),
        linkPongS: dblOr(bt, 'link_pong_s', 'brain.timing.', 10),
        linkFreshS: dblOr(bt, 'link_fresh_s', 'brain.timing.', 5),
        linkCheckS: dblOr(bt, 'link_check_s', 'brain.timing.', 1.5),
        /**
         * v10, the voice door (spec L-013): how long Live waits for the brain's answer to his words
         * (connection included) before it goes on as before, and how long after "which one?" his next
         * line may just name it.
         */
        doorS: dblOr(bt, 'door_s', 'brain.timing.', 3),
        doorFollowS: dblOr(bt, 'door_follow_s', 'brain.timing.', 20),
        /**
         * v14, cards asked aloud (spec L-017): the quiet a card's question waits for, and how long after it is
         * over a Live that woke only to ask it goes back to sleep.
         */
        cardQuietS: dblOr(bt, 'card_quiet_s', 'brain.timing.', 0.5),
        cardSleepS: dblOr(bt, 'card_sleep_s', 'brain.timing.', 8),
        /**
         * v18 (spec L-021): how many of his tasks the brain runs at once (the brain takes that many turns on one
         * connection); older pack: 1 = one at a time as before.
         */
        maxRunning: intOr(bt, 'max_running', 'brain.timing.', 1),
      },
      /**
       * Pack v10 (spec L-013), the voice door: what Nandi says after the brain acted on his words (by the
       * brain's say_key, then language), the longest line that can answer a card, and the words that never
       * name what to stop. Null in an older pack: no voice door, Live behaves as before.
       */
      voiceDoor: voiceDoorOf(b),
      /**
       * Pack v13 (spec L-016), Dak: the brain offers what waits in the owner's Dak ("The weather report for
       * tomorrow is in. Want to hear it?"). The longest line that answers it, the extra words for yes and for
       * later (besides words.yes / words.no), "and {n} more", how long his answer is waited for after the
       * question (answerS) and how long an offer may wait for a quiet moment (waitS). Pack v26 (spec L-032):
       * the words that answer "Want to hear it / open it / read it?" (show) and the small words that may stand
       * beside any of them (beside). Null in an older pack: Live takes no offers (the page answers "no_answer").
       */
      dak: dakOf(b, bt, clips),
      /**
       * Pack v21 (spec L-024), the PC agent mode: the words that switch it (see pcMode.js), after how long without a
       * sentence for the PC it ends (idleS), and the pause that ends a sentence in it (hangMs). Null in an older pack:
       * there is no such mode.
       */
      pcMode: pcModeOf(b, clips),
    },
    /**
     * Pack v3: the judge's instructions for a device that can sleep (agent: mind/prompt.py SYSTEM_SLEEP,
     * SYSTEM_BRAIN_SLEEP and their schemas), with the "sleep" kind; "… and then sleep" is an entry of `more` in brain
     * mode (v25, spec L-029) and the then_sleep field in the test build. Null in an older pack: Live never sleeps.
     */
    sleep: sleepOf(root),
    /**
     * Pack v8 (spec L-011): voice ID's timings — a short line counts as the owner's when his voice was
     * confirmed within followS; Nandi says she takes only his commands at most every refuseEveryS; under
     * minSpeechS of speech is too short to tell. Null in an older pack (the conductor's defaults).
     */
    voiceId: voiceIdOf(root, clips),
    /**
     * Pack v22 (spec L-025), the cards on his screen: the words that make a line worth asking the brain's client
     * control about, before Haiku decides (see screenLine.js). Null in an older pack: Live never asks.
     */
    screen: screenOf(root),
  }
}

function reportMany(b) {
  const o = b.report_many
  if (o == null) return {}
  if (typeof o !== 'object') throw new Error('brain.report_many must be an object')
  const out = {}
  for (const k of ['two', 'many']) {
    const lines = obj(o, k, 'brain.report_many.')
    out[k] = { en: str(lines, 'en', `brain.report_many.${k}.`), hi: str(lines, 'hi', `brain.report_many.${k}.`) }
  }
  return out
}

function voiceDoorOf(b) {
  const d = b.voice_door
  if (d == null || typeof d !== 'object' || Array.isArray(d)) return null
  const lines = {}
  for (const [k, v] of Object.entries(obj(d, 'lines', 'brain.voice_door.'))) {
    if (v == null || typeof v !== 'object' || Array.isArray(v) || !('en' in v)) {
      throw new Error(`conversation pack: brain.voice_door.lines.${k} has no en line`)
    }
    lines[k] = Object.fromEntries(Object.entries(v).map(([lang, text]) => [lang, String(text)]))
  }
  for (const k of ['stopped', 'allowed', 'denied', 'chose', 'which', 'tap_voice', 'tap_card', 'or']) {
    if (!(k in lines)) throw new Error(`conversation pack: missing brain.voice_door.lines.${k}`)
  }
  return {
    answerMaxWords: int(d, 'answer_max_words', 'brain.voice_door.'),
    /** v14 (spec L-017): the longest line about a card the brain asks about itself (it reads whole sentences). */
    cardMaxWords: intOr(d, 'card_max_words', 'brain.voice_door.', 40),
    noTargetWords: new Set(list(d, 'no_target_words', 'brain.voice_door.')),
    lines,
  }
}

function dakOf(b, bt, clips) {
  const d = b.dak
  if (d == null || typeof d !== 'object' || Array.isArray(d)) return null
  const more = {}
  for (const [k, v] of Object.entries(obj(d, 'more', 'brain.dak.'))) more[k] = String(v)
  if (!('en' in more)) throw new Error('conversation pack: missing brain.dak.more.en')
  if (!('dak_later' in clips)) throw new Error('conversation pack: missing clips.dak_later')
  return {
    answerMaxWords: int(d, 'answer_max_words', 'brain.dak.'),
    yes: list(d, 'yes', 'brain.dak.'),
    show: listOr(d, 'show', 'brain.dak.'),                         // spec L-032 (pack v26)
    beside: new Set(listOr(d, 'beside', 'brain.dak.')),
    later: list(d, 'later', 'brain.dak.'),
    no: listOr(d, 'no', 'brain.dak.'),                             // spec L-041 (pack v30): refusals, not "later"
    more,
    answerS: dbl(bt, 'dak_answer_s', 'brain.timing.'),
    waitS: dbl(bt, 'dak_wait_s', 'brain.timing.'),
  }
}

function pcModeOf(b, clips) {
  const m = b.pc_mode
  if (m == null || typeof m !== 'object' || Array.isArray(m)) return null
  for (const k of ['pc_on', 'pc_off']) if (!(k in clips)) throw new Error(`conversation pack: missing clips.${k}`)
  const at = 'brain.pc_mode.'
  return {
    idleS: dbl(m, 'idle_s', at),
    hangMs: int(m, 'hang_ms', at),
    device: list(m, 'device', at),
    agent: list(m, 'agent', at),
    start: list(m, 'start', at),
    stop: list(m, 'stop', at),
    small: list(m, 'small', at),
  }
}

function voiceIdOf(root, clips) {
  const v = root.voice_id
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return null
  if ('unsure_min' in v && !('closer' in clips)) throw new Error('conversation pack: missing clips.closer')
  return {
    followS: dbl(v, 'follow_s', 'voice_id.'),
    refuseEveryS: dbl(v, 'refuse_every_s', 'voice_id.'),
    minSpeechS: dbl(v, 'min_speech_s', 'voice_id.'),
    /**
     * v24 (spec L-028): from this score on a voice that was not recognised may still be his (the mark is 0.40): harmless
     * things are done for it, when it spoke to Nandi. Unnamed, the judge must then be at least this sure it was for
     * Nandi. Null in an older pack: such a line is dropped.
     */
    unsureMin: dblOr(v, 'unsure_min', 'voice_id.', null),
    unsureConf: dblOr(v, 'unsure_conf', 'voice_id.', 1),
    /**
     * v25 (spec L-030): a line with too little speech to be sure still has a score. From shortHis on it is his voice;
     * under shortNot it is somebody else's, also just after he spoke. An older pack: the score of such a line says nothing.
     */
    shortHis: dblOr(v, 'short_his', 'voice_id.', Infinity),
    shortNot: dblOr(v, 'short_not', 'voice_id.', -Infinity),
  }
}

function levelOf(a) {
  const l = a.level
  if (l == null || typeof l !== 'object' || Array.isArray(l)) return null
  return { targetDb: dbl(l, 'target_db', 'audio.level.'), maxGainDb: dbl(l, 'max_gain_db', 'audio.level.'),
    startDb: dbl(l, 'start_db', 'audio.level.') }
}

function screenOf(root) {
  const s = root.screen
  if (s == null || typeof s !== 'object' || Array.isArray(s)) return null
  return {
    maxWords: int(s, 'max_words', 'screen.'),
    act: list(s, 'act', 'screen.'),
    carry: list(s, 'carry', 'screen.'),
    number: list(s, 'number', 'screen.'),
    named: list(s, 'named', 'screen.'),
  }
}

function sleepOf(root) {
  const s = root.sleep
  if (s == null || typeof s !== 'object' || Array.isArray(s)) return null     // Kotlin: root["sleep"] as? JsonObject
  return {
    addendum: str(s, 'addendum', 'sleep.'),
    system: str(s, 'system', 'sleep.'),
    verdictSchema: obj(s, 'verdict_schema', 'sleep.'),
    brainSystem: str(s, 'brain_system', 'sleep.'),
    brainVerdictSchema: obj(s, 'brain_verdict_schema', 'sleep.'),
  }
}
