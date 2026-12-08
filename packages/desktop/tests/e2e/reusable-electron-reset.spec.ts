import { expect } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, resetReusableElectronApp } from './helpers/reusable-electron-app';
import { getProjectSnapshot, getElectronLaunchCount, seedProject } from './helpers/electron-app';

// Keep these observations in the same worker, including when fullyParallel is enabled.
test.describe.configure({ mode: 'default' });

test('resets a contaminated profile, editor stores, dialogs and an extra window in one Electron process', async ({
  running
}) => {
  const pid = running.electronApp.process().pid;
  const profile = realpathSync(running.userDataDir);
  const documents = path.join(profile, 'worker-documents');
  mkdirSync(documents, { recursive: true });
  const projectPath = path.join(documents, 'worker-project.carvd');
  const originalLibrary = await running.window.evaluate(() => window.electronAPI.getPreference('stockLibrary'));
  const recentMenu = () =>
    running.electronApp.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()
        ?.items.find((item) => item.label === 'File')
        ?.submenu?.items.find((item) => item.label === 'Open Recent')
        ?.submenu?.items.map(({ label, enabled }) => ({ label, enabled }))
    );
  await seedProject(running.window, 'stocked-one-part');
  await running.window.evaluate(async (projectFile) => {
    const api = window.electronAPI;
    await api.writeFile(projectFile, 'worker owned project');
    await api.addRecentProject(projectFile);
    await api.setPreference('stockLibrary', []);
    await api.saveRecoveryFile('worker.carvd-recovery', 'worker owned recovery');
    await api.queueTestOpenDialogPaths([projectFile]);
    await api.queueTestSaveDialogPath(projectFile);
    localStorage.setItem('reset-contract', 'dirty');
    sessionStorage.setItem('reset-contract', 'dirty');
    window.useCameraStore.getState().setDisplayMode('wireframe');
    window.useSelectionStore.getState().selectPart(window.useProjectStore.getState().parts[0].id);
    window.useSnapStore.getState().setReferencePartIds(['worker-part']);
    window.useLicenseStore.getState().setLicenseMode('free');
    window.useInteractionStore.getState().beginMoveSession({ affectedPartIds: ['worker-part'] });
    window.useUIStore.getState().openIssuesModal();
  }, projectPath);
  await expect(running.window.getByRole('dialog')).toBeVisible();
  await running.electronApp.evaluate(({ BrowserWindow }) => {
    new BrowserWindow({ show: false });
  });
  expect(await running.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
  expect(await getProjectSnapshot(running.window)).toMatchObject({ parts: [expect.anything()] });
  expect(readFileSync(projectPath, 'utf8')).toBe('worker owned project');
  expect(await recentMenu()).toContainEqual({ label: 'worker-project.carvd', enabled: true });
  await resetReusableElectronApp(running);
  expect(await recentMenu()).toEqual([{ label: 'No Recent Projects', enabled: false }]);
  expect(getElectronLaunchCount()).toBe(1);
  expect(running.electronApp.process().pid).toBe(pid);
  expect(realpathSync(running.userDataDir)).toBe(profile);
  expect(await getProjectSnapshot(running.window)).toMatchObject({
    projectName: 'Untitled Project',
    parts: [],
    stocks: [],
    selectedPartIds: [],
    activeSession: null
  });
  expect(
    await running.window.evaluate(async () => ({
      library: await window.electronAPI.getPreference('stockLibrary'),
      recent: await window.electronAPI.getRecentProjects(),
      recovery: await window.electronAPI.listRecoveryFiles(),
      localEntry: localStorage.getItem('reset-contract'),
      sessionEntry: sessionStorage.getItem('reset-contract'),
      displayMode: window.useCameraStore.getState().displayMode,
      license: window.useLicenseStore.getState().licenseMode,
      snapReferences: window.useSnapStore.getState().referencePartIds
    }))
  ).toEqual({
    library: originalLibrary,
    recent: [],
    recovery: [],
    localEntry: null,
    sessionEntry: null,
    displayMode: 'solid',
    license: 'trial',
    snapReferences: []
  });
  expect(() => readFileSync(projectPath)).toThrow(/ENOENT/);
  await expect(running.window.getByRole('dialog')).toHaveCount(0);
  expect(await running.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  // Leave a live editing session behind for the next automatic fixture reset.
  await seedProject(running.window, 'one-part');
  await running.window.evaluate(() => {
    const parts = window.useProjectStore.getState().parts;
    window.useAssemblyEditingStore.getState().startEditingAssembly('worker-assembly', 'Worker', parts);
    window.usePartCutsEditingStore.getState().startEditingPartCuts(parts[0].id, parts[0].name);
  });
  expect(await running.window.evaluate(() => window.usePartCutsEditingStore.getState().isEditingPartCuts)).toBe(true);
});

test('the per-test fixture restores an editable blank project and rejects a reset from the editor', async ({
  running
}) => {
  expect(await getProjectSnapshot(running.window)).toMatchObject({ projectName: 'Untitled Project', parts: [] });
  expect(
    await running.window.evaluate(() => ({
      assembly: window.useAssemblyEditingStore.getState().isEditingAssembly,
      cuts: window.usePartCutsEditingStore.getState().isEditingPartCuts
    }))
  ).toEqual({ assembly: false, cuts: false });
  await expect(running.window.evaluate(() => window.electronAPI.resetTestProfile!())).rejects.toThrow(
    /worker reset document/
  );
  expect(getElectronLaunchCount()).toBe(1);
});

test('refuses an unverifiable reset without relaunching or deleting project data', async ({ running }) => {
  const pid = running.electronApp.process().pid;
  const owned = path.join(running.userDataDir, '.reusable-e2e');
  const token = readFileSync(owned);
  const file = path.join(running.userDataDir, 'untouched.carvd');
  writeFileSync(file, 'still present');
  writeFileSync(owned, 'revoked');
  try {
    await expect(resetReusableElectronApp(running)).rejects.toThrow(/profile ownership changed/);
    expect(readFileSync(file, 'utf8')).toBe('still present');
    expect(running.electronApp.process().pid).toBe(pid);
    expect(getElectronLaunchCount()).toBe(1);
  } finally {
    writeFileSync(owned, token);
  }
});

test('rejects reset while a backup import can still write the library', async ({ running }) => {
  const backup = path.join(running.userDataDir, 'import.carvd-backup');
  const color = '#1b3458';
  writeFileSync(
    backup,
    JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      data: { userTemplates: [], assemblyLibrary: [], stockLibrary: [], customColors: [color] }
    })
  );
  // Hold the real import between its file read and its preference commit.
  const gate = await running.electronApp.evaluateHandle((_electron, file) => {
    const io = process.getBuiltinModule('node:fs/promises');
    const { syncBuiltinESMExports } = process.getBuiltinModule('node:module');
    const original = io.readFile;
    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    io.readFile = (async (...args: Parameters<typeof original>) => {
      const content = await original(...args);
      if (String(args[0]) === file) {
        entered.resolve();
        await released.promise;
      }
      return content;
    }) as typeof original;
    syncBuiltinESMExports();
    return {
      entered: entered.promise,
      restore() {
        io.readFile = original;
        syncBuiltinESMExports();
        released.resolve();
      }
    };
  }, backup);
  try {
    await running.window.evaluate((file) => {
      void window.electronAPI.importAppState(file, {
        mergeStrategy: 'replace',
        includeTemplates: false,
        includeAssemblies: false,
        includeStocks: false,
        includeColors: true
      });
    }, backup);
    await gate.evaluate((gate) => gate.entered);
    await expect(resetReusableElectronApp(running)).rejects.toThrow(/Unresolved native operation/);
  } finally {
    await gate.evaluate((gate) => gate.restore());
    await gate.dispose();
  }
  await expect.poll(() => running.window.evaluate(() => window.electronAPI.getCustomColors())).toEqual([color]);
  await resetReusableElectronApp(running);
  expect(await running.window.evaluate(() => window.electronAPI.getCustomColors())).toEqual([]);
  expect(getElectronLaunchCount()).toBe(1);
});
