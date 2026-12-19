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
import { gateFor } from './tracker.js';
import { flightReport } from './report.js';
import { Fingers, InputLog } from './fingers.js';
import { setUpApp, appLines } from './app.js';
import { Duet, Heard, TONE_LEN, TONE_EDGE } from './duet.js';
import { STORE_KEY, OLD_STORE_KEYS, MAX_OWN, cleanStore, cleanTitle, tuneToStored, storedToSong } from './store.js';

// The build writes the version in (and the commit it was built from); run from source there is none.
/* global ZX_VERSION */
const VERSION = typeof ZX_VERSION === 'string' ? ZX_VERSION : 'from source';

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
let toldLoud = false;
// A guide note this loud in the microphone (RMS, full scale = 1) is in the way of the player.
const LOUD_ECHO = 0.15;
let resumeTimer = 0;
// A duet (see duet.js): which part this device takes ('' for none, 'lead' or 'follow'), chosen
// on the menu and kept only while the page is open; the duet being lined up, if any; and what
// the last one came to, for the flight report.
let duetRole = '';
let duo = null;
let duetNote = '';
const DUET_HELP = {
  lead: 'Tap a song. This device ticks until the other one answers, then counts you both in. On the other device: Touch, Join a duet, and the same song at the same speed. Keep the two near each other with the volume up, and no headphones.',
  follow: 'Tap the same song as the other player, at the same speed. This device listens for the other one’s ticks, answers them, and starts with it. Keep the two near each other with the volume up, and no headphones.',
};
// The duet is on trial: it is offered only on a page opened with ?duet in its address.
const duetOffered = (() => {
  try {
    return new URLSearchParams(location.search).has('duet');
  } catch {
    return false;
  }
})();
// Between the last tick of the countdown and the tune: the microphone is let go, and the
// device's sound given time to settle (a phone plays more quietly, and through another path,
// while its microphone is open). The same on both devices.
const DUET_SETTLE = 2; // s
const DUET_WAIT = 90; // s: how long one device waits for the other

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
  const duet = duetOn();
  $('#duetRow').hidden = !(duetOffered && mode === 'touch' && micLikely);
  for (const b of document.querySelectorAll('#duetRoles button')) b.setAttribute('aria-pressed', b.dataset.duet === (duet ? duetRole : '') ? 'true' : 'false');
  $('#duetHelp').hidden = !duet;
  $('#duetHelp').textContent = duet ? DUET_HELP[duetRole] : '';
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
  duo = null;
  game.stop();
  fingers.clear();
  releaseMic();
  keepAwake(false);
  stopCountdown();
  screen = 'menu';
  current = null;
  $('#menu').hidden = false;
  $('#hud').hidden = true;
  $('#pill').hidden = true;
  hideSheets();
  renderMenu();
}

