// Which press plays, in Touch mode, and what the browser reported of the presses.
//
// The pitch strip is played one note at a time, like the ribbon it stands in for:
//   - the press that came last plays;
//   - when it lifts, a finger that is still down takes the note back (the newest of them), and
//     with none down the note ends.
// No press is ever ignored. Two fingers can walk from note to note, and nothing that rests on
// the screen can stand in the way of the finger that is playing now.
//
// Presses are known by an id (src/main.js makes one from the browser's own). What a browser
// reports is not always the whole story: a lift can go unreported when the browser, or the
// phone itself, takes a touch over for a gesture of its own. keep() is the cure: told which
// fingers the browser says are on the screen now, it forgets every press that is not among
// them, so a lift that was never reported cannot leave a note sounding for long.
//
// Pure module: no DOM.

import { midiToName } from './pitch.js';

export class Fingers {
  constructor() {
    this.list = []; // the presses that are down, oldest first: { id, midi }
  }

  // Is a note being played?
  get on() {
    return this.list.length > 0;
  }

  // The id of the press that plays; null with nothing down.
  get playing() {
    return this.list.length ? this.list[this.list.length - 1].id : null;
  }

  // The pitch it plays, as a MIDI number that may be fractional. null with nothing down, and
  // for a press whose place gives no pitch (the note then stays where it was).
  get midi() {
    return this.list.length ? this.list[this.list.length - 1].midi : null;
  }

  has(id) {
    return this.list.some((f) => f.id === id);
  }

  // A finger went down: it plays from now on.
  press(id, midi = null) {
    this.lift(id);
    this.list.push({ id, midi });
  }

  // A finger that is down moved. One the game has not heard of was down before anybody was
  // listening (the flight began under it), and is taken for a new press.
  slide(id, midi = null) {
    const f = this.list.find((x) => x.id === id);
    if (!f) this.press(id, midi);
    else if (midi !== null) f.midi = midi;
  }

  // A finger lifted. Returns whether it was one of the presses.
  lift(id) {
    const i = this.list.findIndex((f) => f.id === id);
    if (i < 0) return false;
    this.list.splice(i, 1);
    return true;
  }

  // The fingers that are on the screen now, by the browser's own list: every press whose id
  // begins with `family` and is not among them has lifted without a word. Returns the ids
  // that were forgotten.
  keep(down, family = '') {
    const alive = down instanceof Set ? down : new Set(down);
    const gone = [];
    this.list = this.list.filter((f) => {
      if (!f.id.startsWith(family) || alive.has(f.id)) return true;
      gone.push(f.id);
      return false;
    });
    return gone;
  }

  clear() {
    this.list.length = 0;
  }
}

// ---- for the flight report ---------------------------------------------------------------

// "C4+12": the nearest note and how many cents off it.
function pitchText(midi) {
  if (typeof midi !== 'number' || !Number.isFinite(midi)) return '–';
  const near = Math.round(midi);
  const c = Math.round((midi - near) * 100);
  return `${midiToName(near)}${c === 0 ? '' : c > 0 ? `+${c}` : c}`;
}

// What the browser reported of the presses during a flight: how many events of each kind, and
// the last of them one by one. Where a finger is, and when: nothing else. Like the rest of
// the flight report it is held in memory for the last flight only.
export class InputLog {
  constructor(max = 40) {
    this.max = max;
    this.start(0);
  }

  // A new flight. t0: the page's clock (ms) at its start.
  start(t0) {
    this.t0 = t0;
    this.counts = new Map();
    this.last = [];
  }

  // t: the page's clock (ms). kind: the event's name. id: the press it is about ('' for none).
  // y: its height on the screen in CSS pixels (NaN: none). midi: the pitch there (null: none).
  // down: how many presses are down after it. playing: the id of the one that plays (null: none).
  add(t, kind, id, y, midi, down, playing) {
    this.counts.set(kind, (this.counts.get(kind) || 0) + 1);
    const prev = this.last[this.last.length - 1];
    // a slide is many events: the newest stands for the run of them
    if (prev && /move$/.test(kind) && prev.kind === kind && prev.id === id) {
      Object.assign(prev, { t, y, midi, down, playing, times: prev.times + 1 });
      return;
    }
    this.last.push({ t, kind, id, y, midi, down, playing, times: 1 });
    if (this.last.length > this.max) this.last.shift();
  }

  // The lines for the report.
  lines() {
    const out = [];
    const counts = [...this.counts.entries()].map(([k, n]) => `${k} ${n}`);
    out.push(`events: ${counts.length ? counts.join(', ') : 'none (the browser reported no press at all)'}`);
    if (!this.last.length) return out;
    out.push('the last of them (seconds into the flight, event, press, height in px, pitch, presses down, the one playing):');
    for (const e of this.last) {
      const what = e.times > 1 ? `${e.kind} ×${e.times}` : e.kind;
      const at = Number.isFinite(e.y) ? String(Math.round(e.y)) : '–';
      out.push(`  ${((e.t - this.t0) / 1000).toFixed(2).padStart(7)} ${what.padEnd(18)} ${String(e.id || '–').padEnd(5)} ${at.padStart(4)} ${pitchText(e.midi).padEnd(7)} ${e.down} ${e.playing || '–'}`);
    }
    return out;
  }
}
