import { app } from 'electron';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureUserData } from './userData';
import { assertTestProfile } from './testProfile';

describe('runtime profile isolation', () => {
  let root: string;
  let production: string;
  let argv: string[];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'carvd-profile-unit-'));
    production = join(root, 'Carvd Studio');
    mkdirSync(production);
    argv = [...process.argv];
    vi.stubEnv('NODE_ENV', 'development');
    vi.mocked(app.getPath).mockImplementation((name) => (name === 'appData' ? root : production));
    vi.mocked(app.setPath).mockClear();
  });

  afterEach(() => {
    Object.assign(app, { isPackaged: true });
    process.argv = argv;
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('preserves the packaged profile and puts unpackaged user and session data elsewhere', () => {
    configureUserData();
    expect(app.setPath).not.toHaveBeenCalled();

    Object.assign(app, { isPackaged: false });
    configureUserData();
    const dev = join(root, '@carvd', 'desktop-dev');
    expect(app.setPath).toHaveBeenCalledWith('userData', dev);
    expect(app.setPath).toHaveBeenCalledWith('sessionData', dev);
    expect(existsSync(dev)).toBe(true);
    expect(dev).not.toBe(production);
  });

  it('leaves production files unchanged during dev profile creation and cleanup', () => {
    const files = ['preferences.json', 'config.json', 'installation-id', 'certificate.pem', 'project.carvd'];
    for (const file of files) writeFileSync(join(production, file), 'production fixture: ' + file);
    Object.assign(app, { isPackaged: false });
    configureUserData();
    const dev = join(root, '@carvd', 'desktop-dev');
    for (const file of files) writeFileSync(join(dev, file), 'development fixture');
    rmSync(dev, { recursive: true });
    for (const file of files) {
      expect(readFileSync(join(production, file), 'utf8')).toBe('production fixture: ' + file);
    }
  });

  it('rejects a production path supplied as a test profile', () => {
    Object.assign(app, { isPackaged: false });
    process.argv.push('--test-mode', '--user-data-dir=' + production);
    expect(() => configureUserData()).toThrow('isolated Carvd temporary test profile');
    expect(app.setPath).not.toHaveBeenCalled();
  });

  it('rejects a redirected development directory', () => {
    Object.assign(app, { isPackaged: false });
    mkdirSync(join(root, '@carvd'));
    symlinkSync(production, join(root, '@carvd', 'desktop-dev'), 'junction');
    expect(() => configureUserData()).toThrow('must not redirect');
    expect(app.setPath).not.toHaveBeenCalled();
  });

  it('accepts an isolated temporary test profile', () => {
    const directory = mkdtempSync(join(tmpdir(), 'carvd-e2e-'));
    try {
      Object.assign(app, { isPackaged: false });
      process.argv.push('--test-mode', '--user-data-dir=' + directory);
      configureUserData();
      expect(app.setPath).toHaveBeenCalledWith('userData', assertTestProfile(directory));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
