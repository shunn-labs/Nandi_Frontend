# React Voice & Files Chat UI

## Quick start

```bash
npm create vite@latest
# (skip) — or just clone/extract this folder

# Inside this project:
npm install
npm run dev
```

Open http://localhost:5173

> Voice recognition works best in Chrome on desktop. Some browsers don’t support it.

The dev server always uses port **5173** (`strictPort`). If something else holds 5173 (another Vite app),
it refuses to start rather than moving to 5174. That is deliberate: 5174 is a different site to the browser,
so it would ask for the microphone again, and the audio server's CORS list only allows `localhost:5173`.

## Voice mode and the “Hey Nandi” wake word

Open voice mode with **Ctrl+H** (Ctrl on every OS; it works while typing too), the voice button, or the
command palette. It stays on until you end it (Ctrl+H again, or End). It behaves like the Raspberry Pi voice
client:

| Phase | What happens |
|---|---|
| **Say “Hey Nandi”** (asleep) | The mic is closed to the server. Only the on-device wake word listens. Saying "hey Nandi", "hi Nandi", tapping **Wake** or tapping the globe wakes her, with a rising beep. |
| **Listening → Hearing you** | The mic is open. If you say nothing within 6 s she goes back to sleep (falling beep). The audio server decides when your sentence ends. |
| **Thinking / Speaking** | The mic is closed again, so room talk can't interrupt her. **"Hey Nandi" interrupts:** her voice ducks, you speak, and she stops. |
| **Go on…** (follow-up) | For 15 s after a reply you can keep talking without the wake word. Then she sleeps. |

Other behaviour:
- **Drops:** if the connection drops (network, server restart, idle timeout), voice mode reconnects by itself, waiting 1, 2, 4 … 30 s between tries.
- **Settings ▸ Voice:**
  - wake word on/off (off = always listening, the old behaviour);
  - sensitivity: Normal = 0.95, the default; Strict = the model's 0.99; Sensitive = 0.9;
  - follow-up time;
  - beeps.

