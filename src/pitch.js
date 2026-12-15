// Monophonic pitch detection (YIN) tuned for a buzzy, harmonic-rich instrument.
//
// Pipeline for one analysis window:
//   1. remove DC, measure RMS
//   2. coarse YIN (cumulative mean normalized difference) on a decimated copy
//   3. refine the chosen lag at the full sample rate
//   4. refine again on multiples of the period: the dip at m*T locates T with
//      m times the precision, which is what keeps high notes within a cent or two
//
// Pure module: no DOM, no Web Audio. Used by the game and by the Node tests.

export const A4 = 440;

export function freqToMidi(freq, a4 = A4) {
  return 69 + 12 * Math.log2(freq / a4);
}

export function midiToFreq(midi, a4 = A4) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export function midiToName(midi, withOctave = true) {
  const m = Math.round(midi);
  const name = NOTE_NAMES[((m % 12) + 12) % 12];
  return withOctave ? name + (Math.floor(m / 12) - 1) : name;
}

// Analysis window length (power of two) covering roughly `seconds` of audio.
export function windowSizeFor(sampleRate, seconds = 0.043) {
  const want = sampleRate * seconds;
  let n = 256;
  while (n < want * 0.75) n *= 2;
  return Math.min(n, 32768);
}

export class PitchDetector {
  constructor(sampleRate, size, opts = {}) {
    this.sampleRate = sampleRate;
    this.size = size;
    this.minFreq = opts.minFreq ?? 65;
    this.maxFreq = opts.maxFreq ?? 2600;
    this.threshold = opts.threshold ?? 0.15; // YIN absolute threshold
    this.looseThreshold = opts.looseThreshold ?? 0.35; // fallback: best dip must beat this
    this.gate = opts.gate ?? 0.004; // RMS below this is treated as silence

    const dec = sampleRate >= 80000 ? 4 : sampleRate >= 40000 ? 2 : 1;
    this.dec = dec;
    this.nd = Math.floor(size / dec);
    this.srd = sampleRate / dec;
    this.tauMaxD = Math.min(Math.floor(this.srd / this.minFreq), Math.floor(this.nd / 2));
    this.tauMinD = Math.max(2, Math.floor(this.srd / this.maxFreq));
    this.wD = this.nd - this.tauMaxD;

    this.tauMax = this.tauMaxD * dec; // largest full-rate lag we look at
    this.w = size - this.tauMax - dec - 3; // full-rate integration window

    this.x = new Float32Array(size);
    this.y = new Float32Array(this.nd);
    this.cmnd = new Float32Array(this.tauMaxD + 2);
    this.result = { freq: 0, midi: 0, clarity: 0, rms: 0 };
  }

  // Difference function at the full sample rate for one integer lag.
  _d(tau) {
    const x = this.x;
    const w = this.w;
    let s = 0;
    for (let j = 0; j < w; j++) {
      const v = x[j] - x[j + tau];
      s += v * v;
    }
    return s;
  }

  // Minimum of the full-rate difference function near `center`, with parabolic
  // interpolation. Returns the fractional lag in this._lag and the dip value in this._val.
  _localMin(center, radius) {
    const lo = Math.max(1, center - radius);
    const hi = Math.min(this.tauMax + this.dec + 1, center + radius);
    let best = lo;
    let bestVal = Infinity;
    for (let t = lo; t <= hi; t++) {
      const v = this._d(t);
      if (v < bestVal) {
        bestVal = v;
        best = t;
      }
    }
    let lag = best;
    if (best > 1 && best < this.tauMax + this.dec + 1) {
      const a = this._d(best - 1);
      const c = this._d(best + 1);
      const denom = a - 2 * bestVal + c;
      if (denom > 0) {
        const delta = (0.5 * (a - c)) / denom;
        if (delta > -1 && delta < 1) lag = best + delta;
      }
    }
    this._lag = lag;
    this._val = bestVal;
  }

