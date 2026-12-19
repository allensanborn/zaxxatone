// Sound in: microphone capture and per-frame pitch analysis.
//
// The microphone is never routed to the speakers, never recorded and never sent
// anywhere: it feeds an analyser, and only two numbers read from it are used, the
// pitch and how loud it was. (The flight report, src/report.js, keeps those numbers
// for the last flight, in memory, and shows them when asked.) It is opened when
// asked and closed again with stop(); the page (src/main.js) holds it only while
// something is listening. Browser voice processing (echo cancellation,
// noise suppression, auto gain) is switched off where the browser allows it: those
// filters are built for speech and will mangle or mute a held instrument note.

import { PitchDetector, windowSizeFor } from './pitch.js';
import { setAudioSession, PING_SHAPE } from './audio.js';
import { ToneNotch } from './notch.js';

export class MicError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // 'unsupported' | 'blocked' | 'denied' | 'nodevice' | 'failed' | 'cancelled'
  }
}

function explain(err) {
  const embedded = typeof window !== 'undefined' && window.self !== window.top;
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    if (embedded) {
      return new MicError('blocked', 'This viewer does not let pages use the microphone. Open the game as its own page to play with your instrument. Touch mode works here.');
    }
    return new MicError('denied', 'Microphone access was refused. Allow the microphone for this page in your browser settings, then try again.');
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return new MicError('nodevice', 'No microphone was found on this device.');
  }
  if (name === 'NotReadableError') {
    return new MicError('failed', 'The microphone is in use by another app. Close it and try again.');
  }
  return new MicError('failed', 'The microphone could not be started' + (err && err.message ? ` (${err.message}).` : '.'));
}

// The microphone as an instrument needs it: the browser's voice processing asked off, one channel.
const CAREFUL = {
  audio: {
    echoCancellation: { ideal: false },
    noiseSuppression: { ideal: false },
    autoGainControl: { ideal: false },
    channelCount: { ideal: 1 },
  },
};

// Ask the browser for the microphone; a browser that will not take the careful settings is asked
// again plainly. Throws the browser's own error.
async function ask() {
  const devices = navigator.mediaDevices;
  try {
    return await devices.getUserMedia(CAREFUL);
  } catch (err) {
    if (err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) return devices.getUserMedia({ audio: true });
    throw err;
  }
}

export class MicInput {
  constructor(audio) {
    this.audio = audio;
    this.stream = null;
    this.source = null;
    this.analyser = null;
    this.detector = null;
    this.buf = null;
    this.open = false;
    this.virtual = false;
    this.lost = false; // the device went away while in use
    this.last = { freq: 0, midi: 0, rms: 0, clarity: 0, fast: 0, moved: 0, fresh: false, t: 0 };
    this.levels = null; // the level of each ~10 ms of the window just read, newest first: see read()
    this.levelStep = 0; // how long each of them is (s)
    this._tail = null; // the end of the window read before: see _moved()
    this._hasTail = false;
    this.notch = null; // takes the game's own guide notes out of a window: see without()
    this.rest = { freq: 0, midi: 0, rms: 0, clarity: 0, removed: 0, even: 0, crest: 0, by: null };
    this.upper = { freq: 0, midi: 0, rms: 0, clarity: 0, removed: 0, even: 0, crest: 0, by: null, cut: 0 };
    this._lastT = -1;
    this._starting = null; // the start under way, if any
    this._gen = 0; // goes up with every stop(), so a start can tell it was overtaken
    this._recordSession = false; // Safari's audio session was switched for recording, and is ours to switch back
  }

