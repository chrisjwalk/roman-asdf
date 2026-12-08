import { describe, expect, it } from 'vitest';

import { renderTerminalImage } from '../src/term-image';
import { AsdfError } from '../src/types';

describe('renderTerminalImage', () => {
  it('draws one half-block cell per column, two pixels tall', () => {
    const image = renderTerminalImage(
      Float64Array.from([0, 2, 2, 4]), // rows [0, 2] and [2, 4]
      [2, 2],
      { width: 1, height: 1, colormap: 'gray', min: 0, max: 4 },
    );
    const lines = image.split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('▀');
    expect(lines[0]).toContain('\x1b[38;2;64;64;64m'); // top avg 1 → t 0.25
    expect(lines[0]).toContain('\x1b[48;2;191;191;191m'); // bottom avg 3 → t 0.75
    expect(lines[0]).toContain('\x1b[0m');
  });

  it('uses a viridis palette by default', () => {
    const image = renderTerminalImage(Float64Array.from([0, 1, 1, 0]), [2, 2], {
      width: 1,
      height: 1,
      min: 0,
      max: 1,
    });
    expect(image).toContain('▀');
    // viridis: dark blue at 0, bright yellow at 1
    expect(image).toMatch(/\x1b\[38;2;\d+;\d+;\d+m\x1b\[48;2;\d+;\d+;\d+m▀/);
    expect(image).not.toContain('38;2;128;128;128');
  });

  it('renders NaN regions as black', () => {
    const image = renderTerminalImage(
      Float64Array.from([Number.NaN, Number.NaN, 1, 1]),
      [2, 2],
      { width: 1, height: 1, colormap: 'gray', min: 0, max: 1 },
    );
    expect(image).toContain('\x1b[38;2;0;0;0m'); // NaN top → black
    expect(image).toContain('\x1b[48;2;255;255;255m'); // bottom avg 1 → white
  });

  it('renders the last frame of 3D arrays by default', () => {
    // two 1x2 frames: [0, 1] then [2, 3]; last frame columns are 2 and 3
    const image = renderTerminalImage(
      Float64Array.from([0, 1, 2, 3]),
      [2, 1, 2],
      { width: 2, height: 1, colormap: 'gray', min: 0, max: 3 },
    );
    // first cell = column 0 of the last frame (value 2 → 170)
    expect(image).toContain('\x1b[38;2;170;170;170m\x1b[48;2;170;170;170m▀');
    // second cell = column 1 (value 3 → 255)
    expect(image).toContain('\x1b[38;2;255;255;255m\x1b[48;2;255;255;255m▀');
  });

  it('rejects arrays with fewer than 2 dimensions', () => {
    expect(() => renderTerminalImage(Float64Array.from([1, 2]), [2])).toThrow(
      AsdfError,
    );
  });
});
