/**
 * ASDF YAML header extraction and parsing.
 *
 * ASDF files begin with a YAML header (starting with `#ASDF <version>`)
 * terminated by a YAML document-end marker (`\n...\n` or `\r\n...\r\n`),
 * followed by binary blocks. The header contains custom tags such as
 * `!core/ndarray-1.0.0`, `!wcs/wcs-1.2.0` or Roman tags like
 * `!<asdf://stsci.edu/datamodels/roman/tags/ramp-2.2.0>`, which js-yaml
 * rejects out of the box. We therefore build a custom schema that accepts
 * any tag and preserves it by wrapping the node as `{ $tag, value }`.
 */
import {
  DEFAULT_SCHEMA,
  Schema,
  Type,
  dump,
  loadAll,
  type DumpOptions,
} from 'js-yaml';

import { AsdfError, type TaggedValue } from './types';

export const ASDF_MAGIC = '#ASDF';

const LF_NEEDLE = Buffer.from('\n...\n');
const CRLF_NEEDLE = Buffer.from('\r\n...\r\n');
const LF_EOF_NEEDLE = Buffer.from('\n...');
const CRLF_EOF_NEEDLE = Buffer.from('\r\n...');

/** Scans shorthand (!core/ndarray-1.0.0) and verbatim (!<asdf://...>) tags. */
const TAG_SCAN = /!<[^>]+>|![^\s,[\]{}]+/g;
/** %TAG directive: handle + prefix, e.g. `%TAG ! tag:stsci.edu:asdf/`. */
const TAG_DIRECTIVE = /^%TAG\s+(!\S*)\s+(\S+)\s*$/gm;

type Kind = 'mapping' | 'sequence' | 'scalar';
const KINDS: readonly Kind[] = ['mapping', 'sequence', 'scalar'];

function asBuffer(data: Uint8Array): Buffer {
  return Buffer.isBuffer(data)
    ? data
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function latin1(data: Uint8Array, start: number, end: number): string {
  return asBuffer(data).toString('latin1', start, end);
}

function endsWith(data: Uint8Array, needle: Buffer): boolean {
  if (data.length < needle.length) return false;
  return asBuffer(data)
    .subarray(data.length - needle.length)
    .equals(needle);
}

/**
 * Find the YAML document-end marker (`\n...\n` or `\r\n...\r\n`).
 *
 * The earliest match wins: in a CRLF file the real marker comes first,
 * so a stray `\n...\n` byte pattern inside a later binary block must not
 * be mistaken for the header end.
 *
 * @returns Byte offset of the marker's first byte, or -1 if not found.
 */
export function findYamlEndMarker(data: Uint8Array, startOffset = 0): number {
  const buf = asBuffer(data);
  const lf = buf.indexOf(LF_NEEDLE, startOffset);
  const crlf = buf.indexOf(CRLF_NEEDLE, startOffset);
  if (lf === -1) return crlf;
  if (crlf === -1) return lf;
  return Math.min(lf, crlf);
}

/** Parsed ASDF YAML header. */
export interface AsdfHeader {
  /** ASDF standard version from the first line, e.g. "1.0.0". */
  version: string | null;
  /** Parsed YAML tree; tagged nodes are wrapped as {@link TaggedValue}. */
  tree: unknown;
  /** Raw YAML header text. */
  yamlText: string;
  /** Byte offset just past the document-end marker; the first block starts here. */
  yamlEnd: number;
}

/** Type guard for tag-wrapped YAML nodes. */
export function isTagged(value: unknown): value is TaggedValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    '$tag' in value &&
    'value' in value
  );
}

/** Returns `value.value` if the node is tag-wrapped, otherwise the node itself. */
export function unwrapTag(value: unknown): unknown {
  return isTagged(value) ? value.value : value;
}

/** True for tags of core ndarray nodes, e.g. "!core/ndarray-1.0.0". */
export function isNdarrayTag(tag: string): boolean {
  return /(^|\/)core\/ndarray-\d+\.\d+\.\d+$/.test(tag.replace(/^!/, ''));
}

function collectTags(value: unknown, tags: Set<string>): void {
  if (isTagged(value)) {
    tags.add(value.$tag);
    collectTags(value.value, tags);
  } else if (Array.isArray(value)) {
    for (const item of value) collectTags(item, tags);
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) collectTags(item, tags);
  }
}

/**
 * Serialize a parsed ASDF tree back to YAML, rendering tag-wrapped nodes
 * (`{ $tag, value }`) as real YAML tags: `!core/ndarray-1.0.0`, resolved
 * `tag:stsci.edu:...` URIs and verbatim `!<asdf://...>` URIs alike.
 */
export function dumpAsdfTree(tree: unknown, options: DumpOptions = {}): string {
  const tags = new Set<string>();
  collectTags(tree, tags);
  const types = [...tags].map(
    (tag) =>
      new Type(tag, {
        kind: 'mapping',
        predicate: (data: unknown) => isTagged(data) && data.$tag === tag,
        represent: (data: unknown) => (data as TaggedValue).value,
      }),
  );
  return dump(tree, { schema: DEFAULT_SCHEMA.extend(types), ...options });
}

