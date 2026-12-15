// App shell: menu, options, HUD, pause, results, and the frame loop.

import { AudioEngine, audioSessionType } from './audio.js';
import { MicInput } from './mic.js';
import { Game } from './game.js';
import { Renderer } from './render.js';
import { SpriteSet, loadImage } from './sprites.js';
import { builtInSongs, LEVELS } from './songs.js';
import { parseMidi, midiParts, bestPart, melodyFromPart } from './midi.js';
import { TOLERANCES, ST_NONE } from './scoring.js';
import { midiToName } from './pitch.js';
import { STORE_KEY, OLD_STORE_KEYS, MAX_OWN, cleanStore, cleanTitle, tuneToStored, storedToSong } from './store.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---- saved state -------------------------------------------------------------

// Kept in the browser: the options, the best score per song, and the tunes added from MIDI
// files. Nothing read back is taken on trust: it all goes through cleanStore() (src/store.js).
function readStore() {
  try {
    for (const key of [STORE_KEY, ...OLD_STORE_KEYS]) {
      const text = window.localStorage.getItem(key);
      if (text !== null) return { data: JSON.parse(text), carriedOver: key !== STORE_KEY };
    }
  } catch {
    /* storage blocked, or what is there is not JSON: start afresh */
  }
  return { data: null, carriedOver: false };
}
function saveStore() {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false; // storage blocked or full: play without saving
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

const kept = readStore();
const store = cleanStore(kept.data, { mode: micLikely ? 'mic' : 'touch' });
const settings = store.settings;
if (settings.mode === 'mic' && !micLikely) settings.mode = 'touch';

const songs = builtInSongs().slice();
// A stored tune that cannot be built into a song is dropped, not carried along unseen.
store.custom = store.custom.filter((c) => {
  try {
    songs.push(storedToSong(c));
    return true;
  } catch {
    return false;
  }
});
if (kept.carriedOver) saveStore(); // found under the game's earlier name: keep it under this one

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
  const k = Math.max(0, Math.min(3, Math.round(Number(n)) || 0));
  return '★'.repeat(k) + '☆'.repeat(3 - k);
}

// The microphone is held only while something listens to it: a flight with the instrument
// (and a short while on its results or on a pause, in case it is flown again or goes on)
// and the sound check. Everywhere else it is let go, so the browser's recording mark goes out.
const MIC_IDLE_MS = 20000;
let micIdleTimer = 0;
function releaseMic() {
  clearTimeout(micIdleTimer);
  if (!mic.virtual) mic.stop(); // a test's stand-in input stays attached
}
function releaseMicSoon() {
  clearTimeout(micIdleTimer);
  micIdleTimer = setTimeout(releaseMic, MIC_IDLE_MS);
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
  const px = (v) => parseFloat(v) || 0;
  return { top: px(cs.paddingTop), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft), right: px(cs.paddingRight) };
}

function applyLayout() {
  renderer.anchorLeft = settings.anchor === 'left';
  renderer.stripSide = settings.strip === 'right' ? 'right' : 'left';
  renderer.insets = safeInsets();
  renderer.resize();
}

// ---- menu ---------------------------------------------------------------------

const MODE_HELP = {
  mic: 'Play your Otamatone (or sing, or whistle). The pitch you play is the height of the ship.',
  touch: 'No instrument needed: press and slide on the pitch strip at the side of the screen, as you would on the stem of an Otamatone. Anywhere else on the screen works too, and so do the arrow keys.',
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
  releaseMic();
  keepAwake(false);
  stopCountdown();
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
  // The sound check is over, however it was left (its own button, or another sheet opening
  // over it): nothing listens any more. A flight being started has its own say (startSong).
  if (checking && screen === 'menu') releaseMic();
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
  clearTimeout(micIdleTimer);
  if (mode !== 'mic') {
    releaseMic();
  } else if (!game.inject) {
    try {
      await mic.start();
    } catch (err) {
      if (err.code !== 'cancelled') showProblem('Microphone', err.message || 'The microphone could not be started.', song, true);
      return;
    }
  }
  if (document.hidden) {
    releaseMic(); // the page went out of sight while all that was being got ready: start nothing in it
    return;
  }
  stopCountdown();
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
    if (game.mode === 'mic') releaseMicSoon(); // a long pause does not keep the microphone; resuming opens it again
  } else if (type === 'echo') {
    if (data.switchedGuide) toast('The guide sound is reaching the microphone, so it is using short pings for this run. Sustained guide needs headphones.', 6000);
    else if (data.state === 'echo' && !toldEcho) {
      toldEcho = true;
      toast('Speaker sound is reaching the microphone. It is being filtered out; headphones work best.', 5200);
    }
  } else if (type === 'done') {
    doneAt = performance.now();
    keepAwake(false);
    if (data.mode === 'mic') releaseMicSoon();
    showResults(data);
  }
};

