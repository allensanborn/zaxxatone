// Reading a Standard MIDI File and pulling one melody line out of it.
//
// A MIDI file holds several parts (tracks, and channels within a track), each of
// which may play chords. The game needs one note at a time, so: list the parts,
// guess which one is the tune, and reduce it to its top line.
//
// The file is whatever somebody was given, so nothing in it is taken on trust: every
// read stays inside the file, every loop is bounded by its size, and what comes out is
// held to TUNE_LIMITS.
//
// Pure module, covered by tests/midi.test.mjs and tests/properties.test.js.

import { TUNE_LIMITS } from './songs.js';

const MAX_FILE_NOTES = 200000; // in the whole file: far more than any piece of music has
const MAX_STACK = 16; // the same key struck again while it still sounds, this many deep
const MAX_NAME = 60; // characters of a track's name

function fail(msg) {
  const e = new Error(msg);
  e.midi = true;
  return e;
}

// bytes: Uint8Array. Returns { division, tempos: [{tick, bpm}], timeSigs: [{tick, num, den}],
// tracks: [{ name, notes: [{ midi, start, end, channel }] }] } with times in ticks.
// A track that is cut off or damaged is read as far as it makes sense.
export function parseMidi(bytes) {
  const n = bytes.length;
  let p = 0;
  const tag = () => {
    const s = String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
    p += 4;
    return s;
  };
  const u32 = () => {
    const v = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
    p += 4;
    return v;
  };
  const u16 = () => {
    const v = (bytes[p] << 8) | bytes[p + 1];
    p += 2;
    return v;
  };
  // A variable-length number: up to four bytes of seven bits. -1 if it does not end
  // within that, or within the track.
  const varlen = (end) => {
    let v = 0;
    for (let i = 0; i < 4 && p < end; i++) {
      const c = bytes[p++];
      v = v * 128 + (c & 0x7f);
      if (!(c & 0x80)) return v;
    }
    return -1;
  };

  if (n < 14 || tag() !== 'MThd') throw fail('This is not a MIDI file.');
  const headerLen = u32();
  const headerEnd = p + headerLen;
  u16(); // format
  const trackCount = u16();
  const division = u16();
  if (division & 0x8000 || division === 0) throw fail('This MIDI file uses a timing format the game cannot read.');
  p = headerEnd;

  const tracks = [];
  const tempos = [];
  const timeSigs = [];
  let total = 0;
  for (let t = 0; t < trackCount && p + 8 <= n; t++) {
    const id = tag();
    const len = u32();
    const end = Math.min(p + len, n);
    if (id !== 'MTrk') {
      p = end;
      continue;
    }
    let tick = 0;
    let running = 0;
    let name = '';
    // channel * 128 + note -> { starts, head }: the start ticks of the notes still sounding,
    // oldest first from `head` on. Taking from the head costs the same however many wait.
    const open = new Map();
    const notes = [];
    const close = (key, at) => {
      const q = open.get(key);
      if (!q || q.head >= q.starts.length) return;
      const start = q.starts[q.head++];
      if (q.head === q.starts.length) {
        q.starts.length = 0;
        q.head = 0;
      } else if (q.head >= 1024) {
        q.starts = q.starts.slice(q.head);
        q.head = 0;
      }
      if (at > start) {
        if (++total > MAX_FILE_NOTES) throw fail('That file has more notes in it than the game can read.');
        notes.push({ midi: key & 127, start, end: at, channel: key >> 7 });
      }
    };
    while (p < end) {
      const delta = varlen(end);
      if (delta < 0 || p >= end) break;
      tick += delta;
      let st = bytes[p];
      if (st & 0x80) {
        p++;
        if (st < 0xf0) running = st;
      } else {
        st = running;
      }
      if (st === 0xff) {
        if (p >= end) break;
        const type = bytes[p++];
        const l = varlen(end);
        if (l < 0 || p + l > end) break; // the event runs past the end: a cut-off file
        if (type === 0x51 && l === 3) {
          const us = (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2];
          if (us > 0) tempos.push({ tick, bpm: 60000000 / us });
        } else if (type === 0x58 && l >= 2) {
          const num = bytes[p];
          const pow = bytes[p + 1];
          if (num >= 1 && pow <= 6) timeSigs.push({ tick, num, den: 1 << pow });
        } else if (type === 0x03 && !name) {
          for (let i = 0; i < l && i < MAX_NAME; i++) name += String.fromCharCode(bytes[p + i]);
        }
        p += l;
      } else if (st === 0xf0 || st === 0xf7) {
        const l = varlen(end);
        if (l < 0 || p + l > end) break;
        p += l;
      } else if (st >= 0x80 && st < 0xf0) {
        const kind = st & 0xf0;
        const two = kind !== 0xc0 && kind !== 0xd0; // data bytes: program change and channel pressure have one
        if (p + (two ? 2 : 1) > end) break;
        const ch = st & 0x0f;
        const a = bytes[p++] & 127;
        const b = two ? bytes[p++] & 127 : 0;
        const key = ch * 128 + a;
        if (kind === 0x90 && b > 0) {
          let q = open.get(key);
          if (!q) open.set(key, (q = { starts: [], head: 0 }));
          if (q.starts.length - q.head < MAX_STACK) q.starts.push(tick);
        } else if (kind === 0x80 || kind === 0x90) {
          close(key, tick);
        }
      } else {
        break; // not something a MIDI file should contain: stop reading this track
      }
    }
    for (const [key, q] of open) while (q.head < q.starts.length) close(key, tick);
    notes.sort((x, y) => x.start - y.start || y.midi - x.midi);
    tracks.push({ name: name.replace(/[^\x20-\x7e]/g, '').trim(), notes });
    p = end;
  }
  tempos.sort((a, b) => a.tick - b.tick);
  timeSigs.sort((a, b) => a.tick - b.tick);
  return { division, tempos, timeSigs, tracks };
}

