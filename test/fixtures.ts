/**
 * Synthetic ASDF binary fixture generator.
 *
 * Builds valid ASDF buffers (YAML header + binary blocks) in memory so all
 * parsing logic is verified offline. The block layout mirrors the reference
 * asdf 5.x/6.x implementation (see src/block.ts).
 */
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

import type { AsdfDatatype, ByteOrder } from '../src/types';

export const BLOCK_MAGIC_BYTES = [0xd3, 0x42, 0x4c, 0x4b];

const DATATYPE_BYTES: Record<AsdfDatatype, number> = {
  float32: 4,
  float64: 8,
  uint8: 1,
  uint16: 2,
  uint32: 4,
  int8: 1,
  int16: 2,
  int32: 4,
  float16: 2,
};

/** IEEE 754 float32 → half-precision bits, for float16 fixtures. */
function float32ToHalf(value: number): number {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setFloat32(0, value);
  const bits = new DataView(buffer).getUint32(0);
  const sign = (bits >> 16) & 0x8000;
  const exponent = ((bits >> 23) & 0xff) - 127 + 15;
  const fraction = bits & 0x7fffff;
  if (exponent <= 0) return sign; // zero/subnormal → zero (fixtures stay simple)
  if (exponent >= 0x1f) return sign | 0x7c00; // inf/nan → inf
  return sign | (exponent << 10) | (fraction >> 13);
}

