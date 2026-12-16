// The song's clock as the game reads it: the audio clock, made even.
//
// AudioContext.currentTime is the master clock, but read from the page it moves in steps: one
// step for every block of sound the browser hands to the hardware, a few milliseconds on a
// computer and tens on some phones. Two pictures drawn 16.7 ms apart can find it 9 ms further
// on, and then 24. A scene scrolled by it shudders. And when the sound hiccups (a microphone
// being opened, a device waking up) the clock stops for a moment, and the scene with it.
//
// So the game goes by the wall clock, and asks the audio clock only where the wall clock stands
// against the song: time = wall + offset. Every reading of currentTime gives an offset that is
// right or a little too low (it shows the latest step, which is the present or a little before
// it), so the right offset is the highest one seen lately. That is followed gently, by a few
// percent of the time gone by, and set afresh only when the two clocks have come apart by more
// than a moment (the sound was stopped, or it jumped).

export class SmoothClock {
  constructor(opts = {}) {
    this.windowSec = opts.windowSec ?? 0.35; // how far back "lately" goes
    this.snapSec = opts.snapSec ?? 0.12; // further apart than this: set afresh
    this.aheadSec = opts.aheadSec ?? 0.06; // never run further than this ahead of the audio clock itself
    this.snaps = 0; // how often it was set afresh after its start (for the flight report)
    this._t = 0;
    this.reset();
  }

  // Start over: after the sound has been suspended and resumed, the old offset means nothing.
  reset() {
    this.offset = null;
    this._seen = []; // [wall, offset] of recent readings
    this._wall = 0;
    this._low = 0;
  }

  // audio: currentTime as read just now. wall: the wall clock, in seconds. Returns the time to go by.
  read(audio, wall) {
    // One caller may go by the time of the picture and another by the present: a wall clock a
    // little behind the last one is that last one.
    if (wall < this._wall && this._wall - wall < 0.25) wall = this._wall;
    const off = audio - wall;
    const seen = this._seen;
    if (this.offset === null || wall < this._wall || wall - this._wall > 0.25) {
      // the first reading, or the first after a long gap (a hidden tab, a pause in the calls)
      seen.length = 0;
      this.offset = off;
      this._low = 0;
    } else {
      // Reading after reading well under the offset: the sound stood still for a while. The
      // highest reading lately is from before that and says nothing any more.
      this._low = off < this.offset - this.aheadSec ? this._low + 1 : 0;
      if (this._low >= 4) {
        seen.length = 0;
        this.offset = off;
        this._low = 0;
        this.snaps++;
      }
    }
    seen.push([wall, off]);
    while (seen[0][0] < wall - this.windowSec) seen.shift();
    let best = -Infinity;
    for (const [, o] of seen) if (o > best) best = o;
    const d = best - this.offset;
    if (Math.abs(d) > this.snapSec) {
      this.offset = best;
      this.snaps++;
    } else {
      // gently: the further off, the faster, between 2 % and 25 % of the time gone by
      const step = Math.min(0.25, Math.max(0.02, Math.abs(d) * 2)) * (wall - this._wall);
      this.offset += d > step ? step : d < -step ? -step : d;
    }
    this._wall = wall;
    let t = wall + this.offset;
    if (t > audio + this.aheadSec) t = audio + this.aheadSec; // the sound has stopped: so does the song
    return this._forward(t);
  }

  // The audio clock is not running (the game is paused): the time is the audio clock's own.
  hold(audio) {
    this.reset();
    return this._forward(audio);
  }

  // Time does not run backwards by a little: it waits. (By a lot, it has been set anew.)
  _forward(t) {
    if (t < this._t && this._t - t < 0.25) t = this._t;
    this._t = t;
    return t;
  }
}
