// Takes the game's own guide notes out of a stretch of sound.
//
// A guide note is a few pure tones whose frequencies the game knows exactly (PING_SHAPE in
// audio.js). Whatever the speaker, the room and the microphone do to it on the way round, each
// of those tones comes back as a tone of the same frequency whose size and phase change
// slowly. So over one analysis window what is heard of a guide note is, very nearly,
//
//     for each tone:  a(t)·cos(wt) + b(t)·sin(wt),     a and b: low-degree polynomials in t
//
// and the best fit of that form (least squares) can be subtracted from what the microphone
// heard. What is left is the player, less whatever part of their sound sits on those very
// tones, and the noise of the room. A player in tune with the guide note loses the lowest
// partials of their sound that way and keeps the rest, which is enough to read the pitch from.
//
// What a polynomial cannot follow is a jump. While the very beginning of a guide note is
// inside the window a good part of the note is left over, so what is left is only to be trusted
// once the beginning has passed out of the window. `even` in the result is there to tell: what
// is left of a guide note is lopsided (it dies away as the note does, or sits where the jump
// was), what is left of somebody playing is not. See NotchRule below.
//
// And a room only delays and adds: it makes no new frequencies. Whatever could not be taken
// out of a guide note (the ring of the room, mostly) still sits at that note's own tones.
// Above the highest of them there is nothing of the note, bar what a speaker's distortion puts
// there, and that dies away with the note. Somebody playing reaches far higher than a guide
// note's few tones, so where what is left as a whole cannot be told from the guide notes, the
// part of it above their tones often can: see above().
//
// Pure module (no Web Audio), covered by tests/notch.test.mjs.

// Each note's part of the fit is worked out once and kept: the table of its tones across the
// window, and how those go with each other and with the tones of other notes. Taking a set of
// notes out of a window is then a few short sums.
export class ToneNotch {
  // size: samples in an analysis window.
  // opts.multiples: the tones of a note, as multiples of its frequency.
  // opts.degree: how freely a tone's size and phase may change across the window.
  // opts.notes: how many notes are kept ready.
  constructor(sampleRate, size, opts = {}) {
    this.sampleRate = sampleRate;
    this.size = size;
    this.multiples = opts.multiples ?? [1, 2, 3];
    this.degree = opts.degree ?? 2;
    this.keep = opts.notes ?? 24;
    this.max = opts.max ?? 3; // notes taken out at once
    this.top = Math.max(...this.multiples); // a note's highest tone, as a multiple
    const J = this.degree + 1;
    // Legendre polynomials over the window: they stay apart from each other, which keeps the
    // sums below well behaved.
    const poly = new Float32Array(J * size);
    for (let i = 0; i < size; i++) {
      const u = (2 * i) / (size - 1) - 1;
      let p0 = 1;
      let p1 = u;
      for (let j = 0; j < J; j++) {
        poly[j * size + i] = j === 0 ? 1 : p1;
        if (j >= 1) {
          const p2 = ((2 * j + 1) * u * p1 - j * p0) / (j + 1);
          p0 = p1;
          p1 = p2;
        }
      }
    }
    this._poly = poly;
    this._notes = new Map(); // frequency -> { key, cols, table, self }
    this._cross = new Map(); // "a|b" -> how the tables of two notes go together
    const cap = this.max * this.multiples.length * 2 * J;
    this._g = new Float64Array(cap * cap);
    this._rhs = new Float64Array(cap);
    this._set = { key: '', notes: [], cols: 0 };
    this.result = { left: 0, removed: 0, even: 1, by: new Float32Array(this.max) };
    this.upper = { cut: 0, rms: 0, even: 1 };
  }

  static key(freq) {
    return Math.round(freq * 100);
  }

