import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRIP_MARGIN, STRIP_MAX_SEMI, stripRange, stripFit, stripMarks, stripSpot, stripPitch, isSharp } from '../src/strip.js';

const names = (marks) => marks.filter((m) => m.name).map((m) => m.name);

test('strip: it covers the song and a little more at each end', () => {
  assert.deepEqual(stripRange(60, 72), { lo: 60 - STRIP_MARGIN, hi: 72 + STRIP_MARGIN });
  assert.deepEqual(stripRange(72, 60), stripRange(60, 72), 'either way round');
  assert.deepEqual(stripRange(64, 64), { lo: 62, hi: 66 }, 'a one-note song still has a strip to slide on');
  assert.deepEqual(stripRange(60, 72, 0), { lo: 60, hi: 72 });
});

test('strip: nonsense for a range gives the strip of a song-less screen, never a broken one', () => {
  const plain = { lo: 58, hi: 74 };
  for (const [a, b] of [[NaN, 72], [60, Infinity], [undefined, undefined], ['60', 72], [-5, 72], [60, 500], [null, null]]) {
    assert.deepEqual(stripRange(a, b), plain, `${String(a)}..${String(b)}`);
  }
  assert.deepEqual(stripRange(60, 72, -3), stripRange(60, 72), 'a margin that makes no sense is the usual one');
  assert.deepEqual(stripRange(60, 72, 1e9), stripRange(60, 72));
});

test('strip: it is as long as there is room for, up to a finger-width a semitone', () => {
  assert.deepEqual(stripFit(600, 12, 56), { semi: 50, length: 600 }, 'all the room there is');
  assert.deepEqual(stripFit(900, 12, 56), { semi: 56, length: 672 }, 'no key wider than the most allowed');
  assert.deepEqual(stripFit(300, 53, 56), { semi: 300 / 53, length: 300 }, 'a four-octave tune still fits');
  assert.ok(STRIP_MAX_SEMI >= 40 && STRIP_MAX_SEMI <= 80, 'somewhere about a finger wide');
  for (const [span, count, max] of [[0, 12, 56], [-50, 12, 56], [NaN, 12, 56], [600, 0, 56], [600, 12, 0], [600, '12', 56], [Infinity, 12, 56], [600, 12, undefined]]) {
    assert.deepEqual(stripFit(span, count, max), { semi: 0, length: 0 }, `${span}/${count}/${max}`);
  }
});

test('strip: one mark for every semitone, lowest first, each knowing its key colour and whether the song uses it', () => {
  const marks = stripMarks({ lo: 58, hi: 74, pitches: [60, 62, 64, 65, 67], semiPx: 20, labelPx: 12 });
  assert.equal(marks.length, 17);
  assert.deepEqual(marks.map((m) => m.midi), Array.from({ length: 17 }, (_, i) => 58 + i));
  assert.deepEqual(marks.filter((m) => m.used).map((m) => m.midi), [60, 62, 64, 65, 67]);
  assert.deepEqual(marks.filter((m) => m.sharp).map((m) => m.midi), [58, 61, 63, 66, 68, 70, 73]);
  assert.equal(isSharp(61), true);
  assert.equal(isSharp(60), false);
  assert.equal(isSharp(-1), false, 'B, an octave below the lowest C');
  assert.equal(isSharp(-2), true, 'B flat');
});

test('strip: with room to spare, every note of the song and every other white key is named, and no unused black key', () => {
  const marks = stripMarks({ lo: 58, hi: 74, pitches: [60, 61, 64], semiPx: 20, labelPx: 12 });
  assert.deepEqual(names(marks), ['B3', 'C4', 'C♯4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5', 'D5']);
  assert.equal(marks.find((m) => m.midi === 63).name, '', 'E flat: a black key the song does not use');
});