function hideSheets() {
  reportFrom = null;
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

// A duet is flown in Touch mode, by a device that can listen.
const duetOn = () => duetOffered && !!duetRole && settings.mode === 'touch' && micLikely;

// A tap on a song: fly it, or line up with the other device first.
function fly(song) {
  if (duetOn()) startDuet(song);
  else startSong(song);
}

async function startDuet(song) {
  clearTimeout(micIdleTimer);
  duo = null;
  try {
    await audio.unlock();
    await mic.start();
  } catch (err) {
    if (err.code !== 'cancelled') showProblem('Duet', `${err.message || 'The microphone could not be started.'} A duet needs the microphone, to hear the other device’s ticks.`, null, false);
    return;
  }
  if (document.hidden) {
    releaseMic();
    return;
  }
  const ctx = audio.ctx;
  showSheet('#duet');
  keepAwake(true);
  $('#duetTitle').textContent = `Duet: ${song.title}`;
  $('#duetText').textContent = '';
  $('#duetCount').textContent = '';
  duo = { song, role: duetRole, duet: new Duet(duetRole, ctx.sampleRate, ctx.currentTime), clock: new Heard(ctx.sampleRate), since: ctx.currentTime, said: '', aheads: [], going: 0, after: undefined };
}

function endDuet(message) {
  duo = null;
  releaseMic();
  keepAwake(false);
  if (message) showProblem('Duet', message, null, false);
  else hideSheets();
}

// Every picture while two devices line up: what the microphone heard goes to the duet, the
// tones it asks for are played, and the sheet says where things stand.
function updateDuet() {
  const d = duo;
  const now = audio.ctx.currentTime;
  // How far the audio clock is ahead of the page's. Read from a page the audio clock stands
  // still between its steps, so the largest of the last readings is the nearest to the truth.
  const ahead = now - performance.now() / 1000;
  if (d.going) {
    if (performance.now() >= d.going) d.after = d.after === undefined ? ahead : Math.max(d.after, ahead);
    return; // lined up: waiting for the moment (see duetGo)
  }
  d.aheads.push(ahead);
  if (d.aheads.length > 45) d.aheads.shift();
  const buf = mic.wide();
  if (!buf || mic.lost) {
    endDuet('The microphone stopped. Check that nothing else is using it, then try again.');
    return;
  }
  const duet = d.duet;
  duet.hear(buf, d.clock.next(buf, now), d.clock.t);
  for (const tone of duet.tones(now)) audio.tone(tone.hz, tone.at, TONE_LEN, TONE_EDGE);
  const s = duet.state;
  const waited = now - d.since;
  const own = duet.loopKnown ? `${Math.round(duet.loop * 1000)} ms, measured, at level ${duet.level.toFixed(3)}` : 'not heard';
  duetNote = `duet: ${d.role === 'lead' ? 'started here' : 'joined here'}; this device's sound, out and in again: ${own}; ticks of the other device heard: ${duet.heard}${d.role === 'lead' && duet.heard ? `; its last one ${Math.round(Math.abs(duet.offBy) * 1000)} ms off the half-way point` : ''}`;
  if (s === 'go') {
    duetGo(d, duet.startAt);
    return;
  }
  if (s === 'lost') {
    endDuet('The countdown was not heard clearly. Bring the two devices closer, turn both up, and start again.');
    return;
  }
  if (s === 'checking' && waited > DUET_WAIT) {
    endDuet('This device could not hear its own ticks, so it cannot line up with another. Turn its volume up, unplug headphones, and try again.');
    return;
  }
  if (s !== 'counting' && waited > DUET_WAIT) {
    endDuet(d.role === 'lead' ? 'The other device did not answer. On it, choose Touch, Join a duet and the same song; keep the two close, with the volume up.' : 'The other device’s ticks were not heard. On it, choose Touch, Start a duet and the same song; keep the two close, with the volume up.');
    return;
  }
  const speed = `${Math.round(settings.speed * 100)}%`;
  let text;
  if (s === 'checking') text = duet.unheard ? 'Turn the volume up. This device cannot hear its own ticks yet, and has to before the two can line up. (Headphones have to be unplugged.)' : 'Checking that this device can hear itself…';
  else if (s === 'ticking') text = duet.heard ? 'The other device is answering. Lining up…' : `Ticking. On the other device: Touch, Join a duet, then this song at ${speed} speed.`;
  else if (s === 'listening') text = duet.heard ? 'Hearing ticks. Finding the beat…' : `Listening for the other device’s ticks. On it: Touch, Start a duet, then this song at ${speed} speed.`;
  else if (s === 'answering') text = 'Found the beat, and answering. The other device starts the countdown.';
  else text = 'In step. Get ready…';
  if (text !== d.said) $('#duetText').textContent = d.said = text;
  const count = s === 'counting' && duet.left > 0 ? String(duet.left) : '';
  if ($('#duetCount').textContent !== count) $('#duetCount').textContent = count;
}

// How late the device says its sound is (s), or NaN if it does not say.
function saidLatency() {
  const v = audio.ctx.outputLatency;
  return v > 0.001 && v < 1 ? v : NaN;
}

// The two are lined up: the tune begins DUET_SETTLE after the moment agreed (the same wait on
// both). The microphone has done its work and is let go at once, so that the flight is played
// at the device's full volume. Letting go can stop a phone's sound for a moment and change how
// late it is, so the moment is carried across on the page's own clock, which nothing stops,
// and moved by the change in the lateness the device reports, if it reports one.
function duetGo(d, startAt) {
  d.going = performance.now() + 500; // from then the clocks are compared afresh
  const wallStart = startAt + DUET_SETTLE - Math.max(...d.aheads); // on the page's clock
  const before = saidLatency();
  releaseMic();
  $('#duetText').textContent = 'In step. Starting…';
  $('#duetCount').textContent = '';
  setTimeout(async () => {
    if (duo !== d) return; // cancelled meanwhile
    try {
      await audio.unlock();
    } catch {
      /* startSong says so */
    }
    if (duo !== d) return;
    duo = null;
    const after = saidLatency();
    const shift = Math.abs(before - after) < 0.3 ? before - after : 0;
    duetNote += `; sound said to be ${Math.round(before * 1000)} ms late with the microphone open and ${Math.round(after * 1000)} without`;
    const ahead = d.after === undefined ? audio.ctx.currentTime - performance.now() / 1000 : d.after;
    startSong(d.song, 'touch', wallStart + ahead + shift);
  }, (DUET_SETTLE - 0.9) * 1000);
}

// at: the moment (audio clock) agreed with another device for the first sound of the count-in
// (a duet).
async function startSong(song, modeOverride, at = 0) {
  const mode = modeOverride || settings.mode;
  if (!at) duetNote = '';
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
  $('#hudTitle').textContent = at ? `Duet · ${song.title}` : song.title;
  keepAwake(true);
  doneAt = 0;
  game.touch.on = false;
  game.touch.midi = song.minMidi; // where the touch / keyboard instrument starts
  held.clear();
  fingers.clear(); // a finger still down from before plays again as soon as it moves
  inputLog.start(performance.now());
  game.start(song, {
    mode,
    speed: settings.speed,
    tolCents: tolCents(),
    guide: settings.guide,
    guideVol: settings.guideVol,
    metronome: settings.metronome,
    offsetMs: settings.offsetMs,
    at,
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
  } else if (type === 'resume') {
    applyFingers(); // the note of a finger that is still down sounds again; one that lifted meanwhile is over
  } else if (type === 'echo') {
    if (data.switchedGuide) toast('The guide sound is reaching the microphone, so it is using short pings for this run. Sustained guide needs headphones.', 6000);
    else if (data.state === 'echo' && data.peak >= LOUD_ECHO && !toldLoud) {
      // While a guide note is that loud in the microphone, the player cannot be told from it.
      toldLoud = toldEcho = true;
      toast('The speakers are loud in the microphone, so the ship can be late to each new note. Turning the volume down a little, or headphones, helps.', 7000);
    } else if (data.state === 'echo' && !toldEcho) {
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
  $('#btnAgain').onclick = () => fly(song);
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

// ---- the flight report ---------------------------------------------------------------

// The last flight as numbers (src/report.js), for a player to copy and pass on. It is put
// together when asked for, shown, and copied only at the press of the button.
let reportFrom = null; // the sheet the report was opened from, to go back to

function flightReportText() {
  const song = game.song;
  if (!song || !game.log) return '';
  const o = game.opts;
  return flightReport(game.log, {
    version: VERSION,
    agent: navigator.userAgent,
    song,
    mode: game.mode,
    speed: o.speed,
    bpm: song.bpm * o.speed,
    spb: game.spb,
    settings: `guide ${o.guide} at ${Math.round(o.guideVol * 100)}%, in tune within ${o.tolCents} cents, timing offset ${o.offsetMs} ms, metronome ${o.metronome ? 'on' : 'off'}`,
    lines: diagnostics().split('\n').concat(duetNote ? [duetNote] : []),
    echo: game.echo,
    pips: game.shortGuide,
    results: game.results,
    clock: audio.clock,
    input: game.mode === 'touch' ? inputLines() : null,
    cleaned: game.cleaned,
    sound: game.sound,
  });
}

// How the presses of the last flight reached the game: which kind of event they came by, where
// the scene and the strip stood on the screen, and what the browser reported (see fingers.js).
function inputLines() {
  const px = (v) => Math.round(v);
  const lines = [`touch input: ${touchEvents ? 'fingers by touch events, mouse and pen by pointer events' : 'by pointer events (this browser has no touch events)'}`];
  const rect = canvas.getBoundingClientRect();
  const i = renderer.insets;
  lines.push(
    `screen: window ${window.innerWidth}×${window.innerHeight}, scene ${px(rect.width)}×${px(rect.height)} at ${px(rect.left)},${px(rect.top)}, ` +
      `pixel ratio ${Number((window.devicePixelRatio || 1).toFixed(2))} (drawn at ${renderer.dpr}), kept clear at the edges: top ${px(i.top)}, right ${px(i.right)}, bottom ${px(i.bottom)}, left ${px(i.left)}`,
  );
  const vv = window.visualViewport;
  if (vv) lines.push(`view: ${px(vv.width)}×${px(vv.height)} at ${px(vv.offsetLeft)},${px(vv.offsetTop)}, zoom ${Number(vv.scale.toFixed(2))}`);
  const s = renderer.stripRect();
  lines.push(
    s
      ? `pitch strip: at the ${renderer.stripSide} edge, across ${px(s.x)} to ${px(s.x + s.w)}, down ${px(s.y)} to ${px(s.y + s.h)}, ${midiToName(renderer.strip.lo)} to ${midiToName(renderer.strip.hi)}`
      : 'pitch strip: none (no room for one): the height of a press is the height of the ship',
  );
  return lines.concat(inputLog.lines());
}

function openReport(from) {
  const text = flightReportText();
  if (!text) return;
  showSheet('#report');
  reportFrom = from;
  const box = $('#reportText');
  box.value = text;
  box.scrollTop = 0;
}

function closeReport() {
  const back = reportFrom;
  hideSheets();
  if (back) showSheet(back);
}

async function copyReport() {
  const box = $('#reportText');
  let done = false;
  try {
    await navigator.clipboard.writeText(box.value);
    done = true;
  } catch {
    // no clipboard for this page (an old browser, a viewer's frame): the older way
    try {
      box.focus();
      box.select();
      done = document.execCommand('copy');
    } catch {
      done = false;
    }
  }
  toast(done ? 'Flight report copied.' : 'This page is not allowed to copy. Select the text and copy it by hand.', done ? 3000 : 6000);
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
const checkLevels = []; // the last few seconds of loudness, to tell the room's noise from playing
function updateSoundCheck(t) {
  const r = mic.read(audio.now(t));
  if (!r.fresh) return;
  checkSmooth += (Math.min(1, r.rms / 0.12) - checkSmooth) * 0.3;
  $('#checkLevel').style.transform = `scaleX(${Math.max(0.02, Math.sqrt(checkSmooth)).toFixed(3)})`;
  // A note shows here if a flight would hear it: the same measure of loudness, set by the
  // noise of the room (taken as the quietest stretch of the last few seconds).
  checkLevels.push(r.fast);
  if (checkLevels.length > 240) checkLevels.shift();
  const quiet = checkLevels.slice().sort((a, b) => a - b)[Math.floor(checkLevels.length * 0.15)];
  const need = gateFor(quiet);
  if (r.freq > 0 && r.rms > need) {
    checkNote = r.midi;
    checkHold = performance.now();
  } else if (performance.now() - checkHold > 600) {
    checkNote = null;
  }
  const name = $('#checkNote');
  const cents = $('#checkCents');
  if (checkNote === null) {
    name.textContent = '–';
    cents.textContent = r.rms > need ? 'sound, but no clear pitch' : r.freq > 0 && r.rms > need * 0.4 ? 'too quiet to count: come closer' : 'play a note';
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
  const lines = [`version: ${VERSION}`];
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
  const room = game.room;
  if (room) lines.push(`room noise: ${room.ambient.toFixed(4)}; a note has to reach ${room.gate.toFixed(4)}`);
  lines.push(`embedded: ${embedded}, mic allowed by page policy: ${micLikely}`);
  lines.push(...appLines());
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
    game.update(ms);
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
    if (checking) updateSoundCheck(t);
    if (duo) updateDuet();
  }
  renderer.draw(f);
}

// ---- input ------------------------------------------------------------------------

// Touch mode's instrument. Which press plays is fingers.js's business; where the presses come
// from is settled here.
//
// Fingers are read from touch events wherever the browser has them, and the mouse and the pen
// from pointer events. Touch events are the older of the two and the ones an iPhone can be
// relied on for. Every one of them lists the fingers that are on the screen, so a lift the
// browser never reported is found out at the next event. And refusing their default action
// keeps the browser's own gestures off the press: scrolling, zooming, selecting text, the
// swipe from the edge of the screen back to the page before. (The strip stands at that edge.)
// Pointer events can do neither: once the browser takes a touch for a gesture of its own they
// only say that it is gone.
const fingers = new Fingers();
const inputLog = new InputLog();
const held = new Set(); // the keys of the keyboard instrument that are down
const touchEvents = 'ontouchstart' in window;
const touchFlight = () => screen === 'game' && game.mode === 'touch';

// What a press plays: the pitch at its height on the pitch strip, wherever across the screen it is.
function pitchAtY(clientY) {
  const rect = canvas.getBoundingClientRect();
  return renderer.pitchAt(clientY - rect.top);
}

// Sound what the fingers say. (A key that is held keeps the note when the last finger lifts.)
function applyFingers() {
  if (!touchFlight()) return;
  if (fingers.on) game.setTouch(true, fingers.midi);
  else game.setTouch(held.size > 0);
}

function noteInput(kind, id = '', y = NaN, midi = null) {
  inputLog.add(performance.now(), kind, id, y, midi, fingers.list.length, fingers.playing);
}

// Every press is over: the page lost the screen, or a flight is starting or going on.
function dropFingers(why) {
  if (!fingers.on) return;
  fingers.clear();
  noteInput(why);
  applyFingers();
}

function onTouch(ev) {
  if (!touchFlight()) return;
  if (ev.cancelable) ev.preventDefault(); // the press is the instrument's, not the browser's
  // (the lists are gone through by number: not every browser lets a list of touches be looped over)
  for (let i = 0; i < ev.changedTouches.length; i++) {
    const t = ev.changedTouches[i];
    const id = `t${t.identifier}`;
    let midi = null;
    if (ev.type === 'touchstart') fingers.press(id, (midi = pitchAtY(t.clientY)));
    else if (ev.type === 'touchmove') fingers.slide(id, (midi = pitchAtY(t.clientY)));
    else fingers.lift(id);
    noteInput(ev.type, id, t.clientY, midi);
  }
  // the browser's own list of the fingers on the screen: a press that is not on it has lifted
  const down = new Set();
  for (let i = 0; i < ev.touches.length; i++) down.add(`t${ev.touches[i].identifier}`);
  for (const id of fingers.keep(down, 't')) noteInput('lift not reported', id);
  applyFingers();
}
for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) canvas.addEventListener(type, onTouch, { passive: false });

// The mouse and the pen; fingers too, in a browser that has no touch events.
const byPointer = (ev) => !(touchEvents && ev.pointerType === 'touch');
canvas.addEventListener('pointerdown', (ev) => {
  if (!touchFlight() || !byPointer(ev)) return;
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  ev.preventDefault();
  if (ev.pointerType !== 'touch') {
    // a touch stays with the place it began at by itself; the mouse has to be held on to
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      /* fine without capture */
    }
  }
  const id = `p${ev.pointerId}`;
  const midi = pitchAtY(ev.clientY);
  fingers.press(id, midi);
  noteInput(ev.type, id, ev.clientY, midi);
  applyFingers();
});
canvas.addEventListener('pointermove', (ev) => {
  const id = `p${ev.pointerId}`;
  if (!touchFlight() || !byPointer(ev) || !fingers.has(id)) return;
  // moving with no button down: it was let go somewhere the page never heard of
  const midi = ev.buttons === 0 ? null : pitchAtY(ev.clientY);
  if (ev.buttons === 0) fingers.lift(id);
  else fingers.slide(id, midi);
  noteInput(ev.buttons === 0 ? 'lift not reported' : ev.type, id, ev.clientY, midi);
  applyFingers();
});
for (const type of ['pointerup', 'pointercancel']) {
  canvas.addEventListener(type, (ev) => {
    const id = `p${ev.pointerId}`;
    if (!byPointer(ev) || !fingers.lift(id)) return;
    noteInput(ev.type, id, ev.clientY);
    applyFingers();
  });
}
window.addEventListener('blur', () => dropFingers('window lost focus'));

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
  if (held.size === 0 && game.mode === 'touch' && !fingers.on) game.setTouch(false);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    dropFingers('page hidden'); // no lift is reported to a page that is out of sight
    if (screen === 'game' && (game.state === 'countin' || game.state === 'playing')) game.pause('hidden');
    if (resuming) {
      // out of sight in the middle of "Resuming in 3": the flight stays paused
      stopCountdown();
      showSheet('#pause');
    }
    if (checking) hideSheets();
    if (duo) endDuet(''); // the ticks stop with the pictures: the two start again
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
  if (song) fly(song);
});

$('#duetRoles').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-duet]');
  if (!b) return;
  duetRole = b.dataset.duet;
  renderMenu();
});
$('#duetCancel').addEventListener('click', () => endDuet(''));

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
  $('#btnReportMenu').hidden = !game.log;
});
for (const b of document.querySelectorAll('.openReport')) {
  b.addEventListener('click', () => {
    const sheet = b.closest('.sheet');
    openReport(sheet ? `#${sheet.id}` : null);
  });
}
$('#btnCopyReport').addEventListener('click', copyReport);
$('#btnReportDone').addEventListener('click', closeReport);

// ---- boot -------------------------------------------------------------------------

setUpApp({ row: $('#installRow'), button: $('#btnInstall'), help: $('#installHelp') });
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
if (navigator.webdriver) window.__zx = { game, audio, mic, renderer, songs, settings, store, startSong, showMenu, duetState: () => (duo ? duo.duet : null), diagnostics, flightReportText, fingers, inputLog };
