// The pitch strip: a ruler of every pitch within reach, standing at the side of the screen
// and as long as the screen allows. It shows how high or low you are playing, and in Touch
// mode it is the thing you press and slide on: the game's stand-in for the ribbon on an
// Otamatone's stem.
//
// Pure module: no DOM, no canvas. It decides which pitches the strip covers, how long it
// can be, which pitches get a mark and a name, and what a pitch off its ends comes to.
// render.js draws the strip from this and turns the height of a press into a pitch.

import { midiToName } from './pitch.js';

export const STRIP_MARGIN = 2; // semitones of strip past the song's lowest and highest notes
export const STRIP_SIDES = ['left', 'right'];
export const STRIP_MAX_SEMI = 56; // CSS pixels to a semitone at the most: about a finger's width

const SHARP = [false, true, false, true, false, false, true, false, true, false, true, false];
const pitchClass = (midi) => ((Math.round(midi) % 12) + 12) % 12;

// One of the piano's black keys?
export const isSharp = (midi) => SHARP[pitchClass(midi)];

// The pitches a strip covers for a song whose notes run from minMidi to maxMidi: whole
// semitones, lo to hi. Anything that is not a pair of MIDI notes gets the strip of an
// octave from middle C, as a song-less screen does.
export function stripRange(minMidi, maxMidi, margin = STRIP_MARGIN) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 127;
  const a = ok(minMidi) && ok(maxMidi) ? Math.round(Math.min(minMidi, maxMidi)) : 60;
  const b = ok(minMidi) && ok(maxMidi) ? Math.round(Math.max(minMidi, maxMidi)) : 72;
  const m = typeof margin === 'number' && margin >= 0 && margin <= 12 ? Math.round(margin) : STRIP_MARGIN;
  return { lo: a - m, hi: b + m };
}

// How long a strip of `count` semitones can be where there are `span` pixels of room and a
// semitone may take up `maxSemi` of them at the most: all the room there is, up to that.
// A long strip is what makes it playable: the longer it is, the further the finger travels
// for the same change of pitch. Returns the height of one semitone and of the whole strip;
// numbers that make no sense give a strip of no length.
export function stripFit(span, count, maxSemi) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (!ok(span) || !ok(count) || !ok(maxSemi)) return { semi: 0, length: 0 };
  const semi = Math.min(maxSemi, span / count);
  return { semi, length: semi * count };
}

// One mark for every semitone on the strip, lowest first:
//   midi   the pitch
//   used   the song has a note on it
//   sharp  it is one of the piano's black keys
//   name   its name, on the marks that have room to show one ('' on the rest)
//
// semiPx is the height of one semitone on the strip and labelPx the height a name needs;
// two names closer than that would run into each other, so only one of them is shown. The
// song's own notes are named first (its lowest and highest before the ones between, so the
// ends of what you have to reach are always named), then the Cs, then the other white keys.
// A black key the song never uses is never named.
export function stripMarks({ lo, hi, pitches = [], semiPx, labelPx }) {
  const used = new Set();
  for (const p of pitches) if (Number.isFinite(p)) used.add(Math.round(p));
  const marks = [];
  for (let midi = lo; midi <= hi; midi++) marks.push({ midi, used: used.has(midi), sharp: isSharp(midi), name: '' });

  const gap = semiPx > 0 && labelPx > 0 ? labelPx / semiPx : Infinity; // semitones a name takes up
  const named = [];
  const name = (mark) => {
    if (!mark || mark.name) return;
    for (const m of named) if (Math.abs(m - mark.midi) < gap) return;
    mark.name = midiToName(mark.midi);
    named.push(mark.midi);
  };
  const inSong = marks.filter((m) => m.used);
  name(inSong[0]);
  name(inSong[inSong.length - 1]);
  inSong.forEach(name);
  marks.filter((m) => pitchClass(m.midi) === 0).forEach(name);
  marks.filter((m) => !m.sharp).forEach(name);
  return marks;
}

// Where on the strip a pitch shows. The strip ends half a semitone past its last marks; a
// pitch beyond an end shows at that end, and `over` says which way it has gone: -1 below
// the strip, 1 above it, 0 on it. Something that is not a pitch at all shows nowhere.
export function stripSpot(midi, { lo, hi }) {
  if (typeof midi !== 'number' || !Number.isFinite(midi)) return null;
  const bottom = lo - 0.5;
  const top = hi + 0.5;
  if (midi < bottom) return { midi: bottom, over: -1 };
  if (midi > top) return { midi: top, over: 1 };
  return { midi, over: 0 };
}

// The pitch a press plays. The strip has no frets: the pitch is exactly where the finger
// is, as on the instrument, and a press past an end plays that end.
export function stripPitch(midi, range) {
  const spot = stripSpot(midi, range);
  return spot ? spot.midi : null;
}
