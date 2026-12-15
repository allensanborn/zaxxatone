import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, midiParts, bestPart, melodyFromPart } from '../src/midi.js';
import { builtInSongs, songFromNotes, TUNE_LIMITS } from '../src/songs.js';
import { cleanStore, tuneToStored, storedToSong } from '../src/store.js';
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

// ---- files made to do harm, or simply cut off ------------------------------------------

const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const u16 = (v) => [(v >> 8) & 255, v & 255];
const chars = (text) => [...text].map((c) => c.charCodeAt(0));
function varlen(v) {
  const out = [v & 0x7f];
  for (v = Math.floor(v / 128); v > 0; v = Math.floor(v / 128)) out.unshift((v & 0x7f) | 0x80);
  return out;
}
const header = (tracks, division) => [...chars('MThd'), ...u32(6), ...u16(1), ...u16(tracks), ...u16(division)];
const track = (body, declared = body.length) => [...chars('MTrk'), ...u32(declared), ...body];
const END = [0x00, 0xff, 0x2f, 0x00];
// eight notes a beat long going up from middle C, on channel 1
function scaleTrack(division = 480) {
  const body = [];
  for (let i = 0; i < 8; i++) body.push(0x00, 0x90, 60 + i, 100, ...varlen(division), 0x80, 60 + i, 0);
  return body.concat(END);
}
// what the page does with a tune: store it, read it back on the next visit, build the song
function keepAndReload(tune) {
  const stored = JSON.parse(JSON.stringify(tuneToStored('my-test', 'Test', tune)));
  const back = cleanStore({ custom: [stored] }).custom;
  assert.equal(back.length, 1, 'the stored tune is accepted again');
  return storedToSong(back[0]);
}

test('a file cut off inside its time signature gives a tune with a real bar length', () => {
  // The second track stops after "time signature, 4 bytes follow". Reading on regardless
  // once made the bar length NaN, which was stored as null and hung the page on every later visit.
  const bytes = Uint8Array.from([...header(2, 480), ...track(scaleTrack()), ...track([0x00, 0xff, 0x58, 0x04], 8)]);
  assert.equal(bytes.length, 110);
  const { parsed, tune } = importFile(bytes);
  assert.deepEqual(parsed.timeSigs, [], 'half a time signature is no time signature');
  assert.equal(tune.beatsPerBar, 4);
  assert.equal(tune.pickup, 0);
  assert.equal(tune.notes.length, 8);
  const song = keepAndReload(tune);
  assert.deepEqual(song.bars, [0, 4]);
  assert.equal(song.totalBeats, 8);
});

test('a time signature that makes no sense is passed over', () => {
  const sig = (num, pow) => [0x00, 0xff, 0x58, 0x04, num, pow, 24, 8];
  for (const [num, pow] of [
    [0, 2],
    [4, 31],
    [4, 32],
    [4, 200],
    [255, 255],
  ]) {
    const bytes = Uint8Array.from([...header(2, 480), ...track([...sig(num, pow), ...END]), ...track(scaleTrack())]);
    const { parsed, tune } = importFile(bytes);
    assert.deepEqual(parsed.timeSigs, [], `${num}/2^${pow}`);
    assert.equal(tune.beatsPerBar, 4);
  }
  const waltz = importFile(Uint8Array.from([...header(2, 480), ...track([...sig(3, 2), ...END]), ...track(scaleTrack())]));
  assert.deepEqual(waltz.parsed.timeSigs, [{ tick: 0, num: 3, den: 4 }]);
  assert.equal(waltz.tune.beatsPerBar, 3);
  // whatever the signature, the bar length handed on is a number from 1 to 12
  for (const [num, pow] of [
    [1, 6],
    [255, 0],
    [7, 3],
  ]) {
    const { tune } = importFile(Uint8Array.from([...header(2, 480), ...track([...sig(num, pow), ...END]), ...track(scaleTrack())]));
    assert.ok(tune.beatsPerBar >= 1 && tune.beatsPerBar <= TUNE_LIMITS.maxBeatsPerBar, `${num}/2^${pow} gave ${tune.beatsPerBar}`);
    keepAndReload(tune);
  }
});

