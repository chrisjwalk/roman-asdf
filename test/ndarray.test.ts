import { describe, expect, it } from 'vitest';

import { parseBlockAt } from '../src/block';
import { unwrapTag } from '../src/header';
import { parseAsdfBuffer } from '../src/index';
import {
  HOST_BYTEORDER,
  findNdarrayNodes,
  resolveNdarray,
} from '../src/ndarray';
import { AsdfError } from '../src/types';
import type { AsdfDatatype, ByteOrder } from '../src/types';
import { buildAsdfFile, buildBlock, encodeValues } from './fixtures';

function resolveFirstArray(
  arrays: Parameters<typeof buildAsdfFile>[0],
): ReturnType<typeof resolveNdarray> {
  const file = parseAsdfBuffer(buildAsdfFile(arrays));
  const tree = unwrapTag(file.tree) as { array0: unknown };
  return resolveNdarray(tree.array0 as never, file.blocks);
}

describe('resolveNdarray', () => {
  it('hydrates a little-endian float32 ndarray with exact pixel values', () => {
    const resolved = resolveFirstArray([
      {
        values: [1.5, -2.25, 3.125, 4.0625, 5, 6],
        datatype: 'float32',
        shape: [2, 3],
        byteorder: 'little',
      },
    ]);

    expect(resolved.shape).toEqual([2, 3]);
    expect(resolved.datatype).toBe('float32');
    expect(resolved.data).toBeInstanceOf(Float32Array);
    expect(Array.from(resolved.data)).toEqual([
      1.5, -2.25, 3.125, 4.0625, 5, 6,
    ]);
  });

  it('hydrates a zlib-compressed uint16 ndarray', () => {
    const values = [0, 1, 255, 256, 65535, 32768];
    const resolved = resolveFirstArray([
      { values, datatype: 'uint16', shape: [3, 2], compression: 'zlib' },
    ]);

    expect(resolved.data).toBeInstanceOf(Uint16Array);
    expect(Array.from(resolved.data)).toEqual(values);
  });

  it('byte-swaps a big-endian float32 ndarray to host order', () => {
    const values = [1.5, -2.25, 3.125, 4.0625];
    const resolved = resolveFirstArray([
      { values, datatype: 'float32', shape: [2, 2], byteorder: 'big' },
    ]);

    expect(resolved.data).toBeInstanceOf(Float32Array);
    expect(Array.from(resolved.data)).toEqual(values);
  });

  it('byte-swaps a big-endian int32 ndarray to host order', () => {
    const values = [-2147483648, -1, 0, 2147483647];
    const resolved = resolveFirstArray([
      { values, datatype: 'int32', shape: [4], byteorder: 'big' },
    ]);

    expect(resolved.data).toBeInstanceOf(Int32Array);
    expect(Array.from(resolved.data)).toEqual(values);
  });

  it('is a no-op for uint8 regardless of byteorder', () => {
    const resolved = resolveFirstArray([
      {
        values: [0, 1, 2, 254, 255],
        datatype: 'uint8',
        shape: [5],
        byteorder: 'big',
      },
    ]);
    expect(Array.from(resolved.data)).toEqual([0, 1, 2, 254, 255]);
  });

  it('decodes float16 into Float32Array (no zero-copy path)', () => {
    const resolved = resolveFirstArray([
      {
        values: [0, 1, 1.5, -2, 65504, 0.5, 2.5],
        datatype: 'float16',
        shape: [7],
        byteorder: 'little',
      },
    ]);
    expect(resolved.data).toBeInstanceOf(Float32Array);
    expect(Array.from(resolved.data)).toEqual([0, 1, 1.5, -2, 65504, 0.5, 2.5]);
  });

  it('byte-swaps big-endian float16 data', () => {
    const resolved = resolveFirstArray([
      {
        values: [1.5, -2],
        datatype: 'float16',
        shape: [2],
        byteorder: 'big',
      },
    ]);
    expect(Array.from(resolved.data)).toEqual([1.5, -2]);
  });

  it('supports every datatype in the spec', () => {
    const datatypes: Array<{ datatype: AsdfDatatype; values: number[] }> = [
      { datatype: 'float32', values: [1.25, -2.5] },
      { datatype: 'float64', values: [1.25, -2.5] },
      { datatype: 'uint8', values: [1, 255] },
      { datatype: 'uint16', values: [1, 65535] },
      { datatype: 'uint32', values: [1, 4294967295] },
      { datatype: 'int8', values: [-128, 127] },
      { datatype: 'int16', values: [-32768, 32767] },
      { datatype: 'int32', values: [-2147483648, 2147483647] },
    ];
    for (const { datatype, values } of datatypes) {
      const resolved = resolveFirstArray([
        { values, datatype, shape: [2], byteorder: 'little' },
      ]);
      expect(Array.from(resolved.data)).toEqual(values);
      expect(resolved.datatype).toBe(datatype);
    }
  });

  it('honors a byte offset within a block payload', () => {
    const first = encodeValues([1.5, 2.5], 'float32', 'little');
    const second = encodeValues([3.5, 4.5], 'float32', 'little');
    const block = parseBlockAt(
      buildBlock({ payload: Buffer.concat([first, second]) }),
      0,
    );

    const resolved = resolveNdarray(
      {
        source: 0,
        datatype: 'float32',
        byteorder: 'little',
        shape: [2],
        offset: first.length,
      },
      [block],
    );

    expect(Array.from(resolved.data)).toEqual([3.5, 4.5]);
  });

  it('accepts a numeric-string source like real ASDF files use', () => {
    const resolved = resolveFirstArray([
      { values: [1, 2], datatype: 'uint8', shape: [2] },
    ]);
    expect(resolved.shape).toEqual([2]);

    const file = parseAsdfBuffer(
      buildAsdfFile([{ values: [9], datatype: 'uint8', shape: [1] }]),
    );
    const withStringSource = resolveNdarray(
      { source: '0', datatype: 'uint8', shape: [1] } as never,
      file.blocks,
    );
    expect(Array.from(withStringSource.data)).toEqual([9]);
  });

  it('accepts a tagged ndarray node and rejects non-ndarray tags', () => {
    const file = parseAsdfBuffer(
      buildAsdfFile([{ values: [42], datatype: 'uint8', shape: [1] }]),
    );
    const tree = unwrapTag(file.tree) as {
      array0: { $tag: string; value: unknown };
    };
    const resolved = resolveNdarray(tree.array0, file.blocks);
    expect(Array.from(resolved.data)).toEqual([42]);

    expect(() =>
      resolveNdarray({ $tag: '!wcs/wcs-1.2.0', value: {} }, file.blocks),
    ).toThrow(/not an ndarray node/);
  });

  it('throws clear errors for bad descriptors', () => {
    const file = parseAsdfBuffer(
      buildAsdfFile([{ values: [1], datatype: 'uint8', shape: [1] }]),
    );

    expect(() =>
      resolveNdarray(
        { datatype: 'float128', shape: [1] } as never,
        file.blocks,
      ),
    ).toThrow(/unsupported ndarray datatype "float128"/);

    expect(() =>
      resolveNdarray(
        { source: 3, datatype: 'uint8', shape: [1] } as never,
        file.blocks,
      ),
    ).toThrow(/source 3 is out of range/);

    expect(() =>
      resolveNdarray(
        { source: 0, datatype: 'uint8', shape: [1], offset: 5 } as never,
        file.blocks,
      ),
    ).toThrow(/extends past block 0 payload/);

    expect(() =>
      resolveNdarray(
        { source: 0, datatype: 'uint8', shape: [-1] } as never,
        file.blocks,
      ),
    ).toThrow(/dimensions must be non-negative integers/);

    expect(() =>
      resolveNdarray(
        {
          source: 0,
          datatype: 'uint8',
          shape: [1],
          byteorder: 'middle',
        } as never,
        file.blocks,
      ),
    ).toThrow(/invalid ndarray byteorder "middle"/);

    expect(() => resolveNdarray(null as never, file.blocks)).toThrow(AsdfError);
  });

  it('detects the host byteorder consistently', () => {
    expect(HOST_BYTEORDER === 'little' || HOST_BYTEORDER === 'big').toBe(true);
    const expected: ByteOrder =
      new Uint8Array(new Uint16Array([0x0102]).buffer)[0] === 0x02
        ? 'little'
        : 'big';
    expect(HOST_BYTEORDER).toBe(expected);
  });
});

