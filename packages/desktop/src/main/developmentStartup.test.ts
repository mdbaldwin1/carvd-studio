import { app } from 'electron';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

// Model electron-store's construction-time userData lookup and persist to disk
// so this test detects both import-order regressions and cross-profile writes.
vi.mock('electron-store', () => ({
  default: class {
    private readonly path: string;
    private data: Record<string, unknown>;

    constructor(options?: { name?: string; defaults?: Record<string, unknown> }) {
      this.path = join(app.getPath('userData'), (options?.name ?? 'config') + '.json');
      this.data = {
        ...options?.defaults,
        ...(existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : {})
      };
      this.save();
    }

    private save() {
      writeFileSync(this.path, JSON.stringify(this.data));
    }

    get(key: string, fallback?: unknown) {
      return this.data[key] ?? fallback;
    }

    set(key: string | Record<string, unknown>, value?: unknown) {
      Object.assign(this.data, typeof key === 'string' ? { [key]: value } : key);
      this.save();
    }

    delete(key: string) {
      delete this.data[key];
      this.save();
    }
  }
}));

it('isolates store construction, local license provisioning and shutdown cleanup from a production fixture', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carvd-startup-unit-'));
  const production = join(root, 'Carvd Studio');
  mkdirSync(production);
  const productionFiles = {
    'config.json': JSON.stringify({ license_key: 'CUSTOMER-FIXTURE', license_instance_id: 'remote-fixture' }),
    'preferences.json': JSON.stringify({
      analyticsInstallationId: 'production-fixture',
      recentProjects: ['production.carvd']
    }),
    'certificate.pem': 'production certificate fixture',
    'production.carvd': 'production project fixture'
  };
  for (const [file, contents] of Object.entries(productionFiles)) writeFileSync(join(production, file), contents);

  let activeProfile = production;
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected licensing request'));
  vi.stubEnv('NODE_ENV', 'development');
  Object.assign(app, { isPackaged: false });
  vi.mocked(app.getPath).mockImplementation((name) => (name === 'appData' ? root : activeProfile));
  vi.mocked(app.setPath).mockImplementation((name, directory) => {
    if (name === 'userData') activeProfile = directory;
  });

  try {
    // Import the same store-bearing modules used by startup, without manually
    // configuring the path; their bootstrap dependency must run first.
    const preferences = await import('./store');
    const license = await import('./license');
    const identity = await import('./installation-id');
    expect(identity.getInstallationId()).toMatch(/^[0-9a-f-]{36}$/);
    const dev = join(root, '@carvd', 'desktop-dev');
    expect(activeProfile).toBe(dev);
    await license.provisionDevelopmentLicense();
    expect(license.getStoredLicenseKey()).toBe('DEV-TEST-LICENSE-KEY');
    expect(license.getStoredLicenseData()).toMatchObject({ status: 'active', expiresAt: null });
    expect(await license.verifyLicense('CUSTOMER-FIXTURE', true)).toMatchObject({ valid: false });
    expect(await license.activateLicenseKey('CUSTOMER-FIXTURE')).toMatchObject({ valid: false });
    preferences.setAnalyticsInstallationId('dev-fixture');
    expect(JSON.parse(readFileSync(join(dev, 'preferences.json'), 'utf8'))).toMatchObject({
      analyticsInstallationId: 'dev-fixture'
    });
    expect(JSON.parse(readFileSync(join(dev, 'config.json'), 'utf8'))).toMatchObject({
      license_key: 'DEV-TEST-LICENSE-KEY'
    });
    await license.deactivateLicenseKey();
    rmSync(dev, { recursive: true });
    expect(network).not.toHaveBeenCalled();
    for (const [file, contents] of Object.entries(productionFiles)) {
      expect(readFileSync(join(production, file), 'utf8')).toBe(contents);
    }
  } finally {
    network.mockRestore();
    vi.unstubAllEnvs();
    Object.assign(app, { isPackaged: true });
    rmSync(root, { recursive: true, force: true });
  }
});