test('an event that claims more bytes than the file has ends the track there', () => {
  // each ends in an event whose stated length runs past the end of the file
  const tails = [
    [0x00, 0xff, 0x51, 0x03, 0x07], // tempo: three bytes promised, one there
    [0x00, 0xff, 0x03, 0x7f, 0x41, 0x42], // track name: 127 bytes promised
    [0x00, 0xf0, 0x7f, 0x01], // system exclusive
    [0x00, 0x90, 60], // note on with no velocity
    [0x00, 0xff], // meta with no type
    [0x81, 0x80, 0x80, 0x80, 0x80, 0x00], // a delta time that never ends
  ];
  for (const tail of tails) {
    const bytes = Uint8Array.from([...header(2, 480), ...track(scaleTrack()), ...track(tail, 64)]);
    const { parsed, tune } = importFile(bytes);
    assert.equal(parsed.tracks.length, 2);
    assert.deepEqual(parsed.tempos, []);
    assert.equal(tune.notes.length, 8);
    assert.equal(tune.bpm, 120);
  }
});

test('thousands of notes left sounding are read in a moment, not in minutes', () => {
  // One key struck 300,000 times and never released. Closing them used to take time that
  // grew with the square of their number: 42 seconds for 200,000.
  const count = 300000;
  const body = new Uint8Array(1 + 3 * count + 4);
  body.set([0x00, 0x90, 60, 100]);
  for (let i = 1, at = 4; i < count; i++, at += 3) body.set([0x01, 60, 100], at);
  body.set(END, body.length - 4);
  const bytes = Uint8Array.from([...header(1, 480), ...chars('MTrk'), ...u32(body.length), ...body]);
  const t0 = performance.now();
  const parsed = parseMidi(bytes);
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  assert.equal(parsed.tracks[0].notes.length, 16, 'the same key is followed sixteen deep, no further');
});

test('a key struck again while it sounds: the first release ends the first strike', () => {
  const body = [0x00, 0x90, 60, 100, ...varlen(480), 0x90, 60, 100, ...varlen(480), 0x80, 60, 0, ...varlen(480), 0x80, 60, 0, ...END];
  const { tracks } = parseMidi(Uint8Array.from([...header(1, 480), ...track(body)]));
  assert.deepEqual(tracks[0].notes, [
    { midi: 60, start: 0, end: 960, channel: 0 },
    { midi: 60, start: 480, end: 1440, channel: 0 },
  ]);
  // many strikes and releases in turn, with one always left over: none is lost and each pairs in order
  const many = [0x00, 0x90, 60, 100];
  for (let i = 0; i < 5000; i++) many.push(0x0a, 0x90, 60, 100, 0x0a, 0x80, 60, 0);
  many.push(...END);
  const long = parseMidi(Uint8Array.from([...header(1, 480), ...track(many)])).tracks[0].notes;
  assert.equal(long.length, 5001);
  // strikes at 0, 10, 30, 50, ...; releases at 20, 40, 60, ...; the last strike is ended by the end of the track
  assert.ok(long.every((x, i) => x.start === (i === 0 ? 0 : i * 20 - 10) && x.end === (i === 5000 ? 100000 : i * 20 + 20)));
});

test('a file with more notes than any music has is refused', () => {
  const count = 200001;
  const body = new Uint8Array(6 * count + 4);
  for (let i = 0, at = 0; i < count; i++, at += 6) body.set([0x00, 60 + (i % 12), 100, 0x01, 60 + (i % 12), 0], at);
  body.set(END, body.length - 4);
  // running status: one note-on status byte up front, then pairs of (strike, release at velocity 0)
  const withStatus = new Uint8Array(body.length + 1);
  withStatus.set([0x00, 0x90]);
  withStatus.set(body.subarray(1), 2);
  const bytes = Uint8Array.from([...header(1, 480), ...chars('MTrk'), ...u32(withStatus.length), ...withStatus]);
  assert.throws(
    () => parseMidi(bytes),
    (e) => e.midi === true && /more notes/.test(e.message),
  );
});

