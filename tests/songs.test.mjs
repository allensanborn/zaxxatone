import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SONG_DEFS, buildSong, builtInSongs, parseMelody, noteNameToMidi, noteIndexAt, nextNoteIndex } from '../src/songs.js';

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
