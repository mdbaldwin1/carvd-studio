import { lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';

// Only dedicated, existing temporary profiles may be supplied to the test harness.
export function assertTestProfile(directory: string): string {
  const resolved = realpathSync(directory);
  if (
    !lstatSync(directory).isDirectory() ||
    dirname(resolved) !== realpathSync(tmpdir()) ||
    !/^carvd-(e2e|harness-unit)-[a-zA-Z0-9]+$/.test(basename(resolved))
  ) {
    throw new Error('Expected an isolated Carvd temporary test profile');
  }
  return resolved;
}
