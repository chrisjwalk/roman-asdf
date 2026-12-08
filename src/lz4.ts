/**
 * Zero-dependency LZ4 decompression for ASDF blocks.
 *
 * The reference asdf implementation compresses blocks with python-lz4's
 * `lz4.block` (raw block format, not the frame format), chunking the input
 * at 4 MB. Each chunk on disk is:
 *
 *   [uint32 BE: compressed chunk length][uint32 LE: uncompressed length]
 *   [raw LZ4 block]
 *
 * The raw block format is: a token byte (high nibble = literal length,
 * low nibble = match length - 4; 15 means "extended"), literals, then a
 * little-endian uint16 match offset, then match-length extension bytes.
 * The final sequence carries literals only.
 */
import { AsdfError } from './types';

/** Chunk size used by the reference compressor (compression_block_size). */
const REFERENCE_CHUNK_SIZE = 1 << 22;

/**
 * Decompress one raw LZ4 block into `expectedSize` bytes.
 *
 * @throws {AsdfError} on truncated data, invalid offsets or output
 *   overruns.
 */
export function decompressLz4Block(
  input: Uint8Array,
  expectedSize: number,
): Uint8Array {
  const output = new Uint8Array(expectedSize);
  let source = 0;
  let destination = 0;

  const readByte = (): number => {
    if (source >= input.length) {
      throw new AsdfError('lz4 block: unexpected end of compressed data');
    }
    return input[source++]!;
  };

  // Length extension bytes exist only when the token nibble is exactly 15:
  // the extension then encodes (length - 15) in 255-chunks. Nibbles 0-14
  // carry the length directly — including match nibble 13/14, which mean
  // lengths 17/18 with NO extension.
  const readExtensions = (): number => {
    let length = 0;
    let extra: number;
    do {
      extra = readByte();
      length += extra;
    } while (extra === 255);
    return length;
  };

  while (destination < expectedSize) {
    const token = readByte();
    const literalNibble = token >> 4;
    const literalLength =
      literalNibble === 15 ? 15 + readExtensions() : literalNibble;
    if (literalLength > 0) {
      if (source + literalLength > input.length) {
        throw new AsdfError('lz4 block: truncated literals');
      }
      if (destination + literalLength > expectedSize) {
        throw new AsdfError('lz4 block: literals past end of output');
      }
      output.set(input.subarray(source, source + literalLength), destination);
      source += literalLength;
      destination += literalLength;
    }
    if (destination === expectedSize) break; // last sequence: literals only

    if (source + 2 > input.length) {
      throw new AsdfError('lz4 block: truncated match offset');
    }
    const offset = input[source]! | (input[source + 1]! << 8);
    source += 2;
    if (offset === 0 || offset > destination) {
      throw new AsdfError('lz4 block: invalid match offset');
    }
    const matchNibble = token & 0x0f;
    const matchLength =
      matchNibble === 15 ? 19 + readExtensions() : matchNibble + 4;
    if (destination + matchLength > expectedSize) {
      throw new AsdfError('lz4 block: match past end of output');
    }
    // Copy byte-by-byte: matches may overlap the output region.
    for (let i = 0; i < matchLength; i++) {
      output[destination] = output[destination - offset]!;
      destination++;
    }
  }

  return output;
}

/**
 * Decompress an asdf-style lz4 block payload: the sequence of
 * [BE uint32 chunk length][LE uint32 chunk size][raw block] chunks.
 *
 * @param payload on-disk payload (`usedSize` bytes)
 * @param expectedSize total uncompressed size (`dataSize`)
 */
export function decompressLz4Payload(
  payload: Uint8Array,
  expectedSize: number,
): Uint8Array {
  const output = new Uint8Array(expectedSize);
  let source = 0;
  let destination = 0;

  while (source < payload.length) {
    if (source + 4 > payload.length) {
      throw new AsdfError('lz4 payload: truncated chunk header');
    }
    const chunkLength = new DataView(
      payload.buffer,
      payload.byteOffset + source,
      4,
    ).getUint32(0); // big-endian
    source += 4;
    if (source + chunkLength > payload.length) {
      throw new AsdfError('lz4 payload: truncated chunk');
    }
    const chunk = payload.subarray(source, source + chunkLength);
    source += chunkLength;
    if (chunk.length < 4) {
      throw new AsdfError('lz4 payload: chunk too small');
    }
    const chunkSize = new DataView(chunk.buffer, chunk.byteOffset, 4).getUint32(
      0,
      true,
    ); // little-endian
    if (chunkSize > REFERENCE_CHUNK_SIZE) {
      throw new AsdfError(
        `lz4 payload: chunk inflates to ${chunkSize} bytes, larger than the ${REFERENCE_CHUNK_SIZE}-byte reference chunk size`,
      );
    }
    const inflated = decompressLz4Block(chunk.subarray(4), chunkSize);
    if (destination + inflated.length > output.length) {
      throw new AsdfError('lz4 payload: inflates past dataSize');
    }
    output.set(inflated, destination);
    destination += inflated.length;
  }

  if (destination !== expectedSize) {
    throw new AsdfError(
      `lz4 payload inflated to ${destination} bytes, expected dataSize ${expectedSize}`,
    );
  }
  return output;
}
