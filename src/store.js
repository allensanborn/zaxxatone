// What the game keeps in the browser's storage, and the check it gets on the way back in.
//
// Storage belongs to the address, not to the page: every page served from the same origin
// can read and write it (on GitHub Pages, every project site of the same owner), and it
// outlives versions of the game. So what comes out of it is outside input like any other.
// cleanStore() lets through only values of the expected kind and size, puts the default in
// place of anything else, and never throws.
//
// Pure module, covered by tests/store.test.mjs and tests/properties.test.js.

import { TUNE_LIMITS, songFromNotes } from './songs.js';
import { TOLERANCES } from './scoring.js';
import { STRIP_SIDES } from './strip.js';

export const STORE_KEY = 'zaxxatone:v1';
// Keys from the game's earlier names. Read only while nothing is kept under STORE_KEY yet.
export const OLD_STORE_KEYS = ['pitch-pilot:v1'];

export const MAX_OWN = 30; // tunes added from MIDI files
const MAX_BEST = 200; // songs with a best score

export const DEFAULT_SETTINGS = { mode: 'touch', speed: 1, tol: 'normal', guide: 'ping', guideVol: 0.7, metronome: false, anchor: 'centre', strip: 'left', offsetMs: 0 };
const MODES = ['mic', 'touch', 'listen'];
const GUIDES = ['ping', 'hold', 'off'];
const ANCHORS = ['centre', 'left'];
const SCORED_MODES = ['mic', 'touch'];

const SONG_ID = /^[a-z0-9][a-z0-9-]{0,39}$/; // any song the game has or had
const OWN_ID = /^my-[a-z0-9]{1,24}$/; // a tune added from a MIDI file

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
const within = (v, lo, hi, fallback) => (isNum(v) ? clamp(v, lo, hi) : fallback);

// A name as typed or as stored: no control characters, no line breaks, not too long.
export function cleanTitle(text) {
  if (typeof text !== 'string') return 'My tune';
  const t = Array.from(text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim())
    .slice(0, TUNE_LIMITS.title)
    .join('')
    .trim();
  return t || 'My tune';
}

function cleanSettings(s, defaults) {
  if (!isObj(s)) return { ...defaults };
  return {
    mode: oneOf(s.mode, MODES, defaults.mode),
    speed: within(s.speed, 0.5, 1, defaults.speed),
    tol: oneOf(
      s.tol,
      TOLERANCES.map((t) => t.id),
      defaults.tol,
    ),
    guide: oneOf(s.guide, GUIDES, defaults.guide),
    guideVol: within(s.guideVol, 0, 1, defaults.guideVol),
    metronome: typeof s.metronome === 'boolean' ? s.metronome : defaults.metronome,
    anchor: oneOf(s.anchor, ANCHORS, defaults.anchor),
    strip: oneOf(s.strip, STRIP_SIDES, defaults.strip),
    offsetMs: Math.round(within(s.offsetMs, -250, 250, defaults.offsetMs)),
  };
}

// Best scores: { [song id]: { mic?: { acc, stars }, touch?: { acc, stars } } }. The object has
// no prototype, so a song id can never reach anything but a score.
function cleanBest(b) {
  const out = Object.create(null);
  if (!isObj(b)) return out;
  let kept = 0;
  for (const id of Object.keys(b)) {
    if (kept >= MAX_BEST) break;
    const rec = b[id];
    if (!SONG_ID.test(id) || !isObj(rec)) continue;
    const entry = {};
    for (const mode of SCORED_MODES) {
      const r = rec[mode];
      if (isObj(r) && isNum(r.acc) && Number.isInteger(r.stars) && r.stars >= 0 && r.stars <= 3) {
        entry[mode] = { acc: clamp(r.acc, 0, 1), stars: r.stars };
      }
    }
    if (entry.mic || entry.touch) {
      out[id] = entry;
      kept++;
    }
  }
  return out;
}

// A tune as stored: { id, title, bpm, beatsPerBar, pickup, n: [[midi, beat, dur], ...] }.
// The notes are the tune, so one bad note drops it; the rest is put right where it is off.
function cleanTune(c, taken) {
  if (!isObj(c) || typeof c.id !== 'string' || !OWN_ID.test(c.id) || taken.has(c.id)) return null;
  if (!Array.isArray(c.n) || !c.n.length || c.n.length > TUNE_LIMITS.notes) return null;
  const n = [];
  let before = -1;
  for (const t of c.n) {
    if (!Array.isArray(t) || t.length !== 3) return null;
    const [midi, beat, dur] = t;
    if (!Number.isInteger(midi) || midi < 0 || midi > 127 || !isNum(beat) || !isNum(dur)) return null;
    if (beat < 0 || !(beat > before) || !(dur > 0) || beat + dur > TUNE_LIMITS.beats + 1e-6) return null;
    n.push([midi, beat, dur]);
    before = beat;
  }
  const beatsPerBar = isNum(c.beatsPerBar) && c.beatsPerBar >= 1 && c.beatsPerBar <= TUNE_LIMITS.maxBeatsPerBar ? c.beatsPerBar : 4;
  return {
    id: c.id,
    title: cleanTitle(c.title),
    bpm: Math.round(within(c.bpm, TUNE_LIMITS.minBpm, TUNE_LIMITS.maxBpm, 120)),
    beatsPerBar,
    pickup: isNum(c.pickup) && c.pickup >= 0 && c.pickup < beatsPerBar ? c.pickup : 0,
    n,
  };
}

// A tune from the MIDI reader (melodyFromPart) in the form it is stored in.
export function tuneToStored(id, title, tune) {
  return {
    id,
    title: cleanTitle(title),
    bpm: tune.bpm,
    beatsPerBar: tune.beatsPerBar,
    pickup: tune.pickup,
    n: tune.notes.map((n) => [n.midi, Math.round(n.beat * 1000) / 1000, Math.round(n.dur * 1000) / 1000]),
  };
}

// A stored tune as a song the game can fly. Throws if it does not make one.
export function storedToSong(c) {
  return songFromNotes(
    { id: c.id, title: c.title, by: 'Imported from a MIDI file', level: 3, bpm: c.bpm, beatsPerBar: c.beatsPerBar, pickup: c.pickup },
    c.n.map(([midi, beat, dur]) => ({ midi, beat, dur })),
  );
}

// raw: whatever JSON.parse made of the stored text, or null. defaults: settings to use where
// none are stored (the caller knows whether there is a microphone to default to).
// Returns { settings, best, custom }, all of it safe to use as is.
export function cleanStore(raw, defaults = {}) {
  const src = isObj(raw) ? raw : {};
  const custom = [];
  const taken = new Set();
  if (Array.isArray(src.custom)) {
    for (const c of src.custom) {
      if (custom.length >= MAX_OWN) break;
      const tune = cleanTune(c, taken);
      if (tune) {
        custom.push(tune);
        taken.add(tune.id);
      }
    }
  }
  return {
    settings: cleanSettings(src.settings, cleanSettings(defaults, DEFAULT_SETTINGS)),
    best: cleanBest(src.best),
    custom,
  };
}