test('strip: when names would run into each other, the song keeps its ends, then its other notes', () => {
  // 8 px to a semitone and 13 px to a name: names must be at least two semitones apart
  const marks = stripMarks({ lo: 58, hi: 69, pitches: [60, 62, 64, 65, 67], semiPx: 8, labelPx: 13 });
  const shown = names(marks);
  assert.ok(shown.includes('C4') && shown.includes('G4'), 'the lowest and the highest note of the song');
  assert.ok(shown.includes('D4') && shown.includes('E4'));
  assert.ok(!shown.includes('F4'), 'F is one semitone from E, whose name got there first');
  const at = marks.filter((m) => m.name).map((m) => m.midi);
  for (let i = 1; i < at.length; i++) assert.ok((at[i] - at[i - 1]) * 8 >= 13, `names at ${at[i - 1]} and ${at[i]} are too close`);
});

test('strip: the top note of the song keeps its name when the note under it would crowd it out', () => {
  // names have to be two semitones apart here: named from the bottom up, F sharp would take G's place
  const marks = stripMarks({ lo: 58, hi: 69, pitches: [60, 62, 64, 66, 67], semiPx: 8, labelPx: 13 });
  const shown = names(marks);
  assert.ok(shown.includes('C4') && shown.includes('G4'), `the ends of the song: ${shown}`);
  assert.ok(!shown.includes('F♯4'), 'F sharp gives way to G, the top of the song');
});

test('strip: however tight the strip, no two names ever overlap', () => {
  for (const semiPx of [1, 3, 6.5, 9, 13, 26]) {
    for (const labelPx of [9, 13, 20]) {
      const marks = stripMarks({ lo: 34, hi: 98, pitches: [36, 43, 50, 57, 64, 71, 78, 85, 96], semiPx, labelPx });
      const at = marks.filter((m) => m.name).map((m) => m.midi);
      assert.ok(at.length >= 1, 'something is always named');
      for (let i = 1; i < at.length; i++) {
        assert.ok((at[i] - at[i - 1]) * semiPx >= labelPx, `${semiPx}px semitones, ${labelPx}px names: ${at[i - 1]} and ${at[i]}`);
      }
      assert.ok(at.includes(36), 'the lowest note of the song is named first, so it is always there');
    }
  }
});

test('strip: sizes that make no sense name nothing rather than everything', () => {
  for (const [semiPx, labelPx] of [[0, 12], [-4, 12], [NaN, 12], [10, NaN], [10, 0], [undefined, undefined]]) {
    const marks = stripMarks({ lo: 58, hi: 74, pitches: [60, 67], semiPx, labelPx });
    assert.equal(marks.length, 17);
    assert.ok(names(marks).length <= 1, `${semiPx}/${labelPx}: ${names(marks)}`);
  }
});

test('strip: a pitch shows where it is, and one off the end shows at the end and says which way it went', () => {
  const range = { lo: 58, hi: 74 };
  assert.deepEqual(stripSpot(64.37, range), { midi: 64.37, over: 0 });
  assert.deepEqual(stripSpot(57.5, range), { midi: 57.5, over: 0 }, 'the strip runs half a semitone past its last mark');
  assert.deepEqual(stripSpot(74.5, range), { midi: 74.5, over: 0 });
  assert.deepEqual(stripSpot(40, range), { midi: 57.5, over: -1 });
  assert.deepEqual(stripSpot(99.9, range), { midi: 74.5, over: 1 });
  for (const junk of [NaN, Infinity, -Infinity, null, undefined, '64']) assert.equal(stripSpot(junk, range), null, String(junk));
});

test('strip: a press plays the pitch under the finger, with no snapping to notes, and the end of the strip past its end', () => {
  const range = { lo: 58, hi: 74 };
  assert.equal(stripPitch(64.37, range), 64.37);
  assert.equal(stripPitch(63.999, range), 63.999);
  assert.equal(stripPitch(-300, range), 57.5);
  assert.equal(stripPitch(1e6, range), 74.5);
  assert.equal(stripPitch(NaN, range), null);
});
