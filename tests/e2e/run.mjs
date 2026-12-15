#!/usr/bin/env node
// End-to-end checks: the built game (dist/pitch-pilot.html) in headless Chromium.
//
// The "flights" play a whole song with a synthetic performance fed in where the
// microphone would be (optionally mixed with a delayed copy of the game's own sound,
// as a phone speaker next to its microphone would give) and check the score.
// The "flows" click through the screens: menu, touch play, keyboard, pause, a refused
// microphone, a real getUserMedia stream (Chromium's fake capture device), and the
// ship's engines at set distances from the note.
//
//   node tests/e2e/run.mjs                 everything
//   node tests/e2e/run.mjs in-tune echo    only the checks whose name contains a word
//   node tests/e2e/run.mjs --jobs 2        how many browsers at once (default 3)
//   node tests/e2e/run.mjs --shots         also save screenshots to .work/e2e/shots
//
// Needs Playwright with Chromium. Songs run in real time, so the full set takes a few minutes.
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { builtInSongs } from '../../src/songs.js';
import { encodeWav, renderTone } from '../../tools/signals.mjs';
import { midiToFreq } from '../../src/pitch.js';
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
const pageUrl = pathToFileURL(path.join(root, 'dist/pitch-pilot.html')).href;
const work = path.join(root, '.work/e2e');
fs.mkdirSync(path.join(work, 'shots'), { recursive: true });
if (!fs.existsSync(path.join(root, 'dist/pitch-pilot.html'))) {
  console.error('dist/pitch-pilot.html is missing: run `npm run build` first.');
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

async function open({ viewport = { width: 640, height: 400 }, launchArgs = [], permissions, touch = false, init, reducedMotion } = {}) {
  const browser = await chromium.launch({ args: [...BASE_ARGS, ...launchArgs] });
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: touch, permissions, reducedMotion });
  const page = await context.newPage();
  if (init) await page.addInitScript(init);
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(pageUrl);
  await page.waitForFunction(() => window.__pp && window.__pp.songs.length > 0);
  return { browser, page, problems };
}

const state = (page) =>
  page.evaluate(() => {
    const g = window.__pp.game;
    const r = window.__pp.renderer;
    return { state: g.state, beat: g.beat, acc: g.accuracy, mode: g.mode, voiced: g.voiced, ship: g.shipMidi, touch: { ...g.touch }, glow: r.glow, sparks: r.sparks.n };
  });

