import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scorer, noteWindows, ST_IN, ST_NEAR, ST_OFF, ST_SILENT, ST_NONE } from '../src/scoring.js';
import { buildSong, builtInSongs } from '../src/songs.js';

const spb = 0.5; // 120 bpm
const song = buildSong({ id: 't', title: 't', by: '', level: 0, bpm: 120, beatsPerBar: 4, melody: 'C4:2 E4:2 | G4 G4 R C5 | C4:4' });

// Play the song with a function that says what the player does at each moment.
function play(s, player, opts = {}) {
  const sc = new Scorer(s, { tolCents: opts.tol ?? 45, secPerBeat: opts.spb ?? spb });
  const dt = 1 / 60;
  const secPerBeat = opts.spb ?? spb;
  for (let t = 0; t < s.totalBeats * secPerBeat + 0.5; t += dt) {
    const beat = t / secPerBeat;
    const p = player(beat, t);
    sc.frame(beat, dt, p !== null, p ?? 0);
  }
  return sc.results();
}

function targetAt(s, beat) {
  for (const n of s.notes) if (beat >= n.beat && beat < n.beat + n.dur) return n.midi;
  return null;
}

test('grace windows scale with note length and leap size', () => {
  const w = noteWindows(song, spb);
  // first note: 1 s long, no leap: 150 ms in, 60 ms out
  assert.ok(Math.abs(w[0].from - 0.15 / spb) < 1e-6);
  assert.ok(Math.abs(w[0].to - (2 - 0.06 / spb)) < 1e-6);
  // second note follows a 4-semitone leap: a little more time
  assert.ok(w[1].from - 2 > w[0].from);
  // a sixteenth at this tempo (125 ms) still has a scored window
  const fast = buildSong({ id: 'f', title: 'f', by: '', level: 0, bpm: 120, beatsPerBar: 1, melody: 'C4:.25 D4:.25 E4:.25 F4:.25' });
  for (const x of noteWindows(fast, spb)) assert.ok(x.seconds > 0.05, `window ${x.seconds}`);
});

test('a perfect player scores 100 % and three stars', () => {
  const r = play(song, (b) => targetAt(song, b));
  assert.ok(r.accuracy > 0.999, `accuracy ${r.accuracy}`);
  assert.equal(r.stars, 3);
  assert.equal(r.hit, r.judged);
  assert.ok(Math.abs(r.medianCents) < 1);
});

test('a silent player scores zero', () => {
  const r = play(song, () => null);
  assert.equal(r.accuracy, 0);
  assert.equal(r.stars, 0);
  assert.equal(r.hit, 0);
  assert.equal(r.heard, false);
});

test('a player on the wrong notes is heard, but not called close', () => {
  const r = play(song, (b) => {
    const m = targetAt(song, b);
    return m === null ? null : m + 3;
  });
  assert.equal(r.accuracy, 0);
  assert.equal(r.heard, true);
  assert.equal(r.close, false);
});

test('30 cents flat passes at standard tolerance and reports the tendency', () => {
  const r = play(song, (b) => {
    const m = targetAt(song, b);
    return m === null ? null : m - 0.3;
  });
  assert.ok(r.accuracy > 0.999);
  assert.ok(Math.abs(r.medianCents + 30) < 1.5, `median ${r.medianCents}`);
  assert.ok(Math.abs(r.typicalCents - 30) < 1.5);
});

test('30 cents flat fails at strict tolerance', () => {
  const r = play(song, (b) => {
    const m = targetAt(song, b);
    return m === null ? null : m - 0.3;
  }, { tol: 25 });
  assert.equal(r.accuracy, 0);
});

test('a semitone off is a miss', () => {
  const r = play(song, (b) => {
    const m = targetAt(song, b);
    return m === null ? null : m + 1;
  });
  assert.equal(r.accuracy, 0);
  assert.equal(r.hit, 0);
});

