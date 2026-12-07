/**
 * Remote ASDF metadata peeker.
 *
 * Downloads only the YAML header of a remote ASDF file via HTTP Range
 * requests, doubling the range until the document-end marker is found
 * (capped to avoid pulling pixel data), so the metadata tree can be
 * inspected without transferring the binary blocks.
 */
import { findYamlEndMarker, parseAsdfHeader, type AsdfHeader } from './header';
import { AsdfError } from './types';

/** Default size of the first Range request. */
export const DEFAULT_INITIAL_BYTES = 65536;
/** Never fetch more than this while looking for the header. */
export const MAX_PEEK_BYTES = 2 * 1024 * 1024;

/** The parsed remote header plus a count of the bytes downloaded. */
export interface PeekedAsdf extends AsdfHeader {
  /** Number of bytes fetched from the remote file. */
  bytesFetched: number;
}

/**
 * Fetch and parse only the YAML header of an ASDF file at `url`.
 *
 * Sends `Range: bytes=0-N` requests, doubling `N` until the document-end
 * marker is found or the 2 MB cap is reached. Binary pixel blocks are
 * never downloaded.
 *
 * @throws {AsdfError} on HTTP errors, missing markers (past the cap) or
 *   unparseable headers.
 */
export async function peekAsdfUrl(
  url: string,
  initialBytes = DEFAULT_INITIAL_BYTES,
): Promise<PeekedAsdf> {
  let end = Math.max(Math.trunc(initialBytes), 1) - 1;

  for (;;) {
    let response: Response;
    try {
      response = await fetch(url, { headers: { Range: `bytes=0-${end}` } });
    } catch (cause) {
      throw new AsdfError(
        `failed to fetch ${url}: ${(cause as Error).message}`,
        { cause },
      );
    }
    if (!response.ok && response.status !== 206) {
      throw new AsdfError(
        `failed to peek ${url}: HTTP ${response.status} ${response.statusText}`,
      );
    }

    const chunk = new Uint8Array(await response.arrayBuffer());
    // A response shorter than the requested range (or a 200) means we
    // already hold the entire file.
    const wholeFile = response.status === 200 || chunk.length <= end;

    if (findYamlEndMarker(chunk) !== -1 || wholeFile) {
      // parseAsdfHeader also accepts headers ending at EOF (no trailing
      // newline after "..."), which covers truncated-at-EOF files.
      const header = parseAsdfHeader(chunk);
      return { ...header, bytesFetched: chunk.length };
    }

    if (end >= MAX_PEEK_BYTES - 1) {
      throw new AsdfError(
        `ASDF YAML header not found within the first ${MAX_PEEK_BYTES} bytes of ${url}`,
      );
    }
    end = Math.min(end * 2 + 1, MAX_PEEK_BYTES - 1);
  }
}