async function waitDone(page, song, speed = 1) {
  const seconds = ((song.totalBeats + 12) * 60) / (song.bpm * speed) + 15;
  await page.waitForFunction(() => window.__pp.game.state === 'done', null, { timeout: seconds * 1000, polling: 200 });
  return page.evaluate(() => {
    const g = window.__pp.game;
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
      const pp = window.__pp;
      Object.assign(pp.settings, st);
      await pp.audio.unlock();
      let frames = 0;
      const t0 = performance.now();
      const tick = () => {
        frames++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      window.__fps = () => Math.round((frames * 1000) / (performance.now() - t0));
      return pp.audio.ctx.sampleRate;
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
        const own = window.__pp.songs.filter((x) => x.custom);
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
        const pp = window.__pp;
        let buffer = null;
        if (b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const data = new Float32Array(bytes.buffer);
          buffer = pp.audio.ctx.createBuffer(1, data.length, sampleRate);
          buffer.copyToChannel(data, 0);
        }
        pp.game.inject = { buffer, delay, echoGain, echoDelay };
        await pp.startSong(
          pp.songs.find((x) => x.id === id),
          'mic'
        );
      },
      { id: idInPage, b64, sampleRate, delay: (f.delay ?? 0.06) - lead, echoGain: f.echoGain ?? 0, echoDelay: f.echoDelay ?? 0.06 }
    );
    // how hard the ship's engines burn and how many sparks are in the air, ten times a second
    await page.evaluate(() => {
      const pp = window.__pp;
      const log = (window.__fx = []);
      setInterval(() => {
        if (pp.game.state === 'playing') log.push([pp.renderer.glow, pp.renderer.sparks.n]);
      }, 100);
    });
    if (wantShots && f.shotAt) {
      await page.waitForFunction(() => window.__pp.game.state === 'playing', null, { timeout: 20000 });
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
    ],
  },
  {
    name: 'echo-only-metronome',
    song: JBC,
    perf: null,
    echoGain: 0.5,
    settings: { metronome: true },
    check: (r) => [['clicks and pings together are not scored', r.accuracy <= 0.03]],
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

// Fly a song with the real mouse: press, then slide to each note as it comes.
async function flowTouch() {
  const song = songById(JBC);
  const s = await open({ viewport: { width: 900, height: 600 } });
  const out = [];
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="touch"]');
    await page.click(`button.song[data-id="${song.id}"]`);
    await page.waitForFunction(() => window.__pp.game.state === 'countin');
    const ys = await page.evaluate((midis) => {
      const r = window.__pp.renderer;
      const h = window.innerHeight;
      const map = {};
      for (const m of midis) {
        let best = 0;
        let err = 1e9;
        for (let y = 0; y <= h; y += 0.5) {
          const e = Math.abs(r.midiAt(y) - m);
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

async function flowKeyboardPause() {
  const song = songById('warm-up');
  const s = await open({ viewport: { width: 900, height: 600 } });
  const out = [];
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="touch"]');
    await page.click(`button.song[data-id="${song.id}"]`);
    await page.waitForFunction(() => window.__pp.game.state === 'playing', null, { timeout: 20000 });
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
    await page.waitForFunction(() => window.__pp.game.state === 'paused');
    const p1 = await page.evaluate(() => ({ beat: window.__pp.game.beat, ctx: window.__pp.audio.ctx.state, sheet: !document.querySelector('#pause').hidden }));
    await sleep(1200);
    const p2 = await page.evaluate(() => ({ beat: window.__pp.game.beat, ctx: window.__pp.audio.ctx.state }));
    out.push(['pause: sheet shown, sound suspended', p1.sheet && p2.ctx === 'suspended', `${p1.sheet} ${p2.ctx}`]);
    out.push(['pause: the song does not move on while paused', Math.abs(p2.beat - p1.beat) < 0.05, `${p1.beat.toFixed(2)} → ${p2.beat.toFixed(2)}`]);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'paused.png') });
    await page.click('#btnResume');
    await page.waitForFunction(() => !document.querySelector('#pill').hidden);
    await page.waitForFunction(() => window.__pp.game.state === 'playing', null, { timeout: 8000 });
    const p3 = await page.evaluate(() => window.__pp.game.beat);
    out.push(['pause: resumes from where it stopped after a countdown', p3 - p2.beat >= -0.05 && p3 - p2.beat < 0.6, `${p2.beat.toFixed(2)} → ${p3.toFixed(2)}`]);
    await sleep(500);
    const p4 = await page.evaluate(() => window.__pp.game.beat);
    out.push(['pause: the song moves on again', p4 > p3 + 0.2, `${p3.toFixed(2)} → ${p4.toFixed(2)}`]);

    // quit to the list
    await page.click('#btnPause');
    await page.waitForFunction(() => window.__pp.game.state === 'paused');
    await page.click('#btnQuit');
    const back = await page.evaluate(() => ({ menu: !document.querySelector('#menu').hidden, state: window.__pp.game.state, hud: document.querySelector('#hud').hidden }));
    out.push(['pause: quitting returns to the song list', back.menu && back.state === 'idle' && back.hud, JSON.stringify(back)]);

    // the chosen way of playing survives a reload
    await page.reload();
    await page.waitForFunction(() => window.__pp && window.__pp.songs.length > 0);
    const mode = await page.evaluate(() => window.__pp.settings.mode);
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
    await page.waitForFunction(() => window.__pp.game.state === 'playing', null, { timeout: 20000 });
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
      await page.waitForFunction(() => !document.querySelector('#problem').hidden || window.__pp.game.state !== 'idle', null, { timeout: 15000 });
      const p = await page.evaluate(() => ({
        shown: !document.querySelector('#problem').hidden,
        text: document.querySelector('#problemText').innerText,
        touch: !document.querySelector('#problemTouch').hidden,
        state: window.__pp.game.state,
      }));
      if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `${tag.replace(/ /g, '-')}.png`) });
      out.push([`${tag}: an explanation is shown instead of a dead screen`, p.shown && p.state === 'idle' && expectText.test(p.text), p.text]);
      out.push([`${tag}: touch is offered`, p.touch, '']);
      await page.click('#problemTouch');
      await page.waitForFunction(() => window.__pp.game.state === 'countin' || window.__pp.game.state === 'playing', null, { timeout: 8000 });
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