test('a tune stretched over an absurd length is cut at the limit', () => {
  // `count` notes of `len` ticks, each starting `gap` ticks after the one before ended
  const far = (count, gap, division, len = 1) => {
    const body = [];
    for (let i = 0; i < count; i++) body.push(...varlen(gap), 0x90, 60 + (i % 12), 100, ...varlen(len), 0x80, 60 + (i % 12), 0);
    return Uint8Array.from([...header(1, division), ...track(body.concat(END))]);
  };
  // six notes, each the longest wait a MIDI file can state after the last: 1.3 thousand million beats
  for (const bytes of [far(6, 0x0fffffff, 1), far(1500, 0x0fffffff, 1), far(6, 4000000, 1)]) {
    const { tune } = importFile(bytes);
    const last = tune.notes.at(-1);
    assert.ok(last.beat + last.dur <= TUNE_LIMITS.beats, `ends at beat ${last.beat + last.dur}`);
    assert.equal(tune.truncated, true);
    const song = keepAndReload(tune);
    assert.ok(song.totalBeats <= TUNE_LIMITS.beats && song.bars.length <= TUNE_LIMITS.beats);
  }
  // a tune that only just runs over keeps everything before the limit
  const edge = importFile(far(TUNE_LIMITS.notes, 3.5 * 480, 480, 240)).tune; // a note every four beats: 6000 beats
  assert.equal(edge.truncated, true);
  assert.equal(edge.notes.length, TUNE_LIMITS.beats / 4);
  assert.ok(edge.notes.at(-1).beat < TUNE_LIMITS.beats);
  keepAndReload(edge);
  // one very long note is shortened, not dropped
  const drone = [0x00, 0x90, 60, 100, ...varlen(0x0fffffff), 0x80, 60, 0, ...END];
  const held = importFile(Uint8Array.from([...header(1, 1), ...track([...drone.slice(0, -4), ...scaleTrack(1)])])).tune;
  assert.ok(held.notes.every((x) => x.beat + x.dur <= TUNE_LIMITS.beats));
  keepAndReload(held);
});

test('a tune with more notes than the game takes is cut after the last one it takes', () => {
  // 2,000 notes half a beat long, one after the other: 1,000 beats, well inside the length limit
  const body = [];
  for (let i = 0; i < 2000; i++) body.push(0x00, 0x90, 60 + (i % 12), 100, ...varlen(240), 0x80, 60 + (i % 12), 0);
  const { tune } = importFile(Uint8Array.from([...header(1, 480), ...track(body.concat(END))]));
  assert.equal(tune.notes.length, TUNE_LIMITS.notes);
  assert.equal(tune.truncated, true);
  assert.equal(tune.notes.at(-1).beat, (TUNE_LIMITS.notes - 1) / 2);
  assert.equal(keepAndReload(tune).notes.length, TUNE_LIMITS.notes);
  // one fewer than the limit is left whole
  const whole = importFile(Uint8Array.from([...header(1, 480), ...track(body.slice(0, (TUNE_LIMITS.notes - 1) * 9).concat(END))])).tune;
  assert.equal(whole.notes.length, TUNE_LIMITS.notes - 1);
  assert.equal(whole.truncated, false);
});

test('a number spelled with more than four bytes ends the track there', () => {
  // The format allows a time or a length four bytes at most. A fifth is damage: stop, rather
  // than read a number that large (and whatever follows it) as if it were meant.
  const long = [0x81, 0x80, 0x80, 0x80, 0x00]; // five bytes
  const after = [0x90, 72, 100, ...varlen(480), 0x80, 72, 0, ...END];
  const { parsed } = importFile(Uint8Array.from([...header(2, 480), ...track(scaleTrack()), ...track([...scaleTrack().slice(0, -4), ...long, ...after])]));
  assert.equal(parsed.tracks[1].notes.length, 8, 'the eight notes before the damage are kept, the one after it is not read');
  // four bytes, the most there can be, are read as written
  const most = [0xff, 0xff, 0xff, 0x7f];
  const far = parseMidi(Uint8Array.from([...header(1, 480), ...track([...most, ...after])]));
  assert.deepEqual(far.tracks[0].notes.map((x) => [x.start, x.end]), [[0x0fffffff, 0x0fffffff + 480]]);
});

test('a track name of any length comes out short and printable', () => {
  const name = 'Melody <script>alert(1)</script> ' + 'x'.repeat(5000);
  const body = [0x00, 0xff, 0x03, ...varlen(name.length), ...chars(name), ...scaleTrack()];
  const { parts } = importFile(Uint8Array.from([...header(1, 480), ...track(body)]));
  assert.equal(parts[0].label.length, 60);
  assert.ok(/^[\x20-\x7e]+$/.test(parts[0].label));
});
