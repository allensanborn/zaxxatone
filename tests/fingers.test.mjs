// Which press plays in Touch mode, and the record of what the browser reported.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Fingers, InputLog } from '../src/fingers.js';

test('with nothing down there is no note', () => {
  const f = new Fingers();
  assert.equal(f.on, false);
  assert.equal(f.midi, null);
  assert.equal(f.playing, null);
  assert.equal(f.lift('t1'), false, 'lifting a finger that was never down is nothing');
});

test('a press plays, a slide moves the note, a lift ends it', () => {
  const f = new Fingers();
  f.press('t1', 60);
  assert.deepEqual([f.on, f.midi, f.playing], [true, 60, 't1']);
  f.slide('t1', 61.5);
  assert.equal(f.midi, 61.5);
  assert.equal(f.lift('t1'), true);
  assert.equal(f.on, false);
});

test('the press that came last plays, and when it lifts the one before has the note back', () => {
  const f = new Fingers();
  f.press('t1', 60);
  f.press('t2', 67);
  assert.deepEqual([f.midi, f.playing], [67, 't2']);
  f.slide('t1', 62); // the older finger moves: it is not the one playing
  assert.equal(f.midi, 67);
  f.lift('t2');
  assert.deepEqual([f.on, f.midi, f.playing], [true, 62, 't1'], 'back to the first finger, where it is now');
  f.lift('t1');
  assert.equal(f.on, false);
});

test('lifting the older finger leaves the newer one playing', () => {
  const f = new Fingers();
  f.press('t1', 60);
  f.press('t2', 67);
  f.lift('t1');
  assert.deepEqual([f.on, f.midi, f.playing], [true, 67, 't2']);
});

test('no press is ever ignored, whatever else is still thought to be down', () => {
  const f = new Fingers();
  f.press('t1', 60); // and its lift is never reported
  for (let i = 2; i < 12; i++) {
    f.press(`t${i}`, 60 + i);
    assert.equal(f.midi, 60 + i, `press ${i} plays`);
    f.lift(`t${i}`);
  }
});

test('a lift that was never reported is found out from the list of fingers on the screen', () => {
  const f = new Fingers();
  f.press('t1', 60);
  f.press('t2', 64);
  assert.deepEqual(f.keep(['t2'], 't'), ['t1'], 'the browser lists t2 alone: t1 has gone');
  assert.deepEqual([f.on, f.playing], [true, 't2']);
  assert.deepEqual(f.keep(new Set(), 't'), ['t2']);
  assert.equal(f.on, false, 'nothing on the screen: no note is left sounding');
});

test('the list of fingers says nothing about the mouse', () => {
  const f = new Fingers();
  f.press('p1', 60); // the mouse
  f.press('t7', 65);
  assert.deepEqual(f.keep([], 't'), ['t7']);
  assert.deepEqual([f.on, f.midi, f.playing], [true, 60, 'p1']);
});

test('a finger that was down before anybody listened plays as soon as it moves', () => {
  const f = new Fingers();
  f.slide('t3', 63);
  assert.deepEqual([f.on, f.midi, f.playing], [true, 63, 't3']);
});

test('a press where there is no pitch to be had keeps the note that was', () => {
  const f = new Fingers();
  f.press('t1', null);
  assert.equal(f.on, true);
  assert.equal(f.midi, null, 'the game leaves the pitch where it was for null');
  f.slide('t1', 60);
  f.slide('t1', null);
  assert.equal(f.midi, 60, 'a slide to nowhere does not lose the pitch');
});

test('the same finger pressed twice is one press, and now the newest', () => {
  const f = new Fingers();
  f.press('t1', 60);
  f.press('t2', 62);
  f.press('t1', 64);
  assert.deepEqual([f.list.length, f.playing, f.midi], [2, 't1', 64]);
});

test('clear() forgets every press', () => {
  const f = new Fingers();
  f.press('t1', 60);
  f.press('p1', 61);
  f.clear();
  assert.deepEqual([f.on, f.midi], [false, null]);
});

test('the record counts every event and keeps the last of them, a slide as one line', () => {
  const log = new InputLog(4);
  log.start(1000);
  assert.match(log.lines()[0], /none \(the browser reported no press at all\)/);
  log.add(2000, 'touchstart', 't1', 300, 60, 1, 't1');
  for (let i = 0; i < 25; i++) log.add(2010 + i * 8, 'touchmove', 't1', 300 - i, 60 + i / 10, 1, 't1');
  log.add(2400, 'touchend', 't1', NaN, null, 0, null);
  const lines = log.lines();
  assert.match(lines[0], /touchstart 1, touchmove 25, touchend 1/);
  assert.equal(lines.length, 2 + 3, 'three lines for twenty-seven events');
  assert.match(lines[2], /1\.00 touchstart\s+t1\s+300 C4\s+1 t1/);
  assert.match(lines[3], /touchmove ×25\s+t1\s+276 D4\+40\s+1 t1/, lines[3]);
  assert.match(lines[4], /1\.40 touchend\s+t1\s+– –\s+0 –/, lines[4]);
  // only the last few are kept, however many there were
  for (let i = 0; i < 20; i++) log.add(3000 + i, i % 2 ? 'touchend' : 'touchstart', `t${i}`, 100, 60, 1, `t${i}`);
  assert.equal(log.lines().length, 2 + 4);
  assert.match(log.lines()[0], /touchstart 11, touchmove 25, touchend 11/);
  log.start(5000); // the next flight starts with an empty record
  assert.equal(log.lines().length, 1);
});
