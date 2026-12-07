import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_INITIAL_BYTES,
  MAX_PEEK_BYTES,
  peekAsdfUrl,
} from '../src/remote';
import { AsdfError } from '../src/types';
import { buildAsdfFile } from './fixtures';

const FILE = buildAsdfFile([
  { values: [1, 2, 3, 4], datatype: 'uint8', shape: [4] },
]);

/** Simulate a server honoring Range requests on `file`. */
function mockRangeServer(
  file: Buffer,
  options: { ignoreRange?: boolean } = {},
) {
  const fetchMock = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      const header = (init?.headers as Record<string, string>)?.Range;
      if (options.ignoreRange || header === undefined) {
        return new Response(file, { status: 200 });
      }
      const end = Number(header.match(/bytes=0-(\d+)/)?.[1]);
      const slice = file.subarray(0, Math.min(end + 1, file.length));
      return new Response(slice, {
        status: 206,
        headers: {
          'Content-Range': `bytes 0-${slice.length - 1}/${file.length}`,
        },
      });
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('peekAsdfUrl', () => {
  it('parses the header in a single Range request when it fits', async () => {
    const fetchMock = mockRangeServer(FILE);
    const peeked = await peekAsdfUrl('https://example.test/data.asdf');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect((init?.headers as Record<string, string>).Range).toBe(
      `bytes=0-${DEFAULT_INITIAL_BYTES - 1}`,
    );

    expect(peeked.version).toBe('1.0.0');
    expect(peeked.bytesFetched).toBe(FILE.length);
    expect(peeked.yamlText).toContain('!core/ndarray-1.0.0');
  });

  it('doubles the range across chunks until the header is found', async () => {
    const fetchMock = mockRangeServer(FILE);
    // N below markerAt/3 means the first two chunks miss the "...\n"
    // marker and the third (4N) contains it: exactly three requests.
    const markerAt = FILE.indexOf(Buffer.from('\n...\n')) + 5;
    const n = Math.max(1, Math.floor(markerAt / 3));
    const peeked = await peekAsdfUrl('https://example.test/data.asdf', n);

    const ranges = fetchMock.mock.calls.map(
      ([, init]) => (init?.headers as Record<string, string>).Range,
    );
    expect(ranges).toEqual([
      `bytes=0-${n - 1}`,
      `bytes=0-${2 * n - 1}`,
      `bytes=0-${4 * n - 1}`,
    ]);
    expect(peeked.version).toBe('1.0.0');
    expect(peeked.yamlText).toContain('!core/ndarray-1.0.0');
  });

  it('accepts servers that ignore Range and return the whole file', async () => {
    const fetchMock = mockRangeServer(FILE, { ignoreRange: true });
    const peeked = await peekAsdfUrl('https://example.test/data.asdf', 64);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(peeked.yamlText).toContain('asdf_library');
  });

  it('parses header-only files truncated at EOF without a trailing newline', async () => {
    const headerOnly = Buffer.from('#ASDF 1.0.0\n---\na: 1\n...');
    const fetchMock = mockRangeServer(headerOnly);
    const peeked = await peekAsdfUrl(
      'https://example.test/header-only.asdf',
      8,
    );

    // Marker "...\n" absent: grows until the whole file arrives, then the
    // EOF fallback kicks in.
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(peeked.tree).toEqual({ a: 1 });
    expect(peeked.bytesFetched).toBe(headerOnly.length);
  });

  it('throws a clear error when the header never appears before the cap', async () => {
    // A file big enough that every response is exactly the requested
    // range: no marker, and never the whole file, so the cap is reached.
    const noHeader = Buffer.alloc(MAX_PEEK_BYTES, 0x61); // 'aaaa...'
    mockRangeServer(noHeader);
    await expect(
      peekAsdfUrl('https://example.test/not-asdf.bin', 32),
    ).rejects.toThrow(
      new RegExp(`not found within the first ${MAX_PEEK_BYTES} bytes`),
    );
  });

  it('throws a clear error on HTTP failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('not found', { status: 404, statusText: 'Not Found' }),
      ),
    );
    await expect(
      peekAsdfUrl('https://example.test/missing.asdf'),
    ).rejects.toThrow(/HTTP 404 Not Found/);
  });

  it('throws a clear error when the network itself fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    await expect(peekAsdfUrl('https://example.test/data.asdf')).rejects.toThrow(
      /failed to fetch/,
    );
  });

  it('rejects with AsdfError on malformed headers', async () => {
    const garbage = Buffer.from('#ASDF 1.0.0\n---\n{unclosed\n...\n');
    mockRangeServer(garbage);
    await expect(
      peekAsdfUrl('https://example.test/bad.asdf', 64),
    ).rejects.toThrow(AsdfError);
  });
});
