/**
 * Well-known public Roman datasets, discoverable without any astronomy
 * knowledge. These are the SOC simulated tutorial products hosted in the
 * STScI public S3 bucket (s3://stpubdata), generated with the same pipeline
 * as archive data and served over plain HTTPS.
 */
export const ROMAN_SAMPLE_BASE =
  'https://stpubdata.s3.amazonaws.com/roman/nexus/soc_simulations/tutorial_data/roman-2026.2';

export interface SampleDataset {
  /** Short stable id, e.g. "wfi01-cal". */
  id: string;
  /** Product filename. */
  name: string;
  /** Fully qualified public URL. */
  url: string;
  /** One-line description of the product. */
  description: string;
}

const PRODUCT_KINDS: Array<{ suffix: string; description: string }> = [
  { suffix: 'cal', description: 'L2 rate image (~205 MB)' },
  { suffix: 'uncal', description: 'L1 ramp cube (~509 MB)' },
  { suffix: 'segm', description: 'segmentation map (~68 MB)' },
  { suffix: 'wcs', description: 'WCS model (~47 KB)' },
];

const EXTRA_DATASETS: Array<{ name: string; description: string }> = [
  { name: 'my_roman_mosaic_coadd.asdf', description: 'mosaic coadd' },
  { name: 'my_roman_mosaic_segm.asdf', description: 'mosaic segmentation' },
];

/**
 * The tutorial dataset: 18 WFI detectors × 4 product kinds, plus the
 * mosaic products. Naming is systematic, so the catalogue is generated
 * rather than hardcoded.
 */
export function sampleDatasets(): SampleDataset[] {
  const detectors = Array.from({ length: 18 }, (_, i) =>
    String(i + 1).padStart(2, '0'),
  );
  const datasets: SampleDataset[] = [];
  for (const detector of detectors) {
    for (const kind of PRODUCT_KINDS) {
      const name = `r0003201001001001004_0001_wfi${detector}_f106_${kind.suffix}.asdf`;
      datasets.push({
        id: `wfi${detector}-${kind.suffix}`,
        name,
        url: `${ROMAN_SAMPLE_BASE}/${name}`,
        description: kind.description,
      });
    }
  }
  for (const extra of EXTRA_DATASETS) {
    datasets.push({
      id: extra.name.replace('.asdf', ''),
      name: extra.name,
      url: `${ROMAN_SAMPLE_BASE}/${extra.name}`,
      description: extra.description,
    });
  }
  return datasets;
}
