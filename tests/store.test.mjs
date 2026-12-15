import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanStore, cleanTitle, tuneToStored, storedToSong, DEFAULT_SETTINGS, MAX_OWN, STORE_KEY, OLD_STORE_KEYS } from '../src/store.js';
import { builtInSongs, TUNE_LIMITS } from '../src/songs.js';

const plain = (v) => JSON.parse(JSON.stringify(v)); // as it would come back out of storage
const tune = (id, over = {}) => ({
  id,
  title: 'A tune',
  bpm: 100,
  beatsPerBar: 4,
  pickup: 0,
  n: [
    [60, 0, 1],
    [62, 1, 1],
    [64, 2, 2],
  ],
  ...over,
});

test('nothing stored, or something that is not an object, gives the defaults', () => {
  for (const raw of [null, undefined, 0, 7, 'text', true, [], [1, 2], [{ settings: { speed: 0.5 } }]]) {
    const s = cleanStore(raw);
    assert.deepEqual(s.settings, DEFAULT_SETTINGS);
    assert.deepEqual(Object.keys(s.best), []);
    assert.deepEqual(s.custom, []);
  }
  assert.equal(cleanStore(null, { mode: 'mic' }).settings.mode, 'mic', 'the caller chooses the mode to start in');
  assert.equal(cleanStore({ settings: { mode: 'listen' } }, { mode: 'mic' }).settings.mode, 'listen');
});

test('settings: only values of the right kind and size come through', () => {
  const good = { mode: 'listen', speed: 0.75, tol: 'tight', guide: 'hold', guideVol: 0.3, metronome: true, anchor: 'left', strip: 'right', offsetMs: -120 };
  assert.deepEqual(cleanStore({ settings: good }).settings, good);

  const s = cleanStore({ settings: { mode: 'root', speed: 0, tol: 'none', guide: '<b>', guideVol: 1000, metronome: 'yes', anchor: 7, strip: 'top', offsetMs: 1e9, extra: 'kept out' } }).settings;
  assert.deepEqual(s, { ...DEFAULT_SETTINGS, speed: 0.5, guideVol: 1, offsetMs: 250 });
  assert.equal(cleanStore({ settings: { speed: -3, guideVol: -1, offsetMs: -1e9 } }).settings.speed, 0.5);
  assert.equal(cleanStore({ settings: { guideVol: -1 } }).settings.guideVol, 0);
  assert.equal(cleanStore({ settings: { offsetMs: -1e9 } }).settings.offsetMs, -250);
  // not numbers at all: the default, not a guess
  for (const junk of ['0.7', null, [], {}, true]) {
    const t = cleanStore({ settings: { speed: junk, guideVol: junk, offsetMs: junk } }).settings;
    assert.equal(t.speed, 1);
    assert.equal(t.guideVol, 0.7);
    assert.equal(t.offsetMs, 0);
  }
  for (const settings of [null, 'x', [], 5]) assert.deepEqual(cleanStore({ settings }).settings, DEFAULT_SETTINGS);
});

test('a "__proto__" key in stored text reaches nothing', () => {
  const raw = JSON.parse('{"__proto__":{"polluted":1},"settings":{"__proto__":{"mode":"mic","speed":0.5}},"best":{"__proto__":{"mic":{"acc":1,"stars":3}},"warm-up":{"__proto__":{"mic":{"acc":1,"stars":3}}}}}');
  const s = cleanStore(raw);
  assert.deepEqual(s.settings, DEFAULT_SETTINGS);
  assert.deepEqual(Object.keys(s.best), []);
  assert.equal(Object.getPrototypeOf(s.best), null, 'best scores have no prototype to reach');
  assert.equal({}.polluted, undefined);
  assert.equal({}.mic, undefined);
  // and writing a score under such a name later would land on the scores, not on Object.prototype
  s.best['__proto__'] = { touch: { acc: 1, stars: 3 } };
  assert.equal({}.touch, undefined);
});

