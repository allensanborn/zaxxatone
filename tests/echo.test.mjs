// Whole flights through the microphone, in simulated rooms (tests/sim/flight.mjs): does the
// ship follow the player, and only the player, when the speakers can be heard?
//
// The game's own code flies each of them. What is made up is the room and the player.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSong } from '../src/songs.js';
import { PING_SHAPE, PIP_SHAPE } from '../src/audio.js';
import { GATE_MAX } from '../src/tracker.js';
import { fly, following, voicedShare } from './sim/flight.mjs';

// Two bars, with a repeated note, a leap and two short notes in them.
const song = buildSong({
  id: 'echo-test',
  title: 'Echo test',
  by: 'for the tests',
  level: 0,
  bpm: 120,
  beatsPerBar: 4,
  melody: 'E4 E4 G4 C4 | D4:.5 E4:.5 F4 E4:2',
});

// A room in which the speakers are heard: the direct sound, and the room ringing after it.
const SPEAKERS = { echoGain: 0.5, reverb: { level: 0.35, t60: 0.5 } };
// A phone on the table: its own speaker right beside its microphone, with no bass to speak of.
const PHONE = { echoGain: 3, speakerHp: 600, reverb: { level: 0.35, t60: 0.5 } };

// What the ship did before the song began: how much of that time it was lit, and how far it
// strayed from the first note (where it waits).
function countIn(flight) {
  const fr = flight.frames.filter((x) => x.t < flight.run.beat0);
  const first = song.notes[0].midi;
  return {
    lit: fr.filter((x) => x.voiced).length / (fr.length || 1),
    moved: fr.reduce((a, x) => Math.max(a, x.ship === null ? 0 : Math.abs(x.ship - first)), 0),
  };
}

test('speakers, nobody playing: the ship stays dark, before the song and during it', () => {
  for (const room of [SPEAKERS, PHONE]) {
    const f = fly({ song, perf: null, room });
    assert.equal(f.echo.state, 'echo');
    assert.ok(f.echo.peak > 0.03, `echo level ${f.echo.peak}`);
    assert.equal(f.run.shape, PIP_SHAPE, 'the guide notes stay short');
    const before = countIn(f);
    assert.equal(before.lit, 0, 'the count-in notes do not light the ship');
    assert.equal(before.moved, 0, 'nor move it');
    assert.equal(f.results.hit, 0);
    assert.ok(f.results.accuracy <= 0.02, `scored ${f.results.accuracy}`);
    assert.ok(voicedShare(f) <= 0.03, `lit for ${voicedShare(f)} of the song`);
  }
});

// A quick tune that begins low and goes up: a small speaker gives more of the high notes than
// of the low one the count-in was measured with, and the short notes leave no room for error.
const quick = buildSong({
  id: 'echo-quick',
  title: 'Echo test, quick',
  by: 'for the tests',
  level: 0,
  bpm: 138,
  beatsPerBar: 4,
  melody: 'D4 G4 G4:.5 A4:.5 G4:.5 F#4:.5 | E4 E4 E4 A4 | A4:.5 B4:.5 A4:.5 G4:.5 F#4 D4',
});

test('a quick tune through a phone speaker, nobody playing: the last of a guide note is not playing', () => {
  const f = fly({ song: quick, perf: null, room: PHONE });
  assert.equal(f.echo.state, 'echo');
  assert.equal(f.results.hit, 0, 'no note is scored');
  assert.ok(voicedShare(f) <= 0.03, `lit for ${voicedShare(f)} of the song`);
  // and somebody who does play it is still followed
  const p = fly({ song: quick, perf: { amp: 0.05 }, room: PHONE });
  const fo = following(p);
  assert.ok(fo.missed <= 1, `${fo.missed} notes missed`);
  assert.ok(p.results.accuracy >= 0.85, `scored ${p.results.accuracy}`);
});

test('speakers, guide off, a quiet instrument: every note is followed', () => {
  // The instrument arrives at 0.006: under the 0.008 that used to be asked for whenever the
  // speakers were heard, over the 0.0045 that a quiet room asks for.
  const f = fly({ song, perf: { amp: 0.0086 }, room: { ...SPEAKERS, noise: 0.0006 }, settings: { guide: 'off' } });
  assert.equal(f.echo.state, 'echo');
  assert.ok(f.game.tracker.gate < 0.005, `a note has to reach ${f.game.tracker.gate}`);
  const fo = following(f);
  assert.equal(fo.missed, 0, 'no note at which the ship stayed behind');
  assert.ok(fo.share >= 0.8, `on the note for ${fo.share} of the time`);
  assert.equal(f.results.hit, f.results.judged);
});

// While a guide note sounds in the microphone the player cannot be told from it, so the first
// tenth of a second or two of every note is the guide's: "on the note" cannot reach 100 % here.
test('speakers, guide on: the ship follows the player', () => {
  const f = fly({ song, perf: { amp: 0.05 }, room: SPEAKERS });
  assert.equal(f.echo.state, 'echo');
  const fo = following(f);
  assert.equal(fo.missed, 0);
  assert.ok(fo.p90 <= 0.2, `slowest notes reached after ${fo.p90} s`);
  assert.ok(fo.share >= 0.65, `on the note for ${fo.share} of the time`);
  assert.ok(f.results.accuracy >= 0.95, `scored ${f.results.accuracy}`);
});