How it works:
- `src/lib/wakeVoice.js` holds the phases.
- `src/lib/wakeword/` holds the detector. `oww.js` and `worklet.js` are copied unchanged from
  [shunn-labs/Nandi_WakeWord](https://github.com/shunn-labs/Nandi_WakeWord) `integration/web/`.
- onnxruntime-web runs it as single-threaded WASM, so no special headers are needed. It loads only with voice
  mode, not with the main bundle.
- The detector listens to a clone of the voice session's mic track, so there's one capture and no second
  permission prompt.

**The model** lives in `public/wakeword/hey_nandi-2026-11-26/` (see `SOURCE.md` there). It is the `hey_nandi`
model trained with real recordings (Nandi_WakeWord PR #1), which beat the synthetic-only baseline on real
recordings: 90 % vs 0 % recall.
- **Updating it:** copy the new `.onnx`/`.json` into a new versioned folder, and point `WAKE_MODEL_DIR` in
  `src/lib/wakeword/wakeListener.js` at it. The folder name is the cache-buster.

## Live (the always-listening conversation agent, in this page)

The **LIVE** button in the top bar turns on Nandi Live. Live runs inside this page, in Chrome and in the
desktop app; no PC service is needed.
- Live starts **asleep**, like the phone and the Pi: only the "hey Nandi" model listens, inside this page.
  Nothing is sent anywhere and nothing costs while it sleeps.
- **"Hey Nandi"** (or a tap on the globe) wakes it, with a short chime. The last 2 s before the wake word go to
  Live too, so "Hey Nandi, lights off" works in one breath.
- **"Nandi, so jao"**, **"Nandi, bye bye"**, "you can sleep now" (or a tap on the globe) put it back to sleep at
  once, with a short goodbye ("Okay sir.", "See you later.") and a chime. It never asks first. When it is not sure
  that you meant Nandi, it stays awake and only shows a notice.
- After **5 minutes** in which nothing was said to Nandi it sleeps by itself, without a word or a sound. The clock
  stands still while a task runs, a card waits, you dictate a plan or the PC agent mode is on. (The number is
  `timing.idle_sleep_min` in the pack; 0 switches it off.)
- Awake, Live listens through this page's mic, all the time, and works out which lines are meant for Nandi.
- **One sentence can hold several things**, up to four: "turn on the fan and tell me the weather, then you can sleep".
  Each one goes to the brain as a command of its own, side by side, or one after the other when you say "after that". If the
  first of such a pair fails, the next is not done and Nandi says so. "Sleep" and "PC agent on / off" in the same sentence
  come last: before it sleeps, Nandi waits up to 8 s for the results, and a longer job goes on without it.
- Commands go to the brain with this page's sign-in, up to four at the same time. Results land on this screen as usual.
  While Live is awake it keeps **one signed-in connection** to the brain, so a command doesn't wait for a new
  connection and sign-in; it is let go when Live sleeps or goes off.
- A **low-risk** command (lights, fan, volume, music, an alarm, a question) goes to the brain at once. A **risky**
  one (call, message, send, delete, pay, shut down) is named first and waits 2 s, so a misheard one can still
  be stopped with "ruko". The judge marks the risk, and a word list in the pack makes sure.
- Nandi tells the results in **one spoken report** at your next pause.
- **One Nandi.** Live talks like the brain's Nandi: a close friend who is very capable, warm and short, never
  "sir", your name now and then. The same personality text is in the brain's spoken rules and in every Live
  prompt (`persona` in the pack). Acks are short or skipped: none while you talk, only the first of several
  quick commands, never the same words twice in a row; a risky command is always named. The saved quick lines
  (goodnight, "yes?", "stopped"…) have 6 to 12 versions each, picked at random and never one of the last two.
- At each wake the judge also sees the **last few lines of your chat** with Nandi, so "do that again" or a
  follow-up to the chat makes sense. The other way round, small talk Live answers by itself is saved in
  Nandi's conversation (when the brain supports it), so the chat later knows what you said in Live. Room talk
  and calls are never saved: only lines that were for Nandi.

**Your keys.** Live uses your own ElevenLabs and Anthropic keys. Paste them in **Settings ▸ Live conversation**:
- **ElevenLabs key:** hearing (Scribe) and the voice.
- **Anthropic key:** the judge and the reports (Claude Haiku).
- **Voice ID:** optional; the default voice is used without one.
- **What should Nandi call you?** Optional. Kept in this browser, used only by the judge and the reports
  (Nandi uses it now and then, not in every line).
- **Test keys** makes one tiny call to each service: a transcriber connection, the word "OK" in the voice
  (played here), and an 8-token Claude reply.
- **Wake sensitivity:** how easily "hey Nandi" wakes Live. The same setting as voice mode's wake word (Strict uses
  the model's own 0.99; Normal 0.95 is the default; Sensitive 0.9).
- **Check echo** (with Live on and awake): Nandi says 3 of its saved lines and reports how much of its own voice the mic
  still hears, over the room level. A few dB is good; +20 dB or more means the echo is barely removed. Each
  result is also kept in this browser (`nandi.live.echo-checks`), to compare the desktop app, Chrome and speakers.
- The keys are stored only in this browser, for this site (`localStorage`, `nandi.live.*`), and shown masked.
  Use keys with spend limits: anyone who can run code in this page could read them.

**The button.** With a key missing, LIVE opens those settings. Otherwise it asks for the mic and starts;
press it again to stop.
- After a reload while Live was on, Live starts again by itself if the page may play sound. If it may not
  yet, it shows "Tap anywhere to resume Live".
- Only one page drives Live at a time. Pressing LIVE in a second tab follows the first one: it shows what Live
  hears (the captions and the Transcript), and its globe tap (wake, sleep), Off and Check echo reach the page
  that drives it.
- Off stops the mic, the voice and the transcriber at once. Commands not yet sent to the brain are dropped.
  One the brain is already running finishes and shows on screen, but is never spoken, not even after Live is
  on again.

**On the screen** there is no Live panel: the globe is Live's light and switch.
- A thin ring and a dot round the globe are green while Live is awake, red while it is asleep (the top bar's
  LIVE dot is hollow then) and amber while it starts. Tapping the globe wakes Live or puts it to sleep, as
  "hey Nandi" and "Nandi, so jao" do. LIVE in the top bar turns it on and off.
- The captions show two lines only: your words (live while you speak) and what Nandi last said. They fade
  about 4 s after the last change.
- The console's **Transcript** tab keeps everything Live heard, with how it took each line ("for Nandi",
  "ignored", "skipped"), and everything Nandi said, next to the chat.
- What the brain does for each command shows as a task card (below). "Nandi, ruko" still stops everything.
Tasks given before Live fell asleep still finish, and their results are told in the brain's own words.

**Task cards.** A brain that sends them (Nandi_Brain_Server `manager/work.py`) shows each task as a card
while it runs: a command said to Live, typed, or a scheduled run.
- **Steps:** each tool call is a step. It shows a turning ring while it runs, a ✓ that draws itself when it
  worked, a ✗ with the reason when it failed, and ■ when stopped.
- **Stop:** **Stop** on the card stops the whole task. The small ■ on a running step stops only that step,
  and a phone or PC task also gets the device's own stop.
- **Folding away:** a card folds away 10 s after it ends (15 s after a failure). It stays in the console's
  **Activity** tab.
- **Layout:** while cards show, the globe moves aside (left; on a phone, above them). Up to three cards
  show. Older running tasks, and commands Live has not sent yet ("Next"), are pills under them. With windows
  on the stage, each task is one line in the dock.
- **Waiting on you:** a task that waits on an Allow card says so. With Live awake, it tells you what to say.
- **An older brain** sends no task cards: the old job pill shows instead.
- While Live is on, voice mode and the mic in the chat bar wait, and replies are shown but not read out.
  Nandi has one voice and one ear.
- An Allow/Deny card for Live's task is passed on to Live, so Nandi says once that she needs your OK.

**How it runs:**
- The mic goes through Silero VAD in the page (`public/live/silero_vad.onnx` on onnxruntime-web, see
  `public/live/SOURCE.md`). Only stretches of speech are sent to ElevenLabs Scribe; silence and noise never
  leave the page.
- Each Scribe connection uses a fresh single-use token, minted with your key, because a browser socket can't
  send the key header.
- The judge is Claude Haiku through the official `@anthropic-ai/sdk`. It is loaded only when Live first needs
  it.
- The voice is ElevenLabs v4 Turbo, falling back to Flash v2.5 if your account refuses v4 Turbo. Now and then
  a line carries a voice tag such as [laughs], which v4 Turbo acts out; tags are never shown, are taken out for
  Flash, and the pack's `persona.voice_tags` switch turns them off.
- While asleep, each 10 ms of audio goes only to the "hey Nandi" model (`public/wakeword/`, the same files
  voice mode uses, on the same onnxruntime-web). The speech detector, Scribe and Claude get nothing.
- The first wake makes the saved quick lines ("Okay sir", …) once with your voice, and keeps them in this
  browser.
- In the desktop app (`Nandi_Desktop_Assistant`), the tray's **Live conversation**, **Ctrl+Alt+L** and
  `nandi --live` send the `live` desktop command. The `wake` command is the talk key: from desktop app 0.3 it
  wakes Live and brings up Live's card (see "In the desktop app" below); from an older app it wakes Live when
  it is on and is one spoken turn when it is off. The page reports `live`, `liveListening` and (0.3)
  `liveAsleep` back for the tray; `liveDown` is always false now.

**Where the code is:**
- `src/lib/live.js`: the button and the panel state.
- `src/lib/live/`: the core. This page leads: a change to Live is made here first, then carried into the
  reference repo (`Nandi_Chetana`, folder `spec/`) and ported to the phone and the Pi from there
  (`src/lib/live/pack/SOURCE.md`).
- `src/lib/live/pack/conversation-pack.json`: every number, word list and instruction Live uses. After editing
  it run `node scripts/live-pack-stamp.mjs` (a pack edited without its new stamp fails the tests).
- `src/lib/live/web/`: the browser parts and the engine.
- `src/components/LiveSettings.jsx`; the globe's light and tap (`Core.jsx`, `src/lib/globe.js`); the captions
  (`Captions.jsx`); the task cards (`WorkStack.jsx`, `src/lib/work.js`); Live's lines in the Transcript
  (`src/lib/liveLog.js`).
- Tests run with `npm test`; none of them need a browser, the network or keys.

### The Live lab (dev only)

`scripts/live-lab.mjs` runs your recordings through Live in a headless Chrome, on `live-lab.html`. It starts
the Vite dev server on 127.0.0.1:5173 if it isn't running. The page is served only in dev; `npm run build`
still builds only `index.html`.

The folder you give holds `<name>.wav` files (16 kHz, 16-bit) and a `<name>.json` with a label
(`{"label": "nandi"}`, or "person", …) for each, as the app's "Run test lines" uses. The recordings are read
from that folder in place, never copied.

```bash
node scripts/live-lab.mjs --mode setup                    # once: paste the keys in the window that opens
node scripts/live-lab.mjs --mode gate --dir ~/live-tests  # speech detector + gate only (free, nothing leaves the page)
node scripts/live-lab.mjs --mode lines --dir ~/live-tests # each recording through Scribe and the judge: the score
node scripts/live-lab.mjs --mode pipeline --dir ~/live-tests  # real time through the whole engine: one heard line each
node scripts/live-lab.mjs --mode wake --dir ~/live-tests  # the "hey Nandi" model only, as Live hears asleep (free)
```

- `wake` needs no labels. It lists which recordings woke Live and the top score of each; a recording whose
  `.json` "text" holds "hey Nandi" / "hi Nandi" should wake it, any other wake is a false wake. It also says how
  many would wake at each wake sensitivity.

- `lines` and `pipeline` make real calls with the saved keys and cost a little. Nothing is spoken, and the
  commands are pretend.
- The browser profile keeps the keys in `node_modules/.cache/live-lab-profile`, outside git. Change it with
  `--profile`.
- Other options: `--chrome <path>`, `--url <lab page>`, `--pace <x>` (lines; default 2), `--headed`.

## The cards on the stage

Everything Nandi shows is a card. What a card may do (how long it stays, its lock, what "clear" does with it) is
the brain's rule book (`docs/client-control.md` there); this page keeps to it and tells the brain what is open.

**Where the code is** (`src/lib/stage/`, TypeScript, plain logic without a browser):
- `rules.ts`, `desk.ts`: every act on a card (number, lock, small, full, clear, bring back), the same for a button,
  a key, his words and a timer. Tested with the brain's own list, `card-cases.json`.
- `layout.ts`: which box each card gets. The stage is cut side by side and one above the other until every card has
  a box, so the whole stage is used. `looks.ts`: what each kind of card needs for that.
- `Stage.jsx` draws it, `Fit.jsx` measures a text and lets its letters grow with its box, `useTalkCorner.js` gives
  the Nandi box its corner.

**In his own words.** "Close the second card", "screen saaf karo", "make the picture bigger", typed or said to Live,
are done by the brain's client control at once: by word rules, or for a free sentence by a small AI. Then the card
just does it. There is no task card, no answer and no Nandi box; a soft sound says it was done, and one line comes only
when it could not be done ("There is no card 5."). The brain marks such an answer with `screen`. The page holds the
box back for a typed line that may be one (`src/lib/cardLine.js`, Live's own word list) until the brain has said so.
In the console's Transcript these lines carry the mark "cards".

```bash
npm test                  # the plain logic, no browser (also: npm run types)
npm run layout-cases      # after a change in layout.ts: writes the list of boxes the app's Kotlin copy is tested with
npm run cards             # the real page in a headless Chrome, about half a minute
npm run cards -- key two  # only these checks
npm run cards -- --serve  # just the page and the stand-in brain, to click through by hand
```

`npm run cards` needs a working copy of the brain beside this one (`BRAIN_DIR`, `BRAIN_PYTHON`): the page runs
against its stand-in (`test/card_bench.py`), which has the real card rules but no model, no database and no keys.
Pictures of every scene go to the temp folder (`CARDS_SHOTS`).

## In the desktop app

Inside the Nandi desktop app (`Nandi_Desktop_Assistant`, which shows this page in its own window) the page
runs in desktop mode (`src/lib/desktop.js`). From desktop app 0.2 (contract 2):
- There is no voice mode, wake word or pop-up in the desktop app. **Live** is the always-listening
  conversation; the tray, **Ctrl+Alt+L** and `nandi --live` switch it.
- **Clicking the core is one spoken turn:** the mic listens until you click again (or press Space), the words
  are sent at once and the reply is read out, whatever "Auto-send after speech" and "Auto-speak" say. While
  Live is on, the mic and the core say so instead: Live is the ear then.
- The chat-bar mic and hold-Space dictation work as in a browser.
- **Settings ▸ Desktop app** opens the app's own Settings window (server, start at login, updates, the PC tools
  service). An older desktop app (0.1) gets a note to update it instead.
- The page tells the tray whether it is connected and whether Live is on, listening or stopped with an error.

From desktop app 0.3 (contract 3), Live has a card over the other apps, like the phone's Live pop-up:
- **When it comes up:** Live wakes ("hey Nandi", or **Ctrl+Alt+N**) while Nandi's own window isn't in front.
  It sits at the bottom of the screen the mouse is on and doesn't take the keyboard from the app you are in.
- **What it shows:** Live's state, the mic level (green while the speech gate is open, the only time audio
  leaves the PC), what is being heard or what you last said to Nandi, Nandi's last words, and any error.
  **Sleep** (or the X, or Esc) puts Live to sleep and the card away; **Open Nandi** brings the app forward
  (Live stays awake).
