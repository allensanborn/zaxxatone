// The flight report: what a flight looked like to the game, written out as numbers.
//
// It is there so that a player whose ship "did not follow" can show somebody what happened
// without a recording. Nothing in it is sound. For every analysis of the microphone the game
// keeps the level, the pitch it read and what it made of them; for every picture drawn, how
// long that took. All of it is held in memory, for the last flight only, and it leaves the
// device only if the player copies the report and sends it to someone.

import { midiToName } from './pitch.js';
import { ENV_STEP, ENV_FROM } from './tracker.js';

// Why an analysis was not taken for playing (PitchTracker.why), as kept in the log.
export const WHY = ['', 'quiet', 'unclear', 'echo', 'guide'];
// In the log, one more: the analysis was taken, but only once the game's own guide notes had
// been taken out of the sound (see notch.js).
export const CLEANED = 5;

const COLS = 9;
const MAX_ROWS = 45000; // about twelve minutes of analyses
const MAX_FRAMES = 90000;

function grow(arr, need) {
  if (need <= arr.length) return arr;
  const next = new Float32Array(Math.max(need, arr.length * 2));
  next.set(arr);
  return next;
}

export class FlightLog {
  constructor() {
    this.rows = new Float32Array(COLS * 2048);
    this.n = 0;
    this.frames = new Float32Array(2 * 4096); // per picture: wall-clock step and song-clock step, ms
    this.nf = 0;
    this._wall = -1;
    this._clock = 0;
  }

  // One analysis of the microphone.
  //   t: audio clock (s). beat: the place in the song it is judged at. level: loudness (RMS) of
  //   the analysis window. heard: the pitch read from it, as a MIDI number (NaN: none).
  //   need: the loudness asked for. echo: the loudness expected of the game's own guide note
  //   (the echo as measured or, if that is more, a third of what is asked of a sound at a guide
  //   note's pitch just after that note: a sound has to reach three times this to count).
  //   why: index into WHY. pitch: the pitch the game went by, octave shift included (NaN: none).
  //   ship: where the ship was drawn (NaN: nowhere yet).
  add(t, beat, level, heard, need, echo, why, pitch, ship) {
    if (this.n >= MAX_ROWS) return;
    this.rows = grow(this.rows, (this.n + 1) * COLS);
    const r = this.rows;
    let k = this.n++ * COLS;
    r[k++] = t;
    r[k++] = beat;
    r[k++] = level;
    r[k++] = heard;
    r[k++] = need;
    r[k++] = echo;
    r[k++] = why;
    r[k++] = pitch;
    r[k] = ship;
  }

  // One picture: the wall clock (ms) and the song's clock (s) it was drawn for.
  frame(wallMs, clockSec) {
    if (this._wall >= 0 && this.nf < MAX_FRAMES) {
      this.frames = grow(this.frames, (this.nf + 1) * 2);
      this.frames[this.nf * 2] = wallMs - this._wall;
      this.frames[this.nf * 2 + 1] = (clockSec - this._clock) * 1000;
      this.nf++;
    }
    this._wall = wallMs;
    this._clock = clockSec;
  }

  // The flight was paused: the time until it goes on is not a slow picture.
  gap() {
    this._wall = -1;
  }
}

// ---- writing it out -------------------------------------------------------------------

const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');
const lvl = (v) => (v >= 0.0995 ? v.toFixed(2) : v.toFixed(4).replace(/^0/, ''));
const ms = (v) => `${Math.round(v)} ms`;

function median(list) {
  if (!list.length) return NaN;
  const s = Array.from(list).sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function quantile(sorted, q) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : NaN;
}

// "C4+12": the nearest note and how many cents off it.
function pitchText(midi) {
  if (!Number.isFinite(midi)) return '–';
  const near = Math.round(midi);
  const c = Math.round((midi - near) * 100);
  return `${midiToName(near)}${c === 0 ? '' : c > 0 ? `+${c}` : c}`;
}

// counts: by WHY, and CLEANED last
function shares(counts, total) {
  const cleaned = counts[CLEANED] ? ` (${pct(counts[CLEANED], total)} with the guide notes taken out first)` : '';
  return `taken ${pct(counts[0] + counts[CLEANED], total)}${cleaned}, too quiet ${pct(counts[1], total)}, no clear pitch ${pct(counts[2], total)}, held back as echo ${pct(counts[3], total)}, as a guide note ${pct(counts[4], total)}`;
}