// Between the tap on Resume and the flight going on: the microphone is opened again if it
// was let go, and the player is counted back in. The sound stays paused all the while, and
// with it the song, so the tune goes on from the very beat it stopped at.
let resuming = false;
function stopCountdown() {
  clearInterval(resumeTimer);
  if (resuming) $('#pill').hidden = true;
  resuming = false;
}

async function resumeWithCountdown() {
  if (game.state !== 'paused') return;
  hideSheets();
  clearTimeout(micIdleTimer); // the flight is going on: the microphone stays
  clearInterval(resumeTimer);
  resuming = true;
  if (game.mode === 'mic' && (mic.lost || !mic.open) && !game.inject) {
    try {
      await mic.start({ paused: true });
    } catch (err) {
      stopCountdown();
      if (err.code === 'cancelled') showSheet('#pause');
      else showProblem('Microphone', err.message, current, true);
      return;
    }
    if (!resuming) return; // called off while the browser was asking (the page was hidden, or left)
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
      stopCountdown();
      hudCache.pill = ''; // so a count-in that goes on shows its own line again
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
  // Built as elements rather than markup: the page's content policy allows no style attributes.
  const strip = document.createElement('div');
  strip.className = 'strip';
  strip.setAttribute('role', 'img');
  strip.setAttribute('aria-label', 'Each note of the song, coloured by how in tune it was');
  let row = null;
  let rowIdx = 0;
  let pos = 0; // beats filled in the current row
  const cell = (tag, cls, beats) => {
    if (!row) {
      row = document.createElement('div');
      row.className = 'row';
    }
    const el = document.createElement(tag);
    el.className = cls;
    el.style.flexGrow = beats.toFixed(3);
    row.appendChild(el);
    return el;
  };
  const pad = (beats) => {
    if (beats > 1e-6) cell('span', 'gap', beats);
  };
  const closeRow = () => {
    pad(bpr - pos);
    if (row) strip.appendChild(row);
    row = null;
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
      pad(at - pos);
      const part = Math.min(left, bpr - at);
      const bar = cell('i', cls, part);
      bar.style.transform = `translateY(${dy}px)`;
      bar.title = label;
      pos = at + part;
      start += part;
      left -= part;
    }
  });
  if (row) closeRow();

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
    <div class="strip"></div>
    <p class="key"><i class="hit"></i> in tune <i class="part"></i> partly <i class="miss"></i> missed <span>above the line: sharp · below: flat</span></p></div>`;
  el.querySelector('.strip').replaceWith(strip);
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

let pending = null; // { parsed, parts, tune } while the import sheet is open

async function onMidiFile(file) {
  try {
    if (file.size > 3e6) throw Object.assign(new Error('That file is too large to be a single tune (over 3 MB).'), { midi: true });
    const parsed = parseMidi(new Uint8Array(await file.arrayBuffer()));
    const parts = midiParts(parsed);
    if (!parts.length) throw Object.assign(new Error('No notes were found in that file.'), { midi: true });
    pending = { parsed, parts, tune: null };
    $('#importName').value = cleanTitle(file.name.replace(/\.(mid|midi|kar)$/i, '').replace(/[_-]+/g, ' '));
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
  let id = `my-${Date.now().toString(36)}`;
  while (songs.some((s) => s.id === id)) id += '0'; // two tunes added within the same millisecond
  const entry = tuneToStored(id, $('#importName').value, t);
  let song;
  try {
    song = storedToSong(entry);
  } catch {
    $('#importInfo').textContent = 'That part could not be made into a tune for the game.';
    $('#importAdd').disabled = true;
    return;
  }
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
  const saved = saveStore();
  renderMenu();
  toast(saved ? `Removed “${gone.title}”.` : `Removed “${gone.title}” for this visit. This browser is not letting the page save the change.`, saved ? 4200 : 5200);
}

// ---- sound check ------------------------------------------------------------------

let checking = false;
async function openSoundCheck() {
  clearTimeout(micIdleTimer);
  try {
    await audio.unlock();
    await mic.start();
  } catch (err) {
    if (err.code !== 'cancelled') showProblem('Microphone', err.message || 'The microphone could not be started.', null, false);
    return;
  }
  if (document.hidden) {
    releaseMic(); // the page went out of sight while the microphone was being opened
    return;
  }
  checking = false; // opening it again is not the end of the check (see hideSheets)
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
  const session = audioSessionType(); // Safari only
  if (session) lines.push(`audio session: ${session}`);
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
    const text = game.mode === 'mic' ? `Listen: your first note is ${first}` : game.mode === 'touch' ? `First note: ${first}. Press and slide on the pitch strip` : `First note: ${first}`;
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

// What a press plays: the pitch at its height on the pitch strip, wherever across the screen it is.
function pointerMidi(ev) {
  const rect = canvas.getBoundingClientRect();
  return renderer.pitchAt(ev.clientY - rect.top);
}

// One finger plays. While it is down a second one changes nothing: a thumb resting on the
// edge of a phone must not move the note, nor end it when it lifts.
let finger = null;
canvas.addEventListener('pointerdown', (ev) => {
  if (screen !== 'game' || game.mode !== 'touch') return;
  ev.preventDefault();
  if (finger !== null && finger !== ev.pointerId && game.touch.on) return;
  finger = ev.pointerId;
  try {
    canvas.setPointerCapture(ev.pointerId);
  } catch {
    /* fine without capture */
  }
  game.setTouch(true, pointerMidi(ev));
});
canvas.addEventListener('pointermove', (ev) => {
  if (screen !== 'game' || game.mode !== 'touch' || !game.touch.on || ev.pointerId !== finger) return;
  game.setTouch(true, pointerMidi(ev));
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, (ev) => {
    if (ev.pointerId !== finger) return;
    finger = null;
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
    if (!ev.repeat) game.setTouch(true, Math.max(renderer.strip.lo, Math.min(renderer.strip.hi, Math.round(game.touch.midi) + step)));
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
    if (resuming) {
      // out of sight in the middle of "Resuming in 3": the flight stays paused
      stopCountdown();
      showSheet('#pause');
    }
    if (checking) hideSheets();
    releaseMic(); // nothing listens from a page that is not showing; resuming opens it again
  } else if (screen === 'game' && game.state !== 'done') {
    keepAwake(true);
  }
});
window.addEventListener('pagehide', releaseMic);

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
  store.best = Object.create(null); // no prototype, as in store.js: a song id reaches nothing but a score
  const saved = saveStore();
  renderMenu();
  toast(saved ? 'Best scores cleared.' : 'Best scores cleared for this visit. This browser is not letting the page save the change.', saved ? 4200 : 5200);
});
$('#btnCheck').addEventListener('click', openSoundCheck);
$('#btnCheckDone').addEventListener('click', () => {
  hideSheets();
  releaseMic();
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
loadImage(window.ZX_ATLAS || 'atlas.png')
  .then((img) => {
    sprites.atlasImg = img;
    sprites.px = 0; // force a redraw of the sprite sheet at the current size
    needLayout = true;
    renderer.W = 0;
  })
  .catch(() => toast('The scenery art could not be loaded; the game still works.'));

// Handles for the automated tests (tests/e2e). They are set only in a browser that says it is
// being driven by automation, so the page a visitor gets has none.
if (navigator.webdriver) window.__zx = { game, audio, mic, renderer, songs, settings, store, startSong, showMenu, diagnostics };
