// App shell: menu, options, HUD, pause, results, and the frame loop.

import { AudioEngine } from './audio.js';
import { MicInput } from './mic.js';
import { Game } from './game.js';
import { Renderer } from './render.js';
import { SpriteSet, loadImage } from './sprites.js';
import { builtInSongs, LEVELS, songFromNotes } from './songs.js';
import { parseMidi, midiParts, bestPart, melodyFromPart } from './midi.js';
import { TOLERANCES, ST_NONE } from './scoring.js';
import { midiToName } from './pitch.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---- saved state -------------------------------------------------------------

const KEY = 'pitch-pilot:v1';
function loadStore() {
  try {
    const raw = window.localStorage.getItem(KEY);
    const data = raw ? JSON.parse(raw) : null;
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {}; // storage blocked: play without saving
  }
}
function saveStore() {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(store));
    return true;
  } catch {
    return false; // storage blocked
  }
}

const embedded = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();
function micBlockedByPolicy() {
  try {
    const fp = document.featurePolicy || document.permissionsPolicy;
    if (fp && typeof fp.allowsFeature === 'function') return !fp.allowsFeature('microphone');
  } catch {
    /* unknown */
  }
  return false;
}
const micLikely = MicInput.supported() && !micBlockedByPolicy();

const store = loadStore();
const settings = Object.assign(
  { mode: micLikely ? 'mic' : 'touch', speed: 1, tol: 'normal', guide: 'ping', guideVol: 0.7, metronome: false, anchor: 'centre', offsetMs: 0 },
  store.settings || {},
);
if (!['mic', 'touch', 'listen'].includes(settings.mode)) settings.mode = 'touch';
if (settings.mode === 'mic' && !micLikely) settings.mode = 'touch';
store.settings = settings;
store.best = store.best || {};

const songs = builtInSongs().slice();
store.custom = Array.isArray(store.custom) ? store.custom : [];
for (const c of store.custom) {
  try {
    songs.push(customSong(c));
  } catch {
    /* a damaged entry: leave it out */
  }
}

// An imported tune as stored: { id, title, bpm, beatsPerBar, pickup, n: [[midi, beat, dur], ...] }
function customSong(c) {
  return songFromNotes(
    { id: c.id, title: c.title, by: 'Imported from a MIDI file', level: 3, bpm: c.bpm, beatsPerBar: c.beatsPerBar, pickup: c.pickup },
    c.n.map(([midi, beat, dur]) => ({ midi, beat, dur })),
  );
}
const audio = new AudioEngine();
const mic = new MicInput(audio);
const game = new Game(audio, mic);
const sprites = new SpriteSet(null);
const canvas = $('#stage');
const renderer = new Renderer(canvas, sprites);

let screen = 'menu'; // menu | game
let current = null; // song being played
let wakeLock = null;
let doneAt = 0;
let toldEcho = false;
let resumeTimer = 0;

// ---- helpers ------------------------------------------------------------------

function tolCents() {
  return (TOLERANCES.find((t) => t.id === settings.tol) || TOLERANCES[1]).cents;
}

function fmtTime(sec) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function stars(n) {
  return '★'.repeat(n) + '☆'.repeat(3 - n);
}

let toastTimer = 0;
function toast(msg, ms = 4200) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

// Asking for a wake lock where the page is not allowed one (inside a viewer's frame)
// only produces a console error, so ask the policy first.
function wakeLockAllowed() {
  try {
    const fp = document.featurePolicy || document.permissionsPolicy;
    if (fp && typeof fp.allowsFeature === 'function') return fp.allowsFeature('screen-wake-lock');
  } catch {
    /* unknown */
  }
  return !embedded;
}

async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && !wakeLock && wakeLockAllowed()) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null; // not allowed right now: the game still works
  }
}

