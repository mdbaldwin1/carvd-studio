import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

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

interface ResetRuntime {
  isPackaged: boolean;
  argv: string[];
  getProfile: () => string;
  token: string | undefined;
}

// The worker alone creates the marker, before launch and only in its fresh profile.
// Recheck the active Electron path and the marker before each destructive operation.
export function registerTestProfileReset(runtime: ResetRuntime, register: (authorize: () => string) => void): boolean {
  const { argv, token } = runtime;
  const supplied = argv.find((arg) => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
  if (runtime.isPackaged || !argv.includes('--test-mode') || !supplied || !token) return false;
  const authorize = () => {
    const profile = assertTestProfile(runtime.getProfile());
    const marker = join(profile, '.reusable-e2e');
    if (
      profile !== assertTestProfile(supplied) ||
      !lstatSync(marker).isFile() ||
      readFileSync(marker, 'utf8') !== token
    ) {
      throw new Error('Reusable test profile ownership changed');
    }
    return profile;
  };
  try {
    authorize();
  } catch {
    return false;
  }
  register(authorize);
  return true;
}
