/** In-place iterative radix-2 FFT. Length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((2 * Math.PI) / len) * (inverse ? 1 : -1);
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! / n;
      im[i] = im[i]! / n;
    }
  }
}

/** Hann-windowed linear chirp used as the calibration signal. */
export function makeChirp(sampleRate: number, f0 = 1500, f1 = 7000, ms = 120): Float32Array {
  const n = Math.round((sampleRate * ms) / 1000);
  const out = new Float32Array(n);
  const T = n / sampleRate;
  const k = (f1 - f0) / T;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    out[i] = Math.sin(2 * Math.PI * (f0 * t + 0.5 * k * t * t)) * w;
  }
  return out;
}

export interface ChirpMatch {
  /** Sample index in the recording where the chirp starts. */
  index: number;
  /** Peak correlation magnitude divided by the median magnitude. */
  ratio: number;
}

/** FFT cross-correlation matched filter. Returns null when the recording is too short. */
export function findChirp(recording: Float32Array, chirp: Float32Array): ChirpMatch | null {
  if (recording.length < chirp.length) return null;
  let n = 1;
  while (n < recording.length + chirp.length) n <<= 1;
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const br = new Float64Array(n);
  const bi = new Float64Array(n);
  for (let i = 0; i < recording.length; i++) ar[i] = recording[i]!;
  for (let i = 0; i < chirp.length; i++) br[i] = chirp[i]!;
  fft(ar, ai);
  fft(br, bi);
  // A * conj(B)
  for (let i = 0; i < n; i++) {
    const r = ar[i]! * br[i]! + ai[i]! * bi[i]!;
    const im = ai[i]! * br[i]! - ar[i]! * bi[i]!;
    ar[i] = r;
    ai[i] = im;
  }
  fft(ar, ai, true);
  const valid = recording.length - chirp.length + 1;
  const mags = new Float64Array(valid);
  let peak = 0;
  let peakIdx = 0;
  for (let i = 0; i < valid; i++) {
    const m = Math.abs(ar[i]!);
    mags[i] = m;
    if (m > peak) {
      peak = m;
      peakIdx = i;
    }
  }
  const sorted = Float64Array.from(mags).sort();
  const median = sorted[Math.floor(sorted.length / 2)] || 1e-12;
  return { index: peakIdx, ratio: peak / median };
}