function safeInsets() {
  const probe = $('#probe');
  const cs = getComputedStyle(probe);
  return { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
}

function applyLayout() {
  renderer.anchorLeft = settings.anchor === 'left';
  renderer.insets = safeInsets();
  renderer.resize();
}

// ---- menu ---------------------------------------------------------------------

const MODE_HELP = {
  mic: 'Play your Otamatone (or sing, or whistle). The pitch you play is the height of the ship.',
  touch: 'No instrument needed: press and slide up and down on the screen, or use the arrow keys, to set the height.',
  listen: 'Sit back: the ship flies the tune so you can hear it and see where the notes lie.',
};

function renderMenu() {
  const mode = settings.mode;
  for (const b of document.querySelectorAll('#modes button')) {
    const on = b.dataset.mode === mode;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.disabled = b.dataset.mode === 'mic' && !micLikely;
  }
  $('#modeHelp').textContent = MODE_HELP[mode];
  $('#btnCheck').hidden = mode !== 'mic';
  $('#micNote').hidden = micLikely;
  if (!micLikely) {
    $('#micNote').textContent = embedded
      ? 'This preview cannot use the microphone (the viewer blocks it). Touch and Demo work here; to fly with your instrument, open the standalone page.'
      : 'This browser is not offering a microphone here. Microphone play needs a secure (https) page or a local file on a computer.';
  }

  const list = $('#songs');
  let html = '';
  LEVELS.forEach((level, li) => {
    const group = songs.filter((s) => s.level === li);
    if (!group.length) return;
    html += `<h2 class="level l${li}">${esc(level)}</h2><div class="grid">`;
    for (const s of group) {
      const secs = (s.totalBeats * 60) / (s.bpm * settings.speed);
      const best = (store.best[s.id] || {})[mode === 'listen' ? 'mic' : mode];
      html += `<button class="song" data-id="${esc(s.id)}">
        <span class="t">${esc(s.title)}</span>
        <span class="by">${esc(s.by)}</span>
        <span class="meta"><span>${fmtTime(secs)}</span><span>${Math.round(s.bpm * settings.speed)} bpm</span><span>${esc(midiToName(s.minMidi))}–${esc(midiToName(s.maxMidi))}</span>
        <span class="best" title="Best so far">${best ? `${stars(best.stars)} ${Math.round(best.acc * 100)}%` : ''}</span></span>
      </button>`;
    }
    html += '</div>';
  });
  // imported tunes, and the way to add one
  html += '<h2 class="level l3">Your songs</h2><div class="grid">';
  for (const s of songs.filter((x) => x.custom)) {
    const secs = (s.totalBeats * 60) / (s.bpm * settings.speed);
    const best = (store.best[s.id] || {})[mode === 'listen' ? 'mic' : mode];
    html += `<div class="own"><button class="song" data-id="${esc(s.id)}">
        <span class="t">${esc(s.title)}</span>
        <span class="by">${esc(s.by)}</span>
        <span class="meta"><span>${fmtTime(secs)}</span><span>${Math.round(s.bpm * settings.speed)} bpm</span><span>${esc(midiToName(s.minMidi))}–${esc(midiToName(s.maxMidi))}</span>
        <span class="best" title="Best so far">${best ? `${stars(best.stars)} ${Math.round(best.acc * 100)}%` : ''}</span></span>
      </button><button type="button" class="rm" data-rm="${esc(s.id)}" aria-label="Remove ${esc(s.title)}">Remove</button></div>`;
  }
  html += `<label class="song add"><input type="file" class="vh" id="midiFile" accept=".mid,.midi,.kar,audio/midi,audio/x-midi">
      <span class="t">+ Add a MIDI file</span>
      <span class="by">Fly any tune you have as a .mid file. The game picks out the melody.</span></label></div>`;
  list.innerHTML = html;

  // options
  $('#optSpeed').value = String(Math.round(settings.speed * 100));
  $('#optSpeedVal').textContent = `${Math.round(settings.speed * 100)}%`;
  $('#optVol').value = String(Math.round(settings.guideVol * 100));
  $('#optOffset').value = String(settings.offsetMs);
  $('#optOffsetVal').textContent = `${settings.offsetMs > 0 ? '+' : ''}${settings.offsetMs} ms`;
  $('#optMetro').checked = !!settings.metronome;
  for (const b of document.querySelectorAll('[data-opt]')) {
    b.setAttribute('aria-pressed', String(settings[b.dataset.opt]) === b.dataset.val ? 'true' : 'false');
  }
}

function showMenu() {
  game.stop();
  keepAwake(false);
  clearInterval(resumeTimer);
  screen = 'menu';
  current = null;
  $('#menu').hidden = false;
  $('#hud').hidden = true;
  $('#pill').hidden = true;
  hideSheets();
  canvas.classList.remove('playing');
  renderMenu();
}

function hideSheets() {
  for (const el of document.querySelectorAll('.sheet')) el.hidden = true;
  checking = false;
}

function showSheet(id) {
  hideSheets();
  const el = $(id);
  el.hidden = false;
  const first = el.querySelector('button');
  if (first) first.focus({ preventScroll: true });
}

// ---- starting a song ------------------------------------------------------------

async function startSong(song, modeOverride) {
  const mode = modeOverride || settings.mode;
  try {
    await audio.unlock(); // first thing in the tap: this is what lets sound play
  } catch (err) {
    showProblem('No sound', err.message, song);
    return;
  }
  if (mode === 'mic' && !game.inject) {
    try {
      await mic.start();
    } catch (err) {
      showProblem('Microphone', err.message || 'The microphone could not be started.', song, true);
      return;
    }
  }
  current = song;
  screen = 'game';
  $('#menu').hidden = true;
  hideSheets();
  $('#hud').hidden = false;
  $('#hudTitle').textContent = song.title;
  canvas.classList.add('playing');
  keepAwake(true);
  doneAt = 0;
  game.touch.on = false;
  game.touch.midi = song.minMidi; // where the touch / keyboard instrument starts
  held.clear();
  game.start(song, {
    mode,
    speed: settings.speed,
    tolCents: tolCents(),
    guide: settings.guide,
    guideVol: settings.guideVol,
    metronome: settings.metronome,
    offsetMs: settings.offsetMs,
  });
  hudCache = {};
}

function showProblem(title, message, song, offerTouch = false) {
  $('#problemTitle').textContent = title;
  $('#problemText').textContent = message;
  const b = $('#problemTouch');
  b.hidden = !offerTouch;
  b.onclick = () => {
    settings.mode = 'touch';
    saveStore();
    startSong(song, 'touch');
  };
  showSheet('#problem');
}

// ---- game events ------------------------------------------------------------------

game.onEvent = (type, data) => {
  if (type === 'pause') {
    if (data === 'miclost') {
      $('#pauseWhy').textContent = 'The microphone stopped. Check that nothing else is using it, then resume.';
    } else if (data === 'interrupted') {
      $('#pauseWhy').textContent = 'Sound was interrupted.';
    } else {
      $('#pauseWhy').textContent = '';
    }
    showSheet('#pause');
  } else if (type === 'echo') {
    if (data.switchedGuide) toast('The guide sound is reaching the microphone, so it is using short pings for this run. Sustained guide needs headphones.', 6000);
    else if (data.state === 'echo' && !toldEcho) {
      toldEcho = true;
      toast('Speaker sound is reaching the microphone. It is being filtered out; headphones work best.', 5200);
    }
  } else if (type === 'done') {
    doneAt = performance.now();
    keepAwake(false);
    showResults(data);
  }
};

async function resumeWithCountdown() {
  hideSheets();
  if (game.mode === 'mic' && mic.lost && !game.inject) {
    try {
      await mic.start();
    } catch (err) {
      showProblem('Microphone', err.message, current, true);
      return;
    }
  }
  const pill = $('#pill');
  let n = 3;
  pill.hidden = false;
  pill.textContent = `Resuming in ${n}`;
  clearInterval(resumeTimer);
  resumeTimer = setInterval(() => {
    n--;
    if (n > 0) {
      pill.textContent = `Resuming in ${n}`;
    } else {
      clearInterval(resumeTimer);
      pill.hidden = true;
      game.resume();
    }
  }, 600);
}

// ---- results ----------------------------------------------------------------------

const centsText = (n) => `${n} cent${n === 1 ? '' : 's'}`;

function showResults(r) {
  const song = current;
  const el = $('#resultsBody');
  if (r.mode === 'listen') {
    $('#resultsTitle').textContent = song.title;
    el.innerHTML = `<p class="lead">That is the tune. Ready to fly it yourself?</p>`;
    $('#btnAgain').textContent = micLikely ? 'Play it with my instrument' : 'Play it with touch';
    $('#btnAgain').onclick = () => {
      settings.mode = micLikely ? 'mic' : 'touch';
      saveStore();
      startSong(song);
    };
    $('#btnSlower').hidden = true;
    showSheet('#results');
    return;
  }
  const pct = Math.round(r.accuracy * 100);
  const bestKey = r.mode;
  const prev = (store.best[song.id] || {})[bestKey];
  let isBest = false;
  if (!prev || r.accuracy > prev.acc) {
    store.best[song.id] = store.best[song.id] || {};
    store.best[song.id][bestKey] = { acc: r.accuracy, stars: r.stars };
    saveStore();
    isBest = !!prev;
  }
  if (r.stars > 0) audio.fanfare(r.stars);

  let tendency;
  if (!r.heard) {
    tendency = r.mode === 'mic' ? 'No notes were heard. Run the sound check from the song list to see what the microphone picks up.' : 'No notes were played.';
  } else if (!r.close) {
    tendency = 'What was played was more than a semitone away from the tune throughout. Listen to the tune first, or try it slower.';
  } else if (Math.abs(r.medianCents) <= 8) {
    tendency = `Well centred: typically within ${centsText(Math.max(1, Math.round(r.typicalCents)))}.`;
  } else if (r.medianCents < 0) {
    tendency = `You tend to play ${centsText(Math.round(-r.medianCents))} flat. Aim a touch higher.`;
  } else {
    tendency = `You tend to play ${centsText(Math.round(r.medianCents))} sharp. Aim a touch lower.`;
  }

  // The flight again, as rows of bars. Colour: how much of the note was in tune.
  // Height: where it sat, above the line for sharp and below it for flat.
  const bpr = song.beatsPerBar * (song.totalBeats / song.beatsPerBar > 8 ? 8 : 4);
  const shift = song.pickup > 0 ? song.beatsPerBar - song.pickup : 0;
  const rows = [];
  let row = '';
  let rowIdx = 0;
  let pos = 0; // beats filled in the current row
  const pad = (beats) => (beats > 1e-6 ? `<span class="gap" style="flex-grow:${beats.toFixed(3)}"></span>` : '');
  const closeRow = () => {
    rows.push(`<div class="row">${row}${pad(bpr - pos)}</div>`);
    row = '';
    pos = 0;
    rowIdx++;
  };
  r.perNote.forEach((p, i) => {
    const n = song.notes[i];
    let cls = 'miss';
    if (p.ratio < 0) cls = 'skip';
    else if (p.ratio >= 0.75) cls = 'hit';
    else if (p.ratio >= 0.5) cls = 'ok';
    else if (p.ratio > 0.05) cls = 'part';
    const measured = p.ratio >= 0 && p.voicedShare > 0.2;
    const dy = measured ? (-Math.max(-1, Math.min(1, p.cents / 50)) * 5).toFixed(1) : 0;
    const where = measured && Math.abs(p.cents) > 12 ? `, ${Math.round(Math.abs(p.cents))} cents ${p.cents < 0 ? 'flat' : 'sharp'}` : '';
    const label = `${midiToName(n.midi)}: ${p.ratio < 0 ? 'too short to score' : Math.round(p.ratio * 100) + '% in tune'}${where}`;
    let start = n.beat + shift;
    let left = n.dur;
    while (left > 1e-6) {
      const at = start - rowIdx * bpr;
      if (at >= bpr - 1e-6) {
        closeRow();
        continue;
      }
      row += pad(at - pos);
      const part = Math.min(left, bpr - at);
      row += `<i class="${cls}" style="flex-grow:${part.toFixed(3)};transform:translateY(${dy}px)" title="${esc(label)}"></i>`;
      pos = at + part;
      start += part;
      left -= part;
    }
  });
  if (row) closeRow();
  const cells = rows.join('');

  $('#resultsTitle').textContent = song.title;
  el.innerHTML = `
    <div class="rcol"><div class="score"><span class="stars" aria-label="${r.stars} of 3 stars">${stars(r.stars)}</span><span class="pct">${pct}<small>%</small></span></div>
    <p class="lead">${isBest ? 'New best! ' : ''}${pct >= 90 ? 'Beautifully in tune.' : pct >= 75 ? 'Nicely flown.' : pct >= 50 ? 'Getting there.' : 'A tricky flight. Try it slower?'}</p>
    <dl class="stats">
      <div><dt>Notes in tune</dt><dd>${r.hit} / ${r.judged}</dd></div>
      <div><dt>Best streak</dt><dd>${r.bestStreak}</dd></div>
      <div><dt>Speed</dt><dd>${Math.round(settings.speed * 100)}%</dd></div>
    </dl>
    </div><div class="rcol"><p class="tend">${esc(tendency)}</p>
    <div class="strip" role="img" aria-label="Each note of the song, coloured by how in tune it was">${cells}</div>
    <p class="key"><i class="hit"></i> in tune <i class="part"></i> partly <i class="miss"></i> missed <span>above the line: sharp · below: flat</span></p></div>`;
  $('#btnAgain').textContent = 'Play again';
  $('#btnAgain').onclick = () => startSong(song);
  const slower = $('#btnSlower');
  slower.hidden = settings.speed <= 0.5 || pct >= 90;
  slower.textContent = `Slower (${Math.round(Math.max(0.5, settings.speed - 0.1) * 100)}%)`;
  slower.onclick = () => {
    settings.speed = Math.max(0.5, Math.round((settings.speed - 0.1) * 100) / 100);
    saveStore();
    startSong(song);
  };
  showSheet('#results');
}

// ---- adding a tune from a MIDI file -------------------------------------------------

const MAX_OWN = 30;
let pending = null; // { parsed, parts, tune } while the import sheet is open

async function onMidiFile(file) {
  try {
    if (file.size > 3e6) throw Object.assign(new Error('That file is too large to be a single tune (over 3 MB).'), { midi: true });
    const parsed = parseMidi(new Uint8Array(await file.arrayBuffer()));
    const parts = midiParts(parsed);
    if (!parts.length) throw Object.assign(new Error('No notes were found in that file.'), { midi: true });
    pending = { parsed, parts, tune: null };
    const name = file.name
      .replace(/\.(mid|midi|kar)$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim()
      .slice(0, 60);
    $('#importName').value = name || 'My tune';
    const sel = $('#importPart');
    sel.innerHTML = parts.map((p, i) => `<option value="${i}">${esc(p.label)} (${p.count} notes, ${esc(midiToName(p.lo))}–${esc(midiToName(p.hi))})</option>`).join('');
    sel.value = String(bestPart(parts));
    $('#importPartRow').hidden = parts.length < 2;
    showSheet('#import');
    describeImport();
  } catch (err) {
    showProblem('MIDI file', err && err.midi ? err.message : 'That file could not be read as a MIDI file.', null, false);
  }
}

function describeImport() {
  if (!pending) return;
  const info = $('#importInfo');
  const add = $('#importAdd');
  try {
    const t = melodyFromPart(pending.parsed, pending.parts[Number($('#importPart').value) || 0]);
    pending.tune = t;
    const last = t.notes[t.notes.length - 1];
    const secs = ((last.beat + last.dur) * 60) / t.bpm;
    let lo = 127;
    let hi = 0;
    for (const n of t.notes) {
      lo = Math.min(lo, n.midi);
      hi = Math.max(hi, n.midi);
    }
    const oct = Math.abs(t.shifted) / 12;
    info.textContent =
      `${t.notes.length} notes, ${fmtTime(secs)} at ${t.bpm} bpm, ${midiToName(lo)}–${midiToName(hi)}.` +
      (t.shifted ? ` Moved ${oct === 1 ? 'an octave' : `${oct} octaves`} ${t.shifted < 0 ? 'down' : 'up'} to sit in a comfortable range.` : '') +
      (t.truncated ? ' This is a long file: only the first part of it is used.' : '') +
      ' Where several notes sound together, the top one is the tune.';
    add.disabled = false;
  } catch (err) {
    pending.tune = null;
    info.textContent = err && err.midi ? err.message : 'That part could not be read.';
    add.disabled = true;
  }
}

function addImported() {
  if (!pending || !pending.tune) return;
  const t = pending.tune;
  if (store.custom.length >= MAX_OWN) {
    hideSheets();
    toast(`There is room for ${MAX_OWN} of your own songs. Remove one first.`);
    return;
  }
  const entry = {
    id: `my-${Date.now().toString(36)}`,
    title: $('#importName').value.trim().slice(0, 60) || 'My tune',
    bpm: t.bpm,
    beatsPerBar: t.beatsPerBar,
    pickup: t.pickup,
    n: t.notes.map((n) => [n.midi, Math.round(n.beat * 1000) / 1000, Math.round(n.dur * 1000) / 1000]),
  };
  const song = customSong(entry);
  store.custom.push(entry);
  songs.push(song);
  const saved = saveStore();
  pending = null;
  hideSheets();
  renderMenu();
  toast(saved ? `Added “${entry.title}”.` : `Added “${entry.title}” for this visit. This browser is not letting the page save it.`, 5200);
  const card = document.querySelector(`button.song[data-id="${entry.id}"]`);
  if (card) card.scrollIntoView({ block: 'center' });
}

function removeOwn(id) {
  const i = songs.findIndex((s) => s.id === id && s.custom);
  if (i < 0) return;
  const [gone] = songs.splice(i, 1);
  store.custom = store.custom.filter((c) => c.id !== id);
  delete store.best[id];
  saveStore();
  renderMenu();
  toast(`Removed “${gone.title}”.`);
}

// ---- sound check ------------------------------------------------------------------

let checking = false;
async function openSoundCheck() {
  try {
    await audio.unlock();
    await mic.start();
  } catch (err) {
    showProblem('Microphone', err.message || 'The microphone could not be started.', null, false);
    return;
  }
  showSheet('#check');
  checking = true;
  $('#diag').textContent = diagnostics();
}

let checkSmooth = 0;
let checkNote = null;
let checkHold = 0;
function updateSoundCheck() {
  const r = mic.read(audio.now());
  if (!r.fresh) return;
  checkSmooth += (Math.min(1, r.rms / 0.12) - checkSmooth) * 0.3;
  $('#checkLevel').style.transform = `scaleX(${Math.max(0.02, Math.sqrt(checkSmooth)).toFixed(3)})`;
  if (r.freq > 0 && r.rms > 0.0045) {
    checkNote = r.midi;
    checkHold = performance.now();
  } else if (performance.now() - checkHold > 600) {
    checkNote = null;
  }
  const name = $('#checkNote');
  const cents = $('#checkCents');
  if (checkNote === null) {
    name.textContent = '–';
    cents.textContent = r.rms > 0.0045 ? 'sound, but no clear pitch' : 'play a note';
  } else {
    const near = Math.round(checkNote);
    const c = Math.round((checkNote - near) * 100);
    name.textContent = midiToName(near);
    cents.textContent = c === 0 ? 'spot on' : `${Math.abs(c)} cents ${c < 0 ? 'flat' : 'sharp'}`;
  }
}

function diagnostics() {
  const info = mic.info();
  const ctx = audio.ctx;
  const lines = [];
  if (ctx) {
    lines.push(`audio: ${ctx.sampleRate} Hz, state ${ctx.state}`);
    lines.push(`output latency: ${Math.round(audio.outputLatency() * 1000)} ms (base ${Math.round((ctx.baseLatency || 0) * 1000)} ms)`);
  } else {
    lines.push('audio: not started yet');
  }
  if (info.open) {
    lines.push(`microphone: ${info.label || 'unnamed'}${info.virtual ? ' (test input)' : ''}`);
    lines.push(`analysis window: ${info.window} samples`);
    const s = info.settings;
    if (s) lines.push(`echo cancel ${s.echoCancellation}, noise suppress ${s.noiseSuppression}, auto gain ${s.autoGainControl}, ${s.sampleRate || '?'} Hz, ${s.channelCount || '?'} ch`);
  } else {
    lines.push('microphone: not open');
  }
  const e = game.echo;
  if (e && e.state !== 'unknown') lines.push(`speaker echo: ${e.state}${e.peak ? `, level ${e.peak.toFixed(3)}, delay ${Math.round(e.delay * 1000)} ms` : ''}`);
  lines.push(`embedded: ${embedded}, mic allowed by page policy: ${micLikely}`);
  return lines.join('\n');
}

// ---- HUD --------------------------------------------------------------------------

let hudCache = {};
function setText(id, text) {
  if (hudCache[id] === text) return;
  hudCache[id] = text;
  $(id).textContent = text;
}

function updateHud() {
  const song = current;
  if (!song) return;
  const p = Math.max(0, Math.min(1, game.beat / song.totalBeats));
  const bar = Math.round(p * 1000) / 10;
  if (hudCache.bar !== bar) {
    hudCache.bar = bar;
    $('#hudBar').style.transform = `scaleX(${p.toFixed(4)})`;
  }
  if (game.mode === 'listen') {
    setText('#hudAcc', 'demo');
    setText('#hudStreak', '');
  } else {
    setText('#hudAcc', game.scorer && game.scorer.closed >= 0 ? `${Math.round(game.accuracy * 100)}%` : '–');
    setText('#hudStreak', game.streak >= 3 ? `${game.streak} in a row` : '');
  }
  const pill = $('#pill');
  if (game.state === 'countin') {
    const first = midiToName(song.notes[0].midi);
    const text = game.mode === 'mic' ? `Listen: your first note is ${first}` : game.mode === 'touch' ? `First note: ${first}. Press and slide to steer` : `First note: ${first}`;
    if (hudCache.pill !== text) {
      hudCache.pill = text;
      pill.textContent = text;
      pill.hidden = false;
    }
  } else if (game.state === 'playing' && hudCache.pill) {
    hudCache.pill = '';
    pill.hidden = true;
  }
}

// ---- frame loop ---------------------------------------------------------------------

const attract = { trail: [], last: 0 };
let needLayout = true;

function frame(ms) {
  requestAnimationFrame(frame);
  const t = ms / 1000;
  if (needLayout) {
    needLayout = false;
    applyLayout();
  }
  let f;
  if (screen === 'game' && game.state !== 'idle') {
    game.update();
    let beat = game.beat;
    let speed = 0;
    if (game.state === 'done') {
      beat += ((performance.now() - doneAt) / 1000) * 0.6; // coast on past the finish line
      speed = 0.6 * renderer.tpb;
    } else if (game.state !== 'paused') {
      speed = renderer.tpb / game.spb;
    }
    f = {
      time: t,
      song: game.song,
      beat,
      shipMidi: game.shipMidi,
      voiced: game.voiced && game.state !== 'done',
      unsure: game.checking, // the sound heard may still be the game's own
      cents: game.cents,
      frameState: game.state === 'done' ? ST_NONE : game.frameState,
      targetIdx: game.targetIdx,
      trail: game.trail,
      pops: game.pops,
      noteDone: (i) => game.noteDone(i),
      state: game.state,
      mode: game.mode,
      tolCents: game.opts.tolCents,
      showMeter: game.state !== 'done',
      tilesPerSec: speed,
    };
    updateHud();
  } else {
    // menu: the world drifts by with the ship idling up and down
    const beat = t * 0.8;
    const midi = 66 + 3.2 * Math.sin(t * 0.9) + 1.2 * Math.sin(t * 2.3);
    const tr = attract.trail;
    tr.push({ beat, midi, st: ST_NONE });
    if (tr.length > 500) tr.splice(0, 100);
    f = { time: t, song: null, beat, shipMidi: midi, voiced: true, cents: 0, frameState: ST_NONE, targetIdx: 0, trail: tr, state: 'idle', mode: 'attract', showMeter: false, tilesPerSec: 1.6 };
    if (checking) updateSoundCheck();
  }
  renderer.draw(f);
}

// ---- input ------------------------------------------------------------------------

function pointerMidi(ev) {
  const rect = canvas.getBoundingClientRect();
  return renderer.midiAt(ev.clientY - rect.top);
}

canvas.addEventListener('pointerdown', (ev) => {
  if (screen !== 'game' || game.mode !== 'touch') return;
  ev.preventDefault();
  try {
    canvas.setPointerCapture(ev.pointerId);
  } catch {
    /* fine without capture */
  }
  game.setTouch(true, pointerMidi(ev));
});
canvas.addEventListener('pointermove', (ev) => {
  if (screen !== 'game' || game.mode !== 'touch' || !game.touch.on) return;
  game.setTouch(true, pointerMidi(ev));
});
for (const type of ['pointerup', 'pointercancel']) {
  canvas.addEventListener(type, () => {
    if (game.mode === 'touch') game.setTouch(false);
  });
}

const held = new Set();
document.addEventListener('keydown', (ev) => {
  if (screen !== 'game') return;
  if (ev.key === 'Escape' || ev.key === 'p' || ev.key === 'P') {
    if (game.state === 'paused') resumeWithCountdown();
    else game.pause('user');
    ev.preventDefault();
    return;
  }
  if (game.mode !== 'touch' || game.state === 'paused' || game.state === 'done') return;
  const step = ev.key === 'ArrowUp' || ev.key === 'w' ? 1 : ev.key === 'ArrowDown' || ev.key === 's' ? -1 : 0;
  if (step) {
    ev.preventDefault();
    held.add(ev.key);
    if (!ev.repeat) game.setTouch(true, Math.round(game.touch.midi) + step);
  } else if (ev.key === ' ') {
    ev.preventDefault();
    held.add(' ');
    game.setTouch(true, game.touch.midi);
  }
});
document.addEventListener('keyup', (ev) => {
  if (!held.delete(ev.key)) return;
  if (held.size === 0 && game.mode === 'touch') game.setTouch(false);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (screen === 'game' && (game.state === 'countin' || game.state === 'playing')) game.pause('hidden');
  } else if (screen === 'game' && game.state !== 'done') {
    keepAwake(true);
  }
});

window.addEventListener('resize', () => {
  needLayout = true;
});
if (window.visualViewport) window.visualViewport.addEventListener('resize', () => (needLayout = true));

// ---- wiring -----------------------------------------------------------------------

$('#modes').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-mode]');
  if (!b || b.disabled) return;
  settings.mode = b.dataset.mode;
  saveStore();
  renderMenu();
});

