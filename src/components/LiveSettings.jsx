import React, { useEffect, useMemo, useRef, useState } from 'react'
import { LiveKeys, cleanKey, cleanName, maskKey } from '../lib/live/web/keys.js'
import { testLiveKeys } from '../lib/live.js'
import { WAKE_SENSITIVITIES, getWakeSensitivity, setWakeSensitivity } from '../lib/voicePrefs.js'

/** One key: what is saved (masked), a field to paste a new one, Save and Clear (the app's KeyField). */
function KeyField({ id, title, what, current, onSave, inputRef }) {
  const [text, setText] = useState('')
  const ready = cleanKey(text) !== ''
  return (
    <form className="settings-row settings-row--stack"
      onSubmit={(e) => { e.preventDefault(); if (ready) { onSave(text); setText('') } }}>
      <label className="settings-row__label" htmlFor={id}>
        {title}
        <span className="settings-row__hint">{maskKey(current)} · {what}</span>
      </label>
      <div className="settings-url">
        <input id={id} ref={inputRef} className="settings-url__input" type="password" autoComplete="off" spellCheck={false}
          placeholder={current ? 'Paste a new key' : 'Paste the key'} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="settings-url__btn" disabled={!ready}>Save</button>
        {current && <button type="button" className="settings-url__btn" onClick={() => onSave('')}>Clear</button>}
      </div>
    </form>
  )
}

/**
 * Settings › Live conversation: the owner's own ElevenLabs and Anthropic keys for Nandi Live
 * (lib/live/web/keys.js keeps them in this browser's storage for this site), an optional voice,
 * the wake sensitivity (shared with voice mode's wake word: lib/voicePrefs.js),
 * Test keys (a tiny real call to each service) and Check echo (with Live on: how much of Nandi's
 * own voice the mic still hears). `focus`: the Live button opened Settings because a key is
 * missing, so this section scrolls into view with the missing key's field focused. `live`: the
 * page's Live client (lib/live.js).
 */
