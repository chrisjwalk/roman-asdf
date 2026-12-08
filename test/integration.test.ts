/**
 * End-to-end test against a real ASDF file written by the reference asdf
 * 6.x Python implementation (the library that writes NASA Roman files):
 * a float32 little-endian 2x3 `data` array and a big-endian uint8 2x2x2
 * `groupdq` array, plus scalar metadata.
 */
import { readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { openAsdf, parseAsdfBuffer } from '../src/index';
import { isNdarrayTag, isTagged, unwrapTag } from '../src/header';
import { resolveNdarray } from '../src/ndarray';
import type { TaggedValue } from '../src/types';

/** Small local tree walker (findNdarrayNodes ships with the CLI feature). */
function firstNdarray(value: unknown): TaggedValue | null {
  if (isTagged(value)) {
    return isNdarrayTag(value.$tag) ? value : firstNdarray(value.value);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstNdarray(item);
      if (found !== null) return found;
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) {
      const found = firstNdarray(item);
      if (found !== null) return found;
    }
  }
  return null;
}

/** Real Roman WCS product (SOC simulated tutorial data, public STScI S3). */
const ROMAN_WCS_FILE = readFileSync(
  new URL('./fixtures/real-roman-wcs.asdf', import.meta.url),
);

const REAL_FILE = readFileSync(
  new URL('./fixtures/real-asdf-6.asdf', import.meta.url),
);

/** Same file with its float32 block zlib-compressed by the reference asdf. */
const ZLIB_FILE = readFileSync(
  new URL('./fixtures/real-asdf-6-zlib.asdf', import.meta.url),
);

describe('real asdf 6.x file (written by the reference implementation)', () => {
  it('parses the header and both blocks end to end', () => {
    const parsed = parseAsdfBuffer(REAL_FILE);

    expect(parsed.version).toBe('1.0.0');
    expect(parsed.blocks).toHaveLength(2);

    const tree = unwrapTag(parsed.tree) as {
      data: TaggedValue;
      groupdq: TaggedValue;
      meta: Record<string, unknown>;
    };
    expect(isTagged(parsed.tree)).toBe(true);
    expect(parsed.tree as TaggedValue).toMatchObject({
      $tag: 'tag:stsci.edu:asdf/core/asdf-1.1.0',
    });
    expect(tree.meta).toEqual({
      instrument: 'WFI',
      obs_id: 'r0000101001001001001_01101_0001_WFI01',
      telescope: 'ROMAN',
    });
  });

  it('hydrates the float32 science data with exact values', () => {
    const parsed = parseAsdfBuffer(REAL_FILE);
    const tree = unwrapTag(parsed.tree) as { data: TaggedValue };
    const resolved = resolveNdarray(tree.data, parsed.blocks);

    expect(resolved.shape).toEqual([2, 3]);
    expect(resolved.datatype).toBe('float32');
    expect(Array.from(resolved.data)).toEqual([
      1.5, 2.5, 3.5, 4.25, 5.75, 6.125,
    ]);
  });

  it('hydrates the uint8 groupdq array with exact values', () => {
    const parsed = parseAsdfBuffer(REAL_FILE);
    const tree = unwrapTag(parsed.tree) as { groupdq: TaggedValue };
    const resolved = resolveNdarray(tree.groupdq, parsed.blocks);

    expect(resolved.shape).toEqual([2, 2, 2]);
    expect(resolved.datatype).toBe('uint8');
    expect(Array.from(resolved.data)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('parses a zlib-compressed block written by the reference implementation', () => {
    const parsed = parseAsdfBuffer(ZLIB_FILE);
    expect(parsed.blocks).toHaveLength(1);

    const block = parsed.blocks[0];
    expect(block?.compression).toBe('zlib');
    // usedSize = compressed payload on disk, dataSize = uncompressed size.
    expect(block?.usedSize).toBeLessThan(block?.dataSize ?? 0n);

    const tree = unwrapTag(parsed.tree) as { data: TaggedValue };
    const resolved = resolveNdarray(tree.data, parsed.blocks);
    expect(resolved.shape).toEqual([1000]);
    expect(Array.from(resolved.data).slice(0, 4)).toEqual([0, 1, 2, 3]);
    expect(resolved.data[999]).toBe(999);
  });

  it('parses the real Roman WCS file with lz4-compressed blocks', () => {
    const parsed = parseAsdfBuffer(ROMAN_WCS_FILE);
    expect(parsed.version).toBe('1.0.0');
    expect(parsed.blocks.length).toBeGreaterThan(0);
    expect(parsed.blocks.some((block) => block.compression === 'lz4')).toBe(
      true,
    );
    // every block decompresses to exactly its dataSize
    for (const block of parsed.blocks) {
      expect(BigInt(block.data.length)).toBe(block.dataSize);
    }
    // and the ndarrays resolve
    const ndarray = firstNdarray(parsed.tree);
    expect(ndarray).not.toBeNull();
    const resolved = resolveNdarray(ndarray!, parsed.blocks);
    expect(resolved.data.length).toBeGreaterThan(0);
  });

  it('openAsdf reads and parses the same file from disk', async () => {
    const path = join(tmpdir(), `roman-asdf-test-${process.pid}.asdf`);
    await writeFile(path, REAL_FILE);
    try {
      const parsed = await openAsdf(path);
      expect(parsed.version).toBe('1.0.0');
      expect(parsed.blocks).toHaveLength(2);
      expect(parsed.yamlText).toContain('!core/ndarray-1.1.0');
    } finally {
      await rm(path, { force: true });
    }
  });
});