  // The table of one note's tones: for each tone and each polynomial, a cosine and a sine.
  _note(freq) {
    const key = ToneNotch.key(freq);
    const notes = this._notes;
    let nt = notes.get(key);
    if (nt) {
      notes.delete(key); // used last: thrown away last
      notes.set(key, nt);
      return nt;
    }
    const n = this.size;
    const J = this.degree + 1;
    const poly = this._poly;
    const tones = this.multiples.map((m) => m * freq).filter((f) => f > 0 && f < this.sampleRate * 0.45);
    const cols = tones.length * 2 * J;
    const table = new Float32Array(cols * n);
    tones.forEach((f, k) => {
      const w = (2 * Math.PI * f) / this.sampleRate;
      const cw = Math.cos(w);
      const sw = Math.sin(w);
      let c = 1;
      let s = 0;
      const at = k * 2 * J * n;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < J; j++) {
          const p = poly[j * n + i];
          table[at + 2 * j * n + i] = p * c;
          table[at + (2 * j + 1) * n + i] = p * s;
        }
        const c2 = c * cw - s * sw;
        s = s * cw + c * sw;
        c = c2;
      }
    });
    nt = { key, cols, table, self: this._products(table, cols, table, cols, true) };
    notes.set(key, nt);
    if (notes.size > this.keep) {
      const old = notes.keys().next().value;
      notes.delete(old);
      for (const k of this._cross.keys()) if (k.startsWith(old + '|') || k.endsWith('|' + old)) this._cross.delete(k);
    }
    return nt;
  }

  // Every column of one table against every column of another.
  _products(a, ca, b, cb, same) {
    const n = this.size;
    const out = new Float64Array(ca * cb);
    for (let i = 0; i < ca; i++) {
      const ai = i * n;
      for (let j = same ? i : 0; j < cb; j++) {
        const bj = j * n;
        let s = 0;
        for (let k = 0; k < n; k++) s += a[ai + k] * b[bj + k];
        out[i * cb + j] = s;
        if (same) out[j * cb + i] = s;
      }
    }
    return out;
  }

  _pair(a, b) {
    const key = a.key + '|' + b.key;
    let x = this._cross.get(key);
    if (!x) {
      x = this._products(a.table, a.cols, b.table, b.cols, false);
      this._cross.set(key, x);
    }
    return x;
  }

  // Make ready for a set of notes (their frequencies in Hz). Taking them out of a window does
  // this by itself; it can be asked for ahead of time, when a note is scheduled, so that the
  // sums are not done while a picture is being drawn.
  prepare(freqs) {
    const keys = [];
    for (const f of freqs) {
      const k = ToneNotch.key(f);
      if (f > 0 && !keys.includes(k) && keys.length < this.max) keys.push(k);
    }
    keys.sort((a, b) => a - b);
    const key = keys.join('|');
    const set = this._set;
    if (set.key === key && set.notes.every((nt) => this._notes.get(nt.key) === nt)) return set;
    const list = keys.map((k) => this._note(k / 100));
    let cols = 0;
    for (const nt of list) cols += nt.cols;
    // the sums of every column with every other, from the kept parts
    const g = this._g;
    let ra = 0;
    for (let a = 0; a < list.length; a++) {
      let rb = 0;
      for (let b = 0; b <= a; b++) {
        const na = list[a];
        const nb = list[b];
        const blk = a === b ? na.self : this._pair(nb, na); // rows: nb's columns
        for (let i = 0; i < na.cols; i++) {
          for (let j = 0; j < nb.cols; j++) g[(ra + i) * cols + rb + j] = a === b ? blk[i * na.cols + j] : blk[j * na.cols + i];
        }
        rb += nb.cols;
      }
      ra += list[a].cols;
    }
    // Cholesky, in place (lower triangle). A little is added to the diagonal first, so that
    // tones too close together to tell apart (two notes sharing a tone, say) share the work
    // between them instead of upsetting the sums.
    for (let i = 0; i < cols; i++) g[i * cols + i] *= 1 + 1e-7;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j <= i; j++) {
        let s = g[i * cols + j];
        for (let k = 0; k < j; k++) s -= g[i * cols + k] * g[j * cols + k];
        g[i * cols + j] = i === j ? Math.sqrt(s > 1e-12 ? s : 1e-12) : s / g[j * cols + j];
      }
    }
    set.key = key;
    set.notes = list;
    set.cols = cols;
    return set;
  }

  // x: the window (size samples). freqs: the frequencies (Hz) of the notes to take out.
  // out: receives what is left (may not be x itself).
  // Returns the shared result:
  //   left: the level (RMS) of what is left; removed: the level of what was taken out;
  //   by[i]: the level of what was taken out as the tones of freqs[i];
  //   even: how evenly what is left is spread over the window, from 0 to 1: the quietest
  //         third of it over the loudest.
  remove(x, freqs, out) {
    const n = this.size;
    const res = this.result;
    const set = this.prepare(freqs);
    const cols = set.cols;
    const g = this._g;
    const c = this._rhs;
    let at = 0;
    for (const nt of set.notes) {
      const tb = nt.table;
      for (let a = 0; a < nt.cols; a++) {
        const o = a * n;
        let s = 0;
        for (let k = 0; k < n; k++) s += tb[o + k] * x[k];
        c[at++] = s;
      }
    }
    for (let i = 0; i < cols; i++) {
      let s = c[i];
      for (let k = 0; k < i; k++) s -= g[i * cols + k] * c[k];
      c[i] = s / g[i * cols + i];
    }
    for (let i = cols - 1; i >= 0; i--) {
      let s = c[i];
      for (let k = i + 1; k < cols; k++) s -= g[k * cols + i] * c[k];
      c[i] = s / g[i * cols + i];
    }
    out.set(x);
    at = 0;
    res.by.fill(0);
    for (const nt of set.notes) {
      const tb = nt.table;
      const nc = nt.cols;
      // how much this note's tones came to: its part of the fit, by itself
      let e = 0;
      for (let a = 0; a < nc; a++) {
        let t = 0;
        for (let b = 0; b < nc; b++) t += nt.self[a * nc + b] * c[at + b];
        e += c[at + a] * t;
      }
      const level = Math.sqrt(Math.max(0, e) / n);
      for (let i = 0; i < freqs.length && i < res.by.length; i++) if (ToneNotch.key(freqs[i]) === nt.key) res.by[i] = level;
      for (let a = 0; a < nc; a++) {
        const o = a * n;
        const v = c[at++];
        for (let k = 0; k < n; k++) out[k] -= v * tb[o + k];
      }
    }
    const third = Math.floor(n / 3);
    let all = 0;
    let lo = Infinity;
    let hi = 0;
    let left = 0;
    for (let k = 0; k < n; k++) all += x[k] * x[k];
    for (let p = 0; p < 3; p++) {
      const to = p === 2 ? n : (p + 1) * third;
      let s = 0;
      for (let k = p * third; k < to; k++) s += out[k] * out[k];
      left += s;
      const m = s / (to - p * third);
      if (m < lo) lo = m;
      if (m > hi) hi = m;
    }
    res.left = Math.sqrt(left / n);
    res.removed = Math.sqrt(Math.max(0, all - left) / n);
    res.even = hi > 0 ? Math.sqrt(lo / hi) : 1;
    return res;
  }

  // The part of what is left that lies above the tones that were taken out.
  //   src: what is left, as remove() gave it; freqs: the notes that were taken out
  //   dst: receives that part (may not be src itself)
  // Returns the shared { cut, rms, even }: where the part begins (Hz: half-way between the
  // highest tone taken out and where a next one would be), its level, and how evenly it is
  // spread over the window (as in remove()). Returns null where too little lies above: too
  // high a note for this sample rate.
  //
  // A pitch read from this part is the spacing of the partials in it. One partial alone reads
  // as its own frequency, which says nothing about the note: so a pitch at or above `cut` is
  // not to be believed.
  above(src, freqs, dst) {
    let top = 0;
    for (const f of freqs) if (f > top) top = f;
    const cut = (this.top + 0.5) * top;
    if (!(cut > 0) || cut > this.sampleRate * 0.2) return null;
    const n = this.size;
    // high-pass, fourth order (Butterworth): two second-order sections
    const w = (2 * Math.PI * cut) / this.sampleRate;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const qa = 1 + sw / (2 * 0.5412);
    const qb = 1 + sw / (2 * 1.3066);
    const a0 = (1 + cw) / 2 / qa;
    const a1 = (-2 * cw) / qa;
    const a2 = (2 - qa) / qa;
    const b0 = (1 + cw) / 2 / qb;
    const b1 = (-2 * cw) / qb;
    const b2 = (2 - qb) / qb;
    // The filter is run in over a stretch of the sound mirrored about its first sample, so
    // that it is settled by the time the window begins.
    const lead = Math.min(n - 1, LEAD);
    const first = src[0];
    let x1 = 2 * first - src[lead];
    let x2 = x1;
    let u1 = 0;
    let u2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let k = -lead; k < n; k++) {
      const x = k < 0 ? 2 * first - src[-k] : src[k];
      const u = a0 * (x - 2 * x1 + x2) - a1 * u1 - a2 * u2;
      const y = b0 * (u - 2 * u1 + u2) - b1 * y1 - b2 * y2;
      x2 = x1;
      x1 = x;
      u2 = u1;
      u1 = u;
      y2 = y1;
      y1 = y;
      if (k >= 0) dst[k] = y;
    }
    // Its level and its evenness are taken from just after the window's first moment: where
    // the mirrored stretch meets the sound, a loud low tone leaves a small mark.
    const from = Math.min(SKIP, n >> 3);
    const third = Math.floor((n - from) / 3);
    let lo = Infinity;
    let hi = 0;
    let all = 0;
    for (let p = 0; p < 3; p++) {
      const at = from + p * third;
      const to = p === 2 ? n : at + third;
      let s = 0;
      for (let k = at; k < to; k++) s += dst[k] * dst[k];
      all += s;
      const m = s / (to - at);
      if (m < lo) lo = m;
      if (m > hi) hi = m;
    }
    const res = this.upper;
    res.cut = cut;
    res.rms = Math.sqrt(all / (n - from));
    res.even = hi > 0 ? Math.sqrt(lo / hi) : 1;
    return res;
  }
}

