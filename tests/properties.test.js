// Property tests: the three places where outside data comes in (a MIDI file somebody was
// given, what the browser's storage holds, a tune written in the text notation) are fed
// thousands of made-up inputs, sound, damaged and hostile, and must always either refuse
// with a plain error or hand back something inside the game's limits. Never hang, never
// throw anything else, never touch Object.prototype.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { parseMidi, midiParts, melodyFromPart } from '../src/midi.js';
import { songFromNotes, parseMelody, TUNE_LIMITS } from '../src/songs.js';
import { cleanStore, tuneToStored, storedToSong, MAX_OWN, DEFAULT_SETTINGS } from '../src/store.js';
import { TOLERANCES } from '../src/scoring.js';

const RUNS = Number(process.env.PROPERTY_RUNS) || 400;
fc.configureGlobal({ includeErrorInReport: true }); // say what failed, not only which input
const L = TUNE_LIMITS;
const untouched = () => assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), PROTO_NAMES, 'Object.prototype gained or lost a property');
const PROTO_NAMES = Object.getOwnPropertyNames(Object.prototype).sort();

// ---- what must hold of anything the game accepts ------------------------------------------

function assertSong(song) {
  assert.ok(song.notes.length >= 1 && song.notes.length <= L.notes, `${song.notes.length} notes`);
  assert.ok(Number.isFinite(song.totalBeats) && song.totalBeats >= 1 && song.totalBeats <= L.beats + 1, `totalBeats ${song.totalBeats}`);
  assert.ok(song.bpm >= L.minBpm && song.bpm <= L.maxBpm, `bpm ${song.bpm}`);
  assert.ok(song.beatsPerBar >= 1 && song.beatsPerBar <= L.maxBeatsPerBar, `beatsPerBar ${song.beatsPerBar}`);
  assert.ok(song.pickup >= 0 && song.pickup < song.beatsPerBar, `pickup ${song.pickup}`);
  assert.ok(song.bars.length >= 1 && song.bars.length <= L.beats + 1, `${song.bars.length} bars`);
  assert.equal(song.bars[0], 0);
  for (let i = 1; i < song.bars.length; i++) assert.ok(song.bars[i] > song.bars[i - 1] && song.bars[i] < song.totalBeats, 'bar lines go up and stay inside the song');
  let end = 0;
  for (const n of song.notes) {
    assert.ok(Number.isInteger(n.midi) && n.midi >= 0 && n.midi <= 127, `midi ${n.midi}`);
    assert.ok(Number.isFinite(n.beat) && n.beat >= end - 1e-9, `beat ${n.beat} after ${end}`);
    assert.ok(Number.isFinite(n.dur) && n.dur > 0, `dur ${n.dur}`);
    assert.ok(Number.isInteger(n.bar) && n.bar >= 0 && n.bar < song.bars.length + 1, `bar ${n.bar}`);
    end = n.beat + n.dur;
  }
  assert.ok(end <= L.beats + 1e-6, `ends at ${end}`);
  assert.ok(song.minMidi <= song.maxMidi);
}

function assertTune(tune) {
  assert.ok(Number.isInteger(tune.bpm) && tune.bpm >= L.minBpm && tune.bpm <= L.maxBpm, `bpm ${tune.bpm}`);
  assert.ok(Number.isFinite(tune.beatsPerBar) && tune.beatsPerBar >= 1 && tune.beatsPerBar <= L.maxBeatsPerBar, `beatsPerBar ${tune.beatsPerBar}`);
  assert.ok(Number.isFinite(tune.pickup) && tune.pickup >= 0 && tune.pickup < tune.beatsPerBar, `pickup ${tune.pickup}`);
  assert.ok(tune.notes.length >= 1 && tune.notes.length <= L.notes);
  assert.equal(tune.notes[0].beat, 0);
  assert.ok(Number.isInteger(tune.shifted / 12), `moved by ${tune.shifted} semitones`);
  assert.equal(typeof tune.truncated, 'boolean');
}

// What the page does with an imported tune: store it, read it back on a later visit, build the song.
function keepAndReload(tune) {
  const text = JSON.stringify({ custom: [tuneToStored('my-prop', 'Property', tune)] });
  const back = cleanStore(JSON.parse(text)).custom;
  assert.equal(back.length, 1, 'a tune the importer made is accepted when it is read back');
  const song = storedToSong(back[0]);
  assertSong(song);
  return song;
}

// ---- MIDI files -----------------------------------------------------------------------------

