import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicInput, MicError } from '../src/mic.js';
import { setAudioSession } from '../src/audio.js';

// A stand-in for the browser: a sound system that is either running or paused, and a
// microphone that hands out a stream when the test says the browser has answered. Each
// stream's track knows whether it has been stopped, which is what "let go" means.
//
// safari: the browser also has Safari's audio session (navigator.audioSession), and keeps
// Safari's rule about it, as WebKit's MediaDevices::getUserMedia has it: a page whose session
// type is anything but 'auto' or 'play-and-record' is refused the microphone outright. The
// sound engine sets 'playback' when it first makes sound, so that is where the page stands
// when the microphone is asked for. ignores: types this Safari will not take (it leaves the
// type as it was, as a browser does with a value it does not know).
const SESSION_TYPES = ['auto', 'playback', 'transient', 'transient-solo', 'ambient', 'play-and-record'];
const SAFARI_REFUSAL = 'AudioSession category is not compatible with audio capture.';
function world({ sound = 'running', noSoundYet = false, safari = false, ignores = [] } = {}) {
  const node = () => ({ connect: (to) => to, disconnect() {}, frequency: { value: 0 } });
  const ctx = {
    state: sound,
    sampleRate: 48000,
    createBiquadFilter: node,
    createMediaStreamSource: node,
    createAnalyser: () => ({ ...node(), fftSize: 0, getFloatTimeDomainData: (buf) => buf.fill(0) }),
  };
  let type = 'auto';
  const types = []; // every session type the page set, in order
  const session = safari
    ? {
        get type() {
          return type;
        },
        set type(v) {
          if (!SESSION_TYPES.includes(v) || ignores.includes(v)) return;
          type = v;
          types.push(v);
        },
      }
    : undefined;
  const audio = {
    ctx: noSoundYet ? null : ctx,
    unlocked: 0,
    async unlock() {
      this.unlocked++;
      if (!this.ctx) setAudioSession('playback'); // as the game's sound engine does when it first makes sound
      this.ctx = ctx;
      ctx.state = 'running';
      return ctx;
    },
  };
  const waiting = []; // questions the browser has been asked and not yet answered
  const streams = [];
  const asked = [];
  const askedAs = []; // the session type each question was asked under
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...(session ? { audioSession: session } : {}),
      mediaDevices: {
        getUserMedia: (constraints) => {
          asked.push(constraints);
          if (session) {
            askedAs.push(type);
            if (type !== 'auto' && type !== 'play-and-record') {
              return Promise.reject(Object.assign(new Error(SAFARI_REFUSAL), { name: 'InvalidStateError' }));
            }
          }
          return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
        },
      },
    },
  });
  if (session && !noSoundYet) session.type = 'playback'; // the page has made sound already
  const grant = () => {
    const track = {
      readyState: 'live',
      label: 'stand-in',
      stop() {
        this.readyState = 'ended';
      },
      addEventListener(type, fn) {
        if (type === 'ended') this.unplug = fn;
      },
    };
    const stream = { track, getTracks: () => [track], getAudioTracks: () => [track] };
    streams.push(stream);
    waiting.shift().resolve(stream);
    return stream;
  };
  const refuse = (name) => waiting.shift().reject(Object.assign(new Error(name), { name }));
  const live = () => streams.filter((s) => s.track.readyState === 'live').length;
  return { mic: new MicInput(audio), audio, ctx, asked, askedAs, waiting, streams, grant, refuse, live, session, types };
}
const turn = () => new Promise((r) => setImmediate(r)); // let everything that is ready to run, run

test('microphone: a start asks once, opens it and starts the sound', async () => {
  const w = world({ sound: 'suspended' });
  const p = w.mic.start();
  await turn();
  assert.equal(w.asked.length, 1);
  assert.equal(w.mic.open, false, 'not open until the browser has answered');
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
  assert.equal(w.live(), 1);
  assert.equal(w.ctx.state, 'running');
  assert.ok(w.audio.unlocked >= 1);
  await w.mic.start();
  assert.equal(w.asked.length, 1, 'already open: nothing more is asked');
});