const LEAD = 256; // samples the filter in above() is run in over
const SKIP = 96; // samples at the start of the window left out of its level

// When what is left after the guide notes have been taken out may be taken for the player.
//
// The guide notes must never move the ship by themselves, so what is left counts only if all
// of this holds:
//   - it has a clear pitch, and is as loud as any sound has to be to count;
//   - it is spread evenly over the window. What a guide note leaves behind is not: the speaker's
//     distortion and the ring of the speaker die away with the note or faster, and where a
//     note's beginning was the fit could not follow at all. Somebody playing stays;
//   - the sound was not clipped on its way in (a clipped guide note leaves a steady buzz at
//     its own pitch, which would pass for an even sound);
//   - it is well clear of what the guide notes leave behind in this room. That is measured
//     during the count-in (leftoverShares), as a share of what was taken out: little while a
//     note is fresh, more once only the ring of the room is left of it. Where the room rings
//     on, only a sound about as loud as the guide notes gets through this way;
//   - every guide note in it is as old as the count-in looked at one (firstLook): what a note
//     leaves sooner after its beginning than that was never seen, and is not guessed at. It is
//     the most a note ever leaves, where a speaker or a microphone is driven too hard.
// Where the sound as a whole fails, the part of it above the guide notes' tones is put to the
// same test (ToneNotch.above): the ring of a room leaves next to nothing there, so that part
// has its own, smaller, shares.
// Whatever fails both is left to the tracker exactly as before: held back as echo.
export class NotchRule {
  constructor(opts = {}) {
    this.margin = opts.margin ?? 3; // times what the guide notes leave: what a sound has to reach
    this.floor = opts.floor ?? 0.04; // a guide note is taken to leave at least this share of itself
    this.floorUpper = opts.floorUpper ?? 0.02; // and this, above its own tones
    this.even = opts.even ?? 0.7; // the quietest third of what is left, over the loudest
    this.clarity = opts.clarity ?? 0.8;
    this.crest = opts.crest ?? 1.3; // the window's loudest moment over its level
    this.shares = null; // as leftoverShares gives them; null: not measured
    this.upper = null; // the same for the part above the guide notes' tones
    this.from = 0; // how long after a note was heard the count-in first looked at what it leaves
  }

