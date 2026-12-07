import { describe, expect, it } from 'vitest';

import {
  ASDF_MAGIC,
  dumpAsdfTree,
  findYamlEndMarker,
  isNdarrayTag,
  isTagged,
  parseAsdfHeader,
  unwrapTag,
} from '../src/header';
import { AsdfError, type TaggedValue } from '../src/types';

/** Real-world style header: `%TAG` directive + core, wcs and Roman tags. */
const REAL_STYLE_HEADER = [
  '#ASDF 1.0.0',
  '#ASDF_STANDARD 1.6.0',
  '%YAML 1.1',
  '%TAG ! tag:stsci.edu:asdf/',
  '--- !core/asdf-1.1.0',
  'asdf_library: {name: asdf, version: 6.0.0}',
  'data: !core/ndarray-1.0.0',
  '  source: 0',
  '  datatype: float32',
  '  byteorder: little',
  '  shape: [2, 3]',
  'wcs: !wcs/wcs-1.2.0',
  '  name: RA---TAN',
  '  axes:',
  '    - !wcs/step-1.2.0',
  '      direction: +',
  '      size: 0.11',
  'roman: !<asdf://stsci.edu/datamodels/roman/tags/ramp-2.2.0>',
  '  meta: {telescope: ROMAN, instrument: WFI}',
  'pointing: !roman/pointing-1.0.0 SKY',
  'plain: {nested: [1, 2, 3], scalar: hello}',
  '...',
].join('\n');

function headerBuffer(header: string, trailing = '\n'): Buffer {
  return Buffer.concat([Buffer.from(header, 'utf8'), Buffer.from(trailing)]);
}

