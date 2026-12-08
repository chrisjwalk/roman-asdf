import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCli } from '../src/cli';
import { buildAsdfFile } from './fixtures';

vi.mock('../src/tui', () => ({
  runTui: vi.fn(async () => 0),
}));

interface Lines {
  out: string[];
  err: string[];
}

async function run(args: string[]): Promise<{ code: number; io: Lines }> {
  const io: Lines = { out: [], err: [] };
  const code = await runCli(args, {
    out: (line) => io.out.push(line),
    err: (line) => io.err.push(line),
  });
  return { code, io };
}

let fixtureFile: string;
let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'roman-asdf-cli-'));
  fixtureFile = join(workDir, 'test.asdf');
  await writeFile(
    fixtureFile,
    buildAsdfFile([
      { values: [1.5, 2.5, 3.5, 4.5], datatype: 'float32', shape: [2, 2] },
      { values: [7, 8, 9], datatype: 'uint8', shape: [3] },
    ]),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(workDir, { recursive: true, force: true });
});

describe('runCli basics', () => {
  it('prints the version', async () => {
    const { code, io } = await run(['--version']);
    expect(code).toBe(0);
    expect(io.out.join('\n')).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('prints help for --help', async () => {
    const { code, io } = await run(['--help']);
    expect(code).toBe(0);
    expect(io.out.join('\n')).toContain('roman-asdf');
    expect(io.out.join('\n')).toContain('render <file|url>');
  });

  it('launches the TUI when run without a command', async () => {
    const { runTui } = await import('../src/tui');
    const { code } = await run([]);
    expect(code).toBe(0);
    expect(runTui).toHaveBeenCalledWith([]);
  });

  it('launches the TUI for the tui subcommand with an initial target', async () => {
    const { runTui } = await import('../src/tui');
    const { code } = await run(['tui', fixtureFile]);
    expect(code).toBe(0);
    expect(runTui).toHaveBeenCalledWith([fixtureFile]);
  });

  it('returns exit code 1 with the message on stderr for failures', async () => {
    const { code, io } = await run(['inspect', join(workDir, 'missing.asdf')]);
    expect(code).toBe(1);
    expect(io.err.join('\n')).toMatch(/error: /);
  });

  it('rejects invalid option values with a clear error', async () => {
    const { code, io } = await run(['mast', 'search', '--limit', 'nope']);
    expect(code).toBe(1);
    expect(io.err.join('\n')).toContain('invalid --limit');
  });
});

describe('inspect', () => {
  it('prints version, tree and block summary', async () => {
    const { code, io } = await run(['inspect', fixtureFile]);
    expect(code).toBe(0);
    const text = io.out.join('\n');
    expect(text).toContain('ASDF 1.0.0');
    expect(text).toContain('!<tag:stsci.edu:asdf/core/ndarray-1.0.0>');
    expect(text).toContain('blocks:');
    expect(text).toContain('none');
    expect(text).toContain('float32');
  });

  it('treats a bare target as inspect', async () => {
    const { code, io } = await run([fixtureFile]);
    expect(code).toBe(0);
    expect(io.out.join('\n')).toContain('ASDF 1.0.0');
  });

  it('skips the tree dump with --no-tree', async () => {
    const { code, io } = await run(['inspect', fixtureFile, '--no-tree']);
    expect(code).toBe(0);
    const text = io.out.join('\n');
    expect(text).toContain('ASDF 1.0.0');
    expect(text).toContain('blocks:');
    expect(text).not.toContain('tree:');
    expect(text).not.toContain('ndarray');

    const json = await run(['inspect', fixtureFile, '--no-tree', '--json']);
    const parsed = JSON.parse(json.io.out.join('\n')) as { tree?: unknown };
    expect(parsed.tree).toBeUndefined();
  });

  it('emits machine-readable JSON', async () => {
    const { code, io } = await run(['inspect', fixtureFile, '--json']);
    expect(code).toBe(0);
    const parsed = JSON.parse(io.out.join('\n')) as {
      version: string;
      blocks: Array<{ compression: string; usedSize: string }>;
    };
    expect(parsed.version).toBe('1.0.0');
    expect(parsed.blocks).toHaveLength(2);
    expect(parsed.blocks[0]?.compression).toBe('');
  });

  it('peeks remote targets via Range requests', async () => {
    const fetchMock = vi.fn(async () => {
      const file = buildAsdfFile([
        { values: [1], datatype: 'uint8', shape: [1] },
      ]);
      return new Response(file, { status: 206 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { code, io } = await run([
      'inspect',
      'https://example.test/data.asdf',
    ]);
    expect(code).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const text = io.out.join('\n');
    expect(text).toContain('peeked');
    expect(text).toContain('not downloaded');
  });
});

describe('ndarray', () => {
  it('prints shape, stats and a value preview', async () => {
    const { code, io } = await run(['ndarray', fixtureFile, 'array0']);
    expect(code).toBe(0);
    const text = io.out.join('\n');
    expect(text).toContain('shape: [2, 2]  datatype: float32');
    expect(text).toContain('min: 1.5  max: 4.5');
    expect(text).toContain('[1.5, 2.5, 3.5, 4.5]');
  });

  it('prints all values with --full and JSON with --json', async () => {
    const full = await run(['ndarray', fixtureFile, 'array1', '--full']);
    expect(full.io.out.join('\n')).toContain('[7, 8, 9]');

    const json = await run(['ndarray', fixtureFile, 'array0', '--json']);
    const parsed = JSON.parse(json.io.out.join('\n')) as {
      shape: number[];
      min: number;
    };
    expect(parsed.shape).toEqual([2, 2]);
    expect(parsed.min).toBe(1.5);
  });

  it('errors clearly for a missing path', async () => {
    const { code, io } = await run(['ndarray', fixtureFile, 'nope']);
    expect(code).toBe(1);
    expect(io.err.join('\n')).toContain('path "nope" not found');
  });
});

describe('view', () => {
  it('draws an ndarray as terminal art', async () => {
    const { code, io } = await run(['view', fixtureFile, 'array0']);
    expect(code).toBe(0);
    expect(io.out.join('\n')).toContain('▀');
  });

  it('honors colormap and stretch options', async () => {
    const gray = await run([
      'view',
      fixtureFile,
      'array0',
      '--colormap',
      'gray',
      '--stretch',
      'asinh',
    ]);
    expect(gray.code).toBe(0);
    expect(gray.io.out.join('\n')).toContain('▀');

    const bad = await run(['view', fixtureFile, 'array0', '--stretch', 'sqrt']);
    expect(bad.code).toBe(1);
    expect(bad.io.err.join('\n')).toContain('unknown stretch');
  });
});

describe('render', () => {
  it('writes a PNG preview of an ndarray', async () => {
    const out = join(workDir, 'picture.png');
    const { code, io } = await run([
      'render',
      fixtureFile,
      'array0',
      '--out',
      out,
      '--colormap',
      'gray',
      '--min',
      '0',
      '--max',
      '10',
    ]);
    expect(code).toBe(0);
    expect(io.out.join('\n')).toContain('wrote');
    const png = await readFile(out);
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(png.readUInt32BE(16)).toBe(2); // width
    expect(png.readUInt32BE(20)).toBe(2); // height
  });

  it('renders with the asinh stretch', async () => {
    const out = join(workDir, 'asinh.png');
    const { code } = await run([
      'render',
      fixtureFile,
      'array0',
      '--out',
      out,
      '--stretch',
      'asinh',
      '--min',
      '0',
      '--max',
      '10',
    ]);
    expect(code).toBe(0);
    const png = await readFile(out);
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });

  it('rejects unknown colormaps, stretches and bad frames', async () => {
    const bad = await run([
      'render',
      fixtureFile,
      'array0',
      '--colormap',
      'rainbow',
    ]);
    expect(bad.code).toBe(1);
    expect(bad.io.err.join('\n')).toContain('unknown colormap');

    const stretch = await run([
      'render',
      fixtureFile,
      'array0',
      '--stretch',
      'sqrt',
    ]);
    expect(stretch.code).toBe(1);
    expect(stretch.io.err.join('\n')).toContain('unknown stretch');

    const frame = await run(['render', fixtureFile, 'array0', '--frame', 'x']);
    expect(frame.code).toBe(1);
    expect(frame.io.err.join('\n')).toContain('invalid --frame');
  });
});

describe('samples', () => {
  it('lists the known datasets with a hint', async () => {
    const { code, io } = await run(['samples']);
    expect(code).toBe(0);
    const text = io.out.join('\n');
    expect(text).toContain('r0003201001001001004_0001_wfi01_f106_cal.asdf');
    expect(text).toContain('roman-asdf samples <n>');
  });

  it('peeks a chosen dataset over its public URL', async () => {
    const fetchMock = vi.fn(async (_url: string) => {
      const file = buildAsdfFile([
        { values: [1], datatype: 'uint8', shape: [1] },
      ]);
      return new Response(file, { status: 206 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { code, io } = await run(['samples', '1']);
    expect(code).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = fetchMock.mock.calls[0]?.[0];
    expect(url).toContain('wfi01_f106_cal.asdf');
    expect(io.out.join('\n')).toContain('ASDF 1.0.0');
  });

  it('rejects out-of-range picks', async () => {
    const { code, io } = await run(['samples', '9999']);
    expect(code).toBe(1);
    expect(io.err.join('\n')).toContain('invalid sample #9999');
  });
});

describe('mast', () => {
  function mockMast(data: unknown): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 'COMPLETE', data }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('searches and prints an observation table', async () => {
    mockMast([
      { obsID: 'r00001', target_name: 'SGR A*', obs_collection: 'ROMAN' },
    ]);
    const { code, io } = await run(['mast', 'search', 'SGR A*']);
    expect(code).toBe(0);
    const text = io.out.join('\n');
    expect(text).toContain('r00001');
    expect(text).toContain('SGR A*');
    expect(text).toContain('ROMAN');
  });

  it('lists products and prints download URLs', async () => {
    mockMast([
      {
        obsID: 'r00001',
        productFilename: 'r00001_ramp.asdf',
        productSubGroupDescription: 'RAMP',
        dataURI: 'mast:ROMAN/product/r00001_ramp.asdf',
        size: 128,
      },
    ]);
    const products = await run(['mast', 'products', 'r00001']);
    expect(products.code).toBe(0);
    expect(products.io.out.join('\n')).toContain('r00001_ramp.asdf');

    const download = await run([
      'mast',
      'download',
      'mast:ROMAN/product/r00001_ramp.asdf',
    ]);
    expect(download.code).toBe(0);
    expect(download.io.out[0]).toContain('Download/file?uri=');
  });
});