test('speakers, guide on: the ship follows a player who is quieter than the guide', () => {
  const f = fly({ song, perf: { amp: 0.017 }, room: SPEAKERS });
  assert.equal(f.echo.state, 'echo');
  const fo = following(f);
  assert.equal(fo.missed, 0, 'every note is reached');
  assert.ok(fo.p90 <= 0.25, `slowest notes reached after ${fo.p90} s`);
  assert.ok(fo.share >= 0.5, `on the note for ${fo.share} of the time`);
  assert.ok(f.results.accuracy >= 0.9, `scored ${f.results.accuracy}`);
});

test('speakers, guide on: wrong notes are shown where they are played', () => {
  const f = fly({ song, perf: { amp: 0.05, semis: 3 }, room: SPEAKERS });
  const fo = following(f); // measured against what was played, a minor third up
  assert.equal(fo.missed, 0);
  assert.ok(fo.share >= 0.7, `on the played note for ${fo.share} of the time`);
  assert.equal(f.results.hit, 0, 'and nothing is scored for them');
});

test('a phone beside the player: short taps are still mostly followed', () => {
  const f = fly({ song, perf: { amp: 0.42, hold: 0.5 }, room: PHONE });
  assert.equal(f.echo.state, 'echo');
  const fo = following(f);
  assert.ok(fo.missed <= 1, `${fo.missed} notes missed`);
  assert.ok(f.results.accuracy >= 0.85, `scored ${f.results.accuracy}`);
});

test('headphones: no echo is found, and the guide notes ring on', () => {
  const f = fly({ song, perf: {} });
  assert.equal(f.echo.state, 'clean');
  assert.equal(f.run.shape, PING_SHAPE);
  assert.equal(following(f).missed, 0);
  assert.ok(f.results.accuracy >= 0.95, `scored ${f.results.accuracy}`);
});

test('a player looking for the note during the count-in is shown, and followed afterwards', () => {
  // the first note held from before the count-in to just before the song
  const f = fly({ song, perf: { amp: 0.05, countInHold: 3 }, room: SPEAKERS });
  assert.equal(f.echo.state, 'unmeasured', 'nothing can be told of the echo with somebody playing');
  assert.equal(f.run.shape, PIP_SHAPE, 'so the guide notes stay short');
  assert.equal(f.game.tracker.gate, GATE_MAX, 'and the room cannot be told from the playing');
  const before = countIn(f);
  assert.ok(before.lit >= 0.8, `lit for ${before.lit} of the count-in`);
  assert.ok(before.moved < 0.5, `strayed ${before.moved} semitones`);
  assert.equal(following(f).missed, 0);
  assert.ok(f.results.accuracy >= 0.9, `scored ${f.results.accuracy}`);
});

test('a count-in that cannot be measured goes by the last one that could', () => {
  const earlier = fly({ song, perf: null, room: SPEAKERS });
  assert.equal(earlier.echo.state, 'echo');
  const f = fly({
    song,
    perf: { amp: 0.05, countInHold: 3 },
    room: SPEAKERS,
    before: (game) => {
      game.lastGoodBleed = earlier.game.lastGoodBleed;
    },
  });
  assert.equal(f.echo.state, 'reused');
  assert.equal(f.echo.peak, earlier.echo.peak);
  assert.equal(following(f).missed, 0);
  assert.ok(f.results.accuracy >= 0.9, `scored ${f.results.accuracy}`);
});

test('a thump as the flight is started does not make the game hard of hearing', () => {
  // loud for a quarter of a second, right where the room used to be listened to
  const room = { noise: 0.0006, thump: { at: 0, len: 0.25, level: 0.08 } };
  const f = fly({ song, perf: { amp: 0.0086 }, room });
  assert.ok(Math.abs(f.game.room.ambient - 0.0006) < 0.0004, `room noise taken as ${f.game.room.ambient}`);
  assert.ok(f.game.tracker.gate < 0.005, `a note has to reach ${f.game.tracker.gate}`);
  assert.equal(f.echo.state, 'clean');
  assert.equal(following(f).missed, 0);
});

test('a noisy room asks for more, and no more than it used to', () => {
  const f = fly({ song, perf: { amp: 0.05 }, room: { noise: 0.004 } });
  assert.equal(f.game.tracker.gate, GATE_MAX);
  assert.equal(following(f).missed, 0);
});

test('a sustained guide gives way to short notes once the speakers are heard', () => {
  const f = fly({ song, perf: null, room: SPEAKERS, settings: { guide: 'hold' } });
  assert.equal(f.echo.state, 'echo');
  assert.equal(f.echo.switchedGuide, true);
  assert.ok(
    f.run.events.every((ev) => ev.kind !== 'hold'),
    'no sustained note is left in the run',
  );
  // the first note had been sounded before the count-in was over; nothing after it is scored
  assert.ok(f.results.hit <= 1, `${f.results.hit} notes scored with nobody playing`);
});
