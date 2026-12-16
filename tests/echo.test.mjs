// Whole flights through the microphone, in simulated rooms (tests/sim/flight.mjs): does the
// ship follow the player, and only the player, when the speakers can be heard?
//
// The game's own code flies each of them. What is made up is the room and the player.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSong, builtInSongs } from '../src/songs.js';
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

// ---- the guide notes taken out of the sound (src/notch.js) -----------------------------------

// The speaker right beside the microphone, several times as loud in it as the instrument: a
// tablet or a phone sounding its own guide notes.
const BESIDE = { echoGain: 3, speakerHp: 600 };
const SOME_ROOM = { level: 0.2, t60: 0.5 };

test('a loud speaker beside the microphone: the ship gets to every note nearly as soon as with headphones', () => {
  const phones = following(fly({ song: quick, perf: { amp: 0.05 } }));
  assert.ok(phones.p90 <= 0.125, `with headphones the slowest notes are reached after ${phones.p90} s`);
  for (const [name, room, slowest] of [
    ['with hardly a room around it', BESIDE, 0.135],
    ['in a room', { ...BESIDE, reverb: SOME_ROOM }, 0.145],
    ['in a room that rings', PHONE, 0.17],
    ['through a speaker that distorts', { ...BESIDE, limit: 0.25, reverb: SOME_ROOM }, 0.145],
  ]) {
    const f = fly({ song: quick, perf: { amp: 0.05 }, room });
    assert.equal(f.echo.state, 'echo', name);
    assert.ok(f.echo.peak > 0.1, `${name}: the guide notes arrive at ${f.echo.peak}, the player at about 0.035`);
    const fo = following(f);
    assert.equal(fo.missed, 0, `${name}: no note at which the ship stayed behind`);
    assert.equal(f.results.hit, f.results.judged, `${name}: every note is scored`);
    assert.ok(fo.p90 <= slowest, `${name}: slowest notes reached after ${fo.p90} s`);
    const c = f.game.cleaned;
    assert.ok(c.used + c.upper >= 20, `${name}: ${c.used} + ${c.upper} readings taken with the guide notes out`);
    // the same flight with the guide notes left in the sound: the ship waits for each of them to die away
    const held = following(fly({ song: quick, perf: { amp: 0.05 }, room, before: (game) => (game._withoutGuide = () => null) }));
    assert.ok(held.p90 >= fo.p90 + 0.015, `${name}: ${held.p90} s without, ${fo.p90} s with`);
  }
});

test('a player who is off the note, or on another one, is shown where they play while the guide note sounds', () => {
  const room = { ...BESIDE, reverb: SOME_ROOM };
  for (const perf of [
    { amp: 0.05, cents: 30 },
    { amp: 0.05, semis: 3 },
    { amp: 0.05, semis: -5 },
  ]) {
    const f = fly({ song: quick, perf, room });
    const fo = following(f); // measured against what was played
    assert.equal(fo.missed, 0, JSON.stringify(perf));
    assert.ok(fo.p90 <= 0.15, `${JSON.stringify(perf)}: slowest notes reached after ${fo.p90} s`);
    if (perf.semis) assert.equal(f.results.hit, 0, 'and nothing is scored for a wrong note');
  }
});

test('nobody playing: with the guide notes taken out nothing is left that passes for playing', () => {
  const rings = { level: 0.35, t60: 0.5 };
  for (const [name, room, more] of [
    ['a loud speaker', BESIDE],
    ['in a room that rings', PHONE],
    ['a very loud one', { echoGain: 6, speakerHp: 600, reverb: rings }],
    ['a speaker that distorts', { ...BESIDE, limit: 0.25 }],
    ['one that distorts badly, in a room that rings', { ...BESIDE, limit: 0.08, reverb: rings }],
    ['a microphone that clips', { ...BESIDE, clip: 0.12 }],
    ['a microphone that cuts nearly all of a very loud speaker off', { echoGain: 6, speakerHp: 600, clip: 0.05 }],
    ['sound that arrives in large blocks', PHONE, { block: 2048 / 48000 }],
    ['pictures at half the rate', PHONE, { fps: 30 }],
    ['the metronome on', PHONE, { settings: { metronome: true } }],
  ]) {
    const f = fly({ song: quick, perf: null, room, ...more });
    const c = f.game.cleaned;
    assert.ok(c.tried >= 20, `${name}: ${c.tried} readings were looked at with the guide notes out`);
    assert.equal(c.used + c.upper, 0, `${name}: none of them taken`);
    assert.equal(f.results.hit, 0, `${name}: no note is scored`);
    assert.ok(voicedShare(f) <= 0.03, `${name}: lit for ${voicedShare(f)} of the song`);
  }
});