test('best scores: kept only when they are scores', () => {
  const s = cleanStore({
    best: {
      'warm-up': { mic: { acc: 0.93, stars: 3 }, touch: { acc: 0.5, stars: 1 }, listen: { acc: 1, stars: 3 } },
      'silent-night': { mic: { acc: 7, stars: 2 } },
      'jingle-bells-chorus': { mic: { acc: 0.4, stars: 4 }, touch: { acc: 0.4, stars: -1 } },
      'deck-the-halls': { mic: { acc: 0.4, stars: 1e10 } },
      'joy-to-the-world': { mic: { acc: '0.9', stars: 2 } },
      'the-first-noel': { touch: { acc: 0.2, stars: 1.5 } },
      'my-abc': 'x',
      'Bad Id!': { mic: { acc: 1, stars: 3 } },
      constructor: { mic: { acc: 1, stars: 3 } },
    },
  }).best;
  assert.deepEqual(plain(s), {
    'warm-up': { mic: { acc: 0.93, stars: 3 }, touch: { acc: 0.5, stars: 1 } },
    'silent-night': { mic: { acc: 1, stars: 2 } },
    constructor: { mic: { acc: 1, stars: 3 } },
  });
  for (const best of [null, 'x', [], 5]) assert.deepEqual(Object.keys(cleanStore({ best }).best), []);
});

test('best scores: no more are kept than the game could ever have songs', () => {
  const best = {};
  for (let i = 0; i < 300; i++) best[`song-${i}`] = { touch: { acc: 0.5, stars: 1 } };
  const kept = Object.keys(cleanStore({ best }).best);
  assert.equal(kept.length, 200);
  assert.deepEqual(kept.slice(0, 2), ['song-0', 'song-1'], 'the first ones stored are the ones kept');
  // ones that are not scores do not use up the room
  const mixed = {};
  for (let i = 0; i < 300; i++) mixed[`junk-${i}`] = 'x';
  for (let i = 0; i < 200; i++) mixed[`song-${i}`] = { mic: { acc: 1, stars: 3 } };
  assert.equal(Object.keys(cleanStore({ best: mixed }).best).length, 200);
});

test('stored tunes: a sound one comes back as it was and builds into a song', () => {
  const a = tune('my-abc123');
  const s = cleanStore(plain({ custom: [a] }));
  assert.deepEqual(s.custom, [a]);
  const song = storedToSong(s.custom[0]);
  assert.equal(song.custom, true);
  assert.equal(song.notes.length, 3);
  assert.equal(song.totalBeats, 4);
  assert.deepEqual(song.bars, [0]);
});

test('stored tunes: a bar length that is missing or absurd is put right, where it used to hang the page', () => {
  // null is what a NaN became when it was stored: the tune from a MIDI file cut off inside its time signature
  for (const beatsPerBar of [null, 0, -4, 1e9, '4', NaN, Infinity, undefined, [], {}]) {
    const s = cleanStore({ custom: [tune('my-a', { beatsPerBar })] });
    assert.equal(s.custom.length, 1);
    assert.equal(s.custom[0].beatsPerBar, 4, `beatsPerBar ${String(beatsPerBar)}`);
    const song = storedToSong(s.custom[0]);
    assert.ok(song.bars.length >= 1 && song.bars.length <= song.totalBeats + 1);
  }
  assert.equal(cleanStore({ custom: [tune('my-a', { beatsPerBar: 3, pickup: 3 })] }).custom[0].pickup, 0, 'an upbeat as long as the bar');
  assert.equal(cleanStore({ custom: [tune('my-a', { beatsPerBar: 3, pickup: -1 })] }).custom[0].pickup, 0);
  assert.equal(cleanStore({ custom: [tune('my-a', { beatsPerBar: 3, pickup: 1 })] }).custom[0].pickup, 1);
  assert.equal(cleanStore({ custom: [tune('my-a', { bpm: 1e6 })] }).custom[0].bpm, TUNE_LIMITS.maxBpm);
  assert.equal(cleanStore({ custom: [tune('my-a', { bpm: 0 })] }).custom[0].bpm, TUNE_LIMITS.minBpm);
  assert.equal(cleanStore({ custom: [tune('my-a', { bpm: null })] }).custom[0].bpm, 120);
});

