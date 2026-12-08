/**
 * Render ndarrays as ANSI art for the terminal ("pretty pictures" without
 * a window): each character cell is a Unicode upper half block (▀) showing
 * two pixels — foreground = top pixel, background = bottom pixel — with
 * 24-bit color escapes. Zero dependencies.
 */
import {
  colormapRgb,
  stretchBounds,
  stretchValue,
  type ColormapName,
  type RenderOptions,
} from './render';
import { AsdfError, type AsdfTypedArray } from './types';

export interface TerminalImageOptions extends RenderOptions {
  /** Output width in character cells (default 80). */
  width?: number;
  /** Output height in character cells (default 20 → 40 pixel rows). */
  height?: number;
}

function framePlane(
  data: AsdfTypedArray,
  shape: number[],
  options: TerminalImageOptions,
): { plane: AsdfTypedArray; width: number; height: number } {
  if (shape.length < 2) {
    throw new AsdfError(
      `cannot render a ${shape.length}D array as an image (need at least 2 dimensions)`,
    );
  }
  const height = shape[shape.length - 2]!;
  const width = shape[shape.length - 1]!;
  const planeLength = width * height;
  const frames = data.length / planeLength;
  const frame = Math.min(
    Math.max(Math.trunc(options.frame ?? frames - 1), 0),
    frames - 1,
  );
  const plane =
    shape.length === 2
      ? data
      : data.subarray(frame * planeLength, (frame + 1) * planeLength);
  return { plane, width, height };
}

/** Box-average a source region [x0, x1) × [y0, y1) into one value. */
function regionAverage(
  plane: AsdfTypedArray,
  sourceWidth: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const value = plane[y * sourceWidth + x]!;
      if (Number.isFinite(value)) {
        sum += value;
        count++;
      }
    }
  }
  return count === 0 ? Number.NaN : sum / count;
}

/**
 * Render an ndarray as a string of ANSI escape sequences + half-block
 * characters; write it to a terminal to see the image. Each output cell
 * shows two (box-averaged) source pixels.
 *
 * @throws {AsdfError} if the array has fewer than 2 dimensions.
 */
export function renderTerminalImage(
  data: AsdfTypedArray,
  shape: number[],
  options: TerminalImageOptions = {},
): string {
  const cols = Math.max(1, Math.trunc(options.width ?? 80));
  const rows = Math.max(1, Math.trunc(options.height ?? 20));
  const { plane, width, height } = framePlane(data, shape, options);
  const { lo, hi } = stretchBounds(plane, options);
  const params = {
    lo,
    hi,
    stretch: options.stretch ?? 'linear',
  } as const;
  const colormap: ColormapName = options.colormap ?? 'viridis';

  const lines: string[] = [];
  for (let row = 0; row < rows; row++) {
    const y0 = Math.min(
      Math.floor((row * 2 * height) / (rows * 2)),
      height - 1,
    );
    const yTop = Math.min(
      Math.max(y0 + 1, Math.floor(((row * 2 + 1) * height) / (rows * 2))),
      height,
    );
    let yBottomStart = yTop;
    let yBottomEnd = Math.min(
      Math.max(yTop, Math.floor(((row * 2 + 2) * height) / (rows * 2))),
      height,
    );
    // The bottom half of the final row repeats the last source row.
    if (yBottomEnd <= yBottomStart) {
      yBottomStart = height - 1;
      yBottomEnd = height;
    }
    let line = '';
    for (let col = 0; col < cols; col++) {
      const x0 = Math.floor((col * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / cols));
      const topValue = regionAverage(plane, width, x0, x1, y0, yTop);
      const bottomValue = regionAverage(
        plane,
        width,
        x0,
        x1,
        yBottomStart,
        yBottomEnd,
      );
      const [tr, tg, tb] = colormapRgb(
        stretchValue(topValue, params),
        colormap,
      );
      const [br, bg, bb] = colormapRgb(
        stretchValue(bottomValue, params),
        colormap,
      );
      line += `\x1b[38;2;${Math.round(tr * 255)};${Math.round(tg * 255)};${Math.round(tb * 255)}m`;
      line += `\x1b[48;2;${Math.round(br * 255)};${Math.round(bg * 255)};${Math.round(bb * 255)}m`;
      line += '▀';
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines.join('\n');
}
