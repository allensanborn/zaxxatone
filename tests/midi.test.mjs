import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, midiParts, bestPart, melodyFromPart } from '../src/midi.js';
import { builtInSongs, songFromNotes } from '../src/songs.js';
import { writeMidi } from '../tools/midifile.mjs';

const songs = builtInSongs();
const song = (id) => songs.find((s) => s.id === id);
const plain = (notes) => notes.map((n) => ({ midi: n.midi, beat: n.beat, dur: n.dur }));
// a performance leaves a little air between notes
const played = (notes, share = 0.9) => notes.map((n) => ({ midi: n.midi, beat: n.beat, dur: n.dur * share }));

function importFile(bytes, pick) {
  const parsed = parseMidi(bytes);
  const parts = midiParts(parsed);
  const i = pick ?? bestPart(parts);
  return { parsed, parts, index: i, tune: melodyFromPart(parsed, parts[i]) };
}

test('every built-in tune survives a trip through a MIDI file', () => {
  for (const s of songs) {
    const lead = s.pickup > 0 ? s.beatsPerBar - s.pickup : 0;
    const bytes = writeMidi({ bpm: s.bpm, timeSig: [s.beatsPerBar, 4], offset: lead, tracks: [{ name: 'Melody', notes: played(s.notes) }] });
    const { tune } = importFile(bytes);
    assert.equal(tune.bpm, s.bpm, s.id);
    assert.equal(tune.beatsPerBar, s.beatsPerBar, s.id);
    assert.equal(tune.pickup, s.pickup, `${s.id} pickup`);
    assert.equal(tune.notes.length, s.notes.length, `${s.id} note count`);
    tune.notes.forEach((n, i) => {
      const want = s.notes[i];
      assert.equal(n.midi - tune.shifted, want.midi, `${s.id} note ${i} pitch`);
      assert.ok(Math.abs(n.beat - want.beat) < 1e-6, `${s.id} note ${i} beat ${n.beat} vs ${want.beat}`);
      const next = s.notes[i + 1];
      const legato = next && Math.abs(want.beat + want.dur - next.beat) < 1e-6;
      if (legato) assert.ok(Math.abs(n.dur - want.dur) < 1e-6, `${s.id} note ${i} length ${n.dur} vs ${want.dur}`);
    });
  }
});

test('running status and note-on with zero velocity are understood', () => {
  const s = song('jingle-bells-chorus');
  const a = importFile(writeMidi({ bpm: s.bpm, tracks: [{ notes: played(s.notes) }] })).tune;
  const b = importFile(writeMidi({ bpm: s.bpm, runningStatus: true, offAsZeroVelocity: true, tracks: [{ notes: played(s.notes) }] })).tune;
  assert.deepEqual(b, a);
});

test('the tune is picked out from bass and chords', () => {
  const s = song('good-king-wenceslas');
  const bass = s.notes.filter((n) => Number.isInteger(n.beat) && n.beat % 2 === 0).map((n) => ({ midi: 43, beat: n.beat, dur: 1.8 }));
  const chords = [];
  for (let b = 0; b < s.totalBeats; b += 2) for (const m of [55, 59, 62]) chords.push({ midi: m, beat: b, dur: 1.9 });
  const bytes = writeMidi({
    bpm: s.bpm,
    tracks: [
      { name: 'Bass', channel: 1, notes: bass },
      { name: 'Piano', channel: 2, notes: chords },
      { name: 'Part 3', channel: 0, notes: played(s.notes) },
      { name: 'Drums', channel: 9, notes: bass.map((n) => ({ ...n, midi: 36 })) },
    ],
  });
  const { parts, index, tune } = importFile(bytes);
  assert.equal(parts.length, 3, 'percussion is left out');
  assert.equal(parts[index].label, 'Part 3');
  assert.deepEqual(tune.notes.map((n) => n.midi - tune.shifted), s.notes.map((n) => n.midi));
});

test('a part that plays chords is reduced to its top line', () => {
  const s = song('silent-night');
  const under = [];
  for (const n of s.notes) {
    under.push({ midi: n.midi - 4, beat: n.beat, dur: n.dur * 0.9 }); // a third below, together
    if (n.dur >= 2) under.push({ midi: n.midi - 9, beat: n.beat + 1, dur: 0.8 }); // moving under a held note
  }
  const bytes = writeMidi({ bpm: s.bpm, timeSig: [3, 4], tracks: [{ name: 'Piano', notes: played(s.notes).concat(under) }] });
  const { tune } = importFile(bytes);
  assert.deepEqual(tune.notes.map((n) => n.midi - tune.shifted), s.notes.map((n) => n.midi));
  assert.deepEqual(tune.notes.map((n) => n.beat), s.notes.map((n) => n.beat));
});

test('a tune far above or below the staff is moved by whole octaves', () => {
  const s = song('warm-up');
  const high = importFile(writeMidi({ tracks: [{ notes: s.notes.map((n) => ({ ...n, midi: n.midi + 24 })) }] })).tune;
  assert.equal(high.shifted, -24);
  const low = importFile(writeMidi({ tracks: [{ notes: s.notes.map((n) => ({ ...n, midi: n.midi - 24 })) }] })).tune;
  assert.equal(low.shifted, 24);
  assert.deepEqual(low.notes.map((n) => n.midi), s.notes.map((n) => n.midi));
});

test('things that are not MIDI files are refused, and damaged ones do not hang', () => {
  assert.throws(() => parseMidi(new TextEncoder().encode('this is not a midi file at all')), /not a MIDI file/);
  assert.throws(() => parseMidi(new Uint8Array(4)), /not a MIDI file/);
  const s = song('warm-up');
  const good = writeMidi({ tracks: [{ notes: plain(s.notes) }] });
  for (const cut of [20, 40, 60, good.length - 3]) {
    const parsed = parseMidi(good.slice(0, cut));
    assert.ok(Array.isArray(parsed.tracks));
  }
  const noisy = good.slice();
  for (let i = 30; i < noisy.length; i += 7) noisy[i] = (noisy[i] * 31 + 17) & 255;
  assert.doesNotThrow(() => midiParts(parseMidi(noisy)));
  const empty = writeMidi({ tracks: [{ notes: [] }] });
  assert.equal(midiParts(parseMidi(empty)).length, 0);
});

test('a song built from a note list matches the same song built from notation', () => {
  for (const s of songs) {
    const made = songFromNotes({ id: 'x', title: s.title, bpm: s.bpm, beatsPerBar: s.beatsPerBar, pickup: s.pickup }, plain(s.notes));
    assert.deepEqual(made.notes, s.notes, s.id);
    assert.equal(made.minMidi, s.minMidi);
    assert.equal(made.maxMidi, s.maxMidi);
    assert.ok(made.totalBeats >= s.notes.at(-1).beat + s.notes.at(-1).dur - 1e-6, s.id);
    assert.ok(made.totalBeats <= s.totalBeats, `${s.id} ${made.totalBeats} vs ${s.totalBeats}`);
    assert.equal(made.custom, true);
  }
});
