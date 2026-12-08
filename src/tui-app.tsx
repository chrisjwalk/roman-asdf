/**
 * Interactive terminal explorer (ink + React): load a local ASDF file or a
 * remote URL, browse the header/tree/blocks, inspect ndarrays, and query
 * MAST. Keys: Tab = next tab, ↑/↓ = select, Enter = open, Esc = back,
 * q or Ctrl-C = quit.
 */
import { useMemo, useState } from 'react';
import { readFile } from 'node:fs/promises';
import { Box, Text, useApp, useInput, useStdout } from 'ink';

import { parseBlocks } from './block';
import { dumpAsdfTree, parseAsdfHeader } from './header';
import {
  getObservationProducts,
  searchRomanObservations,
  type MastObservation,
  type MastProduct,
} from './mast';
import { findNdarrayNodes, resolveNdarray } from './ndarray';
import { peekAsdfUrl } from './remote';
import { sampleDatasets } from './samples';
import { renderTerminalImage } from './term-image';
import type { AsdfBlock } from './types';

type Tab = 'overview' | 'tree' | 'arrays' | 'mast';
const TABS: Tab[] = ['overview', 'tree', 'arrays', 'mast'];

interface Loaded {
  kind: 'local' | 'remote';
  version: string | null;
  tree: unknown;
  blocks: AsdfBlock[];
  bytesFetched: number;
}

interface ArrayDetail {
  path: string;
  shape: string;
  datatype: string;
  min: string;
  max: string;
  preview: string;
  /** ANSI art of the array, null when it cannot be drawn (<2D). */
  image: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

/** Number of sample datasets shown on the onboarding screen. */
const SAMPLE_MENU_SIZE = 8;

export function TuiApp({ initialTarget = '' }: { initialTarget?: string }) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [input, setInput] = useState(initialTarget);
  const [manual, setManual] = useState(initialTarget !== '');
  const [sampleIndex, setSampleIndex] = useState(0);
  const samples = useMemo(() => sampleDatasets(), []);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [selected, setSelected] = useState(0);
  const [detail, setDetail] = useState<ArrayDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [mastInput, setMastInput] = useState('');
  const [mastBusy, setMastBusy] = useState(false);
  const [mastError, setMastError] = useState<string | null>(null);
  const [mastResults, setMastResults] = useState<MastObservation[] | null>(
    null,
  );
  const [mastSelected, setMastSelected] = useState(0);
  const [mastProducts, setMastProducts] = useState<MastProduct[] | null>(null);

  const arrays = useMemo(
    () => (loaded ? findNdarrayNodes(loaded.tree) : []),
    [loaded],
  );