const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const u16 = (v) => [(v >> 8) & 255, v & 255];
const chars = (text) => [...text].map((c) => c.charCodeAt(0));
function varlen(v) {
  const out = [v & 0x7f];
  for (v = Math.floor(v / 128); v > 0; v = Math.floor(v / 128)) out.unshift((v & 0x7f) | 0x80);
  return out;
}

const delta = fc.oneof({ arbitrary: fc.constantFrom(0, 1, 60, 120, 240, 480), weight: 6 }, { arbitrary: fc.integer({ min: 0, max: 2000 }), weight: 3 }, { arbitrary: fc.integer({ min: 0, max: 0x0fffffff }), weight: 1 });
const channel = fc.oneof({ arbitrary: fc.constant(0), weight: 4 }, { arbitrary: fc.integer({ min: 0, max: 15 }), weight: 1 });
const key = fc.oneof({ arbitrary: fc.integer({ min: 55, max: 80 }), weight: 4 }, { arbitrary: fc.integer({ min: 0, max: 127 }), weight: 1 });
const lie = fc.oneof({ arbitrary: fc.constant(0), weight: 5 }, { arbitrary: fc.integer({ min: -4, max: 400 }), weight: 1 });
const event = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant('note'), delta, ch: channel, key, len: delta, offAsOn: fc.boolean() }), weight: 12 },
  { arbitrary: fc.record({ kind: fc.constant('on'), delta, ch: channel, key, vel: fc.integer({ min: 0, max: 127 }) }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant('off'), delta, ch: channel, key }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant('meta'), delta, type: fc.constantFrom(0x03, 0x51, 0x58, 0x2f, 0x01, 0x7f), data: fc.uint8Array({ maxLength: 10 }), lie }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant('sig'), delta, num: fc.integer({ min: 0, max: 255 }), pow: fc.integer({ min: 0, max: 255 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant('tempo'), delta, us: fc.integer({ min: 0, max: 0xffffff }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant('other'), delta, status: fc.constantFrom(0xa0, 0xb0, 0xc0, 0xd0, 0xe0), a: fc.integer({ min: 0, max: 255 }), b: fc.integer({ min: 0, max: 255 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant('sysex'), delta, data: fc.uint8Array({ maxLength: 6 }), lie }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('raw'), bytes: fc.uint8Array({ maxLength: 5 }) }), weight: 1 },
);

function trackBytes(events) {
  const out = [];
  for (const e of events) {
    if (e.kind === 'raw') {
      out.push(...e.bytes);
      continue;
    }
    out.push(...varlen(e.delta));
    if (e.kind === 'note') out.push(0x90 | e.ch, e.key, 90, ...varlen(e.len), e.offAsOn ? 0x90 | e.ch : 0x80 | e.ch, e.key, 0);
    else if (e.kind === 'on') out.push(0x90 | e.ch, e.key, e.vel);
    else if (e.kind === 'off') out.push(0x80 | e.ch, e.key, 0);
    else if (e.kind === 'meta') out.push(0xff, e.type, ...varlen(Math.max(0, e.data.length + e.lie)), ...e.data);
    else if (e.kind === 'sig') out.push(0xff, 0x58, 0x04, e.num, e.pow, 24, 8);
    else if (e.kind === 'tempo') out.push(0xff, 0x51, 0x03, (e.us >> 16) & 255, (e.us >> 8) & 255, e.us & 255);
    else if (e.kind === 'other') out.push(e.status, e.a, ...(e.status === 0xc0 || e.status === 0xd0 ? [] : [e.b]));
    else if (e.kind === 'sysex') out.push(0xf0, ...varlen(Math.max(0, e.data.length + e.lie)), ...e.data);
  }
  return out;
}