test('microphone: two starts while the browser is still asking share one question and one stream', async () => {
  const w = world();
  const a = w.mic.start();
  const b = w.mic.start();
  await turn();
  assert.equal(w.asked.length, 1);
  w.grant();
  await Promise.all([a, b]);
  assert.equal(w.mic.open, true);
  assert.equal(w.streams.length, 1);
});

test('microphone: stop lets the stream go', async () => {
  const w = world();
  const p = w.mic.start();
  await turn();
  w.grant();
  await p;
  w.mic.stop();
  assert.equal(w.mic.open, false);
  assert.equal(w.live(), 0);
});

test('microphone: stopped while the browser is still asking, the stream is given back the moment it arrives', async () => {
  const w = world();
  const p = w.mic.start();
  await turn();
  w.mic.stop(); // the player left before answering
  const stream = w.grant();
  await assert.rejects(p, (err) => err instanceof MicError && err.code === 'cancelled');
  assert.equal(stream.track.readyState, 'ended');
  assert.equal(w.mic.open, false);
  assert.equal(w.live(), 0);
});

test('microphone: stopped before the browser was asked at all, it is never asked', async () => {
  const w = world();
  const p = w.mic.start();
  w.mic.stop();
  await assert.rejects(p, (err) => err.code === 'cancelled');
  await turn();
  assert.equal(w.asked.length, 0);
});

test('microphone: a start that follows a stop gets a stream of its own, and the overtaken one is not left open', async () => {
  const w = world();
  const first = w.mic.start();
  await turn();
  w.mic.stop();
  const second = w.mic.start();
  await turn();
  assert.equal(w.asked.length, 2);
  const old = w.grant(); // the answer to the first question arrives late
  await assert.rejects(first, (err) => err.code === 'cancelled');
  assert.equal(old.track.readyState, 'ended');
  assert.equal(w.mic.open, false, 'the late answer does not open anything');
  const fresh = w.grant();
  await second;
  assert.equal(w.mic.open, true);
  assert.equal(fresh.track.readyState, 'live');
  assert.equal(w.live(), 1);
});

test('microphone: opened for a paused flight, it does not start the sound, so the song stays on its beat', async () => {
  const w = world({ sound: 'suspended' });
  const p = w.mic.start({ paused: true });
  await turn();
  assert.equal(w.asked.length, 1);
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
  assert.equal(w.live(), 1);
  assert.equal(w.audio.unlocked, 0, 'the sound was not started');
  assert.equal(w.ctx.state, 'suspended');
});

test('microphone: opened for a paused flight before there is any sound system, it sets one up', async () => {
  const w = world({ noSoundYet: true });
  const p = w.mic.start({ paused: true });
  await turn();
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
  assert.equal(w.audio.unlocked, 1);
});

test('microphone: a refusal comes back with a reason the player can act on', async () => {
  for (const [name, code] of [
    ['NotAllowedError', 'denied'],
    ['NotFoundError', 'nodevice'],
    ['NotReadableError', 'failed'],
    ['SomethingElse', 'failed'],
  ]) {
    const w = world();
    const p = w.mic.start();
    await turn();
    w.refuse(name);
    await assert.rejects(p, (err) => err instanceof MicError && err.code === code && err.message.length > 20, name);
    assert.equal(w.mic.open, false);
  }
});

test('microphone: a browser that will not take the careful settings is asked again plainly', async () => {
  const w = world();
  const p = w.mic.start();
  await turn();
  w.refuse('OverconstrainedError');
  await turn();
  assert.equal(w.asked.length, 2);
  assert.deepEqual(w.asked[1], { audio: true });
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
});

