/**
 * Render ndarrays as PNG preview images ("pretty pictures").
 *
 * Zero extra dependencies: the PNG format is trivial (signature + IHDR +
 * zlib-deflated IDAT + IEND, each with a CRC32), and node:zlib provides
 * the deflate step. Two colormaps: `viridis` (polynomial approximation of
 * the matplotlib colormap) and `gray`.
 */
import { deflateSync } from 'node:zlib';

import { AsdfError, type AsdfTypedArray, type ResolvedNdarray } from './types';

export type ColormapName = 'gray' | 'viridis';

export interface RenderOptions {
  /** Colormap; viridis by default. */
  colormap?: ColormapName;
  /**
   * Intensity scaling: `linear` (default) maps bounds straight to
   * black/white; `asinh` compresses the bright end the way astronomy
   * viewers do, keeping faint structure visible next to bright cores.
   */
  stretch?: 'linear' | 'asinh';
  /** Explicit stretch bounds; defaults to a [1, 99] percentile stretch. */
  min?: number;
  max?: number;
  /** Percentiles for the default stretch, e.g. [0, 100] for min/max. */
  percentile?: [number, number];
  /**
   * For arrays with leading dimensions (e.g. a [ngroups, y, x] ramp),
   * which frame to render — 0-based; the last frame by default (the
   * most-exposed resultant of a ramp).
   */
  frame?: number;
}

export interface RenderBounds {
  lo: number;
  hi: number;
}

export interface StretchParams {
  lo: number;
  hi: number;
  stretch: 'linear' | 'asinh';
}

// asinh softening: how aggressively the bright end is compressed.
const ASINH_SOFTENING = 10;

/**
 * Map one value to [0, 1] under the chosen stretch; non-finite values
 * map to 0 (black). Shared by the PNG and terminal renderers.
 */
export function stretchValue(value: number, params: StretchParams): number {
  if (!Number.isFinite(value)) return 0;
  const range = params.hi > params.lo ? params.hi - params.lo : 1;
  if (params.stretch === 'asinh') {
    const mid = (params.lo + params.hi) / 2;
    const halfRange = range / 2;
    const t =
      (Math.asinh(((value - mid) / halfRange) * ASINH_SOFTENING) /
        Math.asinh(ASINH_SOFTENING) +
        1) /
      2;
    return Math.max(0, Math.min(1, t));
  }
  return Math.max(0, Math.min(1, (value - params.lo) / range));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Polynomial approximation of the matplotlib viridis colormap on [0, 1]. */
export function colormapRgb(
  t: number,
  colormap: ColormapName,
): [number, number, number] {
  if (colormap === 'gray') {
    const v = Math.max(0, Math.min(1, t));
    return [v, v, v];
  }
  return viridisRgb(t);
}

/** Polynomial approximation of the matplotlib viridis colormap on [0, 1]. */
function viridisRgb(t: number): [number, number, number] {
  const r =
    0.280268003 -
    0.143510503 * t +
    2.225793877 * t ** 2 -
    14.81508816 * t ** 3 +
    25.21266522 * t ** 4 -
    11.18358024 * t ** 5;
  const g =
    -0.002117546 +
    1.617109353 * t -
    1.909305001 * t ** 2 +
    2.701528864 * t ** 3 -
    1.685245386 * t ** 4 -
    0.1787582714 * t ** 5;
  const b =
    0.300805532 +
    2.614650302 * t -
    12.01913909 * t ** 2 +
    28.93355711 * t ** 3 -
    33.49129476 * t ** 4 +
    13.76205358 * t ** 5;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return [clamp(r), clamp(g), clamp(b)];
}

/** Stretch bounds for an array: explicit overrides, else percentile stretch. */
export function stretchBounds(
  data: ArrayLike<number>,
  options: RenderOptions = {},
): RenderBounds {
  if (options.min !== undefined && options.max !== undefined) {
    return { lo: options.min, hi: options.max };
  }
  const [percentileLo, percentileHi] = options.percentile ?? [1, 99];
  // Sample large arrays; the sample is plenty for percentile stretching.
  const stride = Math.max(1, Math.floor(data.length / 100_000));
  const samples: number[] = [];
  for (let i = 0; i < data.length; i += stride) {
    const value = data[i]!;
    if (Number.isFinite(value)) samples.push(value);
  }
  if (samples.length === 0) return { lo: 0, hi: 1 };
  samples.sort((a, b) => a - b);
  const index = (percentile: number) =>
    Math.min(
      samples.length - 1,
      Math.max(0, Math.floor((percentile / 100) * (samples.length - 1))),
    );
  return {
    lo: options.min ?? samples[index(percentileLo)]!,
    hi: options.max ?? samples[index(percentileHi)]!,
  };
}

/**
 * Encode an ndarray (or a plain typed array + shape) as a PNG buffer.
 *
 * The last two dimensions are the image; leading dimensions are frames.
 * Rows are written bottom-up so the image matches the astronomy
 * convention (first row of the array = bottom of the picture).
 *
 * @throws {AsdfError} if the array has fewer than 2 dimensions.
 */
export function renderAsdfArray(
  data: AsdfTypedArray,
  shape: number[],
  options: RenderOptions = {},
): Buffer {
  if (shape.length < 2) {
    throw new AsdfError(
      `cannot render a ${shape.length}D array as an image (need at least 2 dimensions)`,
    );
  }
  const colormap = options.colormap ?? 'viridis';
  const height = shape[shape.length - 2]!;
  const width = shape[shape.length - 1]!;
  const planeLength = width * height;
  const frames = data.length / planeLength;
  const frame = Math.min(
    Math.max(Math.trunc(options.frame ?? frames - 1), 0),
    frames - 1,
  );
  const plane =
    shape.length === 2
      ? data
      : data.subarray(frame * planeLength, (frame + 1) * planeLength);

  const { lo, hi } = stretchBounds(plane, options);
  const params: StretchParams = {
    lo,
    hi,
    stretch: options.stretch ?? 'linear',
  };

  // Each row: 1 filter byte + width * 3 RGB bytes.
  const raw = Buffer.alloc((1 + width * 3) * height);
  for (let y = 0; y < height; y++) {
    const sourceY = height - 1 - y; // astronomy orientation: flip vertically
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const value = plane[sourceY * width + x]!;
      const [r, g, b] = colormapRgb(stretchValue(value, params), colormap);
      const offset = rowStart + 1 + x * 3;
      raw[offset] = Math.round(r * 255);
      raw[offset + 1] = Math.round(g * 255);
      raw[offset + 2] = Math.round(b * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Convenience wrapper: render a resolved ndarray. */
export function renderNdarray(
  resolved: ResolvedNdarray,
  options: RenderOptions = {},
): Buffer {
  return renderAsdfArray(resolved.data, resolved.shape, options);
}