// Half the files are damaged after they are written (cut short, bytes changed, lengths that
// lie); the other half are left whole, so that plenty of them get all the way to a tune.
const damage = fc.oneof(
  { arbitrary: fc.constant({ countLie: 0, cut: null, flips: [] }), weight: 1 },
  {
    arbitrary: fc.record({
      countLie: fc.integer({ min: -1, max: 3 }),
      cut: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null, freq: 3 }),
      flips: fc.array(fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.integer({ min: 0, max: 255 })), { maxLength: 3 }),
    }),
    weight: 1,
  },
);
const midiFile = fc
  .record({
    division: fc.oneof({ arbitrary: fc.constantFrom(1, 24, 96, 480, 960), weight: 5 }, { arbitrary: fc.integer({ min: 0, max: 0xffff }), weight: 1 }),
    tracks: fc.array(fc.record({ events: fc.array(event, { maxLength: 120 }), lengthLie: lie, tag: fc.constantFrom('MTrk', 'MTrk', 'MTrk', 'MTrk', 'MTrk', 'MTrk', 'XFIH') }), { minLength: 1, maxLength: 4 }),
    damage,
  })
  .map(({ damage: d, ...rest }) => ({ ...rest, ...d }))
  .map((f) => {
    let bytes = [...chars('MThd'), ...u32(6), ...u16(1), ...u16(Math.max(0, f.tracks.length + f.countLie)), ...u16(f.division)];
    for (const t of f.tracks) {
      const body = trackBytes(t.events);
      bytes.push(...chars(t.tag), ...u32(Math.max(0, body.length + t.lengthLie)), ...body);
    }
    if (f.cut !== null) bytes = bytes.slice(0, Math.floor(bytes.length * f.cut));
    for (const [where, value] of f.flips) if (bytes.length) bytes[Math.floor(where * (bytes.length - 1))] = value;
    return Uint8Array.from(bytes);
  });

function readMidi(bytes) {
  let parsed;
  try {
    parsed = parseMidi(bytes);
  } catch (e) {
    assert.equal(e.midi, true, `parseMidi threw something other than its own refusal: ${e && e.stack}`);
    return 0;
  }
  assert.ok(Number.isInteger(parsed.division) && parsed.division > 0 && parsed.division < 0x8000);
  for (const t of parsed.tempos) assert.ok(Number.isFinite(t.tick) && Number.isFinite(t.bpm) && t.bpm > 0);
  for (const s of parsed.timeSigs) assert.ok(Number.isInteger(s.num) && s.num >= 1 && s.num <= 255 && [1, 2, 4, 8, 16, 32, 64].includes(s.den), JSON.stringify(s));
  for (const tr of parsed.tracks) {
    assert.ok(tr.name.length <= 60 && /^[\x20-\x7e]*$/.test(tr.name));
    for (const x of tr.notes) {
      assert.ok(Number.isInteger(x.midi) && x.midi >= 0 && x.midi <= 127 && x.channel >= 0 && x.channel <= 15);
      assert.ok(Number.isFinite(x.start) && Number.isFinite(x.end) && x.start >= 0 && x.end > x.start);
    }
  }
  let tunes = 0;
  for (const part of midiParts(parsed)) {
    assert.ok(part.label.length <= 80);
    let tune;
    try {
      tune = melodyFromPart(parsed, part);
    } catch (e) {
      assert.equal(e.midi, true, `melodyFromPart threw something other than its own refusal: ${e && e.stack}`);
      continue;
    }
    assertTune(tune);
    keepAndReload(tune);
    tunes++;
  }
  return tunes;
}

test('MIDI: any made-up file is either refused plainly or gives tunes inside the limits', () => {
  let tunes = 0;
  fc.assert(
    fc.property(midiFile, (bytes) => {
      tunes += readMidi(bytes);
    }),
    { numRuns: RUNS * 3 },
  );
  untouched();
  assert.ok(tunes > RUNS / 4, `only ${tunes} tunes came out of ${RUNS * 3} files: the made-up files are not reaching the importer`);
});

test('MIDI: random bytes after a sound header never hang or crash the reader', () => {
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 600 }), fc.integer({ min: 0, max: 0xffff }), fc.integer({ min: 0, max: 40 }), (noise, division, tracks) => {
      readMidi(Uint8Array.from([...chars('MThd'), ...u32(6), ...u16(1), ...u16(tracks), ...u16(division), ...chars('MTrk'), ...u32(noise.length), ...noise]));
      readMidi(noise);
    }),
    { numRuns: RUNS * 2 },
  );
  untouched();
});

// ---- the browser's storage --------------------------------------------------------------------