test('microphone: when the device goes away it says so, and the next start asks for it again', async () => {
  const w = world();
  const p = w.mic.start();
  await turn();
  const stream = w.grant();
  await p;
  stream.track.readyState = 'ended';
  stream.track.unplug(); // the browser's "ended" event
  assert.equal(w.mic.lost, true);
  const again = w.mic.start();
  await turn();
  assert.equal(w.asked.length, 2);
  w.grant();
  await again;
  assert.equal(w.mic.open && !w.mic.lost, true);
  assert.equal(w.live(), 1);
});

test('microphone: without a microphone interface the start says why and asks for nothing', async () => {
  const w = world();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  await assert.rejects(w.mic.start(), (err) => err instanceof MicError && err.code === 'unsupported');
  assert.equal(w.asked.length, 0);
});

// ---- Safari's audio session -------------------------------------------------------------
//
// Found on a real iPhone: the game told Safari "playback" when it first made sound and only
// said "play and record" once the microphone had been granted. Safari refuses the request
// before that point, so the microphone could never be opened there.

test('microphone, Safari: the session says play-and-record before the browser is asked, and playback again once the microphone is let go', async () => {
  const w = world({ safari: true });
  assert.equal(w.session.type, 'playback', 'the page has made sound: its session says playback');
  const p = w.mic.start();
  await turn();
  assert.deepEqual(w.askedAs, ['play-and-record'], 'the question is asked under a session that allows recording');
  assert.equal(w.waiting.length, 1, 'so Safari takes the question instead of refusing it');
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
  assert.equal(w.session.type, 'play-and-record', 'and stays that way while the microphone is open');
  w.mic.stop();
  assert.equal(w.live(), 0);
  assert.equal(w.session.type, 'playback', 'let go: back to playback');
  assert.deepEqual(w.types, ['playback', 'play-and-record', 'playback']);
});

test('microphone, Safari: the very first sound and the microphone in one go ends up in the same order', async () => {
  const w = world({ safari: true, noSoundYet: true });
  assert.equal(w.session.type, 'auto');
  const p = w.mic.start();
  await turn();
  assert.deepEqual(w.askedAs, ['play-and-record']);
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
  assert.deepEqual(w.types, ['playback', 'play-and-record'], 'the sound engine first, then the microphone');
});

test('microphone, Safari: opened for a paused flight, the session is switched and the sound still is not started', async () => {
  const w = world({ safari: true, sound: 'suspended' });
  const p = w.mic.start({ paused: true });
  await turn();
  assert.deepEqual(w.askedAs, ['play-and-record']);
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
  assert.equal(w.audio.unlocked, 0);
  assert.equal(w.ctx.state, 'suspended');
});

test('microphone, Safari: a refusal puts the session back to playback, and the next try asks properly again', async () => {
  const w = world({ safari: true });
  const p = w.mic.start();
  await turn();
  w.refuse('NotAllowedError');
  await assert.rejects(p, (err) => err instanceof MicError && err.code === 'denied');
  assert.equal(w.session.type, 'playback', 'no microphone: the game goes on as a page that only plays');
  const again = w.mic.start();
  await turn();
  assert.deepEqual(w.askedAs, ['play-and-record', 'play-and-record']);
  w.grant();
  await again;
  assert.equal(w.mic.open, true);
  assert.equal(w.session.type, 'play-and-record');
});

test('microphone, Safari: the plain second question, for a browser that will not take the careful settings, is asked under the same session', async () => {
  const w = world({ safari: true });
  const p = w.mic.start();
  await turn();
  w.refuse('OverconstrainedError');
  await turn();
  assert.deepEqual(w.askedAs, ['play-and-record', 'play-and-record']);
  assert.deepEqual(w.asked[1], { audio: true });
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
});

