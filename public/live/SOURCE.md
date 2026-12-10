# silero_vad.onnx

The speech detector Live runs inside the page (`src/lib/live/web/vad.js`, on onnxruntime-web 1.20.1,
WebAssembly, one thread). It decides which 10 ms frames are speech, so only speech is sent to the
transcriber.

| | |
|---|---|
| Model | Silero VAD, v6.2 |
| Source | https://github.com/snakers4/silero-vad, tag `v6.2`, file `src/silero_vad/data/silero_vad.onnx` |
| sha256 | `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3` |
| Size | 2,327,524 bytes |
| Licence | MIT, "Copyright (c) 2020-present Silero Team" (https://github.com/snakers4/silero-vad/blob/master/LICENSE) |

The same bytes ship in pipecat-ai 1.16.0 (`pipecat/audio/vad/data/silero_vad.onnx`) and in the Nandi
Android app, so all three detect speech the same way. Some older notes call this file "v5": v6.2 keeps
v5's inputs and outputs.

## Inputs and outputs (16 kHz)

| name | type | shape | what |
|---|---|---|---|
| `input` | float32 | [1, 576] | 64 samples of context (the end of the previous window) + 512 new samples, each sample / 32768 |
| `state` | float32 | [2, 1, 128] | the recurrent state from the previous window (zeros at the start) |
| `sr` | int64 | [] (scalar) | 16000 |
| `output` | float32 | [1, 1] | the probability that the window is speech |
| `stateN` | float32 | [2, 1, 128] | the state for the next window |

After 156 windows (5 s) below 0.15 the state and context are reset, as the Pi client, pipecat and
the Android app do. Check the file with `sha256sum public/live/silero_vad.onnx`.
