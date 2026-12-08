#!/usr/bin/env node
/**
 * roman-asdf CLI: inspect ASDF files (local or remote), resolve ndarrays,
 * render PNG previews, and query MAST. Running it without a command opens
 * the interactive TUI explorer.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { parseBlocks } from './block';
import { dumpAsdfTree, parseAsdfHeader, unwrapTag } from './header';
import {
  getMastDownloadUrl,
  getObservationProducts,
  searchRomanObservations,
} from './mast';
import { resolveNdarray } from './ndarray';
import { peekAsdfUrl } from './remote';
import { renderNdarray, type ColormapName } from './render';
import { sampleDatasets } from './samples';
import { renderTerminalImage } from './term-image';
import { AsdfError, type AsdfBlock } from './types';

/** Baked in at build time via tsup's define (zwift convention). */
declare const __ROMAN_ASDF_VERSION__: string;
const VERSION =
  typeof __ROMAN_ASDF_VERSION__ === 'undefined'
    ? '0.0.0-dev'
    : __ROMAN_ASDF_VERSION__;

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

const processIo: CliIo = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

const HELP = `roman-asdf ${VERSION} — ASDF parser for NASA's Roman Space Telescope

usage:
  roman-asdf                            interactive explorer (TUI)
  roman-asdf tui [file|url]             same, with an initial target
  roman-asdf inspect <file|url>         print header, tree and blocks
  roman-asdf ndarray <file|url> <path>  resolve one ndarray (e.g. "data")
  roman-asdf view <file|url> <path>     draw an ndarray in the terminal
  roman-asdf render <file|url> <path>   save a PNG preview of an ndarray
  roman-asdf mast search [target]       search Roman observations
  roman-asdf mast products <obsid>      list observation data products
  roman-asdf mast download <dataURI>    print the direct download URL
  roman-asdf samples [n]                list known public Roman datasets,
                                        or peek dataset n (1-based)

options:
  --json            machine-readable output
  --no-tree         inspect: skip the YAML tree dump (large files)
  --full            ndarray: print every value (not just a preview)
  --out <file.png>  render: output path (default: <path>.png)
  --colormap <name> render/view: "viridis" (default) or "gray"
  --stretch <name>  render/view: "linear" (default) or "asinh" scaling
  --min <n> --max <n>  render/view: stretch bounds (default: 1–99 percentiles)
  --frame <n>       render/view: frame of a >2D array (default: last)
  --limit <n>       mast: page size (default 20 search / 100 products)
  -v, --version     print version
  -h, --help        this help`;

function help(io: CliIo): number {
  io.out(HELP);
  return 0;
}

