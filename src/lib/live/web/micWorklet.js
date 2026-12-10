// AudioWorklet for Nandi Live: mic -> 16 kHz mono PCM16, posted in 100 ms batches (1600 samples)
// to the main thread, which cuts them into 10 ms frames (web/mic.js). Copied from the wake word's
// worklet (lib/wakeword/worklet.js): if the AudioContext could not be created at 16 kHz (some
// browsers ignore the request), it downsamples here with a box filter + linear stepping.
class LiveMicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;   // `sampleRate` is the context rate (AudioWorkletGlobalScope)
    this.pos = 0;                      // fractional read position into `this.src`
    this.src = new Float32Array(0);
    this.out = new Int16Array(1600);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.ratio === 1) {
      for (let i = 0; i < ch.length; i++) this.push(ch[i]);
      return true;
    }
    const merged = new Float32Array(this.src.length + ch.length);
    merged.set(this.src, 0);
    merged.set(ch, this.src.length);
    const r = this.ratio, half = Math.max(1, Math.floor(r / 2));
    while (this.pos + half + 1 < merged.length) {
      const i = Math.floor(this.pos);
      let acc = 0, cnt = 0;
      for (let k = Math.max(0, i - half); k <= i + half; k++) { acc += merged[k]; cnt++; }
      this.push(acc / cnt);
      this.pos += r;
    }
    const drop = Math.max(0, Math.floor(this.pos) - half);
    this.src = merged.slice(drop);
    this.pos -= drop;
    return true;
  }

  push(v) {
    const s = Math.round(v * 32768);
    this.out[this.n++] = s > 32767 ? 32767 : s < -32768 ? -32768 : s;
    if (this.n === 1600) {
      const batch = this.out;
      this.out = new Int16Array(1600);
      this.n = 0;
      this.port.postMessage(batch, [batch.buffer]);
    }
  }
}
registerProcessor('nandi-live-mic', LiveMicCapture);