$('#songs').addEventListener('change', (ev) => {
  const input = ev.target;
  if (input.id !== 'midiFile' || !input.files || !input.files[0]) return;
  const file = input.files[0];
  input.value = ''; // so the same file can be chosen again
  onMidiFile(file);
});
$('#importPart').addEventListener('change', describeImport);
$('#importAdd').addEventListener('click', addImported);
$('#importCancel').addEventListener('click', () => {
  pending = null;
  hideSheets();
});

$('#songs').addEventListener('click', (ev) => {
  const rm = ev.target.closest('button[data-rm]');
  if (rm) {
    removeOwn(rm.dataset.rm);
    return;
  }
  const b = ev.target.closest('button.song');
  if (!b) return;
  const song = songs.find((s) => s.id === b.dataset.id);
  if (song) startSong(song);
});

$('#options').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-opt]');
  if (!b) return;
  settings[b.dataset.opt] = b.dataset.val;
  saveStore();
  needLayout = true;
  renderMenu();
});
$('#optSpeed').addEventListener('input', (ev) => {
  settings.speed = Math.max(0.5, Math.min(1, Number(ev.target.value) / 100));
  saveStore();
  renderMenu();
});
$('#optVol').addEventListener('input', (ev) => {
  settings.guideVol = Math.max(0, Math.min(1, Number(ev.target.value) / 100));
  saveStore();
});
$('#optOffset').addEventListener('input', (ev) => {
  settings.offsetMs = Math.max(-250, Math.min(250, Number(ev.target.value)));
  saveStore();
  $('#optOffsetVal').textContent = `${settings.offsetMs > 0 ? '+' : ''}${settings.offsetMs} ms`;
});
$('#optMetro').addEventListener('change', (ev) => {
  settings.metronome = ev.target.checked;
  saveStore();
});
$('#btnReset').addEventListener('click', () => {
  store.best = {};
  saveStore();
  renderMenu();
  toast('Best scores cleared.');
});
$('#btnCheck').addEventListener('click', openSoundCheck);
$('#btnCheckDone').addEventListener('click', () => {
  hideSheets();
});
$('#btnPause').addEventListener('click', () => {
  if (game.state === 'paused') resumeWithCountdown();
  else game.pause('user');
});
$('#btnResume').addEventListener('click', resumeWithCountdown);
$('#btnRestart').addEventListener('click', () => current && startSong(current, game.mode));
for (const id of ['#btnQuit', '#btnSongs', '#problemBack']) $(id).addEventListener('click', showMenu);
$('#diagBox').addEventListener('toggle', () => {
  $('#diag2').textContent = diagnostics();
});

// ---- boot -------------------------------------------------------------------------

renderMenu();
requestAnimationFrame(frame);
loadImage(window.PP_ATLAS || 'atlas.png')
  .then((img) => {
    sprites.atlasImg = img;
    sprites.px = 0; // force a redraw of the sprite sheet at the current size
    needLayout = true;
    renderer.W = 0;
  })
  .catch(() => toast('The scenery art could not be loaded; the game still works.'));

// Handles for the automated tests (tests/e2e) and for poking around in the console.
window.__pp = { game, audio, mic, renderer, songs, settings, startSong, showMenu, diagnostics };