// A real getUserMedia stream: Chromium's fake capture device playing a steady E4.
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
  });
  const out = [];
  try {
    const { page } = s;
    await page.click('#modes button[data-mode="mic"]');
    await page.click('#btnCheck');
    await page.waitForFunction(() => !document.querySelector('#check').hidden, null, { timeout: 10000 });
    await sleep(2500);
    const c = await page.evaluate(() => ({
      note: document.querySelector('#checkNote').innerText,
      cents: document.querySelector('#checkCents').innerText,
      diag: document.querySelector('#diag').innerText,
      open: window.__pp.mic.open,
      virtual: window.__pp.mic.virtual,
    }));
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'sound-check.png') });
    out.push(['real stream: the sound check opens the microphone', c.open && !c.virtual, `${c.open} ${c.virtual}`]);
    out.push(['real stream: the sound check names the note (E)', /^E/.test(c.note.trim()), c.note]);
    out.push(['real stream: and shows it about 18 cents sharp', /\b(1[4-9]|2[0-2]) cents sharp/.test(c.cents), c.cents]);
    await page.click('#btnCheckDone');
    await page.click(`button.song[data-id="${song.id}"]`);
    const r = await waitDone(page, song);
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
    out.push(['real stream: no console errors', s.problems.length === 0, s.problems.join(' | ')]);
  } finally {
    await s.browser.close();
  }
  return out;
}