describe('findNdarrayNodes', () => {
  const ndarray = {
    $tag: '!core/ndarray-1.0.0',
    value: { source: 0, datatype: 'uint8', shape: [1] },
  };

  it('finds ndarrays at the root and under plain objects', () => {
    const locations = findNdarrayNodes({ data: ndarray, meta: { x: 1 } });
    expect(locations.map((location) => location.path)).toEqual(['data']);
  });

  it('recurses through tagged non-ndarray nodes (tables, wcs)', () => {
    const tree = {
      table: {
        $tag: '!core/table-1.0.0',
        value: { columns: { flux: ndarray } },
      },
    };
    const locations = findNdarrayNodes(tree);
    expect(locations.map((location) => location.path)).toEqual([
      'table.columns.flux',
    ]);
  });

  it('finds ndarrays inside sequences', () => {
    const locations = findNdarrayNodes({ list: [ndarray, 42] });
    expect(locations.map((location) => location.path)).toEqual(['list[0]']);
  });

  it('handles a tree that is itself an ndarray node', () => {
    const locations = findNdarrayNodes(ndarray);
    expect(locations.map((location) => location.path)).toEqual(['(root)']);
  });

  it('returns an empty list for trees without ndarrays', () => {
    expect(findNdarrayNodes({ a: 1, b: [true, null] })).toEqual([]);
  });
});