test('a microphone that cuts the guide notes off flat: the buzz that leaves above their tones is measured, and is not playing', () => {
  // What is cut off comes back as a steady buzz at the note's own pitch, well above the note's
  // tones: just what somebody playing that note would put there. It is told only by how much
  // of it there is, so the count-in has to have measured that.
  const chorus = builtInSongs().find((s) => s.id === 'jingle-bells-chorus');
  for (const [name, room] of [
    // a note cut off so low is not loud by the measure of the room's noise
    ['a very loud speaker under a low ceiling', { echoGain: 6, speakerHp: 600, clip: 0.05 }],
    // over before a count-in click would have died away: seen because the count-in is looked
    // at from a note's first moment, and measured although the note is faint
    ['cut off only while the note is at its loudest', { echoGain: 3, speakerHp: 600, clip: 0.035, reverb: SOME_ROOM }],
    ['a ceiling close to the noise of the room', { echoGain: 6, speakerHp: 600, clip: 0.05, noise: 0.004 }],
  ]) {
    const f = fly({ song: chorus, perf: null, room });
    assert.equal(f.echo.state, 'echo', name);
    assert.ok(f.echo.left.upper > 0.1, `${name}: what a note leaves above its tones was measured: ${f.echo.left.upper}`);
    const c = f.game.cleaned;
    assert.ok(c.tried >= 100, `${name}: ${c.tried} readings were looked at with the guide notes out`);
    assert.equal(c.used + c.upper, 0, `${name}: none of them taken`);
    assert.equal(f.results.hit, 0, `${name}: no note is scored`);
    assert.ok(voicedShare(f) <= 0.005, `${name}: lit for ${voicedShare(f)} of the song`);
  }
});

test('a count-in that clicks: no reading is taken sooner after a guide note than the count-in could look at one', () => {
  // how soon after a guide note was heard the readings taken with the guide notes out came
  const taken = (settings) => {
    let soonest = Infinity;
    let n = 0;
    const before = (game) => {
      const without = game._withoutGuide.bind(game);
      game._withoutGuide = (now) => {
        const r = without(now);
        if (r) {
          n++;
          const s = game._sound;
          for (let i = 0; i < s.n; i++) if (s.since[i] < soonest) soonest = s.since[i];
        }
        return r;
      };
    };
    const f = fly({ song: quick, perf: { amp: 0.05 }, room: BESIDE, settings, before });
    return { n, soonest, win: f.game.mic.windowSec };
  };
  const plain = taken({});
  assert.ok(plain.n >= 20, `${plain.n} readings taken`);
  assert.ok(plain.soonest < plain.win + 0.025, `without clicks: from ${plain.soonest} s after a note, a window being ${plain.win} s`);
  // with the metronome on the count-in clicks, and a note's first moments cannot be looked at
  const clicked = taken({ metronome: true });
  assert.ok(clicked.n >= 5, `${clicked.n} readings taken`);
  assert.ok(clicked.soonest >= clicked.win + 0.035 - 1e-6, `with clicks: from ${clicked.soonest} s after a note`);
});

// A beat that is a whole number of pictures: every count-in note is then looked at at the
// same moments after it. At 30 pictures a second those moments are 33 ms apart, and the first
// of them can come well after a note was at its loudest, which is when a microphone that cuts
// loud sound off flat leaves the most of it. A note between two beats is heard at other
// moments than the count-in's: among them the one it never looked at.
const between = buildSong({
  id: 'echo-between',
  title: 'Echo test, between the beats',
  by: 'for the tests',
  level: 0,
  bpm: 120,
  beatsPerBar: 4,
  melody: 'G3 G3 C4:1.5 D4:.5 | E4 G4 C4:1.5 D4:.5 | E4 G4 C4:1.5 D4:.5 | E4:4',
});

