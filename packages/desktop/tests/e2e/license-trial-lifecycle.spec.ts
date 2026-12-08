import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  allocateLicenseFixture,
  fixtureKey,
  fixtureLegacyInstance,
  licenseFixture,
  seedLegacyProfile,
  readLicenseProfile
} from './helpers/license-fixture';
import {
  closeElectronApp,
  createBlankProject,
  getProjectSnapshot,
  launchElectronApp,
  openSelectionContextMenu,
  seedProject,
  sendNativeMenuCommand,
  type RunningElectronApp
} from './helpers/electron-app';

let DEV_LICENSE_KEY: string;
test.beforeEach(async () => {
  await allocateLicenseFixture();
  DEV_LICENSE_KEY = fixtureKey('SYNTHETIC-ui');
});

test.describe('trial and license lifecycle', () => {
  let running: RunningElectronApp;

  test.beforeEach(async () => {
    expect(process.env.CARVD_E2E_LICENSE_URL).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/v1$/);
    running = await launchElectronApp();
    await resetLicenseState(running.window);
  });

  test.afterEach(async () => {
    await closeElectronApp(running);
  });

  test('trial expired modal Continue Free enters free mode and shows free limits', async () => {
    const { window } = running;

    await expireTrialAndReload(window);
    const modal = trialExpiredDialog(window);
    await expect(modal.getByRole('heading', { name: 'Your 14-Day Trial Has Ended' })).toBeVisible();

    await modal.getByRole('button', { name: 'Continue with Limited Features' }).click();
    await expectLicenseMode(window, 'free');

    await createBlankProject(window, 'Expired Trial Free Mode E2E');
    await window.evaluate(() => {
      const project = window.useProjectStore.getState();
      for (let index = project.parts.length; index < 10; index += 1) {
        project.addPart({ name: `Free Limit Part ${index + 1}`, position: { x: index * 4, y: 0.375, z: 0 } });
      }
    });
    await expect.poll(async () => (await getProjectSnapshot(window)).parts.length).toBe(10);

    await window.locator('button[title="Add Part"]').first().click();
    await expect(window.getByText('Part limit reached (10). Upgrade to add more parts.')).toBeVisible();
    await expect.poll(async () => (await getProjectSnapshot(window)).parts.length).toBe(10);
  });

  test('license activation certificate unlocks premium actions through local HTTPS', async () => {
    const { window } = running;

    await expireTrialAndReload(window);
    const modal = trialExpiredDialog(window);
    await modal.getByRole('button', { name: 'I Already Have a License Key' }).click();
    await activateLicenseFromDialog(window);

    await expectLicenseMode(window, 'licensed');
    await seedProject(window, 'two-parts');

    await openSelectionContextMenu(window);
    const menu = window.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Create Group (G)' })).toBeEnabled();
    await expect(menu.getByRole('menuitem', { name: 'Save as Assembly' })).toBeEnabled();
  });

  test('license deactivation returns app to free mode and premium gates apply again', async () => {
    const { window } = running;

    await expireTrialAndReload(window);
    await activateDevLicense(window);
    await expectLicenseMode(window, 'licensed');
    await expect(trialExpiredDialog(window)).toHaveCount(0);
    await expect(licenseActivationDialog(window)).toHaveCount(0);

    await sendNativeMenuCommand(running, 'open-settings');
    const settings = window.getByRole('dialog', { name: 'App Settings' });
    await expect(settings).toBeVisible();
    await settings.getByRole('tab', { name: 'Data & License' }).click();
    await expect(settings.getByText('License Active')).toBeVisible();
    await window.evaluate(() => {
      window.confirm = () => true;
    });
    await settings.getByRole('button', { name: 'Deactivate License' }).click();

    await expectLicenseMode(window, 'free');
    await dismissTutorialIfVisible(window);
    await trialExpiredDialog(window)
      .getByRole('button', { name: 'Continue with Limited Features' })
      .click({ force: true });
    await seedProject(window, 'two-parts');
    await openSelectionContextMenu(window);
    const menu = window.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Create Group (G)' })).toBeDisabled();
    await expect(menu.getByRole('menuitem', { name: 'Save as Assembly' })).toBeDisabled();
  });

  test('upgrade button captures external pricing link without opening a real browser', async () => {
    const { window } = running;

    await expireTrialAndReload(window);
    await trialExpiredDialog(window)
      .getByRole('button', {
        name: 'Continue with Limited Features'
      })
      .click();
    await expectLicenseMode(window, 'free');

    await createBlankProject(window, 'Upgrade Link E2E');
    await window.evaluate(() => {
      (window as unknown as { __openedUrls: string[] }).__openedUrls = [];
      window.open = (url?: string | URL) => {
        (window as unknown as { __openedUrls: string[] }).__openedUrls.push(String(url));
        return null;
      };
    });

    await window.getByRole('button', { name: 'Upgrade', exact: true }).click();
    await expect
      .poll(async () => window.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls))
      .toEqual(['https://carvd-studio.com/pricing']);
  });
});