- **When it goes:** after Live falls asleep ("Nandi, so jao", "bye bye", Sleep) it waits 2.5 s, then for
  Nandi to stop speaking and for the mouse to have been off it for 10 s (a minute at most), and slides away.
  It goes at once when Live is switched off, when Nandi's window comes in front, and when something the card
  can't show arrives (an Allow or a question, a plan, a picture or a file): the app opens on it instead.
  Closed by the window manager, it stays hidden until Live next wakes.
- **Ctrl+Alt+N** (also the tray's **Talk to Nandi** and `nandi --wake`): Live on, it wakes Live (awake
  already, it stays awake and the card comes back up). Live off, it starts Live and wakes it as soon as it
  listens; with a Live key missing, the app comes forward on Settings › Live conversation instead. The key
  never puts Live to sleep. **Settings ▸ Desktop app** says whether the key could be set up.
- Live starts asleep, as everywhere, and never starts by itself when the app starts.
- The page says `ready({ talk: true })` to the app (it answers the talk key itself, so the app doesn't bring
  its window forward for it) and reports `liveAsleep` and `talk` for the tray.
- Where the code is: `src/lib/livePopup.js` (when the card comes and goes, what it says; tested by
  `npm test`), `src/components/desktop/LivePopup.jsx` and `popupWindow.js` (the window the card is drawn
  into; this page draws it, the app places it), and the contract-3 calls in `src/lib/desktop.js`.

