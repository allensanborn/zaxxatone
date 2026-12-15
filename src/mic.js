// Sound in: microphone capture and per-frame pitch analysis.
//
// The microphone is never routed to the speakers. Browser voice processing
// (echo cancellation, noise suppression, auto gain) is switched off where the
// browser allows it: those filters are built for speech and will mangle or
// mute a held instrument note.

import { PitchDetector, windowSizeFor } from './pitch.js';
import { setAudioSession } from './audio.js';

export class MicError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // 'unsupported' | 'blocked' | 'denied' | 'nodevice' | 'failed'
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
    this.last = { freq: 0, midi: 0, rms: 0, clarity: 0, fast: 0, fresh: false, t: 0 };
    this._lastT = -1;
  }

  static supported() {
    return typeof navigator !== 'undefined' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  // Ask for the microphone. Call from a tap or key press.
  async start() {
    if (this.open && !this.lost) return;
    this.stop();
    if (!MicInput.supported()) {
      const insecure = typeof window !== 'undefined' && window.isSecureContext === false;
      throw new MicError(
        'unsupported',
        insecure
          ? 'Browsers only allow the microphone on secure (https) pages. Open this game over https, or as a local file on a computer.'
          : 'This browser does not offer microphone access to web pages.',
      );
    }
    const ctx = await this.audio.unlock();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: { ideal: false },
          noiseSuppression: { ideal: false },
          autoGainControl: { ideal: false },
          channelCount: { ideal: 1 },
        },
      });
    } catch (err) {
      if (err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (err2) {
          throw explain(err2);
        }
      } else {
        throw explain(err);
      }
    }
    setAudioSession('play-and-record');
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        this.lost = true;
      });
    }
    // Opening the microphone can suspend or re-route audio on phones: make sure we are running.
    if (ctx.state !== 'running') await this.audio.unlock();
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
    this.windowSec = an.fftSize / ctx.sampleRate;
    this.open = true;
    this.virtual = virtual;
    this.lost = false;
    this._lastT = -1;
  }

  // Analyse the newest audio. `now` is the audio clock. Returns the shared `last`
  // object; `fresh` says whether this call produced a new analysis.
  read(now) {
    const out = this.last;
    out.fresh = false;
    if (!this.open) return out;
    if (now - this._lastT < 0.011) return out;
    this._lastT = now;
    const buf = this.buf;
    if (this.analyser.getFloatTimeDomainData) {
      this.analyser.getFloatTimeDomainData(buf);
    } else {
      const bytes = this._bytes || (this._bytes = new Uint8Array(buf.length));
      this.analyser.getByteTimeDomainData(bytes);
      for (let i = 0; i < buf.length; i++) buf[i] = (bytes[i] - 128) / 128;
    }
    const r = this.detector.detect(buf);
    out.freq = r.freq;
    out.midi = r.midi;
    out.rms = r.rms;
    out.clarity = r.clarity;
    // level of the newest ~10 ms, for timing the speaker echo
    const tail = Math.min(buf.length, Math.round(this.audio.ctx.sampleRate * 0.01));
    let s = 0;
    for (let i = buf.length - tail; i < buf.length; i++) s += buf[i] * buf[i];
    out.fast = Math.sqrt(s / tail);
    out.fresh = true;
    out.t = now;
    return out;
  }

  stop() {
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      if (!this.virtual) setAudioSession('playback');
    }
    try {
      if (this.source && this._hp) this.source.disconnect(this._hp);
    } catch {
      /* already disconnected */
    }
    this.stream = null;
    this.source = null;
    this.analyser = null;
    this.open = false;
    this.lost = false;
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