  static supported() {
    return typeof navigator !== 'undefined' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  // Ask for the microphone. Call from a tap or key press. A second call while the first
  // is still waiting (for the browser's permission question, say) joins it instead of
  // opening the device twice.
  //
  // paused: the game's sound is paused and has to stay paused (a paused flight is about to
  // go on). The audio clock is the song's clock: starting it here would let the tune run
  // on while the browser asks its question and the player is counted back in.
  start({ paused = false } = {}) {
    if (this.open && !this.lost) return Promise.resolve();
    if (!this._starting) {
      const mine = this._open(paused);
      const done = () => {
        if (this._starting === mine) this._starting = null;
      };
      this._starting = mine;
      mine.then(done, done);
    }
    return this._starting;
  }

  async _open(paused = false) {
    this.stop();
    const gen = this._gen;
    if (!MicInput.supported()) {
      const insecure = typeof window !== 'undefined' && window.isSecureContext === false;
      throw new MicError(
        'unsupported',
        insecure
          ? 'Browsers only allow the microphone on secure (https) pages. Open this game over https, or as a local file on a computer.'
          : 'This browser does not offer microphone access to web pages.',
      );
    }
    const ctx = paused && this.audio.ctx ? this.audio.ctx : await this.audio.unlock();
    const cancelled = () => new MicError('cancelled', 'The microphone was not needed any more.');
    if (gen !== this._gen) throw cancelled(); // stop() came first: do not even ask
    // Safari has to be told that the page is going to record before it is asked for the
    // microphone, not once it has answered: asked while the session still says 'playback', it
    // refuses outright (see setAudioSession). stop() says 'playback' again.
    this._recordSession = true;
    setAudioSession('play-and-record');
    let stream;
    try {
      try {
        stream = await ask();
      } catch (err) {
        // Refused for the session all the same: hand the choice of session back to Safari, which
        // picks one that can record when a microphone opens, and ask once more. Not if stop()
        // came in between, and not in a browser that has no session to hand back.
        if (!(err && err.name === 'InvalidStateError') || gen !== this._gen || !setAudioSession('auto')) throw err;
        stream = await ask();
      }
    } catch (err) {
      // Nothing was opened. Unless a later start has taken the session over, the page only plays.
      if (gen === this._gen) this._playbackSession();
      throw explain(err);
    }
    // stop() was called while the browser was still asking: the microphone is no longer
    // wanted, so let go of it at once. (stop() has put the session back already.)
    if (gen !== this._gen) {
      for (const t of stream.getTracks()) t.stop();
      throw cancelled();
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        this.lost = true;
      });
    }
    // Opening the microphone can suspend or re-route audio on phones: make sure we are running
    // (unless the sound is paused on purpose: resuming the flight starts it again).
    if (!paused && ctx.state !== 'running') await this.audio.unlock();
    if (gen !== this._gen) throw cancelled(); // stop() has already closed the stream
    this._attach(ctx.createMediaStreamSource(stream), false);
  }

  // Use any audio node as the "microphone" (tests, and the simulated-echo check).
  attachNode(node) {
    this.stop();
    this._attach(node, true);
  }

  _attach(node, virtual) {
    const ctx = this.audio.ctx;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 55;
    const an = ctx.createAnalyser();
    an.fftSize = windowSizeFor(ctx.sampleRate);
    an.smoothingTimeConstant = 0;
    node.connect(hp).connect(an);
    this.source = node;
    this._hp = hp;
    this.analyser = an;
    this.buf = new Float32Array(an.fftSize);
    this.detector = new PitchDetector(ctx.sampleRate, an.fftSize, { gate: 0.0015 });
    this.notch = new ToneNotch(ctx.sampleRate, an.fftSize, { multiples: PING_SHAPE.partials.map(([mult]) => mult) });
    this._rest = new Float32Array(an.fftSize);
    this._upper = new Float32Array(an.fftSize);
    this._piece = Math.min(an.fftSize, Math.round(ctx.sampleRate * 0.01));
    this.levels = new Float32Array(Math.floor(an.fftSize / this._piece));
    this.levelStep = this._piece / ctx.sampleRate;
    this._tail = new Float32Array(32);
    this._hasTail = false;
    this.windowSec = an.fftSize / ctx.sampleRate;
    this.open = true;
    this.virtual = virtual;
    this.lost = false;
    this._lastT = -1;
  }

  // Analyse the newest audio. `now` is the audio clock. Returns the shared `last`
  // object; `fresh` says whether this call produced a new analysis, and `moved` how much of
  // the window analysed is sound that the analysis before had not seen (s: see _moved()).
  read(now) {
    const out = this.last;
    out.fresh = false;
    if (!this.open) return out;
    if (now - this._lastT < 0.011) return out;
    const elapsed = this._lastT < 0 ? Infinity : now - this._lastT;
    this._lastT = now;
    const buf = this.buf;
    if (this.analyser.getFloatTimeDomainData) {
      this.analyser.getFloatTimeDomainData(buf);
    } else {
      const bytes = this._bytes || (this._bytes = new Uint8Array(buf.length));
      this.analyser.getByteTimeDomainData(bytes);
      for (let i = 0; i < buf.length; i++) buf[i] = (bytes[i] - 128) / 128;
    }
    out.moved = this._moved(buf, elapsed);
    const r = this.detector.detect(buf);
    out.freq = r.freq;
    out.midi = r.midi;
    out.rms = r.rms;
    out.clarity = r.clarity;
    // The level of each ~10 ms of the window, newest first, for timing the speaker echo. (The
    // newest alone, `fast`, misses what sounded between two pictures when pictures are slow.)
    const piece = this._piece;
    const lv = this.levels;
    for (let k = 0, end = buf.length; k < lv.length; k++, end -= piece) {
      let s = 0;
      for (let i = end - piece; i < end; i++) s += buf[i] * buf[i];
      lv[k] = Math.sqrt(s / piece);
    }
    out.fast = lv[0];
    out.fresh = true;
    out.t = now;
    return out;
  }

  // How much of the window is sound that the reading before had not seen (s). The analyser
  // holds the sound up to the last block the device handed over: two readings in a row can
  // show the same sound (0), and after a long block all of the window is new, and sound may
  // have gone by between the two (the length of the window). Found by looking for the end of
  // the window read before in this one, nearest to where the clock says it should be.
  _moved(buf, elapsed) {
    const keep = this._tail;
    const n = buf.length;
    const m = keep.length;
    const far = n - m;
    let moved = n;
    if (this._hasTail) {
      const expect = Math.max(0, Math.min(far, Math.round(elapsed * this.audio.ctx.sampleRate)));
      let flat = true;
      for (let i = 1; i < m && flat; i++) if (keep[i] !== keep[0]) flat = false;
      if (flat) {
        moved = expect; // silence is the same everywhere: go by the clock
      } else {
        for (let k = 0; k <= far; k++) {
          if (expect - k >= 0 && this._tailAt(buf, expect - k)) {
            moved = expect - k;
            break;
          }
          if (k > 0 && expect + k <= far && this._tailAt(buf, expect + k)) {
            moved = expect + k;
            break;
          }
        }
      }
    }
    for (let i = 0; i < m; i++) keep[i] = buf[far + i];
    this._hasTail = true;
    return moved / this.audio.ctx.sampleRate;
  }

  // Is the end of the window read before found d samples short of the end of this one?
  _tailAt(buf, d) {
    const keep = this._tail;
    const from = buf.length - keep.length - d;
    for (let i = 0; i < keep.length; i++) if (buf[from + i] !== keep[i]) return false;
    return true;
  }

  // The window just analysed, once more, with the game's own guide notes taken out of it (see
  // notch.js). notes: the frequencies (Hz) of the guide notes that may be sounding in it.
  // Returns a shared object: the pitch and the level of what is left ({ freq, midi, rms,
  // clarity }), `removed` (the level of what was taken out), `by` (the same for each of the
  // notes by itself), `even` (how evenly what is left is spread over the window, 0 to 1) and
  // `crest` (the window's loudest moment over its level: near 1 when the sound was clipped on
  // its way in).
  without(notes) {
    const out = this.rest;
    const buf = this.buf;
    const n = this.notch.remove(buf, notes, this._rest);
    const r = this.detector.detect(this._rest);
    out.freq = r.freq;
    out.midi = r.midi;
    out.rms = r.rms;
    out.clarity = r.clarity;
    out.removed = n.removed;
    out.by = n.by;
    out.even = n.even;
    let top = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = buf[i] < 0 ? -buf[i] : buf[i];
      if (v > top) top = v;
    }
    out.crest = this.last.rms > 0 ? top / this.last.rms : 0;
    return out;
  }

  // Straight after without(notes): the same once more for the part of what was left that lies
  // above the guide notes' own tones (see ToneNotch.above). Returns a shared object like
  // without()'s, with `cut` (Hz: where that part begins), or null where nothing can be read
  // from it. The pitch is read from the spacing of the partials up there; a "pitch" at or
  // above `cut` would be one partial by itself, and is not given.
  above(notes) {
    const up = this.notch.above(this._rest, notes, this._upper);
    if (!up) return null;
    const out = this.upper;
    const rest = this.rest;
    const r = this.detector.detect(this._upper);
    const found = r.freq > 0 && r.freq < up.cut;
    out.freq = found ? r.freq : 0;
    out.midi = found ? r.midi : 0;
    out.rms = r.rms;
    out.clarity = r.clarity;
    out.even = up.even;
    out.cut = up.cut;
    out.removed = rest.removed;
    out.by = rest.by;
    out.crest = rest.crest;
    return out;
  }

  // The duet's ears (see duet.js): the newest 170 ms or so of the sound, raw, so that a
  // picture drawn late loses none of it. Null when the microphone is not open.
  wide() {
    if (!this.open || !this.analyser || !this.analyser.getFloatTimeDomainData) return null;
    if (!this._wide) {
      const an = this.audio.ctx.createAnalyser();
      an.fftSize = 8192;
      an.smoothingTimeConstant = 0;
      this._hp.connect(an);
      this._wide = an;
      this._wideBuf = new Float32Array(an.fftSize);
    }
    this._wide.getFloatTimeDomainData(this._wideBuf);
    return this._wideBuf;
  }

  // Let go of the microphone (the browser's recording mark goes out) and of any stand-in node.
  stop() {
    this._gen++;
    this._starting = null; // a start still under way finds itself overtaken and gives the device back
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
    }
    this._playbackSession(); // after the tracks: the microphone is given back first
    try {
      if (this.source && this._hp) this.source.disconnect(this._hp);
    } catch {
      /* already disconnected */
    }
    this.stream = null;
    this.source = null;
    this.analyser = null;
    this._wide = null;
    this.open = false;
    this.lost = false;
  }

  // The page only plays again: say so to Safari, if it was told otherwise from here.
  _playbackSession() {
    if (!this._recordSession) return;
    this._recordSession = false;
    setAudioSession('playback');
  }

  // Facts for the diagnostics panel.
  info() {
    const ctx = this.audio.ctx;
    const track = this.stream && this.stream.getAudioTracks()[0];
    let settings = null;
    try {
      settings = track && track.getSettings ? track.getSettings() : null;
    } catch {
      settings = null;
    }
    return {
      open: this.open,
      virtual: this.virtual,
      sampleRate: ctx ? ctx.sampleRate : 0,
      window: this.analyser ? this.analyser.fftSize : 0,
      label: track ? track.label : '',
      settings,
    };
  }
}
