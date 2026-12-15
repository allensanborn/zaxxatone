import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SONG_DEFS, buildSong, builtInSongs, parseMelody, noteNameToMidi, noteIndexAt, nextNoteIndex, songFromNotes, TUNE_LIMITS } from '../src/songs.js';

test('note names', () => {
  assert.equal(noteNameToMidi('C4'), 60);
  assert.equal(noteNameToMidi('A4'), 69);
  assert.equal(noteNameToMidi('F#4'), 66);
  assert.equal(noteNameToMidi('Bb3'), 58);
  assert.throws(() => noteNameToMidi('H4'));
});

test('parser: durations, rests, ties and bar checks', () => {
  const p = parseMelody('C4 D4:.5 R:.5 E4:2 | G4:4 | +:2 R:2', 4);
  assert.equal(p.notes.length, 4);
  assert.deepEqual(p.notes.map((n) => n.beat), [0, 1, 2, 4]);
  assert.equal(p.notes[3].dur, 6); // tied across the bar line
  assert.equal(p.totalBeats, 12);
  assert.deepEqual(p.bars, [0, 4, 8]);
  assert.throws(() => parseMelody('C4 D4 E4 | F4:4', 4), /bar 1 has 3 beats/);
  assert.throws(() => parseMelody('+:2 C4:2', 4), /nothing to extend/);
});

test('parser: pickup bar and short final bar', () => {
  const p = parseMelody('D4 | G4 G4 G4 | G4:2', 3, 1);
  assert.deepEqual(p.bars, [0, 1, 4]);
  assert.equal(p.totalBeats, 6);
  assert.throws(() => parseMelody('D4:2 | G4 G4 G4', 3, 1), /bar 1 has 2 beats/);
});

for (const def of SONG_DEFS) {
  test(`song "${def.title}" parses and is playable`, () => {
    const s = buildSong(def);
    assert.ok(s.notes.length >= 12, 'has notes');
    assert.ok(s.maxMidi - s.minMidi <= 19, `range ${s.maxMidi - s.minMidi} semitones is too wide`);
    assert.ok(s.minMidi >= 53 && s.maxMidi <= 79, 'sits in a comfortable register');
    // notes are in order, never overlap, and none is shorter than a sixteenth
    for (let i = 0; i < s.notes.length; i++) {
      const n = s.notes[i];
      assert.ok(n.dur >= 0.25 - 1e-9, `note ${i} too short`);
      if (i > 0) {
        const p = s.notes[i - 1];
        assert.ok(n.beat >= p.beat + p.dur - 1e-9, `note ${i} overlaps the one before`);
      }
    }
    const seconds = (s.totalBeats * 60) / s.bpm;
    assert.ok(seconds > 20 && seconds < 100, `length ${seconds.toFixed(0)} s`);
    // complete bars: with a pickup the last bar is short by the pickup
    const lastBarLen = s.totalBeats - s.bars[s.bars.length - 1];
    assert.ok(Math.abs(lastBarLen - (s.beatsPerBar - s.pickup)) < 1e-9, `last bar has ${lastBarLen} beats`);
  });
}