test('few pictures a second: no reading is taken sooner after a guide note than the count-in looked at one', () => {
  const room = { echoGain: 3, speakerHp: 600, clip: 0.035, noise: 0.004 };
  for (const fps of [30, 60]) {
    const f = fly({ song: between, perf: null, room, fps });
    const win = f.game.mic.windowSec;
    assert.equal(f.echo.state, 'echo', `${fps} pictures`);
    const c = f.game.cleaned;
    assert.ok(c.tried >= 20, `${fps} pictures: ${c.tried} readings were looked at with the guide notes out`);
    assert.equal(c.used + c.upper, 0, `${fps} pictures: none of them taken`);
    assert.equal(f.results.hit, 0, `${fps} pictures: no note is scored`);
    // how long after a note had filled the window the count-in first looked at it
    const late = f.game._rule.from - win;
    if (fps === 30) assert.ok(late > 0.015 && late < 0.04, `at 30 pictures a second the first look came ${late} s after`);
    else assert.ok(late >= 0.005 && late < 0.023, `at 60 it came ${late} s after`);
  }
  // Looking later costs a player little: every note is still reached, and soon.
  for (const fps of [30, 60]) {
    const f = fly({ song: between, perf: { amp: 0.05 }, room: BESIDE, fps });
    const fo = following(f);
    assert.equal(fo.missed, 0, `${fps} pictures: every note is reached`);
    assert.ok(fo.p90 <= 0.15, `${fps} pictures: nine notes in ten within ${fo.p90} s`);
    assert.ok(f.game.cleaned.used + f.game.cleaned.upper >= 10, `${fps} pictures: ${f.game.cleaned.used + f.game.cleaned.upper} readings taken with the guide notes out`);
  }
});

// The count-in sounds the first note of the tune, and that can be its lowest (as in "Jingle
// Bells"). Through a small speaker a higher note comes back louder, and a microphone that cuts
// loud sound off flat then cuts it for longer: at the same moment after it, a note of the song
// leaves more than the count-in's note did. So what a count-in note leaves is measured
// wherever it comes to a quarter of what a sound needs, not only where it would pass by itself.
const lowStart = buildSong({
  id: 'echo-low-start',
  title: 'Echo test, a low first note',
  by: 'for the tests',
  level: 0,
  bpm: 120,
  beatsPerBar: 4,
  melody: 'G3 G3 E4 E4 | F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | E4 D4 D4 E4 | D4:2 G4:2',
});

test('a count-in on the lowest note of the tune: what the higher notes leave is not taken for playing', () => {
  const noisy = { echoGain: 3, speakerHp: 600, noise: 0.004 };
  for (const room of [
    { ...noisy, clip: 0.05, reverb: { level: 0.2, t60: 0.5 } },
    { ...noisy, echoGain: 6, clip: 0.05 },
  ]) {
    const f = fly({ song: lowStart, perf: null, room, fps: 45 });
    const where = `speakers ${room.echoGain} times as loud`;
    assert.equal(f.echo.state, 'echo', where);
    const c = f.game.cleaned;
    assert.ok(c.tried >= 20, `${where}: ${c.tried} readings were looked at with the guide notes out`);
    assert.equal(c.used + c.upper, 0, `${where}: none of them taken`);
    assert.equal(f.results.hit, 0, `${where}: no note is scored`);
  }
  // In the same noise, with a microphone that is not driven too hard, a player is still read
  // through the guide notes.
  const f = fly({ song: lowStart, perf: { amp: 0.05 }, room: noisy, fps: 45 });
  const fo = following(f);
  assert.equal(fo.missed, 0, 'every note is reached');
  assert.ok(fo.p90 <= 0.16, `nine notes in ten within ${fo.p90} s`);
  assert.ok(f.game.cleaned.used + f.game.cleaned.upper >= 10, `${f.game.cleaned.used + f.game.cleaned.upper} readings taken with the guide notes out`);
});

test('the count-in is not clicked while it is the measurement of how the guide notes come back', () => {
  const before = (f, kind) => f.run.events.filter((ev) => ev.kind === kind && ev.t < f.run.beat0 - 1e-6).length;
  const plain = fly({ song, perf: null, room: PHONE });
  assert.equal(before(plain, 'tick'), 0, 'no clicks');
  assert.equal(before(plain, 'ping'), 4, 'the first note, once a beat');
  // What taking a guide note out leaves behind was measured, and comes to little above its tones.
  // (As a whole it is a good half of what is taken out once the note has died away to the
  // ring of this room, which cannot be followed as well: that is measured too, faint as it is.)
  const left = plain.echo.left;
  assert.equal(left.measured, true);
  assert.ok(left.fresh >= 0.04 && left.fresh < 0.25 && left.late >= left.fresh && left.late < 0.8, `leaves ${left.fresh} of itself, ${left.late} later`);
  assert.ok(left.upper <= 0.06, `and ${left.upper} above its tones`);
  // Where the song clicks as well, the count-in does: and the echo of the clicks is then a
  // part of what a guide note is seen to leave.
  const clicked = fly({ song, perf: null, room: PHONE, settings: { metronome: true } });
  assert.equal(before(clicked, 'tick'), 4);
  assert.ok(clicked.echo.left.upper >= 2 * left.upper, `with clicks ${clicked.echo.left.upper} above its tones`);
  // With no guide notes in the song to measure for, with guide notes too quiet to count in by,
  // and where no microphone listens, the count-in is clicked as ever.
  for (const settings of [{ guide: 'off' }, { guideVol: 0.1 }, { mode: 'touch' }, { mode: 'listen' }]) {
    const f = fly({ song, perf: null, room: PHONE, settings });
    assert.equal(before(f, 'tick'), 4, JSON.stringify(settings));
    assert.equal(before(f, 'ping'), 4, JSON.stringify(settings));
  }
});

