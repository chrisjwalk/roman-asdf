/**
 * Resolves YAML ndarray descriptors into JavaScript TypedArrays.
 *
 * An ndarray node references a binary block (`source`), a datatype, a
 * byteorder and a shape. The resolver maps the datatype to a TypedArray,
 * honors intra-block byte offsets, and byte-swaps the data when the block's
 * byteorder differs from the host system (per the ASDF spec the byteorder
 * defaults to big-endian).
 */
import { isNdarrayTag, isTagged } from './header';
import {
  AsdfError,
  type AsdfBlock,
  type AsdfDatatype,
  type AsdfTypedArray,
  type ByteOrder,
  type NdarrayDescriptor,
  type ResolvedNdarray,
  type TaggedValue,
} from './types';

interface TypedArrayCtor {
  new (length: number): AsdfTypedArray;
  new (
    buffer: ArrayBufferLike,
    byteOffset?: number,
    length?: number,
  ): AsdfTypedArray;
}

interface DatatypeInfo {
  ctor: TypedArrayCtor;
  bytes: number;
  /** False when the on-disk layout cannot back a zero-copy view (float16). */
  direct: boolean;
}

const DATATYPES: Record<AsdfDatatype, DatatypeInfo> = {
  float32: { ctor: Float32Array, bytes: 4, direct: true },
  float64: { ctor: Float64Array, bytes: 8, direct: true },
  uint8: { ctor: Uint8Array, bytes: 1, direct: true },
  uint16: { ctor: Uint16Array, bytes: 2, direct: true },
  uint32: { ctor: Uint32Array, bytes: 4, direct: true },
  int8: { ctor: Int8Array, bytes: 1, direct: true },
  int16: { ctor: Int16Array, bytes: 2, direct: true },
  int32: { ctor: Int32Array, bytes: 4, direct: true },
  // No native Float16Array on Node 20: halfs decode into Float32Array,
  // so a zero-copy view is never possible.
  float16: { ctor: Float32Array, bytes: 2, direct: false },
};

/** IEEE 754 half-precision decode (Node 20 has no Float16Array). */
function float16ToFloat32(half: number): number {
  const sign = half & 0x8000 ? -1 : 1;
  const exponent = (half >> 10) & 0x1f;
  const fraction = half & 0x03ff;
  if (exponent === 0) {
    // zero or subnormal
    return fraction === 0 ? sign * 0 : sign * 2 ** -24 * fraction;
  }
  if (exponent === 0x1f) {
    return fraction === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  }
  return sign * 2 ** (exponent - 15) * (1 + fraction / 0x400);
}

/** Byteorder of the host system this code runs on. */
export function detectHostByteorder(): ByteOrder {
  const probe = new Uint16Array([0x0102]);
  return new Uint8Array(probe.buffer)[0] === 0x02 ? 'little' : 'big';
}

export const HOST_BYTEORDER: ByteOrder = detectHostByteorder();

function shapeSize(shape: number[]): number {
  let size = 1;
  for (const dim of shape) {
    if (!Number.isInteger(dim) || dim < 0) {
      throw new AsdfError(
        `invalid ndarray shape [${shape.join(', ')}]: dimensions must be non-negative integers`,
      );
    }
    size *= dim;
  }
  return size;
}

/** A tagged ndarray node found in a parsed tree, with its dot-path. */
export interface NdarrayLocation {
  path: string;
  descriptor: TaggedValue;
}

/**
 * Find every ndarray node in a parsed ASDF tree (recursing through tagged
 * non-ndarray nodes such as tables), returning dot-paths like "data" or
 * "meta.wcs".
 */
export function findNdarrayNodes(
  tree: unknown,
  prefix = '',
  out: NdarrayLocation[] = [],
): NdarrayLocation[] {
  if (isTagged(tree)) {
    if (isNdarrayTag(tree.$tag)) {
      out.push({ path: prefix || '(root)', descriptor: tree });
    } else {
      findNdarrayNodes(tree.value, prefix, out);
    }
  } else if (Array.isArray(tree)) {
    tree.forEach((item, index) =>
      findNdarrayNodes(item, `${prefix}[${index}]`, out),
    );
  } else if (typeof tree === 'object' && tree !== null) {
    for (const [key, value] of Object.entries(tree)) {
      findNdarrayNodes(value, prefix === '' ? key : `${prefix}.${key}`, out);
    }
  }
  return out;
}