test.describe('legacy migration through the real local API', () => {
  let running: RunningElectronApp | undefined;
  let directory: string;

  test.beforeEach(() => {
    expect(process.env.CARVD_E2E_LICENSE_URL).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/v1$/);
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-e2e-'));
  });
  test.afterEach(async () => {
    await closeElectronApp(running);
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    running = undefined;
  });

  test('normalized manifest dry-run/apply/replay migrates a legacy instance and relaunches offline', async () => {
    const report = await licenseFixture({ action: 'report' });
    expect(report).toMatchObject({
      dryRun: { ok: true },
      apply: { ok: true },
      replay: { ok: true, inserted: { licenses: 0, activations: 0 } },
      dryRunWrites: 0
    });
    const key = fixtureKey('SYNTHETIC-Case-Key');
    seedLegacyProfile(directory, key, fixtureLegacyInstance());
    running = await launchElectronApp({ userDataDir: directory });
    await expectLicenseMode(running.window, 'licensed');
    const migrated = readLicenseProfile(directory);
    expect(migrated.license_certificate).toEqual(expect.any(String));
    expect(migrated.license_instance_id).toBeUndefined();
    expect(migrated.license_migration_pending).toBeUndefined();
    await closeElectronApp(running, { removeUserData: false, gracefulShutdown: true });
    running = undefined;
    await licenseFixture({ action: 'mode', key, mode: 'offline' });
    const beforeOffline = await licenseFixture({ action: 'count', key });
    try {
      running = await launchElectronApp({ userDataDir: directory });
      await expectLicenseMode(running.window, 'licensed');
      expect(readLicenseProfile(directory).license_certificate).toBe(migrated.license_certificate);
      expect(await licenseFixture({ action: 'count', key })).toEqual(beforeOffline);
    } finally {
      await licenseFixture({ action: 'mode', key, mode: 'online' });
    }
  });

  test('outage preserves a paid migration cache; authoritative rejection permanently removes fallback', async () => {
    const key = fixtureKey('SYNTHETIC-pending');
    seedLegacyProfile(directory, key);
    await licenseFixture({ action: 'mode', key, mode: 'offline' });
    running = await launchElectronApp({ userDataDir: directory });
    await expectLicenseMode(running.window, 'licensed');
    expect(readLicenseProfile(directory).license_migration_pending).toBe(true);
    await closeElectronApp(running, { removeUserData: false, gracefulShutdown: true });
    running = undefined;
    await licenseFixture({ action: 'mode', key, mode: 'revoked' });
    running = await launchElectronApp({ userDataDir: directory });
    await expectLicenseMode(running.window, 'free');
    expect(readLicenseProfile(directory).license_migration_rejected).toBe(true);
    await closeElectronApp(running, { removeUserData: false, gracefulShutdown: true });
    running = undefined;
    await licenseFixture({ action: 'mode', key, mode: 'offline' });
    running = await launchElectronApp({ userDataDir: directory });
    await expectLicenseMode(running.window, 'free');
  });

  for (const mutation of ['wrong-device', 'tamper'] as const) {
    test(`${mutation} certificate cannot authorize an offline relaunch or restore legacy fallback`, async () => {
      const key = fixtureKey(`SYNTHETIC-${mutation}`);
      seedLegacyProfile(directory, key);
      running = await launchElectronApp({ userDataDir: directory });
      await expectLicenseMode(running.window, 'licensed');
      await closeElectronApp(running, { removeUserData: false, gracefulShutdown: true });
      running = undefined;
      const profile = readLicenseProfile(directory);
      if (mutation === 'wrong-device') profile.license_installation_id = randomUUID();
      else {
        const parts = String(profile.license_certificate).split('.');
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
        payload.licenseId = 'tampered-license';
        parts[1] = Buffer.from(JSON.stringify(payload)).toString('base64url');
        profile.license_certificate = parts.join('.');
      }
      fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify(profile));
      await licenseFixture({ action: 'mode', key, mode: 'offline' });
      running = await launchElectronApp({ userDataDir: directory });
      await expectLicenseMode(running.window, 'free');
      expect(readLicenseProfile(directory).license_migration_pending).toBeUndefined();
    });
  }

  test('an occupied activation slot refuses a new installation and a new key cannot use outage fallback', async () => {
    const key = fixtureKey('SYNTHETIC-limit');
    await licenseFixture({ action: 'occupy', key });
    seedLegacyProfile(directory);
    running = await launchElectronApp({ userDataDir: directory });
    const limited = await running.window.evaluate((value) => window.electronAPI.activateLicense(value), key);
    expect(limited).toMatchObject({
      valid: false,
      error: 'The activation limit has been reached. Deactivate another installation or contact support.'
    });
    await licenseFixture({ action: 'mode', key, mode: 'offline' });
    const unavailable = await running.window.evaluate((value) => window.electronAPI.activateLicense(value), key);
    expect(unavailable.valid).toBe(false);
    expect(readLicenseProfile(directory).license_migration_pending).toBeUndefined();
  });
  test('a new attempt receives fresh online licenses, counters, and activation allowance', async () => {
    const oldKey = fixtureKey('SYNTHETIC-pending');
    await licenseFixture({ action: 'occupy', key: oldKey });
    await licenseFixture({ action: 'mode', key: oldKey, mode: 'revoked' });
    await licenseFixture({ action: 'mode', key: oldKey, mode: 'offline' });
    await allocateLicenseFixture();
    const key = fixtureKey('SYNTHETIC-pending');
    expect(key).not.toBe(oldKey);
    expect(await licenseFixture({ action: 'count', key })).toEqual({ count: 0 });
    seedLegacyProfile(directory, key);
    running = await launchElectronApp({ userDataDir: directory });
    await expectLicenseMode(running.window, 'licensed');
    expect(readLicenseProfile(directory).license_certificate).toEqual(expect.any(String));
  });
});