export default function LiveSettings({ focus = false, live = null }) {
  const keys = useMemo(() => new LiveKeys(), [])
  const [k, setK] = useState(() => keys.value)
  const [voice, setVoice] = useState(() => keys.value.voiceId)
  const [name, setName] = useState(() => keys.value.name)
  const [wakeSens, setWakeSens] = useState(getWakeSensitivity)
  const [checking, setChecking] = useState(false)
  const [results, setResults] = useState([])
  const [pack, setPack] = useState(null)
  const [liveState, setLiveState] = useState(() => (live ? live.getState() : null))
  const [echoing, setEchoing] = useState(false)
  const [echo, setEcho] = useState(null)          // { text } | { error }
  const [server, setServer] = useState(null)      // the voice server's Live ({ running, voice_id }), or null
  const sectionRef = useRef(null)
  const elevenRef = useRef(null)
  const anthropicRef = useRef(null)

  // The pack (models, the default voice) comes with the Live engine's files, loaded on demand.
  useEffect(() => {
    let alive = true
    import('../lib/live/web/browserDeps.js').then((b) => { if (alive) setPack(b.livePack()) }).catch(() => {})
    return () => { alive = false }
  }, [])

  useEffect(() => (live ? live.subscribe(setLiveState) : undefined), [live])

  // Does Nandi's voice server run Live for this page? Then no keys are needed here.
  useEffect(() => {
    let alive = true
    import('../lib/live/web/serverLive.js').then(m => m.serverLiveInfo()).then((v) => { if (alive) setServer(v) }).catch(() => {})
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!focus) return
    sectionRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
    if (server) return
    const now = keys.value
    const field = !now.elevenLabs ? elevenRef : !now.anthropic ? anthropicRef : null
    field?.current?.focus()
  }, [focus, keys, server])

  const save = (patch) => {
    const next = keys.save(patch)
    setK(next)
    if ('voiceId' in patch) setVoice(next.voiceId)
    if ('name' in patch) setName(next.name)
    setResults([])
  }

  const check = async () => {
    setChecking(true)
    setResults([])
    try {
      setResults(await testLiveKeys())
    } catch (err) {
      setResults([[false, `Check failed: ${err?.message || err}`]])
    } finally {
      setChecking(false)
    }
  }

  const checkEcho = async () => {
    setEchoing(true)
    setEcho(null)
    try {
      setEcho(await live.echoCheck())
    } catch (err) {
      setEcho({ error: err?.message || String(err) })
    } finally {
      setEchoing(false)
    }
  }
  const listening = !!(liveState && liveState.on && liveState.conn === 'open' && liveState.listening)
  const awake = listening && !liveState.asleep

  const defaultVoice = pack?.models.defaultVoice || ''
  const customVoice = k.voiceId && k.voiceId !== defaultVoice ? k.voiceId : ''

  return (
    <div ref={sectionRef}>
      <div className="settings-section__label">Live conversation</div>
      {server ? (
        <div className="settings-row settings-row--stack">
          <span className="settings-row__label">
            On Nandi&apos;s voice server
            <span className="settings-row__hint live-keys__note">
              Live runs on Nandi&apos;s voice server for this page: no keys are kept in this browser. Asleep, only
              “Hey Nandi” is listened for, here, and nothing is sent; awake, your speech goes to the voice server, which
              hears it, decides what was meant for Nandi, answers by voice and sends your commands to Nandi&apos;s brain.
              {server.voice_id
                ? ' Voice ID is on there: once your voice is enrolled (Voice ID, below), only your voice can command Nandi.'
                : ' Voice ID is off on the voice server.'}
              {server.running ? '' : ' The voice server says Live is not running right now.'}
            </span>
          </span>
        </div>
      ) : (<>
      <div className="settings-row settings-row--stack">
        <span className="settings-row__label">
          Your own keys
          <span className="settings-row__hint live-keys__note">
            Live starts asleep: only “Hey Nandi” is listened for, in this browser, and nothing is sent until then.
            Awake, it hears everything here, decides what was meant for Nandi and answers by voice; your commands go
            to Nandi&apos;s brain, and “Nandi, so jao” or “bye bye” puts it back to sleep. It uses your own keys.
            Stored only in this browser for this site. Use keys with spend limits.
          </span>
        </span>
      </div>
      <KeyField id="live-key-eleven" title="ElevenLabs key" what="hearing and the voice" current={k.elevenLabs}
        inputRef={elevenRef} onSave={(v) => save({ elevenLabs: v })} />
      <KeyField id="live-key-anthropic" title="Anthropic key" what="the judge and the reports (Claude Haiku)" current={k.anthropic}
        inputRef={anthropicRef} onSave={(v) => save({ anthropic: v })} />
      <form className="settings-row settings-row--stack"
        onSubmit={(e) => { e.preventDefault(); save({ voiceId: voice }) }}>
        <label className="settings-row__label" htmlFor="live-voice">
          ElevenLabs voice ID
          <span className="settings-row__hint">{customVoice || 'George (the default)'} · optional</span>
        </label>
        <div className="settings-url">
          <input id="live-voice" className="settings-url__input" type="text" autoComplete="off" spellCheck={false}
            placeholder={defaultVoice || 'the default voice'} value={voice} onChange={(e) => setVoice(e.target.value)} />
          <button type="submit" className="settings-url__btn" disabled={cleanKey(voice) === k.voiceId}>Save</button>
          {customVoice && <button type="button" className="settings-url__btn" onClick={() => save({ voiceId: '' })}>Reset</button>}
        </div>
      </form>
      </>)}
      <form className="settings-row settings-row--stack"
        onSubmit={(e) => { e.preventDefault(); save({ name }) }}>
        <label className="settings-row__label" htmlFor="live-name">
          What should Nandi call you?
          <span className="settings-row__hint">
            {k.name ? `“${k.name}”, now and then` : 'optional'} · kept in this browser, used only by the judge{server ? ' (sent to the voice server when Live starts)' : ''}
          </span>
        </label>
        <div className="settings-url">
          <input id="live-name" className="settings-url__input" type="text" autoComplete="given-name" spellCheck={false}
            maxLength={40} placeholder="your first name" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="settings-url__btn" disabled={cleanName(name) === k.name}>Save</button>
          {k.name && <button type="button" className="settings-url__btn" onClick={() => save({ name: '' })}>Clear</button>}
        </div>
      </form>
      <div className="settings-row">
        <label className="settings-row__label" htmlFor="live-wake-sens">
          Wake sensitivity
          <span className="settings-row__hint">
            How easily “Hey Nandi” wakes Live (the same setting as voice mode&apos;s wake word). Raise it if she misses
            you; lower it if she wakes by herself.
          </span>
        </label>
        <select id="live-wake-sens" className="settings-select" value={wakeSens}
          onChange={(e) => { setWakeSensitivity(e.target.value); setWakeSens(getWakeSensitivity()) }}>
          {WAKE_SENSITIVITIES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      {!server && <div className="settings-row settings-row--stack">
        <span className="settings-row__label">
          Check
          <span className="settings-row__hint live-keys__note">
            A transcriber connection, a 2-character voice line (played here) and an 8-token reply.
          </span>
        </span>
        <div className="settings-url">
          <button type="button" className="settings-url__btn" onClick={check} disabled={checking}>
            {checking ? 'Checking…' : 'Test keys'}
          </button>
        </div>
        {results.length > 0 && (
          <ul className="live-keys__results" aria-live="polite">
            {results.map(([ok, msg], i) => (
              <li key={i} className={ok ? 'live-keys__ok' : 'live-keys__bad'}>{ok ? '✓' : '✗'} {msg}</li>
            ))}
          </ul>
        )}
      </div>}
      {live && (
        <div className="settings-row settings-row--stack">
          <span className="settings-row__label">
            Echo check
            <span className="settings-row__hint live-keys__note">
              With Live on and awake: Nandi says 3 of its saved lines and measures how much of its own voice the microphone
              still hears. A few dB over the room is good; +20 dB or more means the echo is barely removed. Costs a few
              seconds of transcriber time.
            </span>
          </span>
          <div className="settings-url">
            <button type="button" className="settings-url__btn" onClick={checkEcho} disabled={!awake || echoing}
              title={awake ? '' : listening ? 'Wake Live first (say “Hey Nandi” or press Wake)' : 'Turn Live on first'}>
              {echoing ? 'Listening…' : 'Check echo'}
            </button>
          </div>
          {echo && (
            <ul className="live-keys__results" aria-live="polite">
              <li className={echo.error ? 'live-keys__bad' : ''}>{echo.error ? `✗ ${echo.error}` : echo.text}</li>
            </ul>
          )}
        </div>
      )}
      {pack && !server && (
        <p className="settings-row__hint live-keys__note live-keys__uses">
          Hearing: ElevenLabs {pack.models.stt} (only your speech is sent) · Voice: {pack.models.tts} (falls back
          to {pack.models.ttsFallback}) · Judge: {pack.models.judge} · Conversation pack {pack.hash} (v{pack.version}).
          Day logs stay in this browser for {pack.timing.keepDays} days; no audio is stored.
        </p>
      )}
    </div>
  )
}