describe('parseAsdfHeader', () => {
  it('rejects buffers that do not start with the ASDF magic', () => {
    expect(() => parseAsdfHeader(Buffer.from('--- not asdf\n...\n'))).toThrow(
      AsdfError,
    );
    expect(() => parseAsdfHeader(new Uint8Array(3))).toThrow(AsdfError);
    expect(() => parseAsdfHeader(Buffer.from('just some plain text'))).toThrow(
      AsdfError,
    );
  });

  it('extracts the ASDF standard version from the first line', () => {
    const header = parseAsdfHeader(headerBuffer('#ASDF 1.0.0\n---\na: 1\n...'));
    expect(header.version).toBe('1.0.0');
  });

  it('parses custom core, wcs and Roman tags without throwing', () => {
    const header = parseAsdfHeader(headerBuffer(REAL_STYLE_HEADER));
    expect(header.version).toBe('1.0.0');

    const tree = unwrapTag(header.tree) as Record<string, unknown>;
    expect(isTagged(header.tree)).toBe(true);
    expect((header.tree as TaggedValue).$tag).toBe(
      'tag:stsci.edu:asdf/core/asdf-1.1.0',
    );

    const data = tree.data as TaggedValue;
    expect(isTagged(data)).toBe(true);
    // %TAG directive resolves !core/... to the full URI form.
    expect(data.$tag).toBe('tag:stsci.edu:asdf/core/ndarray-1.0.0');
    expect(data.value).toEqual({
      source: 0,
      datatype: 'float32',
      byteorder: 'little',
      shape: [2, 3],
    });
  });

  it('preserves nested wcs tags on mappings inside sequences', () => {
    const tree = unwrapTag(
      parseAsdfHeader(headerBuffer(REAL_STYLE_HEADER)).tree,
    ) as {
      wcs: TaggedValue;
    };
    const wcs = tree.wcs;
    expect(wcs.$tag).toBe('tag:stsci.edu:asdf/wcs/wcs-1.2.0');
    const wcsValue = wcs.value as { axes: TaggedValue[] };
    expect(wcsValue.axes).toHaveLength(1);
    expect(wcsValue.axes[0]?.$tag).toBe('tag:stsci.edu:asdf/wcs/step-1.2.0');
    expect(wcsValue.axes[0]?.value).toEqual({ direction: '+', size: 0.11 });
  });

  it('preserves verbatim Roman tags with asdf:// URIs', () => {
    const tree = unwrapTag(
      parseAsdfHeader(headerBuffer(REAL_STYLE_HEADER)).tree,
    ) as {
      roman: TaggedValue;
    };
    expect(tree.roman.$tag).toBe(
      'asdf://stsci.edu/datamodels/roman/tags/ramp-2.2.0',
    );
    expect(tree.roman.value).toEqual({
      meta: { telescope: 'ROMAN', instrument: 'WFI' },
    });
  });

  it('wraps tagged scalars and leaves untagged values untouched', () => {
    const tree = unwrapTag(
      parseAsdfHeader(headerBuffer(REAL_STYLE_HEADER)).tree,
    ) as {
      pointing: TaggedValue;
      plain: unknown;
    };
    expect(tree.pointing.$tag).toBe('tag:stsci.edu:asdf/roman/pointing-1.0.0');
    expect(tree.pointing.value).toBe('SKY');
    expect(isTagged(tree.plain)).toBe(false);
    expect(tree.plain).toEqual({ nested: [1, 2, 3], scalar: 'hello' });
  });

  it('keeps the raw shorthand tag when no %TAG directive is present', () => {
    const header = [
      '#ASDF 1.0.0',
      '---',
      'data: !core/ndarray-1.0.0',
      '  source: 0',
      '  shape: [4]',
      '...',
    ].join('\n');
    const tree = unwrapTag(parseAsdfHeader(headerBuffer(header)).tree) as {
      data: TaggedValue;
    };
    expect(tree.data.$tag).toBe('!core/ndarray-1.0.0');
  });

  it('handles CRLF document-end markers', () => {
    const header = [
      '#ASDF 1.0.0',
      '---',
      'data: !core/ndarray-1.0.0 {source: 0, shape: [2]}',
      '...',
    ].join('\r\n');
    const parsed = parseAsdfHeader(headerBuffer(header, '\r\n'));
    const tree = unwrapTag(parsed.tree) as { data: TaggedValue };
    expect(parsed.version).toBe('1.0.0');
    expect(tree.data.$tag).toBe('!core/ndarray-1.0.0');
    expect(tree.data.value).toEqual({ source: 0, shape: [2] });
  });

  it('reports the byte offset just past the document-end marker', () => {
    const header = '#ASDF 1.0.0\n---\na: 1\n...';
    const parsed = parseAsdfHeader(headerBuffer(header));
    expect(parsed.yamlEnd).toBe(Buffer.byteLength(header) + 1);

    const crlf = '#ASDF 1.0.0\r\n---\r\na: 1\r\n...';
    const parsedCrlf = parseAsdfHeader(headerBuffer(crlf, '\r\n'));
    expect(parsedCrlf.yamlEnd).toBe(Buffer.byteLength(crlf) + 2);
  });

  it('handles a document ending at EOF without a trailing newline', () => {
    const header = '#ASDF 1.0.0\n---\na: 1\n...';
    const buffer = Buffer.from(header, 'utf8');
    const parsed = parseAsdfHeader(buffer);
    expect(parsed.yamlEnd).toBe(buffer.length);
    expect(parsed.tree).toEqual({ a: 1 });
  });

  it('throws a clear error when the document-end marker is missing', () => {
    expect(() =>
      parseAsdfHeader(Buffer.from('#ASDF 1.0.0\n---\na: 1')),
    ).toThrow(/document-end marker/);
  });

  it('throws a clear error for invalid YAML', () => {
    expect(() =>
      parseAsdfHeader(Buffer.from('#ASDF 1.0.0\n---\n{unclosed\n...\n')),
    ).toThrow(/failed to parse ASDF YAML header/);
  });

  it('parses binary data after the marker by ignoring it', () => {
    const header = '#ASDF 1.0.0\n---\na: 1\n...';
    const buffer = Buffer.concat([
      headerBuffer(header),
      Buffer.from([0xd3, 0x42, 0x4c, 0x4b, 0x00, 0x00]), // block magic garbage
    ]);
    const parsed = parseAsdfHeader(buffer);
    expect(parsed.yamlText).toBe(`${header}\n`);
    expect(parsed.tree).toEqual({ a: 1 });
  });
});