test('song ids are unique', () => {
  const ids = builtInSongs().map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('note lookup by beat', () => {
  const s = buildSong({ id: 't', title: 't', by: '', level: 0, bpm: 60, beatsPerBar: 4, melody: 'C4 R D4:2 | E4:4' });
  assert.equal(noteIndexAt(s, 0), 0);
  assert.equal(noteIndexAt(s, 0.99), 0);
  assert.equal(noteIndexAt(s, 1.5), -1);
  assert.equal(noteIndexAt(s, 2), 1);
  assert.equal(noteIndexAt(s, 7.9, 0), 2);
  assert.equal(noteIndexAt(s, 8), -1);
  assert.equal(noteIndexAt(s, 0.5, 2), 0); // hint ahead of the answer
  assert.equal(nextNoteIndex(s, 1.5), 1);
  assert.equal(nextNoteIndex(s, 0.2), 0);
  assert.equal(nextNoteIndex(s, 99), 2);
});

// ---- songs from note lists: what an imported or stored tune has to pass -------------------

const def = (over = {}) => ({ id: 'my-x', title: 'X', bpm: 100, beatsPerBar: 4, pickup: 0, ...over });
const scale = (count = 8) => Array.from({ length: count }, (_, i) => ({ midi: 60 + (i % 12), beat: i, dur: 1 }));

test('a song from a note list: bar lines are counted out for whole and odd bar lengths', () => {
  assert.deepEqual(songFromNotes(def(), scale(8)).bars, [0, 4]);
  assert.deepEqual(songFromNotes(def({ beatsPerBar: 3 }), scale(7)).bars, [0, 3, 6]);
  assert.deepEqual(songFromNotes(def({ beatsPerBar: 3, pickup: 1 }), scale(7)).bars, [0, 1, 4]);
  assert.deepEqual(songFromNotes(def({ beatsPerBar: 3.5 }), scale(8)).bars, [0, 3.5, 7]);
  assert.deepEqual(songFromNotes(def({ beatsPerBar: 1.5 }), scale(4)).bars, [0, 1.5, 3]);
  assert.deepEqual(songFromNotes(def({ beatsPerBar: 12 }), scale(3)).bars, [0]);
  const s = songFromNotes(def({ beatsPerBar: 1 }), scale(5));
  assert.deepEqual(s.bars, [0, 1, 2, 3, 4]);
  assert.deepEqual(s.notes.map((n) => n.bar), [0, 1, 2, 3, 4]);
  // the longest tune allowed, in the shortest bars: one bar line a beat, and no more
  const long = songFromNotes(def({ beatsPerBar: 1 }), [{ midi: 60, beat: 0, dur: TUNE_LIMITS.beats }]);
  assert.equal(long.bars.length, TUNE_LIMITS.beats);
});

test('a song from a note list: a bar length that cannot be stepped through is refused, not looped on', () => {
  // each of these once made the bar-line loop run for ever, or until memory ran out
  for (const beatsPerBar of [0, -4, null, NaN, Infinity, -Infinity, '4', 0.5, 13, undefined, [], {}]) {
    assert.throws(() => songFromNotes(def({ beatsPerBar }), scale()), /beats in a bar/, `beatsPerBar ${String(beatsPerBar)}`);
  }
  for (const pickup of [-1, 4, 5, NaN, Infinity, '1', {}]) {
    assert.throws(() => songFromNotes(def({ pickup }), scale()), /upbeat/, `pickup ${String(pickup)}`);
  }
  for (const pickup of [null, undefined]) assert.equal(songFromNotes(def({ pickup }), scale()).pickup, 0, 'no upbeat given means none');
  for (const bpm of [0, 29, 241, 1e9, NaN, Infinity, '100', null, undefined]) {
    assert.throws(() => songFromNotes(def({ bpm }), scale()), /tempo/, `bpm ${String(bpm)}`);
  }
});

test('a song from a note list: notes must be notes, in order, and within the limits', () => {
  const one = (over) => [{ midi: 60, beat: 0, dur: 1, ...over }];
  for (const over of [{ midi: 60.5 }, { midi: -1 }, { midi: 128 }, { midi: '60' }, { midi: null }, { midi: NaN }]) {
    assert.throws(() => songFromNotes(def(), one(over)), /pitch/, JSON.stringify(over));
  }
  for (const over of [{ beat: -1 }, { beat: NaN }, { beat: Infinity }, { beat: '0' }, { dur: 0 }, { dur: -1 }, { dur: NaN }, { dur: Infinity }, { dur: null }]) {
    assert.throws(() => songFromNotes(def(), one(over)), /place or length/, JSON.stringify(over));
  }
  assert.throws(() => songFromNotes(def(), []), /at least one note/);
  for (const list of [null, undefined, 'notes', 5, {}]) assert.throws(() => songFromNotes(def(), list), /at least one note/);
  assert.throws(() => songFromNotes(def(), [null]), /note is missing/);
  assert.throws(() => songFromNotes(def(), scale(TUNE_LIMITS.notes + 1)), /at most 1500 notes/);
  assert.equal(songFromNotes(def(), scale(TUNE_LIMITS.notes)).notes.length, TUNE_LIMITS.notes);
  assert.throws(() => songFromNotes(def(), [{ midi: 60, beat: 0, dur: 1 }, { midi: 62, beat: 0, dur: 1 }]), /not in order/);
  assert.throws(() => songFromNotes(def(), [{ midi: 60, beat: 2, dur: 1 }, { midi: 62, beat: 1, dur: 1 }]), /not in order/);
  assert.throws(() => songFromNotes(def(), one({ dur: TUNE_LIMITS.beats + 1 })), /beats long/);
  assert.throws(() => songFromNotes(def(), one({ beat: 1e12 })), /beats long/);
  for (const d of [null, undefined, 'x', { ...def(), id: '' }, { ...def(), id: 7 }, { ...def(), title: null }]) assert.throws(() => songFromNotes(d, scale()));
});

test('a song from a note list: however short, a song is at least a beat long', () => {
  // the game divides by the length of a song (the progress bar, the flight time on a card)
  for (const dur of [1e-9, 1e-6, 0.0004, 0.5, 1]) {
    const s = songFromNotes(def(), [{ midi: 60, beat: 0, dur }]);
    assert.equal(s.totalBeats, 1, `a single note ${dur} beats long`);
    assert.deepEqual(s.bars, [0]);
  }
  assert.equal(songFromNotes(def({ beatsPerBar: 3, pickup: 1 }), [{ midi: 60, beat: 0, dur: 1e-7 }]).totalBeats, 1);
  assert.equal(songFromNotes(def(), [{ midi: 60, beat: 0, dur: 1.0000001 }]).totalBeats, 1, 'rounding dust does not add a beat');
  assert.equal(songFromNotes(def(), [{ midi: 60, beat: 0, dur: 1.01 }]).totalBeats, 2);
});

test('a song from a note list: a note that runs into the next is cut where the next begins', () => {
  const input = [
    { midi: 60, beat: 0, dur: 2.5 },
    { midi: 62, beat: 1, dur: 1 },
    { midi: 64, beat: 2, dur: 1 },
  ];
  const s = songFromNotes(def(), input);
  assert.deepEqual(s.notes.map((n) => [n.beat, n.dur]), [
    [0, 1],
    [1, 1],
    [2, 1],
  ]);
  assert.equal(input[0].dur, 2.5, 'the list handed in is left as it was');
  assert.equal(s.minMidi, 60);
  assert.equal(s.maxMidi, 64);
});