function pictures(log, out) {
  const n = log.nf;
  if (n < 2) return;
  const wall = [];
  const diff = [];
  for (let i = 0; i < n; i++) {
    wall.push(log.frames[i * 2]);
    diff.push(Math.abs(log.frames[i * 2 + 1] - log.frames[i * 2]));
  }
  const sorted = wall.slice().sort((a, b) => a - b);
  const typical = quantile(sorted, 0.5);
  out.push(`pictures: ${n} drawn; typical ${typical.toFixed(1)} ms, slowest 1 in 100 ${quantile(sorted, 0.99).toFixed(1)} ms, longest ${ms(sorted[n - 1])}`);
  const limit = Math.max(typical * 1.6, typical + 9);
  const long = [];
  let at = 0;
  let worst = 0;
  let worstAt = 0;
  for (let i = 0; i < n; i++) {
    at += wall[i];
    if (wall[i] > limit) long.push([wall[i], at]);
    if (diff[i] > worst) {
      worst = diff[i];
      worstAt = at;
    }
  }
  if (long.length) {
    const shown = long
      .slice()
      .sort((a, b) => b[0] - a[0])
      .slice(0, 8)
      .sort((a, b) => a[1] - b[1]);
    out.push(` slow ones (over ${ms(limit)}): ${long.length}; the worst: ${shown.map(([d, t]) => `${ms(d)} at ${(t / 1000).toFixed(1)} s`).join(', ')}`);
  }
  const ds = diff.slice().sort((a, b) => a - b);
  out.push(` song clock against wall clock, per picture: typical difference ${quantile(ds, 0.5).toFixed(1)} ms, 1 in 100 ${quantile(ds, 0.99).toFixed(1)} ms, largest ${ms(worst)} at ${(worstAt / 1000).toFixed(1)} s`);
}

