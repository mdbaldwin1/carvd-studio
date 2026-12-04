import { app } from 'electron';
import { mkdirSync, mkdtempSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isLocalRuntime, isTestRuntime } from './runtimeMode';
import { assertTestProfile } from './testProfile';

// Imported before any store-bearing module by the main entry point.
export function configureUserData(): void {
  if (!isLocalRuntime()) return;

  let directory: string;
  if (isTestRuntime()) {
    const supplied = process.argv.find((arg) => arg.startsWith('--user-data-dir='));
    directory = supplied
      ? assertTestProfile(supplied.slice('--user-data-dir='.length))
      : mkdtempSync(join(tmpdir(), 'carvd-e2e-'));
  } else {
    const parent = app.getPath('appData');
    const namespace = join(parent, '@carvd');
    mkdirSync(namespace, { recursive: true });
    if (!lstatSync(namespace).isDirectory() || realpathSync(namespace) !== join(realpathSync(parent), '@carvd')) {
      throw new Error('Development profile must not redirect to another directory');
    }
    directory = join(namespace, 'desktop-dev');
    mkdirSync(directory, { recursive: true });
    if (
      !lstatSync(directory).isDirectory() ||
      realpathSync(directory) !== join(realpathSync(parent), '@carvd', 'desktop-dev')
    ) {
      throw new Error('Development profile must not redirect to another directory');
    }
  }
  app.setPath('userData', directory);
  app.setPath('sessionData', directory);
}

configureUserData();
