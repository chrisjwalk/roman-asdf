import { describe, expect, it } from 'vitest';

import { parseBlockAt } from '../src/block';
import { decompressLz4Block, decompressLz4Payload } from '../src/lz4';
import { AsdfError } from '../src/types';
import { buildBlock, encodeValues } from './fixtures';

/**
 * Reference vectors generated with python-lz4 4.x
 * (`lz4.block.compress(data, mode="default")`) — the library the reference
 * asdf implementation uses. Each raw block is prefixed by its little-endian
 * uncompressed size (what `lz4.block.compress` emits).
 */
const REFERENCE_VECTORS: Array<{
  name: string;
  raw: string;
  expected: Buffer;
}> = [
  {
    name: 'literals only',
    raw: '0b000000b068656c6c6f20776f726c64',
    expected: Buffer.from('hello world'),
  },
  {
    name: 'run of a single byte',
    raw: '640000001f6101004b506161616161',
    expected: Buffer.from('a'.repeat(100)),
  },
  {
    name: 'repeated pattern with matches',
    raw: 'fa0000005f61626364650500dd506162636465',
    expected: Buffer.from('abcde'.repeat(50)),
  },
  {
    name: 'zeros with extended match lengths',
    raw: 'e80300001f000100ffffffd2500000000000',
    expected: Buffer.alloc(1000),
  },
];

describe('decompressLz4Block (python-lz4 reference vectors)', () => {
  it.each(REFERENCE_VECTORS)('decodes $name', ({ raw, expected }) => {
    const input = Buffer.from(raw, 'hex');
    // strip the leading LE uint32 uncompressed-size prefix
    const size = input.readUInt32LE(0);
    expect(size).toBe(expected.length);
    expect(Buffer.from(decompressLz4Block(input.subarray(4), size))).toEqual(
      expected,
    );
  });

  it('rejects truncated literals', () => {
    const input = Buffer.from('0b000000b068656c6c6f20776f', 'hex').subarray(4);
    expect(() => decompressLz4Block(input, 11)).toThrow(AsdfError);
  });

  it('rejects invalid match offsets', () => {
    // token: 0 literals, match len nibble 0; offset 0 — invalid
    const input = Buffer.from([0x00, 0x00, 0x00]);
    expect(() => decompressLz4Block(input, 10)).toThrow(/invalid match offset/);
  });

  it('decodes match nibbles 13/14 without reading extensions', () => {
    // token 0xFD: 15 literals (ext byte 0), match nibble 0xD = length 17 —
    // no extension byte follows; offset 5 into the literals.
    const input = Buffer.concat([
      Buffer.from([0xfd, 0x00]),
      Buffer.from('a'.repeat(15)),
      Buffer.from([0x05, 0x00]),
    ]);
    expect(Buffer.from(decompressLz4Block(input, 32))).toEqual(
      Buffer.from('a'.repeat(32)),
    );

    // token 0x1E: 1 literal, match nibble 0xE = length 18, offset 1
    const nibbleE = Buffer.from([0x1e, 0x61, 0x01, 0x00]);
    expect(Buffer.from(decompressLz4Block(nibbleE, 19))).toEqual(
      Buffer.from('a'.repeat(19)),
    );
  });

  it('rejects matches past the expected output size', () => {
    // token: 4 literals, match len 4 (nibble 0); offset 1; "aaaa" then a
    // match that would overshoot the target — invalid per the spec.
    const input = Buffer.from([0x40, 0x61, 0x61, 0x61, 0x61, 0x01, 0x00]);
    expect(() => decompressLz4Block(input, 6)).toThrow(/past end of output/);
  });

  it('rejects empty input for a non-empty target', () => {
    expect(() => decompressLz4Block(new Uint8Array(0), 5)).toThrow(AsdfError);
  });
});

describe('decompressLz4Payload (asdf chunk wrapper)', () => {
  it('decompresses a single chunk with the asdf wrapper', () => {
    const vector = REFERENCE_VECTORS[1]!;
    const input = Buffer.from(vector.raw, 'hex').subarray(4);
    const payload = Buffer.concat([
      // [BE u32: chunk length][LE u32: chunk size][raw block]
      ...(() => {
        const header = Buffer.alloc(8);
        header.writeUInt32BE(input.length + 4, 0);
        header.writeUInt32LE(vector.expected.length, 4);
        return [header, input];
      })(),
    ]);
    expect(
      Buffer.from(decompressLz4Payload(payload, vector.expected.length)),
    ).toEqual(vector.expected);
  });

  it('rejects payloads that do not inflate to dataSize', () => {
    const vector = REFERENCE_VECTORS[0]!;
    const input = Buffer.from(vector.raw, 'hex').subarray(4);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(input.length + 4, 0);
    header.writeUInt32LE(vector.expected.length, 4);
    expect(() =>
      decompressLz4Payload(Buffer.concat([header, input]), 99),
    ).toThrow(/inflated to \d+ bytes, expected dataSize 99/);
  });

  it('rejects truncated chunk headers', () => {
    expect(() => decompressLz4Payload(Buffer.from([1, 2, 3]), 10)).toThrow(
      /truncated chunk header/,
    );
  });

  it('rejects chunks claiming impossible sizes', () => {
    const payload = Buffer.from([0xff, 0xff, 0xff, 0xff]); // chunk length = 4GB
    expect(() => decompressLz4Payload(payload, 10)).toThrow(/truncated chunk/);
  });
});

describe('lz4 blocks end to end', () => {
  it('round-trips a block built by the fixture lz4 compressor', () => {
    const payload = encodeValues(
      Array.from({ length: 500 }, (_, i) => (i % 7) * 100),
      'uint16',
      'little',
    );
    const block = parseBlockAt(buildBlock({ payload, compression: 'lz4' }), 0);
    expect(block.compression).toBe('lz4');
    expect(block.usedSize).toBeLessThan(BigInt(payload.length));
    expect(block.dataSize).toBe(BigInt(payload.length));
    expect(Buffer.from(block.data)).toEqual(payload);
  });
});
