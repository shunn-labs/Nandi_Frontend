# Wake word test audio

Used by `../../wake.test.js` to run the real "hey Nandi" model (public/wakeword/) in Node. No recording of a
real person is here: the two voices are made by Kokoro, an open text-to-speech model, and the rest is noise.

| file | what it is |
|---|---|
| `hey_nandi_kokoro_padded.raw` | "hey Nandi" in a Kokoro voice (from the wake word project's synthetic test clips), with 1 s of quiet noise before and after |
| `not_wake_kokoro_padded.raw` | other speech in a Kokoro voice (a negative from the same set), padded the same way |
| `noise_padded.raw` | white noise, no speech (generated), padded the same way |
| `seed_noise.raw` | 4 s of uniform integer noise in [-1000, 1000) (numpy `default_rng(1234)`): the noise the detector's buffers start from, fixed so the scores are repeatable |
| `expected.json` | the score of every 80 ms chunk for the three clips, from the Pi client's Python detector (`exact` mode, threshold 0.95), started from `seed_noise.raw` |

All `.raw` files are 16 kHz, mono, 16-bit little-endian PCM. The padding is 1 s of `normal(0, 3)` noise on each
side. They are copied unchanged from the Android app's `core/src/test/resources/fixtures/`, where the phone's
`WakeWordDetectorTest` uses them; `expected.json` keeps only these three clips' `exact` scores.

Left out on purpose: the phone's `hello_en` clip (its voice was made by a text-to-speech service that is not
recorded anywhere, so it can't be shown to be an open model) and `hey_nandi_edge` (made with Microsoft Edge's
online voices).
