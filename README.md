# roman-asdf

Lightweight, zero-bloat TypeScript parser for **ASDF** (Advanced Scientific
Data Format) files, built for NASA's Nancy Grace Roman Space Telescope data.
Plus an optional [`/mast`](#querying-mast) subpath export for querying the
MAST REST API.

- **Zero heavy dependencies** — `js-yaml` is the only runtime dependency.
  No image, FITS or astronomy libraries.
- **ESM-first**, Node.js 20+ (native `fetch`, `node:zlib`, `node:fs/promises`).
- **Strict TypeScript** with full `.d.ts` output.
- Parses the YAML header, all binary blocks (uncompressed and `zlib`), and
  hydrates ndarrays into JavaScript `TypedArray`s — verified end to end
  against files written by the reference `asdf` 6.x Python implementation.

## Install

```bash
npm install roman-asdf
```

## Parsing local files

```ts
import { openAsdf, unwrapTag, resolveNdarray } from 'roman-asdf';

const asdf = await openAsdf('r0000101001001001001_01101_0001_WFI01_ramp.asdf');

console.log(asdf.version); // e.g. "1.0.0"
console.log(asdf.blocks.length);

// The tree is a plain object; custom ASDF tags (!core/ndarray-1.0.0,
// !wcs/wcs-1.2.0, Roman asdf:// URIs) are wrapped as { $tag, value }.
const tree = unwrapTag(asdf.tree);

// Hydrate a science array into a TypedArray:
const science = resolveNdarray(tree.data, asdf.blocks);
console.log(science.shape); // e.g. [8, 4096, 4096]
console.log(science.data instanceof Float32Array); // true
```

Parse a buffer you already hold with `parseAsdfBuffer(buffer)`. Both
functions return `{ version, tree, yamlText, yamlEnd, blocks }`.

Tagged nodes are preserved by the custom YAML schema: any node with an
unknown tag becomes `{ $tag: "<resolved tag>", value: <parsed value> }`,
so Roman-specific extension tags never break parsing. `%TAG` directives are
resolved (`!core/ndarray-1.0.0` → `tag:stsci.edu:asdf/core/ndarray-1.0.0`).

### ndarray resolution

`resolveNdarray(node, blocks)` maps ASDF datatypes
(`float32`, `float64`, `uint8`, `uint16`, `uint32`, `int8`, `int16`, `int32`) to the
matching `TypedArray` and byte-swaps the data when the file's byteorder
differs from your machine's. Returns `{ data, shape, datatype }`. Views are
zero-copy whenever alignment allows.

## Peeking at remote files

Read the metadata of a remote ASDF file without downloading its pixel
blocks — Range requests grow until the YAML header is complete (2 MB cap):

```ts
import { peekAsdfUrl } from 'roman-asdf';

const meta = await peekAsdfUrl('https://mast.stsci.edu/.../r00001_ramp.asdf');
console.log(meta.version, meta.bytesFetched);
console.log(meta.tree);
```

## Querying MAST

The `/mast` subpath exports a small typed client for the MAST REST API:

```ts
import {
  searchRomanObservations,
  getObservationProducts,
  getMastDownloadUrl,
} from 'roman-asdf/mast';

const observations = await searchRomanObservations({
  targetName: 'SGR A*',
  limit: 10,
});

const products = await getObservationProducts(observations[0].obsID);
for (const product of products) {
  console.log(product.productFilename, product.productSubGroupDescription);
  console.log(getMastDownloadUrl(product.dataURI));
}
```

## CLI

The package ships a CLI — run `roman-asdf` with no arguments for the
interactive terminal explorer (TUI), or use the scriptable subcommands:

```bash
roman-asdf                              # interactive explorer (TUI)
roman-asdf samples                      # list known public Roman datasets
roman-asdf samples 3                    # peek dataset 3 over its public URL
roman-asdf inspect file.asdf            # header, tree, block summary
roman-asdf view file.asdf data          # draw an array in the terminal
roman-asdf ndarray file.asdf data       # shape, dtype, stats, preview
roman-asdf render file.asdf data -o data.png   # PNG preview ("pretty pictures")
roman-asdf render file.asdf ramp --frame 7 --colormap gray --min 0 --max 1000
roman-asdf inspect https://…/ramp.asdf  # remote metadata via Range requests
roman-asdf mast search "SGR A*"         # search Roman observations
roman-asdf mast products <obsid>        # list data products
roman-asdf mast download <dataURI>      # print a direct download URL
```

The TUI opens with a menu of real Roman datasets (the SOC simulated
tutorial products on the STScI public S3 bucket) — arrow to one, hit
Enter, and you're inspecting a real file; or just start typing a path or
URL. Open an array in the arrays tab and it draws the picture right in
the terminal (Unicode half blocks + truecolor) — you can literally look
at the star field. `samples` gives the same catalogue on the command
line, `samples <n>` peeks a dataset without downloading it, and
`view` draws any array as terminal art without entering the TUI.

`render` writes an 8-bit PNG with a viridis or gray colormap, stretched
between the 1–99 percentiles by default (`--min`/`--max` override, or
`--stretch asinh` for astronomy-style bright-end compression). For

> 2D arrays like ramps, `--frame` picks the group (default: the last,
> most-exposed one). Add `--json` to most commands for machine-readable
> output.

## Development

```bash
npm install       # install dependencies (also sets up husky hooks)
npm test          # run all tests
npm run typecheck # strict TS check
npm run lint      # eslint (zero warnings is the standard)
npm run coverage  # tests + coverage, per-file thresholds enforced
npm run build     # bundle to dist/ with .d.ts output
```

## License

[MIT](LICENSE)
