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
};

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
    }
  });
  return out;
}

export interface BuildBlockOptions {
  payload: Uint8Array;
  compression?: 'none' | 'zlib';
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

  const onDisk = compression === 'zlib' ? deflateSync(payload) : payload;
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
  header.write(compression === 'zlib' ? 'zlib' : '\0\0\0\0', 10, 'latin1');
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
  compression?: 'none' | 'zlib';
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