  // shares, upper: as leftoverShares gives them (null: they could not be measured).
  // from: how long after a note was heard the count-in first looked at what it leaves
  //       (seconds: see firstLook; Infinity if it never looked, and then nothing passes).
  set(shares, upper, from = 0) {
    this.shares = shares || null;
    this.upper = upper || null;
    this.from = from > 0 ? from : 0;
  }

  // What a guide note leaves of itself, as a share, `since` seconds after it was heard
  // (upper: above its own tones).
  shareAt(since, upper = false) {
    const sh = upper ? this.upper : this.shares;
    const floor = upper ? this.floorUpper : this.floor;
    if (!sh) return floor;
    const i = Math.floor((since - sh.from) / sh.step);
    const v = sh.list[i < 0 ? 0 : i >= sh.list.length ? sh.list.length - 1 : i];
    return v > floor ? v : floor;
  }

  // rest: { freq, rms, clarity, removed, even, crest, by } as MicInput.without() gives it, or
  //       (upper) MicInput.above().
  // need: how loud a sound has to be just now to count as playing.
  // since[i]: how long ago the i-th of the notes taken out was heard; n: how many there were.
  ok(rest, need, since, n, upper = false) {
    if (!(rest.freq > 0) || rest.clarity < this.clarity || rest.even < this.even || rest.crest < this.crest || rest.rms < need) return false;
    let left = 0; // what the guide notes may have left, as a power
    for (let i = 0; i < n; i++) {
      if (since[i] < this.from - 1e-9) return false; // sooner after a note than was ever looked at
      const v = this.shareAt(since[i], upper) * rest.by[i];
      left += v * v;
    }
    return rest.rms >= this.margin * Math.sqrt(left);
  }
}

