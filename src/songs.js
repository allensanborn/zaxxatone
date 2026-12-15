// Song data and the tiny text notation it is written in.
//
// Notation: tokens separated by spaces.
//   C4  F#4  Bb3     a note lasting one beat
//   E4:2  D4:.5      a note lasting that many beats
//   R  R:2           a rest
//   +:3              tie: extend the previous note by three more beats
//   |                bar line (checked against beatsPerBar)
// A song with `pickup` beats starts with a short first bar and ends with a
// bar that is short by the same amount.
//
// Every tune here is in the public domain. They were transcribed by hand for
// this project; see docs/songs.md for how they were checked.

export const LEVELS = ['Easy', 'Medium', 'Hard'];

export const SONG_DEFS = [
  {
    id: 'warm-up',
    title: 'Warm-up scale',
    by: 'Slow steps up and down, then leaps',
    level: 0,
    bpm: 72,
    beatsPerBar: 4,
    melody: `
      C4:2 D4:2 | E4:2 F4:2 | G4:2 A4:2 | B4:2 C5:2 |
      C5:2 B4:2 | A4:2 G4:2 | F4:2 E4:2 | D4:2 C4:2 |
      C4:2 E4:2 | G4:2 C5:2 | G4:2 E4:2 | C4:4`,
  },
  {
    id: 'jingle-bells-chorus',
    title: 'Jingle Bells (chorus)',
    by: 'James Lord Pierpont, 1857',
    level: 0,
    bpm: 112,
    beatsPerBar: 4,
    melody: `
      E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 |
      F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | E4 D4 D4 E4 | D4:2 G4:2 |
      E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 |
      F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | G4 G4 F4 D4 | C4:4`,
  },
  {
    id: 'good-king-wenceslas',
    title: 'Good King Wenceslas',
    by: 'Traditional (Tempus adest floridum, 13th century)',
    level: 0,
    bpm: 108,
    beatsPerBar: 4,
    melody: `
      G4 G4 G4 A4 | G4 G4 D4:2 | E4 D4 E4 F#4 | G4:2 G4:2 |
      G4 G4 G4 A4 | G4 G4 D4:2 | E4 D4 E4 F#4 | G4:2 G4:2 |
      D5 C5 B4 A4 | B4 A4 G4:2 | E4 D4 E4 F#4 | G4:2 G4:2 |
      D4 D4 E4 F#4 | G4 G4 A4:2 | D5 C5 B4 A4 | G4:2 C5:2 | G4:4`,
  },
  {
    id: 'silent-night',
    title: 'Silent Night',
    by: 'Franz Xaver Gruber, 1818',
    level: 1,
    bpm: 104,
    beatsPerBar: 3,
    melody: `
      G4:1.5 A4:.5 G4 | E4:3 | G4:1.5 A4:.5 G4 | E4:3 |
      D5:2 D5 | B4:3 | C5:2 C5 | G4:3 |
      A4:2 A4 | C5:1.5 B4:.5 A4 | G4:1.5 A4:.5 G4 | E4:3 |
      A4:2 A4 | C5:1.5 B4:.5 A4 | G4:1.5 A4:.5 G4 | E4:3 |
      D5:2 D5 | F5:1.5 D5:.5 B4 | C5:3 | E5:3 |
      C5:1.5 G4:.5 E4 | G4:1.5 F4:.5 D4 | C4:3 | +:3`,
  },
  {
    id: 'we-wish-you',
    title: 'We Wish You a Merry Christmas',
    by: 'English traditional',
    level: 1,
    bpm: 138,
    beatsPerBar: 3,
    pickup: 1,
    melody: `
      D4 | G4 G4:.5 A4:.5 G4:.5 F#4:.5 | E4 E4 E4 | A4 A4:.5 B4:.5 A4:.5 G4:.5 | F#4 D4 D4 |
      B4 B4:.5 C5:.5 B4:.5 A4:.5 | G4 E4 D4:.5 D4:.5 | E4 A4 F#4 | G4:2 D4 |
      G4 G4 G4 | F#4:2 F#4 | G4 F#4 E4 | D4:2 A4 |
      B4 A4 G4 | D5 D4 D4:.5 D4:.5 | E4 A4 F#4 | G4:2 D4 |
      G4 G4:.5 A4:.5 G4:.5 F#4:.5 | E4 E4 E4 | A4 A4:.5 B4:.5 A4:.5 G4:.5 | F#4 D4 D4 |
      B4 B4:.5 C5:.5 B4:.5 A4:.5 | G4 E4 D4:.5 D4:.5 | E4 A4 F#4 | G4:2`,
  },
  {
    id: 'first-noel',
    title: 'The First Noel',
    by: 'English traditional',
    level: 1,
    bpm: 100,
    beatsPerBar: 3,
    pickup: 1,
    melody: `
      E4:.5 D4:.5 | C4:1.5 D4:.5 E4:.5 F4:.5 | G4:2 A4:.5 B4:.5 | C5 B4 A4 | G4:2 A4:.5 B4:.5 |
      C5 B4 A4 | G4 A4 B4 | C5 G4 F4 | E4:2 E4:.5 D4:.5 |
      C4:1.5 D4:.5 E4:.5 F4:.5 | G4:2 A4:.5 B4:.5 | C5 B4 A4 | G4:2 A4:.5 B4:.5 |
      C5 B4 A4 | G4 A4 B4 | C5 G4 F4 | E4:2 E4:.5 D4:.5 |
      C4:1.5 D4:.5 E4:.5 F4:.5 | G4:2 C5:.5 B4:.5 | A4:2 A4 | G4:3 |
      C5 B4 A4 | G4 A4 B4 | C5 G4 F4 | E4:2`,
  },
  {
    id: 'jingle-bells',
    title: 'Jingle Bells (verse and chorus)',
    by: 'James Lord Pierpont, 1857',
    level: 1,
    bpm: 120,
    beatsPerBar: 4,
    melody: `
      G3 E4 D4 C4 | G3:3 G3:.5 G3:.5 | G3 E4 D4 C4 | A3:4 |
      A3 F4 E4 D4 | B3:4 | G4 G4 F4 D4 | E4:4 |
      G3 E4 D4 C4 | G3:4 | G3 E4 D4 C4 | A3:3 A3 |
      A3 F4 E4 D4 | G4 G4 G4 G4 | A4 G4 F4 D4 | C4:2 G4:2 |
      E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 |
      F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | E4 D4 D4 E4 | D4:2 G4:2 |
      E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 |
      F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | G4 G4 F4 D4 | C4:4`,
  },
  {
    id: 'o-come-all-ye-faithful',
    title: 'O Come, All Ye Faithful',
    by: 'John Francis Wade, c. 1743',
    level: 1,
    bpm: 100,
    beatsPerBar: 4,
    pickup: 1,
    melody: `
      G4 | G4:2 D4 G4 | A4:2 D4:2 | B4 A4 B4 C5 | B4:2 A4 G4 |
      G4:2 F#4 E4 | F#4 G4 A4 B4 | F#4:2 E4:1.5 D4:.5 | D4:3 R |
      D5:2 C5 B4 | C5:2 B4:2 | A4 B4 G4 A4 | F#4:1.5 E4:.5 D4 G4 |
      G4 F#4 G4 A4 | G4:2 D4 B4 | B4 A4 B4 C5 | B4:2 A4 B4 |
      C5 B4 A4 G4 | F#4:2 G4 C5 | B4:2 A4:1.5 G4:.5 | G4:3`,
  },
  {
    id: 'deck-the-halls',
    title: 'Deck the Halls',
    by: 'Welsh traditional (Nos Galan)',
    level: 2,
    bpm: 116,
    beatsPerBar: 4,
    melody: `
      G4:1.5 F4:.5 E4 D4 | C4 D4 E4 C4 | D4:.5 E4:.5 F4:.5 D4:.5 E4:1.5 D4:.5 | C4 B3 C4:2 |
      G4:1.5 F4:.5 E4 D4 | C4 D4 E4 C4 | D4:.5 E4:.5 F4:.5 D4:.5 E4:1.5 D4:.5 | C4 B3 C4:2 |
      D4:1.5 E4:.5 F4 D4 | E4:1.5 F4:.5 G4 D4 | E4:.5 F#4:.5 G4 A4:.5 B4:.5 C5 | B4 A4 G4:2 |
      G4:1.5 F4:.5 E4 D4 | C4 D4 E4 C4 | A4:.5 A4:.5 A4:.5 A4:.5 G4:1.5 F4:.5 | E4 D4 C4:2`,
  },
  {
    id: 'angels-we-have-heard',
    title: 'Angels We Have Heard on High',
    by: 'French traditional (Gloria)',
    level: 2,
    bpm: 108,
    beatsPerBar: 4,
    melody: `
      A4 A4 A4 C5 | C5:1.5 Bb4:.5 A4:2 | A4 G4 A4 C5 | A4:1.5 G4:.5 F4:2 |
      A4 A4 A4 C5 | C5:1.5 Bb4:.5 A4:2 | A4 G4 A4 C5 | A4:1.5 G4:.5 F4:2 |
      C5:2 D5:.5 C5:.5 Bb4:.5 A4:.5 | Bb4:2 C5:.5 Bb4:.5 A4:.5 G4:.5 | A4:2 Bb4:.5 A4:.5 G4:.5 F4:.5 | G4:1.5 C4:.5 C4:2 |
      F4 G4 A4 Bb4 | A4:2 G4:2 |
      C5:2 D5:.5 C5:.5 Bb4:.5 A4:.5 | Bb4:2 C5:.5 Bb4:.5 A4:.5 G4:.5 | A4:2 Bb4:.5 A4:.5 G4:.5 F4:.5 | G4:1.5 C4:.5 C4:2 |
      F4 G4 A4 Bb4 | A4:2 G4:2 | F4:4`,
  },
  {
    id: 'joy-to-the-world',
    title: 'Joy to the World',
    by: 'Lowell Mason, 1839 (tune: Antioch)',
    level: 2,
    bpm: 80,
    beatsPerBar: 2,
    melody: `
      C5 B4:.75 A4:.25 | G4:1.5 F4:.5 | E4 D4 | C4:1.5 G4:.5 |
      A4:1.5 A4:.5 | B4:1.5 B4:.5 | C5:1.5 C5:.5 |
      C5:.5 B4:.5 A4:.5 G4:.5 | G4:.75 F4:.25 E4:.5 C5:.5 |
      C5:.5 B4:.5 A4:.5 G4:.5 | G4:.75 F4:.25 E4:.5 E4:.5 |
      E4:.5 E4:.5 E4:.5 E4:.25 F4:.25 | G4:1.5 F4:.25 E4:.25 |
      D4:.5 D4:.5 D4:.5 D4:.25 E4:.25 | F4:1.5 E4:.25 D4:.25 |
      C4:.5 C5 A4:.5 | G4:.75 F4:.25 E4:.5 F4:.5 | E4 D4 | C4:2`,
  },
];

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function noteNameToMidi(name) {
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note name "${name}"`);
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return 12 * (parseInt(m[3], 10) + 1) + STEP[m[1].toUpperCase()] + acc;
}

// Turn the text notation into timed notes. Throws on any bar that does not add up.
export function parseMelody(text, beatsPerBar, pickup = 0) {
  const notes = [];
  const bars = []; // start beat of each bar
  let beat = 0;
  let barStart = 0;
  let barIndex = 0;
  const eps = 1e-6;
  const tokens = text.trim().split(/\s+/).filter(Boolean);

  const closeBar = (isLast) => {
    const len = beat - barStart;
    if (len < eps) return; // tolerate a leading or doubled bar line
    const want = barIndex === 0 && pickup > 0 ? pickup : beatsPerBar;
    const ok = Math.abs(len - want) < eps || (isLast && len < want + eps);
    if (!ok) throw new Error(`bar ${barIndex + 1} has ${len} beats, expected ${want}`);
    bars.push(barStart);
    barStart = beat;
    barIndex++;
  };

  for (const tok of tokens) {
    if (tok === '|') {
      closeBar(false);
      continue;
    }
    const [head, durText] = tok.split(':');
    const dur = durText === undefined ? 1 : parseFloat(durText);
    if (!(dur > 0)) throw new Error(`bad duration in "${tok}"`);
    if (head === '+') {
      const prev = notes[notes.length - 1];
      if (!prev || Math.abs(prev.beat + prev.dur - beat) > eps) throw new Error(`tie "${tok}" has nothing to extend`);
      prev.dur += dur;
    } else if (head !== 'R' && head !== 'r') {
      notes.push({ midi: noteNameToMidi(head), beat, dur, bar: barIndex });
    }
    beat += dur;
  }
  closeBar(true);
  return { notes, bars, totalBeats: beat };
}

export function buildSong(def) {
  const pickup = def.pickup ?? 0;
  const parsed = parseMelody(def.melody, def.beatsPerBar, pickup);
  let lo = Infinity;
  let hi = -Infinity;
  for (const n of parsed.notes) {
    if (n.midi < lo) lo = n.midi;
    if (n.midi > hi) hi = n.midi;
  }
  return {
    id: def.id,
    title: def.title,
    by: def.by,
    level: def.level,
    bpm: def.bpm,
    beatsPerBar: def.beatsPerBar,
    pickup,
    notes: parsed.notes,
    bars: parsed.bars,
    totalBeats: parsed.totalBeats,
    minMidi: lo,
    maxMidi: hi,
    custom: false,
  };
}

// How big a tune that did not come with the game may be. Nobody flies a tune past these, and
// holding every such tune to them keeps each loop over a song short: a tune comes from a file
// somebody was given, or out of the browser's storage, and neither is to be taken on trust.
export const TUNE_LIMITS = {
  notes: 1500,
  beats: 5000, // from the first note to the end of the last
  minBpm: 30,
  maxBpm: 240,
  maxBeatsPerBar: 12,
  title: 60, // characters
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// A song from a plain note list, for imported tunes. list: [{ midi, beat, dur }] in
// order, with beat 0 at the first note; def.pickup beats come before the first full bar.
// Throws unless everything is of the expected kind and within TUNE_LIMITS. A note that
// runs into the next one is cut short where the next one starts.
export function songFromNotes(def, list) {
  const L = TUNE_LIMITS;
  if (!def || typeof def !== 'object') throw new Error('A song needs a description');
  if (typeof def.id !== 'string' || !def.id) throw new Error('A song needs an id');
  if (typeof def.title !== 'string') throw new Error('A song needs a title');
  const bpm = def.bpm;
  if (!isNum(bpm) || bpm < L.minBpm || bpm > L.maxBpm) throw new Error(`A song needs a tempo between ${L.minBpm} and ${L.maxBpm} beats a minute`);
  const bpb = def.beatsPerBar;
  if (!isNum(bpb) || bpb < 1 || bpb > L.maxBeatsPerBar) throw new Error(`A song needs between 1 and ${L.maxBeatsPerBar} beats in a bar`);
  const pickup = def.pickup ?? 0;
  if (!isNum(pickup) || pickup < 0 || pickup >= bpb) throw new Error('The upbeat must be shorter than a bar');
  if (!Array.isArray(list) || !list.length) throw new Error('A song needs at least one note');
  if (list.length > L.notes) throw new Error(`A song can have at most ${L.notes} notes`);

  const firstBar = pickup > 0 ? pickup : bpb;
  const barOf = (beat) => (beat < firstBar - 1e-9 ? 0 : 1 + Math.floor((beat - firstBar) / bpb + 1e-9));
  const notes = [];
  for (const n of list) {
    if (!n || typeof n !== 'object') throw new Error('A note is missing');
    const { midi, beat, dur } = n;
    if (!Number.isInteger(midi) || midi < 0 || midi > 127) throw new Error('A note has a pitch outside the MIDI range');
    if (!isNum(beat) || beat < 0 || !isNum(dur) || !(dur > 0)) throw new Error('A note has no proper place or length');
    const prev = notes[notes.length - 1];
    if (prev) {
      if (!(beat > prev.beat)) throw new Error('The notes are not in order');
      if (prev.beat + prev.dur > beat) prev.dur = beat - prev.beat;
    }
    notes.push({ midi, beat, dur, bar: barOf(beat) });
  }
  const last = notes[notes.length - 1];
  if (last.beat + last.dur > L.beats + 1e-6) throw new Error(`A song can be at most ${L.beats} beats long`);
  const totalBeats = Math.max(1, Math.ceil(last.beat + last.dur - 1e-6)); // never nought: the game divides by it
  // Bar lines, counted out rather than stepped to: a step that fails to advance cannot spin.
  const bars = [0];
  const barCount = Math.ceil((totalBeats - 1e-9 - firstBar) / bpb);
  for (let i = 0; i < barCount; i++) bars.push(firstBar + i * bpb);
  let lo = Infinity;
  let hi = -Infinity;
  for (const n of notes) {
    if (n.midi < lo) lo = n.midi;
    if (n.midi > hi) hi = n.midi;
  }
  return {
    id: def.id,
    title: def.title,
    by: typeof def.by === 'string' ? def.by : '',
    level: Number.isInteger(def.level) ? def.level : -1,
    bpm,
    beatsPerBar: bpb,
    pickup,
    notes,
    bars,
    totalBeats,
    minMidi: lo,
    maxMidi: hi,
    custom: true,
  };
}

let cache = null;
export function builtInSongs() {
  if (!cache) cache = SONG_DEFS.map(buildSong);
  return cache;
}

// Index of the note sounding at `beat`, or -1 during a rest. `hint` speeds up
// sequential lookups: pass the previous answer.
export function noteIndexAt(song, beat, hint = 0) {
  const notes = song.notes;
  let i = Math.max(0, Math.min(hint, notes.length - 1));
  while (i > 0 && notes[i].beat > beat) i--;
  while (i < notes.length - 1 && notes[i + 1].beat <= beat) i++;
  const n = notes[i];
  if (n && beat >= n.beat && beat < n.beat + n.dur) return i;
  return -1;
}

// Index of the nearest note at or after `beat` (the next target), or the last note.
export function nextNoteIndex(song, beat, hint = 0) {
  const notes = song.notes;
  let i = Math.max(0, Math.min(hint, notes.length - 1));
  while (i > 0 && notes[i - 1].beat + notes[i - 1].dur > beat) i--;
  while (i < notes.length - 1 && notes[i].beat + notes[i].dur <= beat) i++;
  return i;
}
