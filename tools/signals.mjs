// Synthetic test signals: band-limited additive tones that stand in for a real
// instrument in the unit tests and in the fake-microphone end-to-end run.

// Deterministic PRNG so test runs are repeatable.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

// Rough "rubber mouth" resonance: two broad formants over a floor.
function formant(f) {
  const r = (fc, bw) => 1 / (1 + Math.pow((f - fc) / bw, 2));
  return 0.25 + 1.0 * r(900, 350) + 0.6 * r(2600, 600);
}

// Harmonic amplitude for partial k of fundamental f0.
function partialAmp(kind, k, f0) {
  switch (kind) {
    case 'sine':
      return k === 1 ? 1 : 0;
    case 'saw':
      return 1 / k;
    case 'square':
      return k % 2 === 1 ? 1 / k : 0;
    case 'pulse': // 30 % duty cycle
      return Math.abs(Math.sin(Math.PI * k * 0.3)) / k;
    case 'otama': // buzzy pulse through the formant filter
      return (Math.abs(Math.sin(Math.PI * k * 0.35)) / k) * formant(k * f0);
    default:
      throw new Error('unknown kind ' + kind);
  }
}

// Render a tone whose fundamental follows freqAt(t) (Hz), amplitude ampAt(t).
// opts: sampleRate, seconds | samples, kind, freqAt | freq, ampAt | amp, noise (rms),
//       dropFundamental, seed, startPhase
export function renderTone(opts) {
  const sr = opts.sampleRate;
  const n = opts.samples ?? Math.round(opts.seconds * sr);
  const kind = opts.kind ?? 'otama';
  const freqAt = opts.freqAt ?? (() => opts.freq);
  const ampAt = opts.ampAt ?? (() => opts.amp ?? 0.3);
  const rand = mulberry32(opts.seed ?? 1);
  const out = new Float32Array(n);
  let phase = opts.startPhase ?? rand() * 2 * Math.PI;
  const nyq = sr * 0.45;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f0 = freqAt(t);
    const a = ampAt(t);
    if (f0 > 0 && a > 0) {
      const kMax = Math.min(60, Math.floor(nyq / f0));
      let s = 0;
      let norm = 0;
      for (let k = opts.dropFundamental ? 2 : 1; k <= kMax; k++) {
        const ak = partialAmp(kind, k, f0);
        if (ak === 0) continue;
        s += ak * Math.sin(k * phase);
        norm += ak * ak;
      }
      out[i] = norm > 0 ? (a * s) / Math.sqrt(norm / 2 + 1e-12) / Math.SQRT2 : 0;
      phase += (2 * Math.PI * f0) / sr;
      if (phase > 2 * Math.PI * 1e6) phase -= 2 * Math.PI * 1e6;
    }
    if (opts.noise) out[i] += opts.noise * gauss(rand);
  }
  return out;
}

export function rms(buf) {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / buf.length);
}

export function cents(f, ref) {
  return 1200 * Math.log2(f / ref);
}

// 16-bit mono WAV.
export function encodeWav(samples, sampleRate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}