test('arriving 100 ms late on every note costs nothing', () => {
  const lag = 0.1 / spb;
  const r = play(song, (b) => targetAt(song, b - lag));
  assert.ok(r.accuracy > 0.98, `accuracy ${r.accuracy}`);
});

test('sliding into each note over 120 ms costs nothing', () => {
  const r = play(song, (b) => {
    const now = targetAt(song, b);
    if (now === null) return null;
    const n = song.notes.find((x) => b >= x.beat && b < x.beat + x.dur);
    const i = song.notes.indexOf(n);
    const prev = song.notes[i - 1];
    const into = (b - n.beat) * spb;
    if (prev && into < 0.12) return prev.midi + (n.midi - prev.midi) * (into / 0.12);
    return now;
  });
  assert.ok(r.accuracy > 0.98, `accuracy ${r.accuracy}`);
});

test('lifting off for the last third of each note is excused', () => {
  const r = play(song, (b) => {
    const n = song.notes.find((x) => b >= x.beat && b < x.beat + x.dur);
    if (!n) return null;
    return (b - n.beat) / n.dur < 0.67 ? n.midi : null;
  });
  assert.ok(r.accuracy > 0.95, `accuracy ${r.accuracy}`);
});

test('playing only a sliver of each note is not excused', () => {
  const r = play(song, (b) => {
    const n = song.notes.find((x) => b >= x.beat && b < x.beat + x.dur);
    if (!n) return null;
    const f = (b - n.beat) / n.dur;
    return f > 0.45 && f < 0.6 ? n.midi : null;
  });
  assert.ok(r.accuracy < 0.4, `accuracy ${r.accuracy}`);
});

test('half the notes right gives about half marks', () => {
  const r = play(song, (b) => {
    const n = song.notes.find((x) => b >= x.beat && b < x.beat + x.dur);
    if (!n) return null;
    return song.notes.indexOf(n) % 2 === 0 ? n.midi : n.midi + 2;
  });
  assert.ok(r.accuracy > 0.3 && r.accuracy < 0.7, `accuracy ${r.accuracy}`);
  assert.ok(r.hit >= 2 && r.hit <= 4);
});

test('frame states', () => {
  const sc = new Scorer(song, { tolCents: 45, secPerBeat: spb });
  assert.equal(sc.frame(0.5, 0.016, true, 60), ST_IN);
  assert.equal(sc.frame(0.6, 0.016, true, 60.6), ST_NEAR);
  assert.equal(sc.frame(0.7, 0.016, true, 62), ST_OFF);
  assert.equal(sc.frame(0.8, 0.016, false, 0), ST_SILENT);
  assert.equal(sc.frame(6.5, 0.016, true, 60), ST_NONE); // the rest
  assert.equal(sc.lastNote, -1);
});

test('streak counts consecutive good notes and resets on a miss', () => {
  const sc = new Scorer(song, { tolCents: 45, secPerBeat: spb });
  const dt = 1 / 60;
  for (let t = 0; t < song.totalBeats * spb + 0.2; t += dt) {
    const b = t / spb;
    const n = song.notes.find((x) => b >= x.beat && b < x.beat + x.dur);
    const i = song.notes.indexOf(n);
    sc.frame(b, dt, !!n, n ? (i === 2 ? n.midi + 3 : n.midi) : 0);
  }
  const r = sc.results();
  assert.equal(r.bestStreak, 3); // notes 3, 4, 5 after the miss on note 2
  assert.equal(r.hit, 5);
});

test('every built-in song can be played perfectly at half speed and full speed', () => {
  for (const s of builtInSongs()) {
    for (const speed of [0.5, 1]) {
      const secPerBeat = 60 / (s.bpm * speed);
      const r = play(s, (b) => targetAt(s, b), { spb: secPerBeat });
      assert.ok(r.accuracy > 0.999, `${s.id} @${speed}: ${r.accuracy}`);
      assert.equal(r.judged, s.notes.length, `${s.id}: every note is judged`);
    }
  }
});
