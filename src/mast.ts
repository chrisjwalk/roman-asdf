/**
 * MAST REST API client (subpath export `roman-asdf/mast`).
 *
 * Thin typed wrapper around the MAST v0 invoke API for discovering Roman
 * Space Telescope observations and their data products.
 */
import { AsdfError } from './types';

export const MAST_API_URL = 'https://mast.stsci.edu/api/v0/invoke';
export const MAST_DOWNLOAD_URL =
  'https://mast.stsci.edu/api/v0.1/Download/file';

/** A MAST query filter, e.g. { paramName: "target_name", values: ["Sgr A*"] }. */
export interface MastFilter {
  paramName: string;
  values: string[];
}

export interface MastSearchOptions {
  /** Exact target name match, e.g. "SGR A*". */
  targetName?: string;
  /** Additional CAOM filters. */
  filters?: MastFilter[];
  /** Maximum number of rows to return (page size). */
  limit?: number;
}

export interface MastProductOptions {
  /** Maximum number of products to return (page size). */
  limit?: number;
}

/** One CAOM observation row (columns are dynamic; common ones are typed). */
export interface MastObservation {
  obsID?: string;
  obs_collection?: string;
  target_name?: string;
  instrument_name?: string;
  s_region?: string;
  dataURL?: string;
  [column: string]: unknown;
}

/** One data-product row from Mast.Caom.Products. */
export interface MastProduct {
  obsID: string;
  productFilename: string;
  productSubGroupDescription: string;
  dataURI: string;
  size: number;
}

interface MastInvokeResponse {
  status?: string;
  msg?: string;
  data?: Array<Record<string, unknown>>;
}

async function invokeMast(
  service: string,
  params: Record<string, unknown>,
): Promise<MastInvokeResponse> {
  let response: Response;
  try {
    response = await fetch(MAST_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'roman-asdf',
      },
      body: JSON.stringify({ service, params, format: 'json' }),
    });
  } catch (cause) {
    throw new AsdfError(
      `failed to reach MAST (${MAST_API_URL}): ${(cause as Error).message}`,
      { cause },
    );
  }
  if (!response.ok) {
    throw new AsdfError(
      `MAST ${service} request failed: HTTP ${response.status} ${response.statusText}`,
    );
  }
  const body = (await response.json()) as MastInvokeResponse;
  if (body.status === 'ERROR') {
    throw new AsdfError(
      `MAST ${service} returned an error: ${body.msg ?? 'unknown error'}`,
    );
  }
  return body;
}

/**
 * Search the MAST CAOM for Roman observations.
 *
 * @returns observation rows; the exact columns depend on the CAOM schema.
 */
export async function searchRomanObservations(
  options: MastSearchOptions = {},
): Promise<MastObservation[]> {
  const filters: MastFilter[] = [
    { paramName: 'obs_collection', values: ['ROMAN'] },
    ...(options.filters ?? []),
  ];
  if (options.targetName !== undefined) {
    filters.push({ paramName: 'target_name', values: [options.targetName] });
  }

  const body = await invokeMast('Mast.Caom.Filtered', {
    columns: '*',
    filters,
    pagesize: options.limit ?? 100,
    page: 1,
  });
  return (body.data ?? []) as MastObservation[];
}

/**
 * List the data products (science, ancillary files) of one observation.
 */
export async function getObservationProducts(
  obsid: string,
  options: MastProductOptions = {},
): Promise<MastProduct[]> {
  const body = await invokeMast('Mast.Caom.Products', {
    obsid,
    columns: '*',
    pagesize: options.limit ?? 100,
    page: 1,
  });
  return (body.data ?? []).map((row) => ({
    obsID: String(row.obsID ?? ''),
    productFilename: String(row.productFilename ?? ''),
    productSubGroupDescription: String(row.productSubGroupDescription ?? ''),
    dataURI: String(row.dataURI ?? ''),
    size: Number(row.size ?? 0),
  }));
}

/**
 * Build the direct download URL for a MAST data URI.
 */
export function getMastDownloadUrl(dataURI: string): string {
  return `${MAST_DOWNLOAD_URL}?uri=${encodeURIComponent(dataURI)}`;
}