  // Analyse `input` (Float32Array of at least `size` samples, most recent audio).
  // Returns the shared result object; freq is 0 when no pitch is found.
  detect(input) {
    const n = this.size;
    const x = this.x;
    const res = this.result;
    res.freq = 0;
    res.midi = 0;
    res.clarity = 0;

    let mean = 0;
    for (let i = 0; i < n; i++) mean += input[i];
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const v = input[i] - mean;
      x[i] = v;
      energy += v * v;
    }
    const rms = Math.sqrt(energy / n);
    res.rms = rms;
    if (!(rms > this.gate)) return res;

    // --- decimate with a short triangular low-pass
    const dec = this.dec;
    const y = this.y;
    const nd = this.nd;
    if (dec === 1) {
      y.set(x.subarray(0, nd));
    } else if (dec === 2) {
      y[0] = (x[0] * 3 + x[1]) / 4;
      for (let i = 1; i < nd; i++) {
        const k = i * 2;
        y[i] = (x[k - 1] + 2 * x[k] + x[k + 1]) / 4;
      }
    } else {
      for (let i = 0; i < nd; i++) {
        const k = i * dec;
        let s = 0;
        for (let j = 0; j < dec; j++) s += x[k + j];
        y[i] = s / dec;
      }
    }

    // --- coarse YIN on the decimated signal
    const tauMax = this.tauMaxD;
    const tauMin = this.tauMinD;
    const w = this.wD;
    const cmnd = this.cmnd;
    cmnd[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      let s = 0;
      for (let j = 0; j < w; j++) {
        const v = y[j] - y[j + tau];
        s += v * v;
      }
      running += s;
      cmnd[tau] = running > 0 ? (s * tau) / running : 1;
    }

    let tau = -1;
    let t = tauMin;
    // If we start on the far slope of a dip that lies above maxFreq, step out of it first.
    while (t < tauMax && cmnd[t] < this.threshold && cmnd[t + 1] > cmnd[t]) t++;
    for (; t <= tauMax; t++) {
      if (cmnd[t] < this.threshold) {
        while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) {
      let best = -1;
      let bestVal = this.looseThreshold;
      for (let k = tauMin + 1; k < tauMax; k++) {
        if (cmnd[k] < bestVal && cmnd[k] <= cmnd[k - 1] && cmnd[k] <= cmnd[k + 1]) {
          bestVal = cmnd[k];
          best = k;
        }
      }
      if (best < 0) return res;
      tau = best;
    }
    if (tau >= tauMax) return res; // dip not bracketed: pitch is below our range
    const clarity = 1 - cmnd[tau];

    // parabolic interpolation of the coarse lag
    let tauC = tau;
    if (tau > 1 && tau < tauMax) {
      const a = cmnd[tau - 1];
      const b = cmnd[tau];
      const c = cmnd[tau + 1];
      const denom = a - 2 * b + c;
      if (denom > 0) tauC = tau + (0.5 * (a - c)) / denom;
    }

    // --- refine at the full rate
    this._localMin(Math.round(tauC * dec), dec + 1);
    let period = this._lag;
    const q1 = this._val / (2 * energy * (this.w / n) + 1e-12);

    // --- refine on multiples of the period
    for (let m = 2; m * period <= this.tauMax; m *= 2) {
      const center = Math.round(m * period);
      this._localMin(center, 1 + Math.ceil(0.15 * m));
      const q = this._val / (2 * energy * (this.w / n) + 1e-12);
      if (q > Math.max(0.06, 2.5 * q1 + 0.02)) break; // periodicity fades (slide, vibrato)
      const cand = this._lag / m;
      if (Math.abs(cand - period) > 0.02 * period) break;
      period = cand;
    }

    const freq = this.sampleRate / period;
    if (freq < this.minFreq * 0.97 || freq > this.maxFreq * 1.03) return res;
    res.freq = freq;
    res.midi = freqToMidi(freq);
    res.clarity = clarity;
    return res;
  }
}