// f: { version, agent, song, mode, speed, bpm, settings (one line), lines (diagnostics, as text
//      lines), room ({ ambient, gate } or null), echo, pips, results (or null: not flown to the
//      end), octave, clock ({ snaps }), input (Touch mode: what the browser reported of the
//      presses, as text lines), cleaned (Game.cleaned: how often the guide notes were taken
//      out of the sound), sound (Game.sound: how the sound came in) }
//
// A Touch flight is logged in the same rows as one with the microphone: "level" is 1 while a
// finger is down and 0 while none is, "heard" the pitch under the finger.
export function flightReport(log, f) {
  const out = [];
  out.push(`Zaxxatone ${f.version || ''} flight report (numbers only, no sound)`.replace('  ', ' '));
  if (f.agent) out.push(f.agent);
  const song = f.song;
  out.push(`song: ${song.title}, ${song.notes.length} notes, ${Math.round(f.bpm)} bpm (${Math.round(f.speed * 100)}% speed), mode ${f.mode}`);
  if (f.settings) out.push(`settings: ${f.settings}`);
  for (const line of f.lines || []) out.push(line);
  if (f.room) out.push(`room: noise ${lvl(f.room.ambient)}; a note has to reach ${lvl(f.room.gate)}`);
  const e = f.echo;
  if (e && e.env) {
    const from = Math.round(-ENV_FROM * 1000);
    out.push(`echo shape (every ${Math.round(ENV_STEP * 1000)} ms, from ${from} ms before a guide note): ${Array.from(e.env, lvl).join(' ')}`);
  }
  if (f.mode === 'mic') out.push(`guide notes: ${f.pips ? 'short' : 'long'}`);
  if (f.mode === 'mic' && e && e.left && f.cleaned) {
    const l = e.left;
    const c = f.cleaned;
    const share = (v) => `${Math.round(v * 100)}%`;
    out.push(
      `guide notes taken out of the sound: looked at ${c.tried} analyses that way; took ${c.used} as a whole and ${c.upper} by the part above the guide notes' tones. ` +
        `Taking a guide note out leaves ${share(l.fresh)} of it at first, ${share(l.late)} later, ${share(l.upper)} above its tones${l.measured ? '' : ' (not measured: taken to be so)'}`,
    );
  }
  if (f.results) {
    const r = f.results;
    out.push(`result: ${Math.round(r.accuracy * 100)}%, ${r.hit} of ${r.judged} notes in tune`);
  } else {
    out.push('result: none (the flight was not flown to the end)');
  }
  if (f.clock && f.clock.snaps) out.push(`song clock: set afresh ${f.clock.snaps} time${f.clock.snaps === 1 ? '' : 's'} (the sound stalled or jumped)`);
  out.push('');
  pictures(log, out);
  if (f.input && f.input.length) {
    out.push('');
    for (const line of f.input) out.push(line);
  }

  const n = log.n;
  if (!n) return out.join('\n');
  const touch = f.mode === 'touch';
  const R = log.rows;
  const col = (i, c) => R[i * COLS + c];

  // before the song, and during it
  const before = [0, 0, 0, 0, 0, 0];
  const during = [0, 0, 0, 0, 0, 0];
  let nb = 0;
  let nd = 0;
  let gaps = 0;
  let gapMax = 0;
  const octaves = new Map();
  for (let i = 0; i < n; i++) {
    const why = col(i, 6);
    if (col(i, 1) < 0) {
      before[why]++;
      nb++;
    } else {
      during[why]++;
      nd++;
    }
    if (i > 0) {
      const d = col(i, 0) - col(i - 1, 0);
      if (d > 0.045) gaps++;
      if (d > gapMax) gapMax = d;
    }
    if ((why === 0 || why === CLEANED) && Number.isFinite(col(i, 3)) && Number.isFinite(col(i, 7))) {
      const k = Math.round((col(i, 7) - col(i, 3)) / 12);
      octaves.set(k, (octaves.get(k) || 0) + 1);
    }
  }
  out.push('');
  if (touch) {
    out.push(`playing: ${n} readings of the fingers, ${gaps} more than 45 ms apart (longest gap ${ms(gapMax * 1000)})`);
    if (nb) out.push(`count-in: a finger was down ${pct(before[0], nb)} of the time`);
    if (nd) out.push(`song: a finger was down ${pct(during[0], nd)} of the time`);
  } else {
    out.push(`listening: ${n} analyses, ${gaps} more than 45 ms apart (longest gap ${ms(gapMax * 1000)})`);
    const s = f.sound;
    if (s && s.reads > 0) {
      const moved = s.reads - s.same;
      out.push(
        `sound: ${s.same} of ${s.reads} analyses saw the same sound as the one before; the others ${ms(moved ? (s.sum / moved) * 1000 : 0)} of new sound, ${ms(s.most * 1000)} at most ` +
          `(an analysis looks at ${ms(s.window * 1000)}); ${pct(Math.min(s.sum, s.time), s.time)} of the sound was seen`,
      );
    }
    if (nb) out.push(`count-in: ${shares(before, nb)}`);
    if (nd) out.push(`song: ${shares(during, nd)}`);
  }
  if (!touch && octaves.size) {
    const list = [...octaves.entries()].sort((a, b) => b[1] - a[1]);
    const taken = during[0] + during[CLEANED] + before[0] + before[CLEANED];
    out.push(`octave shift: ${list.map(([k, c]) => `${k > 0 ? '+' : ''}${k} (${pct(c, taken)})`).join(', ')}`);
  }

  // note by note
  out.push('');
  if (touch) {
    out.push('notes: "finger" is the pitch under the finger and "ship" where the ship flew meanwhile');
    out.push('(typical values); "down" is the share of the note for which a finger was down; "first" is');
    out.push('how long after the note began the ship first had its pitch');
    out.push('  # note beats finger    ship      down  first');
  } else {
    out.push('notes: "level" and "heard" are what the microphone gave (typical values); "taken" is the share');
    out.push('of the note for which the game took the sound for playing, and "clean" the part of that for');
    out.push('which the guide notes had to be taken out of the sound first; "first" is how long after the');
    out.push('note began the ship first had its pitch');
    out.push('  # note beats level  echo   heard     ship      taken clean quiet nopitch echo first');
  }
  const notes = song.notes;
  const SHOW = 160;
  let i = 0;
  while (i < n && col(i, 1) < 0) i++;
  for (let k = 0; k < notes.length && k < SHOW; k++) {
    const note = notes[k];
    const end = note.beat + note.dur;
    while (i < n && col(i, 1) < note.beat) i++;
    const levels = [];
    const heard = [];
    const ship = [];
    const c = [0, 0, 0, 0, 0, 0];
    let echo = 0;
    let first = NaN;
    let j = i;
    for (; j < n && col(j, 1) < end; j++) {
      levels.push(col(j, 2));
      if (Number.isFinite(col(j, 3))) heard.push(col(j, 3));
      const why = col(j, 6);
      c[why]++;
      if (col(j, 5) > echo) echo = col(j, 5);
      if (why === 0 || why === CLEANED) {
        if (Number.isFinite(col(j, 8))) ship.push(col(j, 8));
        // in a Touch flight by where the ship was drawn: that is what shows whether it follows
        if (Number.isNaN(first) && Math.abs(col(j, touch ? 8 : 7) - note.midi) < 1) first = (col(j, 1) - note.beat) * f.spb * 1000;
      }
    }
    const total = j - i;
    const cell = (text, w) => String(text).padEnd(w);
    if (touch) {
      out.push(
        `${String(k + 1).padStart(3)} ${cell(midiToName(note.midi), 4)} ${cell(note.dur.toFixed(2), 5)} ${cell(pitchText(median(heard)), 9)} ${cell(pitchText(median(ship)), 9)} ${cell(pct(c[0], total), 5)} ` +
          `${Number.isNaN(first) ? '–' : ms(first)}`,
      );
      i = j;
      continue;
    }
    out.push(
      `${String(k + 1).padStart(3)} ${cell(midiToName(note.midi), 4)} ${cell(note.dur.toFixed(2), 5)} ${cell(total ? lvl(median(levels)) : '–', 6)} ${cell(echo ? lvl(echo) : '–', 6)} ` +
        `${cell(pitchText(median(heard)), 9)} ${cell(pitchText(median(ship)), 9)} ${cell(pct(c[0] + c[CLEANED], total), 5)} ${cell(pct(c[CLEANED], total), 5)} ${cell(pct(c[1], total), 5)} ${cell(pct(c[2], total), 7)} ${cell(pct(c[3] + c[4], total), 4)} ` +
        `${Number.isNaN(first) ? '–' : ms(first)}`,
    );
    i = j;
  }
  if (notes.length > SHOW) out.push(`(the first ${SHOW} of ${notes.length} notes)`);
  if (log.n >= MAX_ROWS) out.push('(the flight was longer than the report holds)');
  return out.join('\n');
}
