import React from 'react';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TuiApp } from '../src/tui-app';
import { buildAsdfFile } from './fixtures';

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

let workDir: string;
let fixtureFile: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'roman-asdf-tui-'));
  fixtureFile = join(workDir, 'tui.asdf');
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

describe('TuiApp', () => {
  it('shows the sample menu initially', () => {
    const { lastFrame } = render(<TuiApp />);
    expect(lastFrame()).toContain('roman-asdf');
    expect(lastFrame()).toContain('wfi01_f106_cal.asdf');
    expect(lastFrame()).toContain('Try a real Roman dataset');
  });

  it('loads a sample dataset with Enter via its public URL', async () => {
    const fetchMock = vi.fn(async (_url: string) => {
      const file = buildAsdfFile([
        { values: [1, 2], datatype: 'uint8', shape: [2] },
      ]);
      return new Response(file, { status: 206 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { lastFrame, stdin } = render(<TuiApp />);
    stdin.write('\r'); // pick the first sample
    await waitFor(() => lastFrame()?.includes('remote peek') ?? false);
    expect(lastFrame()).toContain('ASDF 1.0.0');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain('wfi01_f106_cal.asdf');
  });

  it('moves the selection with arrows and loads the chosen sample', async () => {
    const fetchMock = vi.fn(async (_url: string) => {
      const file = buildAsdfFile([
        { values: [1], datatype: 'uint8', shape: [1] },
      ]);
      return new Response(file, { status: 206 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { lastFrame, stdin } = render(<TuiApp />);
    expect(lastFrame()).toContain(
      '❯ r0003201001001001004_0001_wfi01_f106_cal.asdf',
    );
    stdin.write('\x1b[B'); // ↓
    await waitFor(
      () =>
        lastFrame()?.includes(
          '❯ r0003201001001001004_0001_wfi01_f106_uncal.asdf',
        ) ?? false,
    );
    stdin.write('\r');
    await waitFor(() => lastFrame()?.includes('remote peek') ?? false);
    const url = fetchMock.mock.calls[0]?.[0] as string;
    expect(url).toContain('wfi01_f106_uncal.asdf');
  });

  it('switches to manual entry when typing', async () => {
    const { lastFrame, stdin } = render(<TuiApp />);
    stdin.write('t');
    await waitFor(() => lastFrame()?.includes('local path') ?? false);
    expect(lastFrame()).toContain('❯ t');
  });

  it('loads a local file and shows its overview', async () => {
    const { lastFrame, stdin } = render(<TuiApp />);
    stdin.write(fixtureFile);
    stdin.write('\r');
    await waitFor(() => lastFrame()?.includes('ASDF 1.0.0') ?? false);
    expect(lastFrame()).toContain('local file');
    expect(lastFrame()).toContain('2 block(s), 2 ndarray(s)');
  });

  it('shows load errors inline', async () => {
    const { lastFrame, stdin } = render(<TuiApp />);
    stdin.write(join(workDir, 'missing.asdf'));
    stdin.write('\r');
    await waitFor(() => lastFrame()?.includes('ENOENT') ?? false);
    expect(lastFrame()).toContain('ENOENT');
  });

  it('browses tabs: tree shows tagged yaml', async () => {
    const { lastFrame, stdin } = render(<TuiApp initialTarget={fixtureFile} />);
    await waitFor(() => lastFrame()?.includes('ASDF 1.0.0') ?? false);
    stdin.write('\t'); // → tree
    await waitFor(() => lastFrame()?.includes('!core/ndarray-1.0.0') ?? false);
    expect(lastFrame()).toContain('datatype: float32');
  });

  it('lists ndarrays and opens a detail view', async () => {
    const { lastFrame, stdin } = render(<TuiApp initialTarget={fixtureFile} />);
    await waitFor(() => lastFrame()?.includes('ASDF 1.0.0') ?? false);
    stdin.write('\t'); // → tree
    stdin.write('\t'); // → arrays
    await waitFor(() => lastFrame()?.includes('array0') ?? false);
    stdin.write('\r'); // open first array
    await waitFor(() => lastFrame()?.includes('shape: [2, 2]') ?? false);
    expect(lastFrame()).toContain('min: 1.5');
    expect(lastFrame()).toContain('▀'); // terminal picture of the array
    stdin.write('\x1b'); // Esc back to the list
    await waitFor(() => lastFrame()?.includes('❯ array0') ?? false);
  });

  it('queries MAST interactively', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'COMPLETE',
            data: [{ obsID: 'r00001', target_name: 'SGR A*' }],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { lastFrame, stdin } = render(<TuiApp initialTarget={fixtureFile} />);
    await waitFor(() => lastFrame()?.includes('ASDF 1.0.0') ?? false);
    stdin.write('\t'); // → tree
    stdin.write('\t'); // → arrays
    stdin.write('\t'); // → mast
    await waitFor(() => lastFrame()?.includes('target name') ?? false);
    stdin.write('SGR A*');
    stdin.write('\r');
    await waitFor(() => lastFrame()?.includes('r00001') ?? false);
    expect(lastFrame()).toContain('SGR A*');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('quits on q without crashing', async () => {
    const { lastFrame, stdin } = render(<TuiApp initialTarget={fixtureFile} />);
    await waitFor(() => lastFrame()?.includes('ASDF 1.0.0') ?? false);
    stdin.write('q');
    await waitFor(() => lastFrame() !== undefined);
  });
});
