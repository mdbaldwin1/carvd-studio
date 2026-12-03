import { waitForJsonFile } from './helpers/files';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeElectronApp,
  createBlankProject,
  launchElectronApp,
  queueSavePath,
  type RunningElectronApp
} from './helpers/electron-app';

test.describe('Data management and license flows', () => {
  let running: RunningElectronApp;

  test.beforeEach(async () => {
    // Refuse direct Playwright invocation that would contact the production licensing origin.
    expect(process.env.CARVD_E2E_LICENSE_URL).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/v1$/);
    running = await launchElectronApp();
    await createBlankProject(running.window, 'Data License E2E');
  });

  test.afterEach(async () => {
    await closeElectronApp(running);
  });

  test('opens Data & License settings, exports backup, and walks through app-state import options', async () => {
    const { window } = running;

    await window.getByTitle('App Settings').click();
    const settings = window.getByRole('dialog', { name: 'App Settings' });
    await settings.getByRole('tab', { name: 'Data & License' }).click();
    await expect(settings.getByText('Data Management')).toBeVisible();
    await expect(settings.getByText(/free trial|free version/i)).toBeVisible();

    const backupPath = path.join(running.userDataDir, 'settings-backup.carvd-backup');
    await queueSavePath(window, backupPath);
    await settings.getByRole('button', { name: 'Export' }).click();
    await expect(settings.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
    await waitForJsonFile(backupPath);
    expect(JSON.parse(fs.readFileSync(backupPath, 'utf8'))).toMatchObject({
      version: 1,
      data: { userTemplates: [], customColors: [] }
    });
    await expect(settings).toBeVisible();

    await settings.getByRole('button', { name: 'Import' }).click();
    const importDialog = window.getByRole('dialog', { name: 'Import App State' });
    await expect(importDialog).toBeVisible();
    await expect(
      importDialog.getByText('Import templates, assemblies, stock materials, and custom colors')
    ).toBeVisible();
    await expect(importDialog.getByRole('button', { name: 'Select Backup File' })).toBeVisible();
    await importDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(importDialog).toHaveCount(0);
  });

  test('opens license activation from settings and surfaces invalid license feedback', async () => {
    const { window } = running;

    await window.getByTitle('App Settings').click();
    const settings = window.getByRole('dialog', { name: 'App Settings' });
    await settings.getByRole('tab', { name: 'Data & License' }).click();
    await settings.getByRole('button', { name: 'Enter License Key' }).click();
    // The activation modal is lazy-loaded, so its first open can outlast a short
    // visibility probe on cold CI runners. Wait on the dialog itself, and only
    // re-navigate if it truly never opened — a premature re-click on App Settings
    // deadlocks against the late-arriving modal overlay.
    const licenseDialog = window.getByRole('dialog').filter({ hasText: 'Activate Carvd Studio' });
    try {
      await licenseDialog.waitFor({ state: 'visible', timeout: 15000 });
    } catch {
      await window.getByTitle('App Settings').click();
      const reopenedSettings = window.getByRole('dialog', { name: 'App Settings' });
      await reopenedSettings.getByRole('tab', { name: 'Data & License' }).click();
      await reopenedSettings.getByRole('button', { name: 'Enter License Key' }).click();
    }

    await expect(licenseDialog).toBeVisible();
    await expect(licenseDialog.getByRole('button', { name: 'Activate License' })).toBeDisabled();

    await licenseDialog.getByLabel('License Key').fill('E2E-BAD-LICENSE-KEY');
    await expect(licenseDialog.getByRole('button', { name: 'Activate License' })).toBeEnabled();
    await licenseDialog.getByRole('button', { name: 'Activate License' }).click();
    await expect(licenseDialog.getByText('Activation Failed')).toBeVisible({ timeout: 10000 });
    await licenseDialog.getByRole('button', { name: 'Close' }).click();
    await expect(licenseDialog).toHaveCount(0);
  });
});
