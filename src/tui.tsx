/**
 * TUI entrypoint: renders the interactive explorer. Kept separate from the
 * App component so the component stays testable and this file (a plain
 * render wrapper) can be excluded from coverage.
 */
import { render } from 'ink';

import { TuiApp } from './tui-app';

/** Render the interactive explorer; resolves when the app quits. */
export async function runTui(args: string[]): Promise<number> {
  if (!process.stdin.isTTY) {
    process.stderr.write(
      'error: the interactive explorer needs a real terminal (try roman-asdf --help for scriptable commands)\n',
    );
    return 1;
  }
  const initialTarget = args[0];
  const { waitUntilExit } = render(<TuiApp initialTarget={initialTarget} />);
  try {
    await waitUntilExit();
  } catch {
    // ink throws on interrupted renders; the process is already exiting.
  }
  return 0;
}
