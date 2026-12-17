// The flight report: the log it is written from, and the text itself.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlightLog, flightReport, WHY } from '../src/report.js';
import { buildSong } from '../src/songs.js';
import { fly } from './sim/flight.mjs';

test('the log keeps every analysis, and stops at its limit instead of growing for ever', () => {
  const log = new FlightLog();
  for (let i = 0; i < 3000; i++) log.add(i / 60, i / 120, 0.01, 60, 0.0045, 0, 0, 60, 60);
  assert.equal(log.n, 3000);
  assert.ok(Math.abs(log.rows[2999 * 9] - 2999 / 60) < 1e-3, 'the last row is where it belongs');
  assert.equal(log.rows[2999 * 9 + 3], 60);
  for (let i = 3000; i < 45010; i++) log.add(i / 60, 0, 0, NaN, 0, 0, 1, NaN, NaN);
  assert.equal(log.n, 45000);
});

test('the log times the pictures, and a pause is not a slow picture', () => {
  const log = new FlightLog();
  log.frame(1000, 5);
  assert.equal(log.nf, 0, 'one picture has no step yet');
  log.frame(1016, 5.017);
  log.frame(1049, 5.05);
  assert.equal(log.nf, 2);
  assert.ok(Math.abs(log.frames[0] - 16) < 1e-3 && Math.abs(log.frames[1] - 17) < 1e-2);
  assert.ok(Math.abs(log.frames[2] - 33) < 1e-3);
  log.gap(); // paused here
  log.frame(9000, 5.05);
  assert.equal(log.nf, 2);
  log.frame(9016, 5.066);
  assert.equal(log.nf, 3);
  assert.ok(Math.abs(log.frames[4] - 16) < 1e-3);
});

const song = buildSong({ id: 'report-test', title: 'Report test', by: 'for the tests', level: 0, bpm: 120, beatsPerBar: 4, melody: 'E4 E4 G4 C4 | D4:2 E4:2' });
const facts = (flight, more = {}) => ({
  version: '0.2.0 (abc1234)',
  agent: 'a browser',
  song,
  mode: 'mic',
  speed: 1,
  bpm: song.bpm,
  spb: flight.game.spb,
  settings: 'guide ping at 70%',
  lines: ['audio: 48000 Hz, state running'],
  echo: flight.game.echo,
  pips: flight.game.shortGuide,
  results: flight.game.results,
  clock: { snaps: 0 },
  cleaned: flight.game.cleaned,
  sound: flight.game.sound,
  ...more,
});