/** Copy `size` elements from the DataView (explicit byteorder) into `data`. */
function copyElements(
  data: AsdfTypedArray,
  view: DataView,
  size: number,
  datatype: AsdfDatatype,
  little: boolean,
): void {
  for (let i = 0; i < size; i++) {
    const offset = i * DATATYPES[datatype].bytes;
    switch (datatype) {
      case 'float32':
        (data as Float32Array)[i] = view.getFloat32(offset, little);
        break;
      case 'float64':
        (data as Float64Array)[i] = view.getFloat64(offset, little);
        break;
      case 'uint8':
        (data as Uint8Array)[i] = view.getUint8(offset);
        break;
      case 'uint16':
        (data as Uint16Array)[i] = view.getUint16(offset, little);
        break;
      case 'uint32':
        (data as Uint32Array)[i] = view.getUint32(offset, little);
        break;
      case 'int8':
        (data as Int8Array)[i] = view.getInt8(offset);
        break;
      case 'int16':
        (data as Int16Array)[i] = view.getInt16(offset, little);
        break;
      case 'int32':
        (data as Int32Array)[i] = view.getInt32(offset, little);
        break;
      case 'float16':
        (data as Float32Array)[i] = float16ToFloat32(
          view.getUint16(offset, little),
        );
        break;
    }
  }
}

/**
 * Hydrate one ndarray node into a TypedArray.
 *
 * Accepts the parsed node either as a plain descriptor or as the
 * `{ $tag, value }` wrapper produced by the header parser.
 *
 * @param descriptor ndarray node: { source, datatype, byteorder, shape, offset }
 * @param blocks    blocks parsed from the same file, in file order
 * @returns { data, shape, datatype } — `data` is a zero-copy view into the
 *   block payload when alignment and byteorder allow it.
 * @throws {AsdfError} on unknown datatypes, bad shapes, out-of-range
 *   sources/offsets or a non-ndarray tagged node.
 */
export function resolveNdarray(
  descriptor: NdarrayDescriptor | TaggedValue,
  blocks: AsdfBlock[],
  hostByteorder: ByteOrder = HOST_BYTEORDER,
): ResolvedNdarray {
  if (isTagged(descriptor)) {
    if (!isNdarrayTag(descriptor.$tag)) {
      throw new AsdfError(
        `not an ndarray node: tag "${descriptor.$tag}" is not a core ndarray tag`,
      );
    }
    descriptor = descriptor.value as NdarrayDescriptor;
  }
  if (typeof descriptor !== 'object' || descriptor === null) {
    throw new AsdfError('ndarray descriptor must be an object');
  }

  const { datatype, shape } = descriptor;
  const info = DATATYPES[datatype];
  if (info === undefined) {
    throw new AsdfError(
      `unsupported ndarray datatype "${datatype}" (supported: ${Object.keys(DATATYPES).join(', ')})`,
    );
  }

  const sourceIndex =
    descriptor.source === undefined ? 0 : Number(descriptor.source);
  if (!Number.isInteger(sourceIndex) || sourceIndex < 0) {
    throw new AsdfError(`invalid ndarray source "${descriptor.source}"`);
  }
  const block = blocks[sourceIndex];
  if (block === undefined) {
    throw new AsdfError(
      `ndarray source ${sourceIndex} is out of range (file has ${blocks.length} block(s))`,
    );
  }

  const offset = descriptor.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new AsdfError(`invalid ndarray offset "${descriptor.offset}"`);
  }

  const size = shapeSize(shape);
  const byteLength = size * info.bytes;
  if (offset + byteLength > block.data.length) {
    throw new AsdfError(
      `ndarray extends past block ${sourceIndex} payload: needs ${offset + byteLength} bytes at offset ${offset}, block has ${block.data.length}`,
    );
  }

  const byteorder: ByteOrder = descriptor.byteorder ?? 'big';
  if (byteorder !== 'little' && byteorder !== 'big') {
    throw new AsdfError(
      `invalid ndarray byteorder "${byteorder}" (expected "little" or "big")`,
    );
  }

  const Ctor = info.ctor;
  const absoluteOffset = block.data.byteOffset + offset;
  const aligned = info.direct && absoluteOffset % info.bytes === 0;
  const needsSwap =
    info.direct && info.bytes > 1 && byteorder !== hostByteorder;

  let data: AsdfTypedArray;
  if (aligned && !needsSwap) {
    // Zero-copy view into the block payload.
    data = new Ctor(block.data.buffer, absoluteOffset, size);
  } else {
    data = new Ctor(size);
    const view = new DataView(
      block.data.buffer,
      block.data.byteOffset + offset,
      byteLength,
    );
    copyElements(data, view, size, datatype, byteorder === 'little');
  }

  return { data, shape: [...shape], datatype };
}