From desktop app 0.7 (contract 5), the **PC agent mode** shows Nandi's small globe with one line of text at the
bottom right of the screen the mouse is on, instead of the card:
- **What the line says:** your last words while you speak, then what Nandi understood in at most 8 words ("Open
  YouTube in Brave"), green when it is done. "Nandi is working on it" when it went to the normal road, "Waiting
  for your OK" when a card waits (the app opens on it, as from Live's card).
- There is no box, and clicks go through it to the app underneath. The mode ends by voice or in Nandi's window; if
  Live is still awake then, its card is back.
- Where the code is: `src/lib/pcCaption.js` (what the line says and for how long), `src/components/desktop/PcCaption.jsx`
  (the drawing), `drawnWindow.js` (a window this page draws and the app places; the card uses it too).

An older desktop app keeps its behaviour: no card; a `wake` from it wakes Live when Live is on, and is one
spoken turn when it is off.

In a browser nothing changes: voice mode and "Hey Nandi" work as described above.

## Microphone / camera permission

A web page can't grant itself permission. The browser remembers it **per site (origin)**, across restarts and
days, until you clear the site's data, but only if you pick the persistent option when it asks:
- **Chrome / Edge:** "Allow while visiting the site", not "Allow this time".
- **Firefox:** tick "Remember this decision".
- **Safari:** Settings for this website ▸ Microphone/Camera ▸ Allow.

Settings ▸ Voice ▸ *Microphone & camera access* shows the current state and has an **Allow now** button that
grants both at once, so later features don't stop to ask. If the browser forgets an earlier "yes", voice mode
explains how to make it stick. The app also skips its extra "is the mic allowed?" request once permission is
already granted.

## Live views and their sound

A camera can send its microphone along: picture and sound are one stream, and both play in the same tile.
- **Watching:** a view with sound has a speaker button in its corner. It starts on, except on the device that is
  itself the microphone (it would whistle) and in a browser that plays no sound before a tap. "Show me the camera
  without sound" doesn't fetch the sound at all.
- **Sharing this device's camera:** the microphone button on the camera's own tile, "Share camera with sound" in
  the command list, or by voice. It is off until then, and "off" really stops the microphone.
- A stream with sound counts as a microphone: Sanjay opens it only for its owner's login. Another login sees a
  note instead of the picture, until the microphone is off again.

- **The way:** in the house the video comes from the PC directly, in full HD. Outside it comes from the PC through
  Cloudflare's relay service, as 720p. When the PC is off, the server steps in. Sanjay picks the way; if a connection
  doesn't come up, the tile tries the next one by itself. Hold the pointer over the tile's state to see which it is.
- When a connection ends (a camera's sound is switched, a phone changes networks, a relay restarts), the tile
  notices at once and is back in a second or two. If a camera is connected but sends nothing, the tile says "the
  picture stands still".
- After a pause of some seconds a browser plays from a long buffer for up to a minute, so the picture runs late. The
  tile notices (more than 0.4 s for four seconds) and swaps to a fresh connection while the old one plays on.

Where the code is: `src/lib/mediaHub.js` (sending and playing), `src/lib/mediaRoute.js` (which way), `src/lib/tileSound.js` (when a tile starts muted
and what its button says; tested by `npm test`), `src/components/VisionBox.jsx` (the tile).

## Hooking up your own AI

Open `src/lib/aiAdapter.js` and set `USE_MOCK = false`. Replace the example with a `fetch` call to your backend (or OpenAI proxy). You’ll receive the full `history` and `attachments` metadata.

```js
export async function chat(history, attachments){
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ history, attachments })
  })
  const data = await res.json()
  return data.reply
}
```

## Build

```bash
npm run build
npm run preview
```
