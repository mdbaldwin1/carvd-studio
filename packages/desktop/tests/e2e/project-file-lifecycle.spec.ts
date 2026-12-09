import { waitForJsonFile } from './helpers/files';
import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import {
  addPartFromSidebar,
  closeElectronApp,
  createBlankProject,
  getProjectSnapshot,
  launchElectronApp,
  queueOpenPaths,
  queueSavePath,
  renameProjectFromHeader,
  waitForAppReady,
  type RunningElectronApp
} from './helpers/electron-app';
import { scaleE2ETimeout } from './helpers/e2e-timeout';

test.describe('project file lifecycle', () => {
  let running: RunningElectronApp;

  test.beforeEach(async () => {
    running = await launchElectronApp();
    await createBlankProject(running.window, 'Project File Lifecycle E2E');
  });

  test.afterEach(async () => {
    await closeElectronApp(running);
  });

  test('renames the project from the header, which is the only naming UI', async () => {
    const { window } = running;

    // The New Project dialog has no name field: a project is Untitled until
    // the first save takes its name from the file, and this editor is how it
    // is named before then.
    await renameProjectFromHeader(window, 'Renamed From Header');

    expect((await getProjectSnapshot(window)).projectName).toBe('Renamed From Header');
    await expect(window.locator('.project-name')).toContainText('Renamed From Header');

    // Escape abandons an edit rather than committing a half-typed name.
    await window.locator('.project-name').click();
    const input = window.locator('.header-name-editor input');
    await expect(input).toBeVisible();
    await input.fill('Abandoned');
    await input.press('Escape');

    expect((await getProjectSnapshot(window)).projectName).toBe('Renamed From Header');
  });

  test('saves, opens, records recents, and saves as a new project file', async () => {
    const { window, userDataDir } = running;
    const firstPath = path.join(userDataDir, 'lifecycle-original.carvd');
    const secondPath = path.join(userDataDir, 'lifecycle-renamed.carvd');

    await addPartFromSidebar(window);
    await queueSavePath(window, firstPath);
    await pressShortcut(window, 's');
    // File creation precedes completion of the asynchronous write on Windows.
    await expect(() => {
      const firstFile = readCarvdFile(firstPath);
      expect(firstFile.project.name).toBe('lifecycle-original');
      expect(firstFile.parts).toHaveLength(1);
    }).toPass({ timeout: scaleE2ETimeout(5000) });
    await expect.poll(async () => window.evaluate(() => window.electronAPI.getRecentProjects())).toContain(firstPath);

    await window.getByRole('button', { name: 'Carvd Studio home' }).click();
    await expect(window.locator('.start-screen')).toBeVisible();

    await queueOpenPaths(window, [firstPath]);
    await window.getByRole('button', { name: 'Open file...' }).click();
    await expect.poll(async () => (await getProjectSnapshot(window)).projectName).toBe('lifecycle-original');
    await expect.poll(async () => (await getProjectSnapshot(window)).parts.length).toBe(1);

    await queueSavePath(window, secondPath);
    await pressShortcut(window, 's', { shift: true });
    await expect(() => {
      expect(readCarvdFile(secondPath).project.name).toBe('lifecycle-renamed');
    }).toPass({ timeout: scaleE2ETimeout(5000) });
    await expect
      .poll(async () => window.evaluate(() => window.electronAPI.getRecentProjects()))
      .toEqual(expect.arrayContaining([secondPath, firstPath]));
  });

  test('savepoint Undo protects unsaved changes on native close and Redo returns clean', async () => {
    const { window, userDataDir } = running;
    const filePath = path.join(userDataDir, 'undo-savepoint.carvd');
    await addPartFromSidebar(window);
    await queueSavePath(window, filePath);
    await pressShortcut(window, 's');
    await waitForJsonFile(filePath);
    await expect.poll(() => window.evaluate(() => window.useProjectStore.getState().isDirty)).toBe(false);

    await renameProjectFromHeader(window, 'Saved renamed project');
    await pressShortcut(window, 's');
    // The existing file can be truncated while the asynchronous save rewrites
    // it. Retry the complete read/parse/assertion until the new save is visible.
    await expect(async () => {
      expect(readCarvdFile(filePath).project.name).toBe('Saved renamed project');
    }).toPass({ timeout: scaleE2ETimeout(30000) });
    await expect.poll(() => window.evaluate(() => window.useProjectStore.getState().isDirty)).toBe(false);
    await expect(window.locator('.dirty-indicator')).toHaveCount(0);
    const savedFile = fs.readFileSync(filePath, 'utf8');

    await pressShortcut(window, 'z');
    await expect.poll(() => window.evaluate(() => window.useProjectStore.getState().isDirty)).toBe(true);
    await expect(window.locator('.dirty-indicator')).toBeVisible();
    await expect.poll(async () => (await getProjectSnapshot(window)).projectName).toBe('undo-savepoint');
    await running.electronApp.evaluate(({ BrowserWindow }) => {
      const editor = BrowserWindow.getAllWindows().find(
        (candidate) => !candidate.webContents.getURL().includes('splash')
      );
      if (!editor) throw new Error('Missing editor window');
      editor.close();
    });
    const dialog = window.getByRole('alertdialog', { name: 'Unsaved Changes' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(window.isClosed()).toBe(false);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(savedFile);

    await pressShortcut(window, 'z', { shift: true });
    await expect.poll(async () => (await getProjectSnapshot(window)).projectName).toBe('Saved renamed project');
    await expect.poll(() => window.evaluate(() => window.useProjectStore.getState().isDirty)).toBe(false);
    await expect(window.locator('.dirty-indicator')).toHaveCount(0);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(savedFile);
  });

  test('unsaved home dialog supports cancel, discard, and save branches', async () => {
    const { window, userDataDir } = running;
    const savedPath = path.join(userDataDir, 'unsaved-home-save.carvd');

    await addPartFromSidebar(window);
    await window.getByRole('button', { name: 'Carvd Studio home' }).click();
    const dialog = window.getByRole('alertdialog', { name: 'Unsaved Changes' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(window.locator('.app-header')).toBeVisible();

    await window.getByRole('button', { name: 'Carvd Studio home' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: "Don't Save" }).click();
    await expect(window.locator('.start-screen')).toBeVisible();
    expect(fs.existsSync(savedPath)).toBe(false);

    await createBlankProject(window, 'Project File Lifecycle Save Branch');
    await addPartFromSidebar(window);
    await queueSavePath(window, savedPath);
    await window.getByRole('button', { name: 'Carvd Studio home' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await waitForJsonFile(savedPath, 5000);
    await expect(window.locator('.start-screen')).toBeVisible();
    expect(readCarvdFile(savedPath).parts).toHaveLength(1);
  });

  test('saved projects can be added to and removed from favorites', async () => {
    const { window, userDataDir } = running;
    const projectPath = path.join(userDataDir, 'favorite-project.carvd');

    await queueSavePath(window, projectPath);
    await pressShortcut(window, 's');
    await waitForJsonFile(projectPath, 5000);

    await window.getByRole('button', { name: 'Project Settings' }).click();
    const settings = window.getByRole('dialog', { name: 'Project Settings' });
    await expect(settings).toBeVisible();
    await settings.getByLabel('Add to favorites').click();
    await expect
      .poll(async () => window.evaluate(() => window.electronAPI.getFavoriteProjects()))
      .toContain(projectPath);
    await settings.getByRole('button', { name: 'Done' }).click();

    await window.getByRole('button', { name: 'Carvd Studio home' }).click();
    await expect(window.locator('.start-screen')).toBeVisible();
    await window.getByRole('tab', { name: 'Favorites' }).click();
    await expect(window.getByText('favorite-project')).toBeVisible();

    const removeFavoriteButton = window.getByLabel(/Remove .*favorite-project from favorites/);
    await expect(removeFavoriteButton).toBeVisible();
    await removeFavoriteButton.evaluate((button) => (button as HTMLButtonElement).click());
    await expect
      .poll(async () => window.evaluate(() => window.electronAPI.getFavoriteProjects()))
      .not.toContain(projectPath);
    await window.reload();
    await waitForAppReady(window);
    await window.getByRole('tab', { name: 'Favorites' }).click();
    await expect(window.getByText('No favorites yet. Star a project to add it here.')).toBeVisible();
  });
});

async function pressShortcut(window: import('@playwright/test').Page, key: string, options: { shift?: boolean } = {}) {
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const keys = [modifier, options.shift ? 'Shift' : null, key.toUpperCase()].filter(Boolean).join('+');
  await window.keyboard.press(keys);
}

function readCarvdFile(filePath: string): { project: { name: string }; parts: unknown[] } {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}