test('the report of a flight that went well', () => {
  const flight = fly({ song, perf: { amp: 0.05 }, room: { echoGain: 0.5 } });
  const text = flightReport(flight.game.log, facts(flight));
  const lines = text.split('\n');
  assert.equal(lines[0], 'Zaxxatone 0.2.0 (abc1234) flight report (numbers only, no sound)');
  assert.equal(lines[1], 'a browser');
  assert.equal(lines[2], 'song: Report test, 6 notes, 120 bpm (100% speed), mode mic');
  assert.ok(lines.includes('settings: guide ping at 70%'));
  assert.ok(lines.includes('audio: 48000 Hz, state running'));
  assert.ok(lines.includes('guide notes: short'));
  assert.ok(lines.includes('result: 100%, 6 of 6 notes in tune'));
  assert.ok(
    lines.some((l) => /^echo shape \(every 20 ms, from 40 ms before a guide note\): [.\d ]+$/.test(l)),
    'the measured echo is written out',
  );
  assert.ok(lines.some((l) => /^pictures: \d+ drawn; typical /.test(l)));
  assert.ok(lines.some((l) => /^listening: \d+ analyses, /.test(l)));
  // nobody played during the count-in, and the guide notes were not taken for playing
  const before = lines.find((l) => l.startsWith('count-in: '));
  assert.match(before, /^count-in: taken 0%, too quiet \d+%, no clear pitch \d+%, held back as echo \d+%, as a guide note \d+%$/);
  const during = lines.find((l) => l.startsWith('song: taken '));
  // (not all of it: the start of every note is under the guide note's echo)
  assert.ok(Number(/taken (\d+)%/.exec(during)[1]) >= 65, during);
  // (the odd reading at a change of note comes out an octave off, and is put right)
  assert.ok(lines.some((l) => /^octave shift: \+?0 \((9[5-9]|100)%\)/.test(l)), lines.find((l) => l.startsWith('octave shift')));
  // one row for every note: its name, and how much of it was taken for playing
  const rows = lines.filter((l) => /^ +\d+ [A-G]#?\d /.test(l));
  assert.equal(rows.length, 6);
  assert.match(rows[0], /^ {2}1 E4 +1\.00 /);
  assert.match(rows[2], /^ {2}3 G4 /);
  for (const row of rows) {
    const cells = row.trim().split(/\s+/);
    assert.equal(cells[5].replace(/[+-]\d$/, ''), cells[1], `heard the note that was asked for, to within a few cents: ${row}`);
    assert.ok(parseInt(cells[7], 10) >= 50, `taken for most of the note: ${row}`);
    assert.ok(parseInt(cells[8], 10) <= parseInt(cells[7], 10), `"clean" is a part of "taken": ${row}`);
    assert.match(cells.slice(12).join(' '), /^\d+ ms$/, `the ship got there: ${row}`);
  }
  assert.ok(!/NaN|undefined|Infinity/.test(text), text);
});

test('the report says how often the guide notes had to be taken out of the sound, and what that leaves', () => {
  // the speaker right beside the microphone, several times as loud in it as the instrument
  const flight = fly({ song, perf: { amp: 0.05 }, room: { echoGain: 3, speakerHp: 600, reverb: { level: 0.2, t60: 0.5 } } });
  const c = flight.game.cleaned;
  assert.ok(c.used + c.upper > 10, `${c.used} + ${c.upper} readings taken that way`);
  const text = flightReport(flight.game.log, facts(flight));
  const lines = text.split('\n');
  const line = lines.find((l) => l.startsWith('guide notes taken out of the sound: '));
  assert.match(line, /^guide notes taken out of the sound: looked at \d+ analyses that way; took \d+ as a whole and \d+ by the part above the guide notes' tones\. Taking a guide note out leaves \d+% of it at first, \d+% later, \d+% above its tones$/);
  assert.ok(line.includes(`looked at ${c.tried} analyses that way; took ${c.used} as a whole and ${c.upper} by the part`), line);
  const during = lines.find((l) => l.startsWith('song: taken '));
  const m = /^song: taken (\d+)% \((\d+)% with the guide notes taken out first\), too quiet /.exec(during);
  assert.ok(m, during);
  assert.ok(Number(m[2]) >= 5 && Number(m[2]) < Number(m[1]), during);
  assert.ok(lines.includes('  # note beats level  echo   heard     ship      taken clean quiet nopitch echo first'));
  const rows = lines.filter((l) => /^ +\d+ [A-G]#?\d /.test(l));
  assert.equal(rows.length, 6);
  const clean = rows.map((row) => parseInt(row.trim().split(/\s+/)[8], 10));
  assert.ok(clean.filter((v) => v > 0).length >= 4, `the start of most notes was read with the guide note taken out: ${clean}`);
  for (const row of rows) assert.match(row.trim().split(/\s+/).slice(12).join(' '), /^\d+ ms$/, `the ship got there: ${row}`);
  // with headphones there is nothing to take out, and the report says nothing of it
  const quiet = fly({ song, perf: { amp: 0.05 } });
  const plain = flightReport(quiet.game.log, facts(quiet));
  assert.ok(!plain.includes('guide notes taken out'), plain);
  assert.match(plain, /^song: taken \d+%, too quiet /m);
  assert.ok(!/NaN|undefined|Infinity/.test(text + plain));
});

test('the report of a flight in which the player was too quiet says so', () => {
  const flight = fly({ song, perf: { amp: 0.004 } });
  const text = flightReport(flight.game.log, facts(flight));
  const during = text.split('\n').find((l) => l.startsWith('song: taken '));
  assert.ok(Number(/too quiet (\d+)%/.exec(during)[1]) >= 90, during);
  assert.match(text, /^result: 0%, 0 of 6 notes in tune$/m);
  assert.match(text, /^guide notes: long$/m);
  const rows = text.split('\n').filter((l) => /^ +\d+ [A-G]#?\d /.test(l));
  assert.equal(rows.length, 6);
  for (const row of rows) assert.match(row, /–$/, `the ship never got there: ${row}`);
  assert.ok(!/NaN|undefined|Infinity/.test(text), text);
});

test('the report of a flight that was not flown to the end, and of one with no analyses', () => {
  const flight = fly({ song, perf: null });
  const text = flightReport(flight.game.log, facts(flight, { results: null, clock: { snaps: 2 } }));
  assert.match(text, /^result: none \(the flight was not flown to the end\)$/m);
  assert.match(text, /^song clock: set afresh 2 times /m);
  const empty = flightReport(new FlightLog(), facts(flight, { mode: 'touch', echo: null }));
  assert.ok(!/guide notes|listening|notes:/.test(empty), empty);
  assert.match(empty, /mode touch$/m);
});

// A Touch flight, as game.js logs one: sixty readings a second, a finger down for the first
// three quarters of every note at the pitch `finger` gives for it, and the ship at `ship`.
function touchFlight({ finger, ship }) {
  const log = new FlightLog();
  const spb = 0.5;
  let t = 10;
  for (let beat = -2; beat < song.totalBeats; beat += 1 / 30, t += 1 / 60) {
    log.frame(t * 1000, t);
    const k = song.notes.findIndex((n) => beat >= n.beat && beat < n.beat + n.dur);
    const note = k >= 0 ? song.notes[k] : null;
    const down = !!note && beat < note.beat + note.dur * 0.75;
    const at = down ? finger(note, k) : NaN;
    log.add(t, beat, down ? 1 : 0, at, 0, 0, down ? 0 : 1, at, note ? ship(note, k, beat - note.beat) : 60);
  }
  return { log, game: { spb, echo: null, shortGuide: false, results: { accuracy: 1, hit: 6, judged: 6 } } };
}

test('the report of a Touch flight: where the finger was, and whether the ship went there', () => {
  // the ship takes a tenth of a second to reach each note
  const flight = touchFlight({ finger: (n) => n.midi, ship: (n, k, into) => (into * 0.5 < 0.1 ? n.midi - 3 : n.midi) });
  const input = ['touch input: fingers by touch events, mouse and pen by pointer events', 'events: touchstart 6, touchmove 40, touchend 6'];
  const text = flightReport(flight.log, facts(flight, { mode: 'touch', input }));
  const lines = text.split('\n');
  assert.ok(lines.includes(input[0]) && lines.includes(input[1]), 'what the browser reported of the presses is in it');
  assert.ok(lines.some((l) => /^playing: \d+ readings of the fingers, /.test(l)));
  assert.ok(lines.includes('count-in: a finger was down 0% of the time'));
  assert.ok(lines.some((l) => /^song: a finger was down 7[4-6]% of the time$/.test(l)), lines.find((l) => l.startsWith('song: a finger')));
  assert.ok(!/guide notes|listening|octave shift|microphone gave/.test(text), 'nothing about the microphone');
  const rows = lines.filter((l) => /^ +\d+ [A-G]#?\d /.test(l));
  assert.equal(rows.length, 6);
  for (const row of rows) {
    const cells = row.trim().split(/\s+/); // number, note, beats, finger, ship, down, first
    assert.equal(cells[3], cells[1], `the finger was on the note: ${row}`);
    assert.equal(cells[4], cells[1], `and so was the ship: ${row}`);
    assert.match(cells[5], /^7[3-7]%$/, row);
    assert.match(cells.slice(6).join(' '), /^1\d\d ms$/, `the ship got there after about a tenth of a second: ${row}`);
  }
  assert.ok(!/NaN|undefined|Infinity/.test(text), text);
});

test('the report of a Touch flight in which the ship did not follow the finger shows it', () => {
  // the finger is on every note; the ship stays a fifth below, as if the presses were ignored
  const flight = touchFlight({ finger: (n) => n.midi, ship: () => 55 });
  const text = flightReport(flight.log, facts(flight, { mode: 'touch', input: ['events: none (the browser reported no press at all)'] }));
  const rows = text.split('\n').filter((l) => /^ +\d+ [A-G]#?\d /.test(l));
  assert.equal(rows.length, 6);
  for (const row of rows) {
    const cells = row.trim().split(/\s+/);
    assert.equal(cells[3], cells[1], `the finger was on the note: ${row}`);
    assert.equal(cells[4], 'G3', `the ship was somewhere else: ${row}`);
    assert.match(row, /–$/, `and never got there: ${row}`);
  }
});

test('the reasons a reading is held back are the ones the tracker gives', () => {
  assert.deepEqual(WHY, ['', 'quiet', 'unclear', 'echo', 'guide']);
});

test('the report says how the sound came in', () => {
  const flows = fly({ song, perf: { amp: 0.05 } });
  const text = flightReport(flows.game.log, facts(flows));
  const line = text.split('\n').find((l) => l.startsWith('sound: '));
  assert.match(line, /^sound: 0 of \d+ analyses saw the same sound as the one before; the others 17 ms of new sound, 17 ms at most \(an analysis looks at 43 ms\); 100% of the sound was seen$/);
  // a device that hands sound over in blocks twice as long as an analysis looks at
  const blocks = fly({ song, perf: { amp: 0.05 }, block: 4096 / 48000 });
  const other = flightReport(blocks.game.log, facts(blocks)).split('\n').find((l) => l.startsWith('sound: '));
  const m = /^sound: (\d+) of (\d+) analyses saw the same sound as the one before; the others 43 ms of new sound, 43 ms at most \(an analysis looks at 43 ms\); (\d+)% of the sound was seen$/.exec(other);
  assert.ok(m, other);
  assert.ok(Number(m[1]) > 0.7 * Number(m[2]), other);
  assert.ok(Math.abs(Number(m[3]) - 50) <= 1, other);
  // no such line for a flight by touch, or from a game that kept no count
  assert.ok(!flightReport(flows.game.log, facts(flows, { sound: undefined })).includes('sound: '));
  assert.ok(!flightReport(flows.game.log, facts(flows, { mode: 'touch' })).includes('\nsound: '));
});
