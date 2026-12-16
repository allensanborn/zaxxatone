// A synthetic player: renders the sound of somebody playing a song on a buzzy
// slide instrument, so the whole game can be flown end to end without a human.
import { renderTone, mulberry32 } from '../../tools/signals.mjs';
import { midiToFreq } from '../../src/pitch.js';

// opts: sampleRate, speed (1), cents (0: how far off pitch the whole performance is),
//       semis (0: transposition), late (s after the beat each note starts), gap (s of
//       silence before each new note), glideTau (s: how fast the pitch slides to a new
//       note), vibrato (cents), amp, noise (rms), kind, countInHold (s: also play the
//       first note for this long before beat 0, as an eager player does),
//       jitter (cents: each note lands this far off at most, at random),
//       hold (1: the share of each note that is sounded; small values are taps),
//       swell (0: how much of a note's loudness comes only towards its end, 0 to 1)
// Returns { samples: Float32Array, lead: seconds of audio before beat 0,
//           spans: what was played, as [{ midi, start, end }] in seconds of that audio }.
export function renderPerformance(song, opts) {
  const sr = opts.sampleRate;
  const spb = 60 / (song.bpm * (opts.speed ?? 1));
  const late = opts.late ?? 0.03;
  const gap = opts.gap ?? 0.035;
  const glideTau = opts.glideTau ?? 0.012;
  const offset = (opts.semis ?? 0) + (opts.cents ?? 0) / 100;
  const vib = (opts.vibrato ?? 6) / 100;
  const amp = opts.amp ?? 0.25;
  const lead = opts.countInHold ?? 0;
  const hold = opts.hold ?? 1;
  const swell = opts.swell ?? 0;

  const rand = mulberry32(opts.seed ?? 7);
  const jitter = (opts.jitter ?? 0) / 100;
  const spans = song.notes.map((n) => ({
    midi: n.midi + (rand() * 2 - 1) * jitter,
    start: lead + n.beat * spb + late,
    end: lead + (n.beat + n.dur) * spb + late,
  }));
  if (lead > 0) spans.unshift({ midi: song.notes[0].midi, start: 0.02, end: lead - 0.08 });
  for (let i = 0; i < spans.length - 1; i++) spans[i].end = Math.min(spans[i].end, spans[i + 1].start - gap);
  spans[spans.length - 1].end -= gap;
  if (hold < 1) for (const s of spans) s.end = s.start + (s.end - s.start) * hold;

  let k = 0;
  const at = (t) => {
    while (k < spans.length - 1 && t >= spans[k + 1].start) k++;
    const s = spans[k];
    return t >= s.start && t < s.end ? s : null;
  };
  const freqAt = (t) => {
    const s = at(t);
    if (!s) return 0;
    const prev = k > 0 ? spans[k - 1] : null;
    const slide = prev && s.start - prev.end < 0.12 ? (prev.midi - s.midi) * Math.exp(-(t - s.start) / glideTau) : 0;
    return midiToFreq(s.midi + offset + slide + vib * Math.sin(2 * Math.PI * 5.5 * t));
  };
  const ampAt = (t) => {
    const s = at(t);
    if (!s) return 0;
    const grown = 1 - swell + (swell * (t - s.start)) / (s.end - s.start);
    return amp * grown * Math.min(1, (t - s.start) / 0.012, (s.end - t) / 0.015);
  };

  const seconds = lead + (song.totalBeats + 1) * spb;
  const samples = renderTone({ sampleRate: sr, seconds, kind: opts.kind ?? 'otama', freqAt, ampAt, noise: opts.noise ?? 0.002, seed: opts.seed ?? 7 });
  return { samples, lead, spans };
}

export function toBase64(float32) {
  return Buffer.from(float32.buffer, float32.byteOffset, float32.byteLength).toString('base64');
}