test('microphone, Safari: stopped while the browser is still asking, the session goes back at once and the late answer leaves it alone', async () => {
  const w = world({ safari: true });
  const p = w.mic.start();
  await turn();
  assert.equal(w.session.type, 'play-and-record');
  w.mic.stop();
  assert.equal(w.session.type, 'playback');
  const stream = w.grant();
  await assert.rejects(p, (err) => err.code === 'cancelled');
  assert.equal(stream.track.readyState, 'ended');
  assert.equal(w.session.type, 'playback');
  assert.deepEqual(w.types, ['playback', 'play-and-record', 'playback']);
});

test('microphone, Safari: an overtaken start, however it ends, does not take the session away from the start that followed it', async () => {
  for (const late of ['granted', 'refused']) {
    const w = world({ safari: true });
    const first = w.mic.start();
    await turn();
    w.mic.stop();
    const second = w.mic.start();
    await turn();
    assert.equal(w.session.type, 'play-and-record', late);
    if (late === 'granted') w.grant();
    else w.refuse('NotAllowedError'); // the answer to the first question arrives late
    await assert.rejects(first);
    assert.equal(w.session.type, 'play-and-record', `${late}: the second start still has a session that can record`);
    w.grant();
    await second;
    assert.equal(w.mic.open, true, late);
    assert.equal(w.live(), 1, late);
    assert.equal(w.session.type, 'play-and-record', late);
    w.mic.stop();
    assert.equal(w.session.type, 'playback', late);
  }
});

test('microphone, Safari: still refused for the session, the choice is handed back to Safari and it is asked once more', async () => {
  const w = world({ safari: true, ignores: ['play-and-record'] }); // a Safari that keeps "playback" whatever it is told
  const p = w.mic.start();
  await turn();
  assert.deepEqual(w.askedAs, ['playback', 'auto'], 'refused under playback, asked again under auto');
  w.grant();
  await p;
  assert.equal(w.mic.open, true);
  w.mic.stop();
  assert.equal(w.session.type, 'playback');
});

test('microphone, Safari: refused for the session both times, it says what Safari said and asks no more', async () => {
  const w = world({ safari: true, ignores: ['play-and-record', 'auto'] });
  const p = w.mic.start();
  await assert.rejects(p, (err) => err instanceof MicError && err.code === 'failed' && err.message.includes(SAFARI_REFUSAL));
  assert.equal(w.asked.length, 1, 'with no other session to offer, the same question is not asked twice');
  assert.equal(w.mic.open, false);
  assert.equal(w.session.type, 'playback');
});

test('microphone, Safari: a stand-in input leaves the session alone', async () => {
  const w = world({ safari: true });
  const node = { connect: (to) => to, disconnect() {} };
  w.mic.attachNode(node);
  assert.equal(w.mic.open && w.mic.virtual, true);
  w.mic.stop();
  assert.deepEqual(w.types, ['playback'], 'nothing was recorded from a microphone, so nothing was switched');
  assert.equal(w.asked.length, 0);
});

test('microphone: a browser without an audio session is asked exactly as before', async () => {
  const w = world();
  const p = w.mic.start();
  await turn();
  w.refuse('InvalidStateError'); // whatever this was, there is no session to change: it is not asked again
  await assert.rejects(p, (err) => err instanceof MicError && err.code === 'failed');
  assert.equal(w.asked.length, 1);
});

// ---- what a reading says of the sound's flow ---------------------------------------------

// A stand-in for the analyser: a long stretch of sound, of which it shows the window that
// ends at `at.end` (a sample count), as a device shows the sound up to the last block it took.
function listening(sound, sampleRate = 48000) {
  const part = () => ({ frequency: { value: 0 }, connect: (n) => n });
  const at = { end: 0 };
  const analyser = {
    ...part(),
    fftSize: 0,
    smoothingTimeConstant: 0,
    getFloatTimeDomainData(buf) {
      for (let i = 0; i < buf.length; i++) {
        const k = at.end - buf.length + i;
        buf[i] = k >= 0 && k < sound.length ? sound[k] : 0;
      }
    },
  };
  const mic = new MicInput({ ctx: { sampleRate, createBiquadFilter: part, createAnalyser: () => analyser } });
  mic.attachNode(part());
  return { mic, at };
}

