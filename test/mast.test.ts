import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAST_API_URL,
  MAST_DOWNLOAD_URL,
  getMastDownloadUrl,
  getObservationProducts,
  searchRomanObservations,
} from '../src/mast';
import { AsdfError } from '../src/types';

function mockMastResponse(
  data: unknown,
  status = 200,
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ status: 'COMPLETE', data }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Decode the form-encoded `request` parameter back into the JSON payload. */
function parseRequestBody(body: string): Record<string, unknown> {
  return JSON.parse(decodeURIComponent(body.replace(/^request=/, '')));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('searchRomanObservations', () => {
  it('posts a Mast.Caom.Filtered query restricted to ROMAN', async () => {
    const rows = [
      { obsID: 'r0000101001001001001_01101_0001_WFI01', target_name: 'SGR A*' },
    ];
    const fetchMock = mockMastResponse(rows);

    const observations = await searchRomanObservations({
      targetName: 'SGR A*',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      { method: string; body: string; headers: Record<string, string> },
    ];
    expect(url).toBe(MAST_API_URL);
    expect(init.method).toBe('POST');
    // MAST requires the JSON payload form-encoded as `request=<urlencoded>`.
    expect(init.headers['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );

    const body = parseRequestBody(init.body) as {
      service: string;
      format: string;
      params: {
        columns: string;
        filters: Array<{ paramName: string; values: string[] }>;
        pagesize: number;
        page: number;
      };
    };
    expect(body.service).toBe('Mast.Caom.Filtered');
    expect(body.format).toBe('json');
    expect(body.params.filters).toEqual([
      { paramName: 'obs_collection', values: ['ROMAN'] },
      { paramName: 'target_name', values: ['SGR A*'] },
    ]);

    expect(observations).toHaveLength(1);
    expect(observations[0]?.obsID).toBe(
      'r0000101001001001001_01101_0001_WFI01',
    );
  });

  it('appends extra filters and honors the limit', async () => {
    const fetchMock = mockMastResponse([]);
    await searchRomanObservations({
      filters: [{ paramName: 'filters', values: ['WFI'] }],
      limit: 25,
    });

    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const body = parseRequestBody(init.body) as {
      params: { filters: unknown[]; pagesize: number };
    };
    expect(body.params.filters).toHaveLength(2);
    expect(body.params.pagesize).toBe(25);
  });

  it('normalizes lowercase obsid rows to obsID', async () => {
    mockMastResponse([{ obsid: 'r00001', target_name: 'SGR A*' }]);
    const observations = await searchRomanObservations();
    expect(observations[0]?.obsID).toBe('r00001');
  });

  it('returns an empty list when MAST has no data rows', async () => {
    mockMastResponse(null);
    await expect(searchRomanObservations()).resolves.toEqual([]);
  });

  it('throws a clear AsdfError when MAST reports an error status', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 'ERROR', msg: 'bad filters' }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(searchRomanObservations()).rejects.toThrow(/bad filters/);
    await expect(searchRomanObservations()).rejects.toThrow(AsdfError);
  });

  it('throws a clear AsdfError on HTTP failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('boom', { status: 503, statusText: 'Unavailable' }),
      ),
    );
    await expect(searchRomanObservations()).rejects.toThrow(
      /HTTP 503 Unavailable/,
    );
  });

  it('throws a clear AsdfError when the network itself fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    await expect(searchRomanObservations()).rejects.toThrow(
      /failed to reach MAST/,
    );
  });

  it('throws a clear AsdfError for an error status without a message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: 'ERROR' }), { status: 200 }),
      ),
    );
    await expect(searchRomanObservations()).rejects.toThrow(/unknown error/);
  });
});

describe('getObservationProducts', () => {
  const OBSID = 'r0000101001001001001_01101_0001_WFI01';

  it('posts a Mast.Caom.Products query and maps the rows', async () => {
    const rows = [
      {
        obsID: OBSID,
        productFilename: 'r00001_ramp.asdf',
        productSubGroupDescription: 'RAMP',
        dataURI: 'mast:ROMAN/product/r00001_ramp.asdf',
        size: 128,
      },
      {
        obsID: OBSID,
        productFilename: 'r00001_uncal.asdf',
        productSubGroupDescription: 'UNCAL',
        dataURI: 'mast:ROMAN/product/r00001_uncal.asdf',
        size: 64,
      },
    ];
    const fetchMock = mockMastResponse(rows);

    const products = await getObservationProducts(OBSID);

    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const body = parseRequestBody(init.body) as {
      service: string;
      params: { obsid: string };
    };
    expect(body.service).toBe('Mast.Caom.Products');
    expect(body.params.obsid).toBe(OBSID);

    expect(products).toEqual([
      {
        obsID: OBSID,
        productFilename: 'r00001_ramp.asdf',
        productSubGroupDescription: 'RAMP',
        dataURI: 'mast:ROMAN/product/r00001_ramp.asdf',
        size: 128,
      },
      {
        obsID: OBSID,
        productFilename: 'r00001_uncal.asdf',
        productSubGroupDescription: 'UNCAL',
        dataURI: 'mast:ROMAN/product/r00001_uncal.asdf',
        size: 64,
      },
    ]);
  });

  it('returns an empty list when the observation has no products', async () => {
    mockMastResponse([]);
    await expect(getObservationProducts(OBSID)).resolves.toEqual([]);
  });

  it('maps missing row fields to safe defaults', async () => {
    mockMastResponse([{ obsID: OBSID }]);
    await expect(getObservationProducts(OBSID)).resolves.toEqual([
      {
        obsID: OBSID,
        productFilename: '',
        productSubGroupDescription: '',
        dataURI: '',
        size: 0,
      },
    ]);
  });
});

describe('getMastDownloadUrl', () => {
  it('builds the direct download URL and encodes the URI', () => {
    expect(getMastDownloadUrl('mast:ROMAN/product/r00001 ramp.asdf')).toBe(
      `${MAST_DOWNLOAD_URL}?uri=mast%3AROMAN%2Fproduct%2Fr00001%20ramp.asdf`,
    );
  });
});
