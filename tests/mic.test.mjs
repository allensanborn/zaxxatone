import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicInput, MicError } from '../src/mic.js';

// A stand-in for the browser: a sound system that is either running or paused, and a
// microphone that hands out a stream when the test says the browser has answered. Each
// stream's track knows whether it has been stopped, which is what "let go" means.
function world({ sound = 'running', noSoundYet = false } = {}) {
  const node = () => ({ connect: (to) => to, disconnect() {}, frequency: { value: 0 } });
  const ctx = {
    state: sound,
    sampleRate: 48000,
    createBiquadFilter: node,
    createMediaStreamSource: node,
    createAnalyser: () => ({ ...node(), fftSize: 0, getFloatTimeDomainData: (buf) => buf.fill(0) }),
  };
  const audio = {
    ctx: noSoundYet ? null : ctx,
    unlocked: 0,
    async unlock() {
      this.unlocked++;
      this.ctx = ctx;
      ctx.state = 'running';
      return ctx;
    },
  };
  const waiting = []; // questions the browser has been asked and not yet answered
  const streams = [];
  const asked = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: (constraints) => {
          asked.push(constraints);
          return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
        },
      },
    },
  });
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
  return { mic: new MicInput(audio), audio, ctx, asked, waiting, streams, grant, refuse, live };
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