test('slow pictures: the echo is measured as well as with quick ones, and nobody playing scores nothing', () => {
  // The fastest of the built-in tunes: its beat is thirteen pictures long almost to the
  // millisecond at 30 pictures a second, so every count-in note is seen at the same moments.
  const wish = builtInSongs().find((s) => s.id === 'we-wish-you');
  const quickly = fly({ song: wish, perf: null, room: BESIDE });
  const slowly = fly({ song: wish, perf: null, room: BESIDE, fps: 30 });
  const ratio = slowly.echo.peak / quickly.echo.peak;
  assert.ok(ratio > 0.9 && ratio < 1.1, `at 30 pictures a second the echo is measured at ${ratio} of what 60 show`);
  for (const [name, f] of [['60 pictures a second', quickly], ['30', slowly]]) {
    assert.equal(f.results.hit, 0, `${name}: no note is scored`);
    assert.ok(voicedShare(f) <= 0.005, `${name}: lit for ${voicedShare(f)} of the song`);
  }
  // Going by the newest hundredth of a second at each picture alone, as the game used to,
  // two thirds of the echo is all that 30 pictures a second show.
  const old = fly({
    song: wish,
    perf: null,
    room: BESIDE,
    fps: 30,
    before: (game) => {
      const read = game.mic.read.bind(game.mic);
      game.mic.read = (now) => {
        const r = read(now);
        r.moved = undefined;
        return r;
      };
    },
  });
  assert.ok(old.echo.peak < 0.75 * quickly.echo.peak, `the newest moment alone shows ${old.echo.peak / quickly.echo.peak} of it`);
  // The players' side of it: both rates leave the ship as quick.
  const a = following(fly({ song: wish, perf: { amp: 0.05 }, room: BESIDE }));
  const b = following(fly({ song: wish, perf: { amp: 0.05 }, room: BESIDE, fps: 30 }));
  assert.equal(a.missed + b.missed, 0);
  assert.ok(a.p90 <= 0.15 && b.p90 <= 0.16, `the slowest notes after ${a.p90} s and ${b.p90} s`);
});

test('sound that comes in blocks longer than the pictures are apart is measured picture by picture, as before', () => {
  const room = PHONE;
  const blocks = fly({ song: quick, perf: null, room, block: 2048 / 48000 });
  const s = blocks.game.sound;
  assert.ok(s.same > 0.4 * s.reads, `${s.same} of ${s.reads} analyses saw the same sound as the one before`);
  assert.ok(Math.abs(s.most - 2048 / 48000) < 1e-6 && Math.abs(s.sum / s.time - 1) < 0.02, 'all of the sound was seen, a block at a time');
  const before = fly({
    song: quick,
    perf: null,
    room,
    block: 2048 / 48000,
    before: (game) => {
      const read = game.mic.read.bind(game.mic);
      game.mic.read = (now) => {
        const r = read(now);
        r.moved = undefined;
        return r;
      };
    },
  });
  assert.deepEqual(Array.from(blocks.echo.env), Array.from(before.echo.env), 'the same measurement as from the newest moment of each picture alone');
  // sound that flows: every analysis sees new sound, as much as the clock moved on
  const flows = fly({ song: quick, perf: null, room }).game.sound;
  assert.equal(flows.same, 0);
  assert.ok(Math.abs(flows.most - 1 / 60) < 1e-4 && Math.abs(flows.sum / flows.time - 1) < 0.01, `${flows.most} s at most, ${flows.sum} s in ${flows.time} s`);
  // blocks twice as long as an analysis looks at: half of the sound is never seen
  const long = fly({ song: quick, perf: null, room, block: 4096 / 48000 }).game.sound;
  assert.ok(Math.abs(long.sum / long.time - 0.5) < 0.02, `${long.sum / long.time} of the sound was seen`);
});
