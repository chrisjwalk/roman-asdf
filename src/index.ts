/**
 * roman-asdf — lightweight, zero-bloat ASDF file parser for NASA's Nancy
 * Grace Roman Space Telescope data.
 *
 * Main entry point: parse ASDF files locally (openAsdf, parseAsdfBuffer)
 * or peek at remote metadata (peekAsdfUrl). The MAST REST client lives in
 * the /mast subpath export.
 */
import { readFile } from 'node:fs/promises';

import { parseBlocks } from './block';
import { parseAsdfHeader } from './header';
import type { ParsedAsdf } from './types';

/**
 * Parse a complete ASDF file held in memory.
 *
 * @throws {AsdfError} on malformed headers, blocks or unsupported compression.
 */
export function parseAsdfBuffer(buffer: Uint8Array): ParsedAsdf {
  const { version, tree, yamlText, yamlEnd } = parseAsdfHeader(buffer);
  const blocks = parseBlocks(buffer, yamlEnd);
  return { version, tree, yamlText, yamlEnd, blocks };
}

/** Read and parse an ASDF file from disk. */
export async function openAsdf(path: string): Promise<ParsedAsdf> {
  const buffer = await readFile(path);
  return parseAsdfBuffer(buffer);
}

export * from './types';
export * from './header';
export * from './block';
export * from './ndarray';
export * from './remote';