function hiss(n, amp = 0.01, seed = 7) {
  const out = new Float32Array(n);
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    out[i] = amp * (a / 2147483648 - 1);
  }
  return out;
}

test('a reading says how much of its window is sound the reading before had not seen', () => {
  const SR = 48000;
  const { mic, at } = listening(hiss(SR));
  const win = 2048 / SR;
  let t = 1;
  const read = (advance, dt = 1 / 60) => {
    at.end += advance;
    t += dt;
    return mic.read(t).moved;
  };
  at.end = 4800;
  assert.equal(mic.read(t).moved, win, 'the first window is all new');
  assert.ok(Math.abs(read(800) - 800 / SR) < 1e-9, 'the sound came in as the clock went');
  assert.equal(read(0), 0, 'the same sound again: the device has not handed over a new block');
  assert.ok(Math.abs(read(2048 - 800) - (2048 - 800) / SR) < 1e-9, 'a block of sound, larger than the clock would have it');
  assert.ok(Math.abs(read(128) - 128 / SR) < 1e-9, 'and a small one');
  assert.equal(read(2048), win, 'a whole window of new sound');
  assert.equal(read(5000), win, 'more than a window: what went by in between was never seen');
  assert.ok(Math.abs(read(800) - 800 / SR) < 1e-9);
  // too soon after the last reading there is no reading at all
  at.end += 100;
  assert.equal(mic.read(t + 0.005).fresh, false);
});

test('how much sound is new: a sound that repeats itself exactly, and silence, go by the clock', () => {
  const SR = 48000;
  // a tone whose period is a whole number of samples looks the same a hundred samples on
  const tone = new Float32Array(SR);
  for (let i = 0; i < SR; i++) tone[i] = 0.2 * Math.sin((2 * Math.PI * i) / 100);
  const a = listening(tone);
  a.at.end = 4800;
  a.mic.read(1);
  a.at.end += 800;
  assert.ok(Math.abs(a.mic.read(1 + 1 / 60).moved - 800 / SR) < 1e-9, 'taken to have moved on as far as the clock says');
  // nothing at all: the same everywhere
  const b = listening(new Float32Array(SR));
  b.at.end = 4800;
  b.mic.read(1);
  b.at.end += 800;
  assert.ok(Math.abs(b.mic.read(1 + 1 / 60).moved - 800 / SR) < 1e-9);
});

test('a reading gives the level of each hundredth of a second of its window, newest first', () => {
  const SR = 48000;
  const sound = new Float32Array(SR);
  // nothing, then a tone for the last 15 ms before sample 9600
  for (let i = 9600 - 720; i < 9600; i++) sound[i] = 0.2 * Math.sin((2 * Math.PI * 1000 * i) / SR);
  const { mic, at } = listening(sound);
  at.end = 9600;
  const r = mic.read(1);
  assert.equal(mic.levels.length, 4);
  assert.ok(Math.abs(mic.levelStep - 0.01) < 1e-9);
  assert.ok(Math.abs(mic.levels[0] - 0.2 / Math.SQRT2) < 0.002, `the newest: ${mic.levels[0]}`);
  assert.ok(Math.abs(mic.levels[1] - (0.2 / Math.SQRT2) * Math.sqrt(0.5)) < 0.004, `the one before, half filled: ${mic.levels[1]}`);
  assert.equal(mic.levels[2], 0);
  assert.equal(mic.levels[3], 0);
  assert.equal(r.fast, mic.levels[0], 'the fast level is the newest of them');
  // at another sample rate the stretches are as long
  const low = listening(new Float32Array(44100), 44100);
  low.at.end = 8000;
  low.mic.read(1);
  assert.equal(low.mic.levels.length, Math.floor(low.mic.buf.length / 441));
  assert.ok(Math.abs(low.mic.levelStep - 0.01) < 1e-9);
});
