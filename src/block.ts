/**
 * ASDF binary block (BLK) parsing.
 *
 * Blocks follow the YAML header and each begin with the 4-byte magic
 * `\xd3BLK`. The big-endian header layout (validated against the reference
 * asdf 5.x/6.x implementation) is:
 *
 *   bytes  0..3   magic `\xd3BLK`
 *   bytes  4..5   headerSize uint16 (typically 48)
 *   bytes  6..9   flags uint32
 *   bytes 10..13  compression, 4-byte ASCII ("\0\0\0\0" = none, "zlib")
 *   bytes 14..21  allocatedSize uint64 (payload bytes on disk + padding)
 *   bytes 22..29  usedSize uint64 (payload size on disk; compressed for
 *                 zlib blocks, per the reference asdf implementation)
 *   bytes 30..37  dataSize uint64 (uncompressed payload size)
 *   bytes 38..53  checksum, 16-byte MD5 of the on-disk payload
 *
 * The payload follows at `offset + 6 + headerSize` and occupies `usedSize`
 * bytes on disk; decompressed it is `dataSize` bytes.
 */
import { inflateSync } from 'node:zlib';

import { decompressLz4Payload } from './lz4';
import { AsdfError, type AsdfBlock } from './types';

export const BLOCK_MAGIC = new Uint8Array([0xd3, 0x42, 0x4c, 0x4b]);

const MIN_HEADER_SIZE = 48;
const HEADER_FIXED_END = 54; // magic (4) + headerSize field (2) + 48-byte header

/** Compression labels that mean "no compression" (asdf uses 'input' internally). */
const PLAIN_COMPRESSION = new Set(['', 'input']);

function asBuffer(data: Uint8Array): Buffer {
  return Buffer.isBuffer(data)
    ? data
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** Index of the next block magic at or after `startOffset`, or -1. */
export function findBlockMagic(data: Uint8Array, startOffset = 0): number {
  return asBuffer(data).indexOf(BLOCK_MAGIC, startOffset);
}

/**
 * Parse one block header at `offset` and decompress its payload.
 *
 * @throws {AsdfError} on a truncated header/payload, invalid sizes or
 *   unsupported compression.
 */
export function parseBlockAt(
  buffer: Uint8Array,
  offset: number,
  index = 0,
): AsdfBlock {
  const buf = asBuffer(buffer);
  if (offset + HEADER_FIXED_END > buf.length) {
    throw new AsdfError(
      `truncated block header at offset ${offset}: need ${HEADER_FIXED_END} bytes, have ${buf.length - offset}`,
    );
  }

  const headerSize = buf.readUInt16BE(offset + 4);
  if (headerSize < MIN_HEADER_SIZE) {
    throw new AsdfError(
      `invalid block header at offset ${offset}: headerSize ${headerSize} < ${MIN_HEADER_SIZE}`,
    );
  }
  if (offset + 6 + headerSize > buf.length) {
    throw new AsdfError(
      `truncated block header at offset ${offset}: declared headerSize ${headerSize} exceeds buffer`,
    );
  }

  const flags = buf.readUInt32BE(offset + 6);
  const compression = buf
    .toString('latin1', offset + 10, offset + 14)
    .replace(/\0+$/, '');
  const allocatedSize = buf.readBigUInt64BE(offset + 14);
  const usedSize = buf.readBigUInt64BE(offset + 22);
  const dataSize = buf.readBigUInt64BE(offset + 30);
  const checksum = buf.subarray(offset + 38, offset + 54);
  const payloadOffset = offset + 6 + headerSize;

  if (usedSize > BigInt(buf.length - payloadOffset)) {
    throw new AsdfError(
      `block at offset ${offset} is truncated: payload needs ${usedSize} bytes on disk, only ${buf.length - payloadOffset} available`,
    );
  }

  let data: Uint8Array;
  if (PLAIN_COMPRESSION.has(compression)) {
    if (usedSize !== dataSize) {
      throw new AsdfError(
        `block at offset ${offset}: uncompressed block has usedSize ${usedSize} but dataSize ${dataSize}`,
      );
    }
    data = buf.subarray(payloadOffset, payloadOffset + Number(usedSize));
  } else if (compression === 'zlib') {
    const raw = buf.subarray(payloadOffset, payloadOffset + Number(usedSize));
    let inflated: Buffer;
    try {
      inflated = inflateSync(raw);
    } catch (cause) {
      throw new AsdfError(
        `block at offset ${offset}: zlib decompression failed: ${(cause as Error).message}`,
        { cause },
      );
    }
    if (BigInt(inflated.length) !== dataSize) {
      throw new AsdfError(
        `block at offset ${offset}: inflated payload is ${inflated.length} bytes, expected dataSize ${dataSize}`,
      );
    }
    data = inflated;
  } else if (compression === 'lz4') {
    const raw = buf.subarray(payloadOffset, payloadOffset + Number(usedSize));
    let inflated: Uint8Array;
    try {
      inflated = decompressLz4Payload(raw, Number(dataSize));
    } catch (cause) {
      throw new AsdfError(
        `block at offset ${offset}: lz4 decompression failed: ${(cause as Error).message}`,
        { cause },
      );
    }
    data = inflated;
  } else {
    throw new AsdfError(
      `unsupported block compression "${compression}" at offset ${offset} (supported: none, zlib, lz4)`,
    );
  }

  return {
    index,
    offset,
    headerSize,
    flags,
    compression,
    allocatedSize,
    usedSize,
    dataSize,
    checksum,
    payloadOffset,
    data,
  };
}

/**
 * Scan for and parse every block starting at `startOffset` (the YAML end).
 * Stray bytes between blocks (padding) are skipped.
 */
export function parseBlocks(buffer: Uint8Array, startOffset = 0): AsdfBlock[] {
  const blocks: AsdfBlock[] = [];
  let search = startOffset;
  for (;;) {
    const offset = findBlockMagic(buffer, search);
    if (offset === -1) break;
    const block = parseBlockAt(buffer, offset, blocks.length);
    blocks.push(block);
    search = block.payloadOffset + Number(block.usedSize);
    if (search <= offset) break; // defensive: no forward progress
  }
  return blocks;
}
