import { inflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { renderAsdfArray, renderNdarray, stretchBounds } from '../src/render';
import { AsdfError } from '../src/types';

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** Independent CRC32 implementation to validate the chunk checksums. */
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface Chunk {
  type: string;
  data: Buffer;
  crc: number;
}

function parseChunks(png: Buffer): Chunk[] {
  const chunks: Chunk[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const crc = png.readUInt32BE(offset + 8 + length);
    chunks.push({ type, data, crc });
    offset += 12 + length;
  }
  return chunks;
}

/** Inflate the raw pixel rows (filter bytes included) out of the IDAT. */
function rawRows(png: Buffer): Buffer {
  const idat = parseChunks(png).find((chunk) => chunk.type === 'IDAT')!;
  return inflateSync(idat.data);
}

/** RGB bytes of the pixel at image coordinates (x, y from the top). */
function pixel(
  png: Buffer,
  width: number,
  x: number,
  y: number,
): [number, number, number] {
  const rows = rawRows(png);
  const offset = y * (1 + width * 3) + 1 + x * 3;
  return [rows[offset]!, rows[offset + 1]!, rows[offset + 2]!];
}

describe('renderAsdfArray', () => {
  it('emits a valid PNG structure with correct CRCs', () => {
    const png = renderAsdfArray(Float64Array.from([0, 1, 2, 3]), [2, 2]);
    expect(png.subarray(0, 8)).toEqual(PNG_SIGNATURE);

    const chunks = parseChunks(png);
    expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    for (const chunk of chunks) {
      const body = Buffer.concat([
        Buffer.from(chunk.type, 'ascii'),
        chunk.data,
      ]);
      expect(chunk.crc).toBe(crc32(body));
    }

    const ihdr = chunks[0]!;
    expect(ihdr.data.readUInt32BE(0)).toBe(2); // width
    expect(ihdr.data.readUInt32BE(4)).toBe(2); // height
    expect(ihdr.data[8]).toBe(8); // bit depth
    expect(ihdr.data[9]).toBe(2); // truecolor RGB
  });

  it('writes rows bottom-up with filter bytes', () => {
    // 2x3 image: array row 0 = [0, 1, 2] (bottom), row 1 = [3, 4, 5] (top)
    const png = renderAsdfArray(Float64Array.from([0, 1, 2, 3, 4, 5]), [2, 3], {
      colormap: 'gray',
      min: 0,
      max: 5,
    });
    const rows = rawRows(png);
    expect(rows).toHaveLength(2 * (1 + 3 * 3));
    expect(rows[0]).toBe(0); // first row filter byte
    expect(rows[1 + 3 * 3]).toBe(0); // second row filter byte
    // top of the image = array row 1 → gray 153, 204, 255
    expect(pixel(png, 3, 0, 0)).toEqual([153, 153, 153]);
    expect(pixel(png, 3, 2, 0)).toEqual([255, 255, 255]);
    // bottom of the image = array row 0 → gray 0, 51, 102
    expect(pixel(png, 3, 0, 1)).toEqual([0, 0, 0]);
    expect(pixel(png, 3, 1, 1)).toEqual([51, 51, 51]);
  });

  it('renders gray colormap with equal channels', () => {
    const png = renderAsdfArray(Float64Array.from([0, 127.5, 255]), [1, 3], {
      colormap: 'gray',
      min: 0,
      max: 255,
    });
    const rows = rawRows(png);
    expect(rows).toHaveLength(1 + 3 * 3);
    const mid = rows.subarray(4, 7);
    expect(mid[0]).toBe(mid[1]);
    expect(mid[1]).toBe(mid[2]);
    expect(mid[0]).toBe(128); // round(127.5)
  });

  it('shapes the viridis colormap dark-blue at the low end and yellow at the high end', () => {
    const png = renderAsdfArray(Float64Array.from([0, 1]), [1, 2], {
      min: 0,
      max: 1,
    });
    const [loR, loG, loB] = pixel(png, 2, 0, 0);
    expect(loB).toBeGreaterThan(loR);
    expect(loG).toBeLessThan(5);
    const [hiR, hiG, hiB] = pixel(png, 2, 1, 0);
    expect(hiR).toBeGreaterThan(hiG);
    expect(hiG).toBeGreaterThan(hiB);
  });

  it('uses a percentile stretch by default and clips extremes', () => {
    const values = Array.from({ length: 100 }, (_, i) => i);
    const png = renderAsdfArray(Float64Array.from(values), [1, 100], {
      colormap: 'gray',
    });
    // p1..p99 of 0..99 → lo 0, hi 98; value 99 clips to 255.
    expect(pixel(png, 100, 0, 0)).toEqual([0, 0, 0]);
    expect(pixel(png, 100, 99, 0)).toEqual([255, 255, 255]);
  });

  it('stretches with asinh: mid values map to gray 128, bounds to 0/255', () => {
    const png = renderAsdfArray(Float64Array.from([-10, 0, 10]), [1, 3], {
      colormap: 'gray',
      min: -10,
      max: 10,
      stretch: 'asinh',
    });
    expect(pixel(png, 3, 0, 0)).toEqual([0, 0, 0]); // -10 → 0
    expect(pixel(png, 3, 1, 0)).toEqual([128, 128, 128]); // mid → 0.5
    expect(pixel(png, 3, 2, 0)).toEqual([255, 255, 255]); // 10 → 255
  });

  it('renders NaN values as black', () => {
    const png = renderAsdfArray(Float64Array.from([Number.NaN, 5]), [1, 2], {
      colormap: 'gray',
      min: 0,
      max: 10,
    });
    expect(pixel(png, 2, 0, 0)).toEqual([0, 0, 0]);
  });

  it('renders the selected frame of a 3D array, defaulting to the last', () => {
    // two 1x2 frames: frame 0 = [0, 1], frame 1 = [2, 3]
    const last = renderAsdfArray(Float64Array.from([0, 1, 2, 3]), [2, 1, 2], {
      colormap: 'gray',
      min: 0,
      max: 3,
    });
    const first = renderAsdfArray(Float64Array.from([0, 1, 2, 3]), [2, 1, 2], {
      colormap: 'gray',
      min: 0,
      max: 3,
      frame: 0,
    });
    expect(pixel(last, 2, 0, 0)).toEqual([170, 170, 170]); // value 2
    expect(pixel(first, 2, 0, 0)).toEqual([0, 0, 0]); // value 0
  });

  it('rejects arrays with fewer than 2 dimensions', () => {
    expect(() => renderAsdfArray(Float64Array.from([1, 2]), [2])).toThrow(
      AsdfError,
    );
    expect(() => renderAsdfArray(Float64Array.from([1]), [1])).toThrow(
      /need at least 2 dimensions/,
    );
  });

  it('renders a resolved ndarray via the convenience wrapper', () => {
    const png = renderNdarray(
      {
        data: Float64Array.from([1, 2, 3, 4]),
        shape: [2, 2],
        datatype: 'float32',
      },
      { colormap: 'gray' },
    );
    expect(png.subarray(0, 8)).toEqual(PNG_SIGNATURE);
  });
});

describe('stretchBounds', () => {
  it('returns explicit bounds unchanged', () => {
    expect(stretchBounds([1, 2, 3], { min: -5, max: 5 })).toEqual({
      lo: -5,
      hi: 5,
    });
  });

  it('computes percentile bounds and ignores non-finite values', () => {
    const values = [Number.NaN, ...Array.from({ length: 100 }, (_, i) => i)];
    expect(stretchBounds(values)).toEqual({ lo: 0, hi: 98 });
  });

  it('falls back to 0..1 for all-non-finite input', () => {
    expect(stretchBounds([Number.NaN, Number.POSITIVE_INFINITY])).toEqual({
      lo: 0,
      hi: 1,
    });
  });
});
