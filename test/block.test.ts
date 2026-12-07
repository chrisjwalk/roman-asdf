import { describe, expect, it } from 'vitest';

import { findBlockMagic, parseBlockAt, parseBlocks } from '../src/block';
import { findYamlEndMarker } from '../src/header';
import { AsdfError } from '../src/types';
import {
  BLOCK_MAGIC_BYTES,
  buildAsdfFile,
  buildBlock,
  encodeValues,
} from './fixtures';

const PAYLOAD = encodeValues([1, 2, 3, 4], 'uint16', 'little'); // 8 bytes

describe('parseBlockAt', () => {
  it('parses an uncompressed block header and payload', () => {
    const blockBuffer = buildBlock({ payload: PAYLOAD });
    const block = parseBlockAt(blockBuffer, 0);

    expect(block.index).toBe(0);
    expect(block.offset).toBe(0);
    expect(block.headerSize).toBe(48);
    expect(block.flags).toBe(0);
    expect(block.compression).toBe('');
    expect(block.allocatedSize).toBe(8n);
    expect(block.usedSize).toBe(8n);
    expect(block.dataSize).toBe(8n);
    expect(block.checksum).toHaveLength(16);
    expect(block.payloadOffset).toBe(54); // 6 + headerSize
    expect(Array.from(block.data)).toEqual(Array.from(PAYLOAD));
  });

  it('parses a zlib-compressed block and inflates the payload', () => {
    const payload = encodeValues(
      Array.from({ length: 1000 }, (_, i) => i),
      'uint16',
      'little',
    );
    const blockBuffer = buildBlock({ payload, compression: 'zlib' });
    const block = parseBlockAt(blockBuffer, 0);

    expect(block.compression).toBe('zlib');
    // usedSize = payload on disk (compressed), dataSize = uncompressed size
    expect(block.usedSize).toBeLessThan(BigInt(payload.length));
    expect(block.dataSize).toBe(BigInt(payload.length));
    expect(Array.from(block.data)).toEqual(Array.from(payload));
  });

  it('round-trips flags, header size and checksum bytes', () => {
    const checksum = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const blockBuffer = buildBlock({
      payload: PAYLOAD,
      headerSize: 64,
      flags: 0x00000001,
      checksum,
    });
    const block = parseBlockAt(blockBuffer, 0);

    expect(block.headerSize).toBe(64);
    expect(block.flags).toBe(0x00000001);
    expect(Array.from(block.checksum)).toEqual(Array.from(checksum));
    expect(block.payloadOffset).toBe(6 + 64);
    expect(Array.from(block.data)).toEqual(Array.from(PAYLOAD));
  });

  it('honors the block offset within a larger buffer', () => {
    const leading = Buffer.from('padding-before-block');
    const blockBuffer = buildBlock({ payload: PAYLOAD });
    const buffer = Buffer.concat([leading, blockBuffer]);
    const block = parseBlockAt(buffer, leading.length);

    expect(block.offset).toBe(leading.length);
    expect(block.payloadOffset).toBe(leading.length + 54);
    expect(Array.from(block.data)).toEqual(Array.from(PAYLOAD));
  });

  it('throws a clear error for unsupported compression', () => {
    const header = Buffer.alloc(54); // magic (4) + headerSize field (2) + 48
    header.set(BLOCK_MAGIC_BYTES, 0);
    header.writeUInt16BE(48, 4);
    header.write('bzp2', 10, 'latin1');
    header.writeBigUInt64BE(0n, 14);
    header.writeBigUInt64BE(0n, 22);
    header.writeBigUInt64BE(0n, 30);

    expect(() => parseBlockAt(header, 0)).toThrow(
      /unsupported block compression "bzp2"/,
    );
    expect(() => parseBlockAt(header, 0)).toThrow(AsdfError);
  });

  it('throws on truncated block headers', () => {
    expect(() => parseBlockAt(Buffer.from([0xd3, 0x42]), 0)).toThrow(
      /truncated block header/,
    );
    expect(() => parseBlockAt(PAYLOAD, 0)).toThrow(AsdfError);
  });

  it('throws when the payload extends past the buffer', () => {
    const blockBuffer = buildBlock({ payload: PAYLOAD });
    const truncated = blockBuffer.subarray(0, blockBuffer.length - 4);
    expect(() => parseBlockAt(truncated, 0)).toThrow(/truncated/);
  });

  it('throws when an uncompressed block has mismatched sizes', () => {
    const blockBuffer = buildBlock({ payload: PAYLOAD });
    blockBuffer.writeBigUInt64BE(7n, 22); // usedSize = 7, dataSize = 8
    expect(() => parseBlockAt(blockBuffer, 0)).toThrow(
      /usedSize 7 but dataSize 8/,
    );
  });
});

describe('findBlockMagic and parseBlocks', () => {
  it('finds block magic sequences', () => {
    const buffer = Buffer.concat([
      Buffer.from('...\n'),
      Buffer.from(BLOCK_MAGIC_BYTES),
      Buffer.alloc(10),
    ]);
    expect(findBlockMagic(buffer)).toBe(4);
    expect(findBlockMagic(Buffer.from('no blocks here'))).toBe(-1);
  });

  it('parses all blocks of a multi-block file in order', () => {
    const file = buildAsdfFile([
      { values: [1.5, 2.5], datatype: 'float32', shape: [2] },
      { values: [7, 8, 9], datatype: 'uint8', shape: [3] },
      { values: [1000], datatype: 'uint16', shape: [1], compression: 'zlib' },
    ]);
    const yamlEnd = findYamlEndMarker(file) + 5; // "\n...\n" is 5 bytes

    const blocks = parseBlocks(file, yamlEnd);
    expect(blocks).toHaveLength(3);
    expect(blocks.map((b) => b.index)).toEqual([0, 1, 2]);
    expect(blocks[0]?.data).toHaveLength(8);
    expect(blocks[1]?.data).toHaveLength(3);
    expect(blocks[2]?.compression).toBe('zlib');
    expect(Array.from(blocks[2]?.data ?? [])).toEqual([1000 % 256, 1000 >> 8]);
  });

  it('returns an empty list when no blocks exist', () => {
    expect(parseBlocks(Buffer.from('just the yaml\n...\n'))).toEqual([]);
  });

  it('skips padding between blocks', () => {
    const first = buildBlock({ payload: PAYLOAD, allocateExtra: 16 });
    const second = buildBlock({ payload: PAYLOAD });
    const buffer = Buffer.concat([first, second]);
    const blocks = parseBlocks(buffer, 0);
    expect(blocks).toHaveLength(2);
    expect(blocks[1]?.offset).toBe(first.length);
  });
});