describe('findYamlEndMarker', () => {
  it('finds LF markers', () => {
    const buffer = Buffer.from('a: 1\n...\n\xd3BLK');
    expect(findYamlEndMarker(buffer)).toBe(Buffer.from('a: 1').length);
  });

  it('finds CRLF markers', () => {
    const buffer = Buffer.from('a: 1\r\n...\r\n\xd3BLK');
    expect(findYamlEndMarker(buffer)).toBe(Buffer.from('a: 1').length);
  });

  it('returns -1 when no marker exists', () => {
    expect(findYamlEndMarker(Buffer.from('a: 1\n...'))).toBe(-1);
    expect(findYamlEndMarker(Buffer.from('a: 1'))).toBe(-1);
  });

  it('prefers the earliest marker when binary data contains an LF marker after a CRLF header', () => {
    const header = Buffer.from('a: 1\r\n...\r\n');
    const binary = Buffer.concat([
      Buffer.from([0xd3, 0x42, 0x4c, 0x4b]),
      Buffer.from('payload'),
      Buffer.from('\n...\n'), // stray LF marker inside the binary block
      Buffer.from('more'),
    ]);
    const buffer = Buffer.concat([header, binary]);
    expect(findYamlEndMarker(buffer)).toBe(Buffer.from('a: 1').length);
  });
});

describe('dumpAsdfTree', () => {
  it('renders tag-wrapped nodes as real YAML tags', () => {
    const tree = {
      root: {
        $tag: 'tag:stsci.edu:asdf/core/asdf-1.1.0',
        value: {
          data: {
            $tag: '!core/ndarray-1.0.0',
            value: { source: 0, shape: [2, 3] },
          },
          pointing: { $tag: '!roman/pointing-1.0.0', value: 'SKY' },
          uri: {
            $tag: 'asdf://stsci.edu/datamodels/roman/tags/ramp-2.2.0',
            value: { meta: { telescope: 'ROMAN' } },
          },
          plain: [1, 2, 3],
        },
      },
    };
    const yaml = dumpAsdfTree(tree);
    expect(yaml).toContain('!<tag:stsci.edu:asdf/core/asdf-1.1.0>');
    expect(yaml).toContain('!core/ndarray-1.0.0');
    expect(yaml).toContain('!roman/pointing-1.0.0 SKY');
    expect(yaml).toContain(
      '!<asdf://stsci.edu/datamodels/roman/tags/ramp-2.2.0>',
    );
    expect(yaml).toContain('- 1');
  });

  it('round-trips a parsed header through dump', () => {
    const parsed = parseAsdfHeader(headerBuffer(REAL_STYLE_HEADER));
    const yaml = dumpAsdfTree(parsed.tree);
    // %TAG-resolved tags dump in their verbatim URI form.
    expect(yaml).toContain('!<tag:stsci.edu:asdf/core/asdf-1.1.0>');
    expect(yaml).toContain('!<tag:stsci.edu:asdf/core/ndarray-1.0.0>');
    expect(yaml).toContain('shape:');
    expect(yaml).toContain('- 2');
    expect(yaml).not.toContain('$tag');
  });

  it('dumps untagged trees as plain YAML', () => {
    expect(dumpAsdfTree({ a: 1, b: [true, null] })).toBe(
      'a: 1\nb:\n  - true\n  - null\n',
    );
  });
});

describe('helpers', () => {
  it('isTagged and unwrapTag handle plain and wrapped values', () => {
    expect(isTagged(null)).toBe(false);
    expect(isTagged({ a: 1 })).toBe(false);
    expect(isTagged({ $tag: '!x', value: 1 })).toBe(true);
    expect(unwrapTag({ $tag: '!x', value: 1 })).toBe(1);
    expect(unwrapTag({ a: 1 })).toEqual({ a: 1 });
  });

  it('isNdarrayTag matches core ndarray tags in all forms', () => {
    expect(isNdarrayTag('!core/ndarray-1.0.0')).toBe(true);
    expect(isNdarrayTag('tag:stsci.edu:asdf/core/ndarray-1.0.0')).toBe(true);
    expect(isNdarrayTag('tag:stsci.edu:asdf/core/ndarray-1.1.0')).toBe(true);
    expect(isNdarrayTag('!core/software-1.0.0')).toBe(false);
    expect(isNdarrayTag('!wcs/wcs-1.2.0')).toBe(false);
  });

  it('exports the ASDF magic constant', () => {
    expect(ASDF_MAGIC).toBe('#ASDF');
  });
});
