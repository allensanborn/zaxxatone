// Writes a small Standard MIDI File (format 1). Used by the tests to make files to import.
//
// opts: { division (480), bpm, timeSig: [num, den], offset (beats of silence first),
//         tracks: [{ name, channel (0), notes: [{ midi, beat, dur }] }],
//         runningStatus (false), offAsZeroVelocity (false) }
export function writeMidi(opts) {
  const div = opts.division ?? 480;
  const offset = opts.offset ?? 0;
  const varlen = (v) => {
    const out = [v & 0x7f];
    while ((v >>= 7) > 0) out.unshift((v & 0x7f) | 0x80);
    return out;
  };
  const chunk = (id, body) => {
    const n = body.length;
    return [...id].map((c) => c.charCodeAt(0)).concat([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], body);
  };
  const text = (type, s) => [0x00, 0xff, type, ...varlen(s.length), ...[...s].map((c) => c.charCodeAt(0))];

  const us = Math.round(60000000 / (opts.bpm ?? 120));
  const [num, den] = opts.timeSig ?? [4, 4];
  const conductor = [
    ...text(0x03, 'Conductor'),
    0x00, 0xff, 0x51, 0x03, (us >> 16) & 255, (us >> 8) & 255, us & 255,
    0x00, 0xff, 0x58, 0x04, num, Math.round(Math.log2(den)), 24, 8,
    0x00, 0xff, 0x2f, 0x00,
  ];
  const chunks = [chunk('MTrk', conductor)];
  for (const tr of opts.tracks) {
    const ch = tr.channel ?? 0;
    const events = [];
    for (const n of tr.notes) {
      const on = Math.round((n.beat + offset) * div);
      const off = Math.round((n.beat + offset + n.dur) * div);
      events.push({ tick: on, order: 1, bytes: [0x90 | ch, n.midi, 90] });
      events.push({ tick: off, order: 0, bytes: opts.offAsZeroVelocity ? [0x90 | ch, n.midi, 0] : [0x80 | ch, n.midi, 0] });
    }
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const body = tr.name ? text(0x03, tr.name) : [];
    let tick = 0;
    let status = 0;
    for (const e of events) {
      body.push(...varlen(e.tick - tick));
      tick = e.tick;
      if (opts.runningStatus && e.bytes[0] === status) body.push(e.bytes[1], e.bytes[2]);
      else body.push(...e.bytes);
      status = e.bytes[0];
    }
    body.push(0x00, 0xff, 0x2f, 0x00);
    chunks.push(chunk('MTrk', body));
  }
  const header = chunk('MThd', [0, 1, (chunks.length >> 8) & 255, chunks.length & 255, (div >> 8) & 255, div & 255]);
  return Uint8Array.from(header.concat(...chunks));
}