// The two-file build inside somebody else's page, the way a preview viewer shows it:
// a cross-origin frame with no microphone permission, with and without a sandbox
// (which also takes away storage).
function serveDir(dir) {
  const types = { '.html': 'text/html; charset=utf-8', '.png': 'image/png' };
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
  const game = await serveDir(path.join(root, 'dist/artifact'));
  const hostDir = path.join(work, 'host');
  fs.mkdirSync(hostDir, { recursive: true });
  const src = `http://127.0.0.1:${game.address().port}/index.html`;
  const frameCss = '<style>html,body{height:100%;margin:0;background:#000}iframe{border:0;width:100%;height:100%;display:block}</style>';
  fs.writeFileSync(path.join(hostDir, 'sandboxed.html'), `<!DOCTYPE html><title>host</title>${frameCss}<iframe sandbox="allow-scripts" src="${src}"></iframe>`);
  fs.writeFileSync(path.join(hostDir, 'plain.html'), `<!DOCTYPE html><title>host</title>${frameCss}<iframe src="${src}"></iframe>`);
  const host = await serveDir(hostDir);
  try {
    for (const variant of ['sandboxed', 'plain']) {
      const browser = await chromium.launch({ args: BASE_ARGS });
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
        await frame.waitForFunction(() => window.__pp && window.__pp.songs.length > 0, null, { timeout: 15000 });
        await sleep(600);
        const m = await frame.evaluate(() => ({
          note: document.querySelector('#micNote').innerText,
          noteShown: !document.querySelector('#micNote').hidden,
          micDisabled: document.querySelector('#modes button[data-mode="mic"]').disabled,
          mode: window.__pp.settings.mode,
          toast: document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').innerText,
          songs: document.querySelectorAll('button.song').length,
        }));
        if (wantShots) await page.screenshot({ path: path.join(work, 'shots', `embedded-${variant}-menu.png`) });
        out.push([`${variant}: the song list appears`, m.songs === songs.length, `${m.songs}`]);
        out.push([`${variant}: says plainly that the viewer blocks the microphone`, m.noteShown && /viewer blocks it/.test(m.note), m.note]);
        out.push([`${variant}: instrument play is switched off, touch is selected`, m.micDisabled && m.mode === 'touch', `${m.micDisabled} ${m.mode}`]);
        out.push([`${variant}: the scenery picture loads from its own file`, !/could not be loaded/.test(m.toast), m.toast]);
        await frame.click('button.song[data-id="warm-up"]');
        await frame.waitForFunction(() => window.__pp.game.state === 'playing', null, { timeout: 20000 });
        const box = await (await page.$('iframe')).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.5);
        await page.mouse.down();
        await sleep(700);
        const st = await frame.evaluate(() => ({ on: window.__pp.game.touch.on, voiced: window.__pp.game.voiced, beat: window.__pp.game.beat, ctx: window.__pp.audio.ctx.state }));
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
      own: window.__pp.songs.filter((x) => x.custom).map((x) => x.title),
      html: document.querySelector('.own .song .t').innerHTML,
      toast: document.querySelector('#toast').innerText,
    }));
    out.push(['own songs: the tune is added under the name given', after.own.length === 1 && after.own[0] === 'Stille Nacht <b>', JSON.stringify(after.own)]);
    out.push(['own songs: the name is shown as text, not markup', after.html === 'Stille Nacht &lt;b&gt;', after.html]);
    if (wantShots) await page.screenshot({ path: path.join(work, 'shots', 'own-songs.png'), fullPage: false });

    await page.reload();
    await page.waitForFunction(() => window.__pp && window.__pp.songs.length > 0);
    const kept = await page.evaluate(() => {
      const own = window.__pp.songs.filter((x) => x.custom);
      return { n: own.length, notes: own[0] ? own[0].notes.length : 0, beats: own[0] ? own[0].beatsPerBar : 0 };
    });
    out.push(['own songs: still there after a reload, with its notes', kept.n === 1 && kept.notes === songById('silent-night').notes.length && kept.beats === 3, JSON.stringify(kept)]);

    // it plays
    await page.click('#modes button[data-mode="listen"]');
    await page.click('.own button.song');
    await page.waitForFunction(() => window.__pp.game.state === 'playing', null, { timeout: 20000 });
    await sleep(1500);
    const st = await state(page);
    out.push(['own songs: the imported tune plays', st.state === 'playing' && st.beat > 0.5, JSON.stringify({ state: st.state, beat: st.beat })]);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__pp.game.state === 'paused');
    await page.click('#btnQuit');

    await page.click('.own button.rm');
    const gone = await page.evaluate(() => ({ n: window.__pp.songs.filter((x) => x.custom).length, cards: document.querySelectorAll('.own').length }));
    await page.reload();
    await page.waitForFunction(() => window.__pp && window.__pp.songs.length > 0);
    const still = await page.evaluate(() => window.__pp.songs.filter((x) => x.custom).length);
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
      const pp = window.__pp;
      pp.settings.speed = 0.6;
      pp.settings.tol = 'normal';
      await pp.audio.unlock();
      window.__drive = { on: false, cents: 0 };
      const tick = () => {
        const g = pp.game;
        if (g.song && (g.state === 'countin' || g.state === 'playing')) g.setTouch(window.__drive.on, g.song.notes[g.targetIdx].midi + window.__drive.cents / 100);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      await pp.startSong(
        pp.songs.find((x) => x.id === 'silent-night'),
        'touch'
      );
    });
    await page.waitForFunction(() => window.__pp.game.state === 'playing', null, { timeout: 30000 });
  };
  const drive = (page, on, cents) => page.evaluate(({ on, cents }) => Object.assign(window.__drive, { on, cents }), { on, cents });
  // Let the sparks of the last setting die away, then take the middle reading of a second.
  const reading = async (page) => {
    await sleep(1500);
    return page.evaluate(async () => {
      const r = window.__pp.renderer;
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
    const after = await page.evaluate(() => window.__pp.renderer.bursts);
    out.push(['engines: a burst of sparks when the pitch locks on', after === silent.bursts + 1, `${silent.bursts} → ${after}`]);

    // paused: the sparks hold still
    await sleep(700);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__pp.game.state === 'paused');
    const frozen = () =>
      page.evaluate(() => {
        const r = window.__pp.renderer;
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
    const flag = await page.evaluate(() => window.__pp.renderer.calm);
    out.push(['engines (reduced motion): the setting is noticed', flag === true, String(flag)]);
    out.push(['engines (reduced motion): still a full burn, with under half the sparks', calm.glow >= 0.95 && calm.sparks >= 8 && calm.sparks < full.sparks * 0.5, `${show(calm)} against ${full.sparks}`]);
    out.push(['engines (reduced motion): no bursts', calm.bursts === 0, `${calm.bursts}`]);
    out.push(['engines (reduced motion): no console errors', c.problems.length === 0, c.problems.join(' | ')]);
  } finally {
    await c.browser.close();
  }
  return out;
}

const FLOWS = [
  ['engines', flowEngines],
  ['own-songs', flowOwnSongs],
  ['embedded', flowEmbedded],
  ['menu', flowMenu],
  ['touch', flowTouch],
  ['keyboard-pause', flowKeyboardPause],
  ['listen', flowDemo],
  ['mic-refused', flowMicRefused],
  ['real-stream', flowRealStream],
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
      const checks = f.check(r).map(([d, ok]) => [d, ok, '']);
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
