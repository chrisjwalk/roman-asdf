/**
 * Shared types for the roman-asdf package.
 */

/** Error thrown for malformed or unsupported ASDF input. */
export class AsdfError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AsdfError';
  }
}

/** Byte orders supported by ASDF ndarray blocks. */
export type ByteOrder = 'little' | 'big';

/** ASDF datatypes supported by the ndarray resolver. */
export type AsdfDatatype =
  | 'float32'
  | 'float64'
  | 'uint8'
  | 'uint16'
  | 'uint32'
  | 'int8'
  | 'int16'
  | 'int32'
  | 'float16';

/**
 * A YAML node carrying a custom ASDF tag, as produced by the header parser.
 * ASDF tags (!core/ndarray-1.0.0, !wcs/wcs-1.2.0, !roman/...) are unknown to
 * js-yaml, so tagged nodes are wrapped and the tag preserved in `$tag`.
 */
export interface TaggedValue {
  /** The resolved tag name, e.g. "tag:stsci.edu:asdf/core/ndarray-1.0.0". */
  $tag: string;
  /** The untagged YAML value. */
  value: unknown;
}

/** One binary block (BLK) found after the YAML header. */
export interface AsdfBlock {
  /** 0-based position among the file's blocks — the `source` value ndarrays reference. */
  index: number;
  /** Byte offset of the block magic (\xd3BLK) within the source buffer. */
  offset: number;
  /** Size in bytes of the block header, typically 48. */
  headerSize: number;
  /** Raw flags bitmask from the block header. */
  flags: number;
  /** Compression code: '' for uncompressed blocks, otherwise e.g. 'zlib'. */
  compression: string;
  allocatedSize: bigint;
  usedSize: bigint;
  dataSize: bigint;
  /** 16-byte MD5 checksum from the block header. */
  checksum: Uint8Array;
  /** Byte offset of the block payload (offset + 6 + headerSize). */
  payloadOffset: number;
  /** Decompressed payload, `usedSize` bytes. */
  data: Uint8Array;
}

/** The YAML description of one ndarray, e.g. a !core/ndarray-1.0.0 node. */
export interface NdarrayDescriptor {
  /** 0-based index of the source block (ASDF allows a numeric string here). */
  source?: number | string;
  datatype: AsdfDatatype;
  byteorder?: ByteOrder;
  shape: number[];
  /** Byte offset of the array within the block payload. */
  offset?: number;
}

/** Union of the TypedArray views used for hydrated ndarrays. */
export type AsdfTypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;

/** An ndarray hydrated into a JavaScript TypedArray. */
export interface ResolvedNdarray {
  data: AsdfTypedArray;
  shape: number[];
  datatype: AsdfDatatype;
}

/** The result of parsing an ASDF file or buffer. */
export interface ParsedAsdf {
  /** ASDF standard version from the first line, e.g. "1.0.0". */
  version: string | null;
  /** Parsed YAML tree; tagged nodes are wrapped as {@link TaggedValue}. */
  tree: unknown;
  /** Raw YAML header text. */
  yamlText: string;
  /** Byte offset just past the YAML document-end marker; the first block starts here. */
  yamlEnd: number;
  /** All binary blocks found after the YAML header, payloads decompressed. */
  blocks: AsdfBlock[];
}