/** Encode numeric values as binary payload bytes in the given byteorder. */
export function encodeValues(
  values: number[],
  datatype: AsdfDatatype,
  byteorder: ByteOrder = 'little',
): Buffer {
  const bytes = DATATYPE_BYTES[datatype];
  const out = Buffer.alloc(values.length * bytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const little = byteorder === 'little';
  values.forEach((value, i) => {
    const offset = i * bytes;
    switch (datatype) {
      case 'float32':
        view.setFloat32(offset, value, little);
        break;
      case 'float64':
        view.setFloat64(offset, value, little);
        break;
      case 'uint8':
        view.setUint8(offset, value);
        break;
      case 'uint16':
        view.setUint16(offset, value, little);
        break;
      case 'uint32':
        view.setUint32(offset, value, little);
        break;
      case 'int8':
        view.setInt8(offset, value);
        break;
      case 'int16':
        view.setInt16(offset, value, little);
        break;
      case 'int32':
        view.setInt32(offset, value, little);
        break;
      case 'float16':
        view.setUint16(offset, float32ToHalf(value), little);
        break;
    }
  });
  return out;
}

/**
 * Minimal greedy LZ4 raw-block compressor for test fixtures (not exported
 * as library API). Produces the same raw block format as python-lz4's
 * `lz4.block.compress`; the asdf chunk wrapper is applied by `lz4Encode`.
 */
function lz4CompressBlock(data: Uint8Array): Buffer {
  const out: number[] = [];
  const pushLength = (length: number): void => {
    // Lengths < 15 ride in the token nibble — extension bytes only for
    // >= 15, encoded as (length - 15) in 255-chunks.
    if (length < 15) return;
    let remaining = length - 15;
    while (remaining >= 255) {
      out.push(255);
      remaining -= 255;
    }
    out.push(remaining);
  };

  let index = 0;
  let literalStart = 0;
  while (index < data.length) {
    let bestLength = 0;
    let bestOffset = 0;
    const searchStart = Math.max(0, index - 65535);
    for (let j = searchStart; j < index; j++) {
      let length = 0;
      while (
        index + length < data.length &&
        data[j + length] === data[index + length]
      ) {
        length++;
      }
      if (length > bestLength) {
        bestLength = length;
        bestOffset = index - j;
      }
    }
    if (bestLength < 4) {
      index++;
      continue;
    }
    const literalLength = index - literalStart;
    const tokenPosition = out.length;
    out.push(0); // placeholder token
    pushLength(literalLength);
    for (let k = literalStart; k < index; k++) out.push(data[k]!);
    out.push(bestOffset & 0xff, bestOffset >> 8);
    pushLength(bestLength - 4);
    out[tokenPosition] =
      (Math.min(literalLength, 15) << 4) | Math.min(bestLength - 4, 15);
    index += bestLength;
    literalStart = index;
  }
  const finalLength = data.length - literalStart;
  if (finalLength > 0 || data.length === 0) {
    out.push(Math.min(finalLength, 15) << 4);
    pushLength(finalLength);
    for (let k = literalStart; k < data.length; k++) out.push(data[k]!);
  }
  return Buffer.from(out);
}

/**
 * Encode a payload the way the reference asdf Lz4Compressor does:
 * 4 MB chunks of [BE uint32 chunk length][LE uint32 chunk size][raw block].
 */
function lz4Encode(payload: Uint8Array): Buffer {
  const chunks: Buffer[] = [];
  for (let start = 0; start < payload.length; start += 1 << 22) {
    const chunkData = payload.subarray(
      start,
      Math.min(start + (1 << 22), payload.length),
    );
    const raw = lz4CompressBlock(chunkData);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(raw.length + 4, 0);
    header.writeUInt32LE(chunkData.length, 4);
    chunks.push(header, raw);
  }
  return Buffer.concat(chunks);
}

export interface BuildBlockOptions {
  payload: Uint8Array;
  compression?: 'none' | 'zlib' | 'lz4';
  /** Block header size, >= 48; extra bytes beyond the fixed fields are zeroed. */
  headerSize?: number;
  flags?: number;
  /** 16-byte MD5 checksum; defaults to the real md5 of the payload. */
  checksum?: Uint8Array;
  /** Extra allocated (padded) bytes written after the payload. */
  allocateExtra?: number;
}

/** Assemble one binary block: magic + header + payload. */
export function buildBlock(options: BuildBlockOptions): Buffer {
  const {
    payload,
    compression = 'none',
    headerSize = 48,
    flags = 0,
    allocateExtra = 0,
  } = options;
  if (headerSize < 48) throw new Error('headerSize must be >= 48');

  const onDisk =
    compression === 'zlib'
      ? deflateSync(payload)
      : compression === 'lz4'
        ? lz4Encode(payload)
        : payload;
  const allocated = onDisk.length + allocateExtra;
  const checksum =
    options.checksum ?? createHash('md5').update(onDisk).digest();
  if (checksum.length !== 16) throw new Error('checksum must be 16 bytes');

  // magic (4) + headerSize field (2) + headerSize bytes of header.
  // Per the reference asdf implementation: usedSize = payload size on disk,
  // dataSize = uncompressed size, checksum over the on-disk payload.
  const header = Buffer.alloc(6 + headerSize);
  header.set(BLOCK_MAGIC_BYTES, 0);
  header.writeUInt16BE(headerSize, 4);
  header.writeUInt32BE(flags, 6);
  header.write(
    compression === 'zlib'
      ? 'zlib'
      : compression === 'lz4'
        ? 'lz4'
        : '\0\0\0\0',
    10,
    'latin1',
  );
  header.writeBigUInt64BE(BigInt(allocated), 14);
  header.writeBigUInt64BE(BigInt(onDisk.length), 22);
  header.writeBigUInt64BE(BigInt(payload.length), 30);
  header.set(checksum, 38);

  return Buffer.concat([header, onDisk, Buffer.alloc(allocateExtra)]);
}

export interface FixtureArray {
  values: number[];
  datatype: AsdfDatatype;
  shape: number[];
  byteorder?: ByteOrder;
  compression?: 'none' | 'zlib' | 'lz4';
}

function headerYaml(arrays: FixtureArray[]): string {
  const lines = [
    '#ASDF 1.0.0',
    '#ASDF_STANDARD 1.6.0',
    '%YAML 1.1',
    '%TAG ! tag:stsci.edu:asdf/',
    '--- !core/asdf-1.1.0',
    'asdf_library: {name: asdf, version: 6.0.0}',
  ];
  arrays.forEach((array, i) => {
    lines.push(`array${i}: !core/ndarray-1.0.0`);
    lines.push(`  source: ${i}`);
    lines.push(`  datatype: ${array.datatype}`);
    lines.push(`  byteorder: ${array.byteorder ?? 'little'}`);
    lines.push(`  shape: [${array.shape.join(', ')}]`);
  });
  lines.push('...', '');
  return lines.join('\n');
}

/**
 * Build a complete ASDF file buffer: YAML header plus one block per array.
 */
export function buildAsdfFile(arrays: FixtureArray[]): Buffer {
  const header = Buffer.from(headerYaml(arrays), 'utf8');
  const blocks = arrays.map((array) =>
    buildBlock({
      payload: encodeValues(
        array.values,
        array.datatype,
        array.byteorder ?? 'little',
      ),
      compression: array.compression ?? 'none',
    }),
  );
  return Buffer.concat([header, ...blocks]);
}
