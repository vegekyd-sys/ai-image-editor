// @vitest-environment node

import { readFileSync } from 'node:fs';
import { BufferSource, EncodedPacketSink, Input, MP4 } from 'mediabunny';
import { assert, describe, expect, it } from 'vitest';

// One FFmpeg-encoded H.264 frame with the 19-byte colr box last in its sample entry.
const fixture = readFileSync('__tests__/fixtures/mp4-color-range.mp4');
const colrOffset = fixture.indexOf('colrnclx') - 4;
const rangeFlagOffset = colrOffset + 18;

function withoutRangeFlag() {
  const bytes = Buffer.concat([fixture.subarray(0, rangeFlagOffset), fixture.subarray(rangeFlagOffset + 1)]);
  // Shrink the box and its ancestors. The media packets precede moov, so their offsets stay valid.
  const boxNames = ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd', 'avc1', 'colr'];
  for (const name of boxNames) {
    const offset = bytes.lastIndexOf(name, colrOffset + 4) - 4;
    bytes.writeUInt32BE(bytes.readUInt32BE(offset) - 1, offset);
  }
  return bytes;
}

describe('MP4 nclx color range', () => {
  it.each([
    { name: 'missing flag', bytes: withoutRangeFlag(), fullRange: false },
    { name: 'explicit limited range', bytes: Buffer.from(fixture).fill(0, rangeFlagOffset, rangeFlagOffset + 1), fullRange: false },
    { name: 'explicit full range', bytes: fixture, fullRange: true },
  ])('reads H.264 with $name', async ({ bytes, fullRange }) => {
    using input = new Input({ formats: [MP4], source: new BufferSource(bytes) });
    const track = await input.getPrimaryVideoTrack();
    assert(track);

    expect(await track.getCodec()).toBe('avc');
    expect(await track.getColorSpace()).toMatchObject({ matrix: 'bt709', fullRange });
    const packet = await new EncodedPacketSink(track).getFirstPacket();
    expect(packet?.data.length).toBeGreaterThan(0);
  });
});