async function resetLicenseState(window: Page) {
  await window.evaluate(async () => {
    await window.electronAPI.deactivateLicense().catch(() => undefined);
    await window.electronAPI.resetTrial();
  });
  await expectLicenseMode(window, 'trial');
}

async function expireTrialAndReload(window: Page) {
  await window.evaluate(async () => {
    await window.electronAPI.simulateTrialExpired();
  });
  await window.reload();
  await window.waitForFunction(() => !!window.useLicenseStore, null, { timeout: 30000 });
  await expect(trialExpiredDialog(window)).toBeVisible({ timeout: 15000 });
}

function trialExpiredDialog(window: Page) {
  return window
    .getByRole('dialog')
    .filter({ has: window.getByRole('heading', { name: 'Your 14-Day Trial Has Ended' }) });
}

async function activateLicenseFromDialog(window: Page) {
  const activation = licenseActivationDialog(window);
  await expect(activation).toBeVisible();
  await activation.getByLabel('License Key').fill(DEV_LICENSE_KEY);
  await activation.getByRole('button', { name: 'Activate License' }).click();
  await expectLicenseMode(window, 'licensed');
  await expect(activation).toHaveCount(0);
}

function licenseActivationDialog(window: Page) {
  return window.getByRole('dialog').filter({ has: window.getByRole('heading', { name: 'Activate Carvd Studio' }) });
}

async function activateDevLicense(window: Page) {
  const result = await window.evaluate(
    async (licenseKey) => window.electronAPI.activateLicense(licenseKey),
    DEV_LICENSE_KEY
  );
  expect(result).toMatchObject({ valid: true });
  await window.reload();
  await window.waitForFunction(() => !!window.useLicenseStore, null, { timeout: 30000 });
}

async function expectLicenseMode(window: Page, mode: 'trial' | 'licensed' | 'free') {
  await expect.poll(async () => window.evaluate(() => window.useLicenseStore.getState().licenseMode)).toBe(mode);
}

async function dismissTutorialIfVisible(window: Page) {
  const skipTutorial = window.getByRole('button', { name: 'Skip Tutorial' });
  if (await skipTutorial.isVisible({ timeout: 1000 }).catch(() => false)) {
    await skipTutorial.click({ force: true });
  }
}