// What taking a guide note out leaves behind, as a share of what was taken out, by how long
// ago the note was heard: measured during the count-in, when nobody is playing yet. (If
// somebody is, the shares come out large, and the rule above is the stricter for it.)
//   samples: [{ since, left, removed }]: for analyses after a count-in note, the time since
//            that note was heard, the level of what was left and of what was taken out
//   win: the window's length (s); ambient: the level of the room's own noise
//   opts.key: which figure of a sample is what was left ('left'; 'up' for the part above the
//            tones)
//   opts.lead: how long after a note has filled the window the looking begins (s). A count-in
//            that is clicked cannot be looked at until the click has died away (CLICK_LEAD,
//            which is what is taken if nothing is given): a click is noise, which cannot be
//            taken out, and it does not sound with the notes of the song.
//   opts.clear: how many times the room's noise there has to be of a note for it to be
//            measured against. Above the tones a note leaves so little that, measured against
//            a faint note, the noise of the room would be taken for it: there more is asked
//            (UPPER_CLEAR).
//   opts.loud: the level from which what is left is too much to pass over (0: not given).
//            The caller sets it a good way under what a sound needs to count as playing: a
//            note of the song can leave more than the count-in's note did. A note too faint
//            to be measured against by the rule above is measured against all the same where
//            what it left, less the noise, is that loud and no louder than the note: that is
//            no noise, and it is just what must not get through. (A microphone that cuts loud
//            sound off flat does this: a note cannot
//            come in louder than its ceiling, however little that is by the measure of the
//            room's noise, and a good part of a note cut off flat lies above its tones.)
// Returns { from, step, list }: list[i] is the share from `from + i * step` seconds after a
// note was heard: the most that was seen. Once a note is past its beginning a step is never
// less than the one before it: as a note dies away, more of what is taken out is the ring of
// the room, which cannot be followed as well. The beginning of a note (the steps that are
// over before a click would have died away, if there were one) is another matter. What is
// left of that is what a speaker or a microphone driven too hard makes of a loud note, which
// eases as the note dies away, so each of those steps holds what was seen in it and is not
// held against the rest of the note. After the last figure the last one holds. Returns null
// if nothing could be measured.
//
// A step that no analysis fell into was not seen at all. That happens where the pictures are
// further apart than a step is long (a device drawing 30 a second) and a beat of the tune is a
// whole number of pictures: every count-in note is then looked at at the same few moments
// after it. Such a step takes the more of what was seen on either side of it, the beginning
// included: what a note leaves changes smoothly once its first moments are past, so it lies
// between the two. (Before the count-in's first look there is no "either side": see
// firstLook.)
export const CLICK_LEAD = 0.035;
const CLEAR = 8;
export const SHARE_STEP = 0.02;
export const UPPER_CLEAR = 25;
export function leftoverShares(samples, win, ambient, opts = {}) {
  const key = opts.key ?? 'left';
  const from = win + (opts.lead ?? CLICK_LEAD);
  const enough = (opts.clear ?? CLEAR) * Math.max(ambient, 0.00075);
  const loud = opts.loud > 0 ? opts.loud : Infinity;
  const list = []; // the most seen in each step; -1: nothing that could be measured
  const looked = []; // whether an analysis fell into the step at all
  let some = false;
  for (const s of samples) {
    if (s.since < from) continue;
    const i = Math.floor((s.since - from) / SHARE_STEP);
    while (list.length <= i) {
      list.push(-1);
      looked.push(false);
    }
    looked[i] = true;
    const rest = Math.sqrt(Math.max(0, s[key] * s[key] - ambient * ambient));
    if (s.removed < enough && !(rest >= loud && s.removed >= rest)) continue;
    const v = rest / s.removed;
    if (v > list[i]) list[i] = v;
    some = true;
  }
  if (!some) return null;
  // the steps of a note's beginning: those that are over before a click would have died away
  const early = Math.max(0, Math.floor((CLICK_LEAD - (from - win)) / SHARE_STEP + 1e-9));
  // (if nothing was seen after them, nothing is known of the rest of the note: the last
  // figure holds from there on, and that must not be a figure of the beginning)
  while (list.length <= early) {
    list.push(list.length < early ? -1 : 0);
    looked.push(false);
  }
  // among them, a step that nothing fell into takes the more of what the nearest steps on
  // either side of it hold
  const seen = list.slice();
  for (let i = 0; i < early; i++) {
    if (seen[i] >= 0) continue;
    let a = i - 1;
    while (a >= 0 && seen[a] < 0) a--;
    let b = i + 1;
    while (b < seen.length && seen[b] < 0) b++;
    list[i] = Math.max(a >= 0 ? seen[a] : 0, b < seen.length ? seen[b] : 0);
  }
  // from there on, never less than earlier
  let most = 0;
  for (let i = early; i < list.length; i++) {
    if (list[i] > most) most = list[i];
    list[i] = most;
  }
  // and a step that nothing fell into at the very start of those takes the first figure there is
  let first = 0;
  for (let i = early; i < list.length && !(first > 0); i++) first = list[i];
  for (let i = early; i < list.length && list[i] <= 0; i++) list[i] = first;
  // a step that was not seen at all: the more of what was seen on either side of it (the
  // nearest steps in which something was measured, so the figure can come from further off
  // than the next step, and then errs on the high side)
  for (let i = early; i < list.length; i++) {
    if (looked[i]) continue;
    let a = i - 1;
    while (a >= 0 && seen[a] < 0) a--;
    let b = i + 1;
    while (b < seen.length && seen[b] < 0) b++;
    const v = Math.max(a >= 0 ? seen[a] : 0, b < seen.length ? seen[b] : 0);
    if (v > list[i]) list[i] = v;
  }
  return { from, step: SHARE_STEP, list };
}

// The soonest after a guide note was heard that the count-in looked at what the note leaves:
// the least `since` among the samples (as leftoverShares takes them) that is not under `from`
// (seconds; Infinity if there is none). In the song no reading is taken sooner after a guide
// note than that, less LOOK_SLACK for the pictures not falling to the very same moment twice.
// The count-in looks at a note once a picture. A device that draws few pictures a second
// looks late, and what a note leaves in the moments before its first look was never seen.
export const LOOK_SLACK = 0.001;
export function firstLook(samples, from) {
  let first = Infinity;
  for (const s of samples) if (s.since >= from && s.since < first) first = s.since;
  return first;
}