test('stored tunes: one whose notes are not notes is dropped', () => {
  const bad = [
    { n: [] },
    { n: 'notes' },
    { n: [[60, 0]] },
    { n: [[60, 0, 1, 1]] },
    { n: [[60.5, 0, 1]] },
    { n: [[128, 0, 1]] },
    { n: [[-1, 0, 1]] },
    { n: [['60', 0, 1]] },
    { n: [[60, -1, 1]] },
    { n: [[60, 0, 0]] },
    { n: [[60, 0, -1]] },
    { n: [[60, 0, null]] },
    { n: [[60, null, 1]] },
    { n: [[60, 0, 1e9]] },
    { n: [[60, TUNE_LIMITS.beats, 1]] },
    {
      n: [
        [60, 1, 1],
        [62, 1, 1],
      ],
    },
    {
      n: [
        [60, 2, 1],
        [62, 1, 1],
      ],
    },
    { n: Array.from({ length: TUNE_LIMITS.notes + 1 }, (_, i) => [60, i, 1]) },
    { id: 'warm-up' },
    { id: 'my-' },
    { id: 'my-UPPER' },
    { id: '__proto__' },
    { id: 7 },
    { id: `my-${'a'.repeat(25)}` },
  ];
  for (const over of bad) assert.deepEqual(cleanStore({ custom: [tune('my-a', over)] }).custom, [], JSON.stringify(over).slice(0, 60));
  for (const junk of [null, 'x', 5, [], [[]]]) assert.deepEqual(cleanStore({ custom: [junk] }).custom, []);
  for (const custom of [null, 'x', {}, 5]) assert.deepEqual(cleanStore({ custom }).custom, []);
  // a bad one does not take its neighbours with it
  const s = cleanStore({ custom: [tune('my-a'), tune('my-b', { n: [] }), tune('my-c')] });
  assert.deepEqual(s.custom.map((c) => c.id), ['my-a', 'my-c']);
});

test('stored tunes: no more than the limit, no id twice, and titles are tidied', () => {
  const many = Array.from({ length: MAX_OWN + 20 }, (_, i) => tune(`my-${i}`));
  assert.equal(cleanStore({ custom: many }).custom.length, MAX_OWN);
  assert.deepEqual(cleanStore({ custom: [tune('my-a', { title: 'first' }), tune('my-a', { title: 'second' })] }).custom.map((c) => c.title), ['first']);

  assert.equal(cleanTitle('  Ode\tto\nJoy  '), 'Ode to Joy');
  assert.equal(cleanTitle('x'.repeat(200)).length, TUNE_LIMITS.title);
  assert.equal(cleanTitle('\u0000\u001f'), 'My tune');
  assert.equal(cleanTitle(''), 'My tune');
  for (const junk of [null, undefined, 5, {}, []]) assert.equal(cleanTitle(junk), 'My tune');
  assert.equal(cleanTitle('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>', 'markup is not the title\'s problem: the page escapes it');
  assert.equal(Array.from(cleanTitle('🎄'.repeat(100))).length, TUNE_LIMITS.title, 'counted in characters, not half-characters');
  assert.equal(cleanStore({ custom: [tune('my-a', { title: 42 })] }).custom[0].title, 'My tune');
});

test('cleaning is settled: what comes out goes back in unchanged', () => {
  const raw = {
    settings: { mode: 'mic', speed: 0.6, tol: 'wide', guide: 'off', guideVol: 0.25, metronome: true, anchor: 'left', strip: 'right', offsetMs: 40 },
    best: { 'warm-up': { mic: { acc: 0.8, stars: 2 } }, 'my-a': { touch: { acc: 1, stars: 3 } } },
    custom: [tune('my-a'), tune('my-b', { beatsPerBar: 3, pickup: 1 })],
  };
  const once = cleanStore(plain(raw));
  const twice = cleanStore(plain(once));
  assert.deepEqual(plain(twice), plain(once));
  assert.deepEqual(plain(once), raw);
});

test('every built-in song survives being stored as an imported tune', () => {
  for (const s of builtInSongs()) {
    const entry = tuneToStored('my-x', s.title, { bpm: s.bpm, beatsPerBar: s.beatsPerBar, pickup: s.pickup, notes: s.notes });
    const back = cleanStore(plain({ custom: [entry] })).custom;
    assert.equal(back.length, 1, s.id);
    const song = storedToSong(back[0]);
    assert.equal(song.notes.length, s.notes.length, s.id);
    assert.deepEqual(song.notes.map((n) => n.midi), s.notes.map((n) => n.midi), s.id);
    assert.ok(Math.abs(song.totalBeats - s.totalBeats) <= s.beatsPerBar, s.id);
  }
});

test('the key carries the new name, and the old one is still looked under', () => {
  assert.equal(STORE_KEY, 'zaxxatone:v1');
  assert.deepEqual(OLD_STORE_KEYS, ['pitch-pilot:v1']);
});
