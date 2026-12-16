// Collects 128-sample render quanta into fixed-size stereo frames (default 20 ms @ 48 kHz)
// and posts them to the main thread without copying.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frame = (options.processorOptions && options.processorOptions.frameSamples) || 960;
    this.alloc();
  }
  alloc() {
    this.l = new Float32Array(this.frame);
    this.r = new Float32Array(this.frame);
    this.n = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const a = input && input[0];
    const b = (input && input[1]) || a;
    const len = a ? a.length : 128;
    for (let i = 0; i < len; i++) {
      this.l[this.n] = a ? a[i] : 0;
      this.r[this.n] = b ? b[i] : 0;
      if (++this.n === this.frame) {
        this.port.postMessage({ l: this.l, r: this.r }, [this.l.buffer, this.r.buffer]);
        this.alloc();
      }
    }
    return true;
  }
}
registerProcessor('capture-processor', CaptureProcessor);