  async function load(target: string): Promise<void> {
    setLoading(true);
    setLoadError(null);
    try {
      if (/^https?:\/\//.test(target)) {
        const peeked = await peekAsdfUrl(target);
        setLoaded({
          kind: 'remote',
          version: peeked.version,
          tree: peeked.tree,
          blocks: [],
          bytesFetched: peeked.bytesFetched,
        });
      } else {
        const buffer = await readFile(target);
        const header = parseAsdfHeader(buffer);
        setLoaded({
          kind: 'local',
          version: header.version,
          tree: header.tree,
          blocks: parseBlocks(buffer, header.yamlEnd),
          bytesFetched: buffer.length,
        });
      }
      setSelected(0);
      setTab('overview');
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  function openDetail(index: number): void {
    const location = arrays[index];
    if (location === undefined) return;
    setDetailError(null);
    try {
      const resolved = resolveNdarray(location.descriptor, loaded!.blocks);
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const value of resolved.data) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
      let image: string | null = null;
      if (resolved.shape.length >= 2) {
        const columns = stdout?.columns ?? 80;
        image = renderTerminalImage(resolved.data, resolved.shape, {
          width: Math.min(Math.max(columns - 4, 20), 100),
          height: 14,
        });
      }
      setDetail({
        path: location.path,
        shape: `[${resolved.shape.join(', ')}]`,
        datatype: resolved.datatype,
        min: String(min),
        max: String(max),
        preview: Array.from(resolved.data.slice(0, 8)).join(', '),
        image,
      });
    } catch (error) {
      setDetailError(errorMessage(error));
    }
  }

  async function searchMast(target: string): Promise<void> {
    setMastBusy(true);
    setMastError(null);
    try {
      const results = await searchRomanObservations({
        targetName: target.trim() || undefined,
        limit: 20,
      });
      setMastResults(results);
      setMastSelected(0);
    } catch (error) {
      setMastError(errorMessage(error));
    } finally {
      setMastBusy(false);
    }
  }

  async function fetchProducts(observation: MastObservation): Promise<void> {
    setMastBusy(true);
    setMastError(null);
    try {
      const obsid = observation.obsID ?? String(observation.obsid ?? '');
      setMastProducts(await getObservationProducts(obsid));
    } catch (error) {
      setMastError(errorMessage(error));
    } finally {
      setMastBusy(false);
    }
  }

  useInput((char, key) => {
    if (!loaded) {
      if (key.escape) exit();
      if (!manual) {
        if (key.upArrow) setSampleIndex((current) => Math.max(0, current - 1));
        else if (key.downArrow)
          setSampleIndex((current) =>
            Math.min(SAMPLE_MENU_SIZE - 1, current + 1),
          );
        else if (key.return) void load(samples[sampleIndex]?.url ?? '');
        else if (char.length === 1 && !key.ctrl && !key.meta) {
          setManual(true);
          setInput(char);
        }
        return;
      }
      if (key.return) void load(input.trim());
      else if (key.backspace || key.delete)
        setInput((previous) => previous.slice(0, -1));
      else if (char.length === 1 && !key.ctrl && !key.meta)
        setInput((previous) => previous + char);
      return;
    }

    if ((key.ctrl && char === 'c') || char === 'q') {
      exit();
      return;
    }
    if (key.tab) {
      setTab((current) => TABS[(TABS.indexOf(current) + 1) % TABS.length]!);
      setSelected(0);
      setDetail(null);
      setDetailError(null);
      return;
    }

    if (tab === 'arrays') {
      if (key.upArrow) setSelected((current) => Math.max(0, current - 1));
      else if (key.downArrow)
        setSelected((current) => Math.min(arrays.length - 1, current + 1));
      else if (key.return && !detail) openDetail(selected);
      else if (key.escape) setDetail(null);
      return;
    }

    if (tab === 'mast') {
      if (key.escape && mastProducts) {
        setMastProducts(null);
        return;
      }
      if (key.escape && mastResults) {
        setMastResults(null);
        setMastError(null);
        return;
      }
      if (mastResults) {
        if (key.upArrow) setMastSelected((current) => Math.max(0, current - 1));
        else if (key.downArrow)
          setMastSelected((current) =>
            Math.min(mastResults.length - 1, current + 1),
          );
        else if (key.return && mastResults[mastSelected])
          void fetchProducts(mastResults[mastSelected]!);
      } else if (key.return) {
        void searchMast(mastInput);
      } else if (key.backspace || key.delete) {
        setMastInput((previous) => previous.slice(0, -1));
      } else if (char.length === 1 && !key.ctrl && !key.meta) {
        setMastInput((previous) => previous + char);
      }
    }
  });

  if (!loaded) {
    if (manual) {
      return (
        <Box flexDirection="column">
          <Text bold color="cyan">
            roman-asdf
          </Text>
          <Text>Enter a local path or an https:// URL to inspect:</Text>
          <Text>
            ❯ {input}
            {loading ? ' …' : ''}
          </Text>
          {loadError !== null && <Text color="red">{loadError}</Text>}
          <Text dimColor>Enter to load · Esc to quit</Text>
        </Box>
      );
    }
    return (
      <Box flexDirection="column">
        <Text bold color="cyan">
          roman-asdf
        </Text>
        <Text>
          Try a real Roman dataset — ↑/↓ to choose, Enter to load. Or just start
          typing a path or URL:
        </Text>
        {loading && <Text dimColor>loading…</Text>}
        {samples.slice(0, SAMPLE_MENU_SIZE).map((sample, index) => (
          <Text key={sample.id}>
            {index === sampleIndex ? '❯ ' : '  '}
            {sample.name}
            {'  '}
            <Text dimColor>{sample.description}</Text>
          </Text>
        ))}
        {loadError !== null && <Text color="red">{loadError}</Text>}
        <Text dimColor>type for manual entry · Esc to quit</Text>
      </Box>
    );
  }

  const tabBar = TABS.map((candidate) =>
    candidate === tab ? `[${candidate}]` : ` ${candidate} `,
  ).join(' ');

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between">
        <Text bold>
          {loaded.kind === 'remote' ? 'remote peek' : 'local file'}
        </Text>
        <Text dimColor>
          ASDF {loaded.version ?? '?'} · {loaded.bytesFetched} bytes
        </Text>
      </Box>
      <Text color="cyan">{tabBar}</Text>
      <Box flexDirection="column" marginTop={1}>
        {tab === 'overview' && (
          <Box flexDirection="column">
            <Text>
              {loaded.blocks.length} block(s), {arrays.length} ndarray(s)
            </Text>
            {loaded.blocks.length > 0 && (
              <Text>
                {fmtTable([
                  ['#', 'compression', 'usedSize', 'dataSize', 'offset'],
                  ...loaded.blocks.map((block) => [
                    String(block.index),
                    block.compression || 'none',
                    block.usedSize.toString(),
                    block.dataSize.toString(),
                    String(block.offset),
                  ]),
                ])}
              </Text>
            )}
            {loaded.kind === 'remote' && (
              <Text dimColor>
                remote peek — binary blocks were not downloaded; ndarrays need
                the local file
              </Text>
            )}
          </Box>
        )}
        {tab === 'tree' && <Text>{dumpAsdfTree(loaded.tree)}</Text>}
        {tab === 'arrays' && (
          <Box flexDirection="column">
            {detail !== null ? (
              <>
                <Text bold>{detail.path}</Text>
                {detail.image !== null && <Text>{detail.image}</Text>}
                <Text>
                  shape: {detail.shape} · datatype: {detail.datatype}
                </Text>
                <Text>
                  min: {detail.min} · max: {detail.max}
                </Text>
                <Text>values: [{detail.preview}, …]</Text>
                <Text dimColor>Esc back</Text>
              </>
            ) : (
              <>
                {detailError !== null && <Text color="red">{detailError}</Text>}
                {arrays.length === 0 ? (
                  <Text dimColor>no ndarrays in this tree</Text>
                ) : (
                  arrays.map((location, index) => (
                    <Text key={location.path}>
                      {index === selected ? '❯ ' : '  '}
                      {location.path}
                    </Text>
                  ))
                )}
              </>
            )}
          </Box>
        )}
        {tab === 'mast' && (
          <Box flexDirection="column">
            {mastBusy && <Text dimColor>querying MAST…</Text>}
            {mastError !== null && <Text color="red">{mastError}</Text>}
            {mastProducts !== null ? (
              <>
                <Text bold>products</Text>
                {mastProducts.length === 0 ? (
                  <Text dimColor>no products</Text>
                ) : (
                  mastProducts.map((product) => (
                    <Text key={product.dataURI}>
                      {product.productFilename} ·{' '}
                      {product.productSubGroupDescription} · {product.size}{' '}
                      bytes
                    </Text>
                  ))
                )}
                <Text dimColor>Esc back</Text>
              </>
            ) : mastResults !== null ? (
              <>
                <Text bold>observations</Text>
                {mastResults.length === 0 ? (
                  <Text dimColor>no observations found</Text>
                ) : (
                  mastResults.map((row, index) => (
                    <Text key={String(row.obsID ?? row.obsid ?? index)}>
                      {index === mastSelected ? '❯ ' : '  '}
                      {String(row.obsID ?? row.obsid ?? '?')} ·{' '}
                      {String(row.target_name ?? '')}
                    </Text>
                  ))
                )}
                <Text dimColor>↑/↓ select · Enter products · Esc back</Text>
              </>
            ) : (
              <>
                <Text>target name (empty = all Roman):</Text>
                <Text>❯ {mastInput}</Text>
                <Text dimColor>Enter to search</Text>
              </>
            )}
          </Box>
        )}
      </Box>
      <Text dimColor>
        Tab: next tab · ↑/↓ select · Enter open · Esc back · q quit
      </Text>
    </Box>
  );
}