function fmtTable(rows: string[][]): string {
  const widths =
    rows[0]?.map((_, column) =>
      Math.max(...rows.map((row) => row[column]?.length ?? 0)),
    ) ?? [];
  return rows
    .map((row) =>
      row
        .map((cell, column) => (cell ?? '').padEnd(widths[column] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

interface LoadedTarget {
  kind: 'local' | 'remote';
  version: string | null;
  tree: unknown;
  blocks: AsdfBlock[];
  bytesFetched: number;
}

async function loadTarget(target: string): Promise<LoadedTarget> {
  if (/^https?:\/\//.test(target)) {
    const peeked = await peekAsdfUrl(target);
    return {
      kind: 'remote',
      version: peeked.version,
      tree: peeked.tree,
      blocks: [],
      bytesFetched: peeked.bytesFetched,
    };
  }
  const buffer = await readFile(target);
  const { version, tree, yamlEnd } = parseAsdfHeader(buffer);
  return {
    kind: 'local',
    version,
    tree,
    blocks: parseBlocks(buffer, yamlEnd),
    bytesFetched: buffer.length,
  };
}

function blocksSummary(loaded: LoadedTarget): string {
  if (loaded.blocks.length === 0) {
    return loaded.kind === 'remote'
      ? '(remote peek — binary blocks not downloaded)'
      : '(no binary blocks)';
  }
  return fmtTable([
    ['#', 'compression', 'usedSize', 'dataSize', 'offset'],
    ...loaded.blocks.map((block) => [
      String(block.index),
      block.compression || 'none',
      block.usedSize.toString(),
      block.dataSize.toString(),
      String(block.offset),
    ]),
  ]);
}

async function inspectCommand(
  args: string[],
  options: { json: boolean; noTree: boolean },
  io: CliIo,
): Promise<number> {
  const [target] = args;
  if (target === undefined) return help(io);
  const loaded = await loadTarget(target);
  if (options.json) {
    io.out(
      JSON.stringify({
        kind: loaded.kind,
        version: loaded.version,
        tree: options.noTree ? undefined : loaded.tree,
        bytesFetched: loaded.bytesFetched,
        blocks: loaded.blocks.map((block) => ({
          index: block.index,
          offset: block.offset,
          headerSize: block.headerSize,
          flags: block.flags,
          compression: block.compression,
          allocatedSize: block.allocatedSize.toString(),
          usedSize: block.usedSize.toString(),
          dataSize: block.dataSize.toString(),
        })),
      }),
    );
  } else {
    io.out(
      `ASDF ${loaded.version ?? '?'}  (${loaded.bytesFetched} bytes ${loaded.kind === 'remote' ? 'peeked' : 'read'})`,
    );
    if (!options.noTree) {
      io.out('');
      io.out('tree:');
      io.out(dumpAsdfTree(loaded.tree));
    }
    io.out('');
    io.out('blocks:');
    io.out(blocksSummary(loaded));
  }
  return 0;
}

function resolvePath(tree: unknown, path: string): unknown {
  let node: unknown = tree;
  for (const part of path.split('.')) {
    node = unwrapTag(node);
    if (typeof node !== 'object' || node === null || !(part in node)) {
      throw new AsdfError(
        `path "${path}" not found in tree (missing "${part}")`,
      );
    }
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function ndarrayStats(node: unknown, blocks: AsdfBlock[]) {
  const resolved = resolveNdarray(node as never, blocks);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of resolved.data) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { ...resolved, min, max };
}

function requireBlocks(loaded: LoadedTarget): AsdfBlock[] {
  if (loaded.blocks.length === 0) {
    throw new AsdfError(
      loaded.kind === 'remote'
        ? 'remote peek has no binary blocks — download the file to resolve ndarrays'
        : 'file has no binary blocks to resolve',
    );
  }
  return loaded.blocks;
}

async function ndarrayCommand(
  args: string[],
  options: { json: boolean; full: boolean },
  io: CliIo,
): Promise<number> {
  const [target, path] = args;
  if (target === undefined || path === undefined) return help(io);
  const loaded = await loadTarget(target);
  const node = resolvePath(loaded.tree, path);
  const { data, shape, datatype, min, max } = ndarrayStats(
    node,
    requireBlocks(loaded),
  );
  const values = options.full ? Array.from(data) : Array.from(data.slice(0, 8));
  if (options.json) {
    io.out(
      JSON.stringify({
        path,
        shape,
        datatype,
        min,
        max,
        values: options.full ? values : undefined,
      }),
    );
  } else {
    io.out(`path: ${path}`);
    io.out(`shape: [${shape.join(', ')}]  datatype: ${datatype}`);
    io.out(`min: ${min}  max: ${max}  elements: ${data.length}`);
    io.out(
      `values${options.full ? '' : ' (first 8)'}: [${values.join(', ')}${options.full || data.length <= 8 ? '' : ', …'}]`,
    );
  }
  return 0;
}

async function renderCommand(
  args: string[],
  options: {
    json: boolean;
    out?: string;
    colormap?: ColormapName;
    min?: number;
    max?: number;
    frame?: number;
    stretch?: 'linear' | 'asinh';
  },
  io: CliIo,
): Promise<number> {
  const [target, path] = args;
  if (target === undefined || path === undefined) return help(io);
  const loaded = await loadTarget(target);
  const node = resolvePath(loaded.tree, path);
  const resolved = resolveNdarray(node as never, requireBlocks(loaded));
  if (
    options.colormap !== undefined &&
    options.colormap !== 'gray' &&
    options.colormap !== 'viridis'
  ) {
    throw new AsdfError(
      `unknown colormap "${options.colormap}" (expected "viridis" or "gray")`,
    );
  }
  if (
    options.stretch !== undefined &&
    options.stretch !== 'linear' &&
    options.stretch !== 'asinh'
  ) {
    throw new AsdfError(
      `unknown stretch "${options.stretch}" (expected "linear" or "asinh")`,
    );
  }
  const png = renderNdarray(resolved, {
    colormap: options.colormap ?? 'viridis',
    min: options.min,
    max: options.max,
    frame: options.frame,
    stretch: options.stretch ?? 'linear',
  });
  const outPath =
    options.out ?? `${path.replace(/[^a-z0-9]+/gi, '_') || 'array'}.png`;
  await writeFile(outPath, png);
  if (options.json) {
    io.out(
      JSON.stringify({
        path,
        output: outPath,
        shape: resolved.shape,
        datatype: resolved.datatype,
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20),
      }),
    );
  } else {
    io.out(
      `wrote ${outPath} (${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, ${resolved.datatype})`,
    );
  }
  return 0;
}

async function mastSearchCommand(
  args: string[],
  options: { json: boolean; limit?: number },
  io: CliIo,
): Promise<number> {
  const [target] = args;
  const observations = await searchRomanObservations({
    targetName: target,
    limit: options.limit ?? 20,
  });
  if (options.json) {
    io.out(JSON.stringify(observations));
  } else if (observations.length === 0) {
    io.out('no observations found');
  } else {
    io.out(
      fmtTable([
        ['obsID', 'target', 'collection', 'dataURL'],
        ...observations.map((row) => [
          String(row.obsID ?? row.obsid ?? ''),
          String(row.target_name ?? ''),
          String(row.obs_collection ?? ''),
          String(row.dataURL ?? ''),
        ]),
      ]),
    );
  }
  return 0;
}

async function mastProductsCommand(
  args: string[],
  options: { json: boolean; limit?: number },
  io: CliIo,
): Promise<number> {
  const [obsid] = args;
  if (obsid === undefined) return help(io);
  const products = await getObservationProducts(obsid, {
    limit: options.limit ?? 100,
  });
  if (options.json) {
    io.out(JSON.stringify(products));
  } else if (products.length === 0) {
    io.out(`no products found for ${obsid}`);
  } else {
    io.out(
      fmtTable([
        ['product', 'group', 'size', 'dataURI'],
        ...products.map((product) => [
          product.productFilename,
          product.productSubGroupDescription,
          String(product.size),
          product.dataURI,
        ]),
      ]),
    );
  }
  return 0;
}

async function mastDownloadCommand(args: string[], io: CliIo): Promise<number> {
  const [dataURI] = args;
  if (dataURI === undefined) return help(io);
  io.out(getMastDownloadUrl(dataURI));
  return 0;
}

async function mastCommand(
  args: string[],
  options: { json: boolean; limit?: number },
  io: CliIo,
): Promise<number> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'search':
      return mastSearchCommand(rest, options, io);
    case 'products':
      return mastProductsCommand(rest, options, io);
    case 'download':
      return mastDownloadCommand(rest, io);
    default:
      return help(io);
  }
}

async function viewCommand(
  args: string[],
  options: {
    colormap?: ColormapName;
    stretch?: 'linear' | 'asinh';
    min?: number;
    max?: number;
    frame?: number;
  },
  io: CliIo,
): Promise<number> {
  const [target, path] = args;
  if (target === undefined || path === undefined) return help(io);
  const loaded = await loadTarget(target);
  const node = resolvePath(loaded.tree, path);
  const resolved = resolveNdarray(node as never, requireBlocks(loaded));
  if (
    options.stretch !== undefined &&
    options.stretch !== 'linear' &&
    options.stretch !== 'asinh'
  ) {
    throw new AsdfError(
      `unknown stretch "${options.stretch}" (expected "linear" or "asinh")`,
    );
  }
  io.out(
    renderTerminalImage(resolved.data, resolved.shape, {
      colormap: options.colormap ?? 'viridis',
      stretch: options.stretch ?? 'linear',
      min: options.min,
      max: options.max,
      frame: options.frame,
    }),
  );
  return 0;
}

async function samplesCommand(args: string[], io: CliIo): Promise<number> {
  const datasets = sampleDatasets();
  const [pick] = args;
  if (pick === undefined) {
    io.out(
      fmtTable([
        ['#', 'product', 'kind'],
        ...datasets.map((dataset, index) => [
          String(index + 1),
          dataset.name,
          dataset.description,
        ]),
      ]),
    );
    io.out('');
    io.out(
      `roman-asdf samples <n> peeks a dataset over its public URL (no download)`,
    );
    return 0;
  }
  const index = Number(pick) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= datasets.length) {
    throw new AsdfError(
      `invalid sample #${pick} (expected 1-${datasets.length})`,
    );
  }
  return inspectCommand(
    [datasets[index]!.url],
    { json: false, noTree: false },
    io,
  );
}

async function tuiCommand(args: string[]): Promise<number> {
  // Lazily imported so scripted commands never load React/ink.
  const { runTui } = await import('./tui');
  return runTui(args);
}

async function dispatch(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      json: { type: 'boolean' },
      full: { type: 'boolean' },
      'no-tree': { type: 'boolean' },
      out: { type: 'string' },
      colormap: { type: 'string' },
      stretch: { type: 'string' },
      min: { type: 'string' },
      max: { type: 'string' },
      frame: { type: 'string' },
      limit: { type: 'string' },
    },
  });
  if (values.help) return help(io);
  if (values.version) {
    io.out(VERSION);
    return 0;
  }

  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new AsdfError(
      `invalid --limit "${values.limit}" (expected a positive integer)`,
    );
  }
  const numberOrUndefined = (raw: string | undefined, flag: string) => {
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      throw new AsdfError(`invalid --${flag} "${raw}" (expected a number)`);
    }
    return value;
  };

  const [command, ...rest] = positionals;
  switch (command) {
    case undefined:
      return tuiCommand([]);
    case 'tui':
      return tuiCommand(rest);
    case 'inspect':
      return inspectCommand(
        rest,
        { json: values.json === true, noTree: values['no-tree'] === true },
        io,
      );
    case 'ndarray':
      return ndarrayCommand(
        rest,
        { json: values.json === true, full: values.full === true },
        io,
      );
    case 'render':
      return renderCommand(
        rest,
        {
          json: values.json === true,
          out: values.out,
          colormap: values.colormap as ColormapName | undefined,
          stretch: values.stretch as 'linear' | 'asinh' | undefined,
          min: numberOrUndefined(values.min, 'min'),
          max: numberOrUndefined(values.max, 'max'),
          frame:
            values.frame === undefined
              ? undefined
              : numberOrUndefined(values.frame, 'frame'),
        },
        io,
      );
    case 'mast':
      return mastCommand(rest, { json: values.json === true, limit }, io);
    case 'samples':
      return samplesCommand(rest, io);
    case 'view':
      return viewCommand(
        rest,
        {
          colormap: values.colormap as ColormapName | undefined,
          stretch: values.stretch as 'linear' | 'asinh' | undefined,
          min: numberOrUndefined(values.min, 'min'),
          max: numberOrUndefined(values.max, 'max'),
          frame:
            values.frame === undefined
              ? undefined
              : numberOrUndefined(values.frame, 'frame'),
        },
        io,
      );
    default:
      // Bare target: treat as inspect.
      return inspectCommand(
        positionals,
        { json: values.json === true, noTree: values['no-tree'] === true },
        io,
      );
  }
}

/** Run the CLI; resolves to the process exit code. */
export async function runCli(
  args: string[],
  io: CliIo = processIo,
): Promise<number> {
  try {
    return await dispatch(args, io);
  } catch (error) {
    io.err(`error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

// Executed as a script (not when imported by tests): node dist/cli.js ...
if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // Exit quietly when the consumer of our output (e.g. `| head`) closes early.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