const junk = fc.jsonValue({ maxDepth: 3 });
const or = (good, weight = 4) => fc.oneof({ arbitrary: good, weight }, { arbitrary: junk, weight: 1 });
const storedNote = fc.tuple(or(fc.integer({ min: 0, max: 127 }), 12), or(fc.double({ min: 0, max: 6000, noNaN: true }), 12), or(fc.double({ min: 0.01, max: 8, noNaN: true }), 12));
const orderedNotes = fc.array(fc.tuple(fc.integer({ min: 0, max: 127 }), fc.integer({ min: 1, max: 96 }), fc.integer({ min: 1, max: 96 })), { minLength: 1, maxLength: 40 }).map((list) => {
  let beat = 0;
  return list.map(([midi, gap, dur], i) => {
    if (i) beat += gap / 24;
    return [midi, Math.round(beat * 1000) / 1000, Math.round((dur / 24) * 1000) / 1000];
  });
});
const storedTune = fc.record(
  {
    id: or(fc.stringMatching(/^my-[a-z0-9]{1,12}$/), 8),
    title: or(fc.string({ maxLength: 80 })),
    bpm: or(fc.integer({ min: 20, max: 260 })),
    beatsPerBar: or(fc.constantFrom(1, 1.5, 2, 3, 3.5, 4, 6, 12, 0, -4, null)),
    pickup: or(fc.constantFrom(0, 0.5, 1, 2, 3, 12)),
    n: fc.oneof({ arbitrary: orderedNotes, weight: 6 }, { arbitrary: fc.array(storedNote, { maxLength: 30 }), weight: 2 }, { arbitrary: junk, weight: 1 }),
  },
  { requiredKeys: [] },
);
const score = fc.record({ acc: or(fc.double({ min: -1, max: 2, noNaN: true })), stars: or(fc.integer({ min: -2, max: 6 })) }, { requiredKeys: [] });
const storedData = or(
  fc.record(
    {
      settings: or(
        fc.record(
          {
            mode: or(fc.constantFrom('mic', 'touch', 'listen')),
            speed: or(fc.double({ min: -1, max: 3, noNaN: true })),
            tol: or(fc.constantFrom('wide', 'normal', 'tight')),
            guide: or(fc.constantFrom('ping', 'hold', 'off')),
            guideVol: or(fc.double({ min: -5, max: 5000, noNaN: true })),
            metronome: or(fc.boolean()),
            anchor: or(fc.constantFrom('centre', 'left')),
            offsetMs: or(fc.double({ min: -1e6, max: 1e6, noNaN: true })),
          },
          { requiredKeys: [] },
        ),
      ),
      best: or(fc.dictionary(fc.oneof(fc.constantFrom('warm-up', 'silent-night', '__proto__', 'constructor', 'toString', 'my-a1'), fc.string({ maxLength: 12 })), or(fc.record({ mic: or(score), touch: or(score) }, { requiredKeys: [] })), { maxKeys: 8 })),
      custom: or(fc.array(or(storedTune, 8), { maxLength: MAX_OWN + 6 })),
    },
    { requiredKeys: [] },
  ),
  9,
);

test('storage: whatever is found there, what comes out is safe to use as it is', () => {
  let kept = 0;
  fc.assert(
    // the text is what matters: it is what storage holds, and JSON.parse is how the page reads it
    fc.property(storedData.map((v) => JSON.stringify(v)), (text) => {
      const s = cleanStore(JSON.parse(text));

      const st = s.settings;
      assert.deepEqual(Object.keys(st).sort(), Object.keys(DEFAULT_SETTINGS).sort());
      assert.ok(['mic', 'touch', 'listen'].includes(st.mode));
      assert.ok(TOLERANCES.some((t) => t.id === st.tol) && ['ping', 'hold', 'off'].includes(st.guide) && ['centre', 'left'].includes(st.anchor));
      assert.ok(st.speed >= 0.5 && st.speed <= 1 && st.guideVol >= 0 && st.guideVol <= 1);
      assert.ok(Number.isInteger(st.offsetMs) && st.offsetMs >= -250 && st.offsetMs <= 250);
      assert.equal(typeof st.metronome, 'boolean');

      assert.equal(Object.getPrototypeOf(s.best), null);
      for (const [id, rec] of Object.entries(s.best)) {
        assert.match(id, /^[a-z0-9][a-z0-9-]{0,39}$/);
        const modes = Object.keys(rec);
        assert.ok(modes.length >= 1 && modes.every((m) => m === 'mic' || m === 'touch'));
        for (const r of Object.values(rec)) assert.ok(r.acc >= 0 && r.acc <= 1 && [0, 1, 2, 3].includes(r.stars));
      }

      assert.ok(s.custom.length <= MAX_OWN);
      assert.equal(new Set(s.custom.map((c) => c.id)).size, s.custom.length);
      for (const c of s.custom) {
        assert.match(c.id, /^my-[a-z0-9]{1,24}$/);
        assert.ok(typeof c.title === 'string' && c.title.length >= 1 && Array.from(c.title).length <= L.title && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(c.title));
        assertSong(storedToSong(c)); // every tune let through builds into a song, and quickly
        kept++;
      }

      // settled: storing what came out and reading it again changes nothing
      const again = cleanStore(JSON.parse(JSON.stringify(s)));
      assert.equal(JSON.stringify(again), JSON.stringify(s));
    }),
    { numRuns: RUNS * 3 },
  );
  untouched();
  assert.ok(kept > RUNS / 4, `only ${kept} stored tunes were let through: the made-up data is not reaching the tune checks`);
});

