## Project Goal

Build a lightweight, zero-bloat TypeScript/Node.js npm package (`roman-asdf` or `asdf-ts`) that parses **ASDF (Advanced Scientific Data Format)** files—specifically targeting NASA's Nancy Grace Roman Space Telescope data—and includes an optional `/mast` subpath export for querying the MAST REST API.

### Constraints

- **Runtime:** Node.js 20+ (native `fetch`, `node:zlib`, `node:fs/promises`), ESM-first.
- **Dependencies:** Only `js-yaml` at runtime. No heavy image/astronomy libraries.
- **TypeScript:** Strict mode, full `.d.ts` generation via `tsup` (or `tsc`).
- **Testing:** `vitest` with a synthetic ASDF binary fixture generator so all parsing logic is verified offline before testing against live Roman files.

---

## Target Directory Structure

```text
src/
  index.ts          # Public API: openAsdf, parseAsdfBuffer, peekAsdfUrl
  types.ts          # TypeScript interfaces for ASDF tree, blocks, ndarrays
  header.ts         # YAML header extraction + custom tag-preserving js-yaml schema
  block.ts          # Binary BLK header parser + zlib decompression
  ndarray.ts        # Resolves YAML ndarray descriptors into JS TypedArrays
  remote.ts         # HTTP Range-request metadata peeker
  mast.ts           # Subpath export (/mast) for MAST REST API queries
test/
  fixtures.ts       # Helper to generate valid synthetic .asdf Buffers (raw & zlib)
  header.test.ts
  block.test.ts
  ndarray.test.ts
  mast.test.ts
package.json
tsconfig.json

```

---

## Technical Specification

### 1. ASDF Header & Custom YAML Schema (`src/header.ts`)

- Validate the file starts with `#ASDF` (e.g., `#ASDF 1.0.0`).
- Locate the YAML document end marker (`\n...\n` or `\r\n...\r\n`).
- ASDF files contain custom YAML tags (`!core/ndarray-1.0.0`, `!wcs/wcs-1.2.0`, `!roman/...`). Configure `js-yaml` with a custom `Schema` that accepts arbitrary unknown tags without throwing, preserving the tag name (e.g., attaching `$tag` or wrapping `{ $tag, value }`) so downstream code can identify `ndarray` nodes.

### 2. Binary Block (`BLK`) Parser (`src/block.ts`)

Scan the buffer after the YAML end marker for the 4-byte magic sequence `\xd3BLK` (`[0xD3, 0x42, 0x4C, 0x4B]`). Parse each block's big-endian binary header:

- `headerSize`: `uint16` (bytes 4–5; typically 48)
- `flags`: `uint32` (bytes 6–9)
- `compression`: 4-byte ASCII string (bytes 10–13; `\0\0\0\0` = uncompressed, `zlib` = inflate via `node:zlib`)
- `allocatedSize`: `uint64` / `BigInt` (bytes 14–21)
- `usedSize`: `uint64` / `BigInt` (bytes 22–29)
- `dataSize`: `uint64` / `BigInt` (bytes 30–37)
- `checksum`: 16-byte MD5 (bytes 38–53)
- **Payload:** `usedSize` bytes immediately following the header (`offset + 6 + headerSize`).
- Throw a clear error if compression is unsupported (e.g., `bzp2`, `lz4`), and support `zlib` out of the box.

### 3. `ndarray` Resolver (`src/ndarray.ts`)

Given a parsed YAML `ndarray` node (`source`, `datatype`, `byteorder`, `shape`, `offset`) and the parsed blocks array:

- Map `datatype` (`float32`, `float64`, `uint8`, `uint16`, `uint32`, `int16`, `int32`) to the corresponding JS `TypedArray`.
- Handle `byteorder` (`little` vs `big`): if the block's byte order differs from the host system, byte-swap via `DataView` before returning the `TypedArray`.
- Return `{ data: TypedArray, shape: number[], datatype: string }`.

### 4. Remote Range-Request Peeker (`src/remote.ts`)

- `peekAsdfUrl(url: string, initialBytes = 65536)`: Sends a `fetch` with `Range: bytes=0-${initialBytes - 1}`.
- If the `\n...\n` marker isn't found in the first chunk, double the range (up to a safe cap like 2 MB) until the full YAML tree is retrieved, then parse and return the metadata without downloading any binary pixel blocks.

### 5. MAST REST Client (`src/mast.ts`, exported as `/mast`)

- `searchRomanObservations(options: { targetName?: string; filters?: string[]; limit?: number })`: POSTs to `[https://mast.stsci.edu/api/v0/invoke](https://mast.stsci.edu/api/v0/invoke)` using `service: "Mast.Caom.Filtered"` with `obs_collection: "ROMAN"`.
- `getObservationProducts(obsid: string)`: POSTs using `service: "Mast.Caom.Products"` and returns typed product rows (filename, `productSubGroupDescription`, `dataURI`, size).
- Include a helper `getMastDownloadUrl(dataURI: string)` that builds the direct `[https://mast.stsci.edu/api/v0.1/Download/file?uri=](https://mast.stsci.edu/api/v0.1/Download/file?uri=)...` URL.

---

## Execution Phases

1. **Phase 1 — Scaffold & Header Parser**

- Initialize `package.json` with `"type": "module"`, dual exports (`"."` and `"./mast"`), `tsup`, `vitest`, `typescript`, and `js-yaml`.
- Implement `src/types.ts` and `src/header.ts`.
- Write `header.test.ts` verifying custom `!core/ndarray-1.0.0` and nested Roman tags parse cleanly.

2. **Phase 2 — Binary Blocks & `ndarray` Hydration**

- Implement `src/block.ts`, `src/ndarray.ts`, and `src/index.ts`.
- Build `test/fixtures.ts` to programmatically assemble valid ASDF buffers (uncompressed `float32`, `zlib`-compressed `uint16`, and big-endian `float32`).
- Write `block.test.ts` and `ndarray.test.ts` verifying exact pixel values and shapes round-trip accurately.

3. **Phase 3 — Remote Peeking & MAST Subpath**

- Implement `src/remote.ts` and `src/mast.ts`.
- Write unit tests mocking `fetch` for both `Range` header peeking (including multi-chunk expansion) and MAST JSON payloads.

4. **Phase 4 — Build Verification & Docs**

- Run `npm run build` and `npm test` to confirm clean compilation, `.d.ts` output, and 100% passing tests.
- Write a concise `README.md` with usage examples for local parsing, remote peeking, and querying MAST.