function resolveTag(rawTag: string, handles: Map<string, string>): string {
  // Verbatim tag !<asdf://...>: the inner text is the tag.
  if (rawTag.startsWith('!<')) return rawTag.slice(2, -1);
  // Shorthand tag: longest handle wins; a handle ends at the last '!'.
  const lastBang = rawTag.lastIndexOf('!');
  const handle = rawTag.slice(0, lastBang + 1);
  const suffix = rawTag.slice(lastBang + 1);
  const prefix = handles.get(handle) ?? handle;
  return prefix + suffix;
}

function collectTagDirectives(yamlText: string): Map<string, string> {
  const handles = new Map<string, string>();
  for (const match of yamlText.matchAll(TAG_DIRECTIVE)) {
    const [, handle, prefix] = match;
    if (handle !== undefined && prefix !== undefined) {
      handles.set(handle, prefix);
    }
  }
  return handles;
}

function taggedType(tag: string, kind: Kind): Type {
  return new Type(tag, {
    kind,
    resolve: () => true,
    construct(data: unknown, actualTag: string | undefined) {
      return { $tag: actualTag ?? tag, value: data } satisfies TaggedValue;
    },
  });
}

function catchAllType(prefix: string, kind: Kind): Type {
  return new Type(prefix, {
    kind,
    multi: true,
    resolve: () => true,
    construct(data: unknown, actualTag: string | undefined) {
      return { $tag: actualTag ?? prefix, value: data } satisfies TaggedValue;
    },
  });
}

// Catch-all multi types: match any tag by prefix once exact lookup fails.
// Shared by every schema; directive-independent.
let baseSchema: Schema | null = null;
function schemaWithCatchAlls(): Schema {
  if (baseSchema === null) {
    const types = ['!', 'tag:'].flatMap((prefix) =>
      KINDS.map((kind) => catchAllType(prefix, kind)),
    );
    baseSchema = DEFAULT_SCHEMA.extend(types);
  }
  return baseSchema;
}

/**
 * Build a schema for one header: registers the exact tags found in the text
 * (resolved through %TAG directives) so the constructors run and the tag
 * name is preserved, plus prefix catch-alls for anything the scan missed.
 */
function createAsdfSchema(yamlText: string): Schema {
  const handles = collectTagDirectives(yamlText);
  const rawTags = new Set(
    Array.from(yamlText.matchAll(TAG_SCAN), (match) => match[0]),
  );
  const types: Type[] = [];
  for (const raw of rawTags) {
    if (raw === '!' || raw.startsWith('!!')) continue; // non-specific / builtin
    const resolved = resolveTag(raw, handles);
    for (const kind of KINDS) types.push(taggedType(resolved, kind));
  }
  return types.length === 0
    ? schemaWithCatchAlls()
    : schemaWithCatchAlls().extend(types);
}

/**
 * Parse the YAML header of an ASDF buffer.
 *
 * @throws {AsdfError} if the buffer does not start with `#ASDF`, has no
 *   document-end marker, or the YAML cannot be parsed.
 */
export function parseAsdfHeader(buffer: Uint8Array): AsdfHeader {
  if (
    buffer.length < ASDF_MAGIC.length ||
    latin1(buffer, 0, ASDF_MAGIC.length) !== ASDF_MAGIC
  ) {
    throw new AsdfError(
      `not an ASDF file: buffer does not start with the "${ASDF_MAGIC}" magic`,
    );
  }

  const firstLineEnd = asBuffer(buffer).indexOf(0x0a);
  const firstLine = latin1(
    buffer,
    0,
    firstLineEnd === -1 ? buffer.length : firstLineEnd,
  );
  const version = firstLine.slice(ASDF_MAGIC.length).trim() || null;

  const marker = findYamlEndMarker(buffer);
  let yamlEnd: number;
  if (marker !== -1) {
    // "\n...\n" is 5 bytes, "\r\n...\r\n" is 7.
    yamlEnd = marker + (buffer[marker] === 0x0d ? 7 : 5);
  } else if (
    endsWith(buffer, LF_EOF_NEEDLE) ||
    endsWith(buffer, CRLF_EOF_NEEDLE)
  ) {
    // Header-only files may end at EOF right after "..." without a newline.
    yamlEnd = buffer.length;
  } else {
    throw new AsdfError(
      'YAML document-end marker ("\\n...\\n" or "\\r\\n...\\r\\n") not found in buffer',
    );
  }

  const yamlText = asBuffer(buffer).toString('utf8', 0, yamlEnd);
  let docs: unknown[];
  try {
    docs = [];
    loadAll(yamlText, (doc) => docs.push(doc), {
      schema: createAsdfSchema(yamlText),
    });
  } catch (error) {
    throw new AsdfError(
      `failed to parse ASDF YAML header: ${(error as Error).message}`,
      { cause: error },
    );
  }
  const tree = docs[0];
  if (tree === undefined) {
    throw new AsdfError('ASDF header contains no YAML document');
  }

  return { version, tree, yamlText, yamlEnd };
}