// The parts that could be the tune: one per track and channel that has notes,
// leaving out the percussion channel. Each: { label, notes, count, lo, hi, chords, score }.
export function midiParts(parsed) {
  const parts = [];
  parsed.tracks.forEach((track, ti) => {
    const byChannel = new Map();
    for (const note of track.notes) {
      if (note.channel === 9) continue;
      if (!byChannel.has(note.channel)) byChannel.set(note.channel, []);
      byChannel.get(note.channel).push(note);
    }
    for (const [ch, notes] of byChannel) {
      if (notes.length < 4) continue;
      let lo = 127;
      let hi = 0;
      let sum = 0;
      let overlaps = 0;
      for (let i = 0; i < notes.length; i++) {
        const x = notes[i];
        lo = Math.min(lo, x.midi);
        hi = Math.max(hi, x.midi);
        sum += x.midi;
        const next = notes[i + 1];
        if (next && next.start < x.start + (x.end - x.start) * 0.5) overlaps++;
      }
      const base = track.name || `Track ${ti + 1}`;
      parts.push({
        label: byChannel.size > 1 ? `${base}, channel ${ch + 1}` : base,
        notes,
        count: notes.length,
        lo,
        hi,
        mean: sum / notes.length,
        chords: overlaps / notes.length,
        score: 0,
      });
    }
  });
  const most = parts.reduce((m, x) => Math.max(m, x.count), 0);
  for (const x of parts) {
    const named = /melod|lead|vocal|voice|sing|sopran|solo|flute|violin|tune/i.test(x.label);
    const backing = /bass|drum|perc|chord|accomp|pad|left hand|\blh\b/i.test(x.label);
    x.score = x.mean / 12 + (named ? 3 : 0) - (backing ? 3 : 0) - x.chords * 4 - (x.count < most * 0.25 ? 3 : 0);
  }
  return parts;
}

export function bestPart(parts) {
  let best = -1;
  for (let i = 0; i < parts.length; i++) if (best < 0 || parts[i].score > parts[best].score) best = i;
  return best;
}

const GRID = 24; // steps per beat: fits sixteenths and triplets
const snap = (beats) => Math.round(beats * GRID) / GRID;

