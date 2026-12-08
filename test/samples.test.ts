import { describe, expect, it } from 'vitest';

import { ROMAN_SAMPLE_BASE, sampleDatasets } from '../src/samples';

describe('sampleDatasets', () => {
  const datasets = sampleDatasets();

  it('covers 18 detectors × 4 product kinds plus the mosaic extras', () => {
    expect(datasets).toHaveLength(18 * 4 + 2);
  });

  it('generates the systematic tutorial naming', () => {
    const first = datasets[0]!;
    expect(first.id).toBe('wfi01-cal');
    expect(first.name).toBe('r0003201001001001004_0001_wfi01_f106_cal.asdf');
    expect(first.url).toBe(`${ROMAN_SAMPLE_BASE}/${first.name}`);
    expect(first.description).toContain('L2 rate image');

    const wcs = datasets.find((dataset) => dataset.id === 'wfi01-wcs')!;
    expect(wcs.url).toContain('wfi01_f106_wcs.asdf');
  });

  it('lists the mosaic extras last', () => {
    expect(datasets.at(-2)?.id).toBe('my_roman_mosaic_coadd');
    expect(datasets.at(-1)?.id).toBe('my_roman_mosaic_segm');
    expect(datasets.at(-1)?.url).toContain('my_roman_mosaic_segm.asdf');
  });
});