test('storage: plain junk of any shape never throws', () => {
  fc.assert(
    fc.property(fc.jsonValue({ maxDepth: 5 }), (value) => {
      const s = cleanStore(JSON.parse(JSON.stringify(value)));
      assert.ok(s.settings && s.best && Array.isArray(s.custom));
    }),
    { numRuns: RUNS * 2 },
  );
  untouched();
});

// ---- songs from note lists and from the text notation --------------------------------------------

test('a note list of any kind either makes a song inside the limits or is refused with an error', () => {
  const num = fc.oneof({ arbitrary: fc.double({ min: -10, max: 6000, noNaN: true }), weight: 6 }, { arbitrary: fc.constantFrom(NaN, Infinity, -Infinity, 0, -0, 1e300, null, undefined, '4', [], {}), weight: 1 });
  const barLength = fc.oneof({ arbitrary: fc.constantFrom(1, 1.5, 2, 3, 3.5, 4, 6, 12), weight: 8 }, { arbitrary: num, weight: 1 });
  const upbeat = fc.oneof({ arbitrary: fc.constantFrom(0, 0, 0, 0.5, 1), weight: 8 }, { arbitrary: num, weight: 1 });
  const def = fc.record(
    { id: or(fc.constant('my-x'), 30), title: or(fc.string(), 30), bpm: or(fc.integer({ min: 25, max: 250 }), 30), beatsPerBar: barLength, pickup: upbeat, level: junk, by: junk },
    { requiredKeys: ['id', 'title', 'bpm', 'beatsPerBar'] },
  );
  const note = fc.record({ midi: or(fc.integer({ min: -2, max: 130 }), 12), beat: num, dur: num }, { requiredKeys: [] });
  const sorted = fc.array(fc.tuple(fc.integer({ min: 0, max: 127 }), fc.double({ min: 0.01, max: 20, noNaN: true }), fc.double({ min: 0.01, max: 20, noNaN: true })), { minLength: 1, maxLength: 60 }).map((list) => {
    let beat = 0;
    return list.map(([midi, gap, dur], i) => {
      if (i) beat += gap;
      return { midi, beat, dur };
    });
  });
  let made = 0;
  fc.assert(
    fc.property(or(def, 9), fc.oneof({ arbitrary: sorted, weight: 6 }, { arbitrary: fc.array(or(note, 9), { maxLength: 40 }), weight: 2 }, { arbitrary: junk, weight: 1 }), (d, list) => {
      let song;
      try {
        song = songFromNotes(d, list);
      } catch (e) {
        assert.ok(e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError), `refused with ${e && e.stack}`);
        return;
      }
      assertSong(song);
      made++;
    }),
    { numRuns: RUNS * 3 },
  );
  untouched();
  assert.ok(made > RUNS / 4, `only ${made} songs were made: the made-up lists are not reaching the song builder`);
});

test('the text notation: any string is either a tune or a plain error', () => {
  const token = fc.oneof(
    { arbitrary: fc.tuple(fc.constantFrom('C4', 'D4', 'F#4', 'Bb3', 'G5', 'R', '+', 'H9', 'c4'), fc.constantFrom('', ':1', ':2', ':.5', ':0', ':-1', ':x', ':1e9', ':Infinity')).map(([a, b]) => a + b), weight: 8 },
    { arbitrary: fc.constant('|'), weight: 2 },
    { arbitrary: fc.string({ maxLength: 6 }), weight: 1 },
  );
  fc.assert(
    fc.property(fc.array(token, { maxLength: 60 }).map((t) => t.join(' ')), fc.constantFrom(1, 2, 3, 4, 6, 0, -1, NaN), fc.constantFrom(0, 1, 2, 5, NaN), (text, beatsPerBar, pickup) => {
      let parsed;
      try {
        parsed = parseMelody(text, beatsPerBar, pickup);
      } catch (e) {
        assert.ok(e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError), `refused with ${e && e.stack}`);
        return;
      }
      assert.ok(parsed.notes.length <= 60 && parsed.bars.length <= 61);
      for (const n of parsed.notes) assert.ok(Number.isInteger(n.midi) && n.dur > 0 && n.beat >= 0);
    }),
    { numRuns: RUNS * 2 },
  );
  untouched();
});