// One line from a part, as { bpm, beatsPerBar, pickup, notes: [{ midi, beat, dur }], shifted, truncated }.
// Beats are quarter notes; beat 0 is the first note. Where several notes sound at once the
// highest wins. `shifted` is how many semitones the line was moved (whole octaves) to sit in
// a comfortable range.
export function melodyFromPart(parsed, part) {
  const div = parsed.division;
  const tol = div / 8;
  const line = [];
  for (const x of part.notes) {
    const last = line[line.length - 1];
    if (last) {
      if (x.start - last.start <= tol) {
        if (x.midi > last.midi) {
          last.midi = x.midi;
          last.end = x.end;
        }
        continue;
      }
      if (last.end > x.start + tol && x.midi < last.midi) continue; // under a held higher note
      if (last.end > x.start) last.end = x.start;
    }
    line.push({ midi: x.midi, start: x.start, end: x.end });
  }
  let notes = line.filter((x) => x.end - x.start >= div / 16);
  if (!notes.length) throw fail('No tune could be found in that part.');
  let truncated = notes.length > TUNE_LIMITS.notes;
  if (truncated) notes = notes.slice(0, TUNE_LIMITS.notes);

  // bar length and where the first note falls in its bar
  const first = notes[0].start;
  let sig = { num: 4, den: 4 };
  for (const s of parsed.timeSigs) if (s.tick <= first) sig = s;
  const quarters = (sig.num * 4) / sig.den;
  const beatsPerBar = Number.isFinite(quarters) ? Math.max(1, Math.min(TUNE_LIMITS.maxBeatsPerBar, quarters)) : 4;
  const b0 = first / div;
  let into = b0 % beatsPerBar;
  if (into < 0.02 || beatsPerBar - into < 0.02) into = 0;
  let pickup = into > 0 ? beatsPerBar - into : 0;
  if (Math.abs(pickup * 4 - Math.round(pickup * 4)) > 0.02) pickup = 0;
  pickup = Math.round(pickup * 4) / 4;
  if (!(pickup >= 0 && pickup < beatsPerBar)) pickup = 0;

  let bpm = 0; // the tempo in force at the first note, or failing that the first one given
  for (const t of parsed.tempos) if (t.tick <= first || !bpm) bpm = t.bpm;
  bpm = Math.max(TUNE_LIMITS.minBpm, Math.min(TUNE_LIMITS.maxBpm, Math.round(bpm || 120)));

  const out = [];
  for (const x of notes) {
    const beat = snap((x.start - first) / div);
    const dur = Math.max(1 / GRID, snap((x.end - x.start) / div));
    const prev = out[out.length - 1];
    if (prev && beat <= prev.beat) continue;
    // A tune longer than the game takes is cut there (the notes are on a grid, so one
    // that starts before the limit has room for at least a grid step).
    if (beat >= TUNE_LIMITS.beats) {
      truncated = true;
      break;
    }
    if (beat + dur > TUNE_LIMITS.beats) truncated = true;
    out.push({ midi: x.midi, beat, dur: Math.min(dur, TUNE_LIMITS.beats - beat) });
  }
  // close up the small gaps a played performance leaves between notes, and trim overlaps
  for (let i = 0; i < out.length - 1; i++) {
    const a = out[i];
    const space = out[i + 1].beat - a.beat;
    const gap = space - a.dur;
    if (gap < 0 || (gap <= space * 0.3 && gap <= Math.max(0.26, space * 0.12))) a.dur = space;
  }

  let lo = 127;
  let hi = 0;
  for (const x of out) {
    lo = Math.min(lo, x.midi);
    hi = Math.max(hi, x.midi);
  }
  let shifted = 0;
  while ((lo + hi) / 2 + shifted > 74) shifted -= 12;
  while ((lo + hi) / 2 + shifted < 58) shifted += 12;
  if (shifted) for (const x of out) x.midi += shifted;

  return { bpm, beatsPerBar, pickup, notes: out, shifted, truncated };
}
