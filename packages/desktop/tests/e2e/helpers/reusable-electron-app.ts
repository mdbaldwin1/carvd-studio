import { expect, test as base } from '@playwright/test';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  closeElectronApp,
  createBlankProject,
  getElectronLaunchCount,
  getProjectSnapshot,
  launchElectronApp,
  waitForAutomationHooks,
  type RunningElectronApp
} from './electron-app';

const editorURL = new URL('../../../out/renderer/index.html', import.meta.url).href;
const resetURL = new URL('../../../out/main/splash.html', import.meta.url).href;

export async function resetReusableElectronApp(running: RunningElectronApp) {
  const page = running.window;
  // Navigate away before restoring persistence so the old renderer cannot submit
  // more writes. This also disposes React dialogs, store subscriptions and timers.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(resetURL);
  const proof = await page.evaluate(() => {
    if (!window.electronAPI.resetTestProfile) throw new Error('Missing authenticated profile reset bridge');
    return window.electronAPI.resetTestProfile();
  });
  expect(proof).toEqual({
    profile: realpathSync(running.userDataDir),
    windowCount: 1,
    queuedDialogs: 0,
    projectFiles: 0
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(editorURL);
  await waitForAutomationHooks(page);
  await createBlankProject(page, 'Untitled Project');
  await page.evaluate(() => window.useProjectStore.getState().newProject());
  expect(await getProjectSnapshot(page)).toMatchObject({
    projectName: 'Untitled Project',
    parts: [],
    stocks: [],
    groups: [],
    groupMembers: [],
    assemblies: [],
    snapGuides: [],
    customShoppingItems: [],
    cutList: null,
    projectNotes: '',
    selectedPartIds: [],
    selectedGroupIds: [],
    contextMenu: null,
    activeSession: null
  });
  const stores = await page.evaluate(() => {
    const project = window.useProjectStore.getState();
    const selection = window.useSelectionStore.getState();
    const camera = window.useCameraStore.getState();
    const ui = window.useUIStore.getState();
    return {
      filePath: project.filePath,
      dirty: project.isDirty,
      hoveredPart: selection.hoveredPartId,
      transformMode: selection.transformMode,
      displayMode: camera.displayMode,
      gridVisible: camera.showGrid,
      restoringCamera: camera.pendingCameraRestore,
      pendingDelete: ui.pendingDeletePartIds,
      cutListOpen: ui.cutListModalOpen,
      issuesOpen: ui.issuesModalOpen,
      snapReferences: window.useSnapStore.getState().referencePartIds,
      editingAssembly: window.useAssemblyEditingStore.getState().isEditingAssembly,
      editingPartCuts: window.usePartCutsEditingStore.getState().isEditingPartCuts,
      licenseMode: window.useLicenseStore.getState().licenseMode
    };
  });
  expect(stores).toEqual({
    filePath: null,
    dirty: false,
    hoveredPart: null,
    transformMode: 'translate',
    displayMode: 'solid',
    gridVisible: true,
    restoringCamera: false,
    pendingDelete: null,
    cutListOpen: false,
    issuesOpen: false,
    snapReferences: [],
    editingAssembly: false,
    editingPartCuts: false,
    licenseMode: 'trial'
  });
  expect(await running.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await expect(
    page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible, [role="menu"]:visible')
  ).toHaveCount(0);
  running.consoleMessages.length = 0;
  return proof;
}

export const test = base.extend<{ running: RunningElectronApp }, { workerApp: RunningElectronApp }>({
  workerApp: [
    async ({}, use, workerInfo) => {
      const before = getElectronLaunchCount();
      const running = await launchElectronApp({ reusable: true });
      try {
        await use(running);
      } finally {
        try {
          const metrics = join(workerInfo.project.outputDir, 'electron-launches');
          mkdirSync(metrics, { recursive: true });
          const launches = getElectronLaunchCount() - before;
          writeFileSync(
            join(metrics, `worker-${workerInfo.workerIndex}.json`),
            JSON.stringify({
              workerIndex: workerInfo.workerIndex,
              parallelIndex: workerInfo.parallelIndex,
              launches,
              pid: running.processHandle?.pid
            })
          );
          expect(launches).toBe(1);
        } finally {
          await closeElectronApp(running);
        }
      }
    },
    { scope: 'worker' }
  ],
  running: [
    async ({ workerApp }, use) => {
      await resetReusableElectronApp(workerApp);
      await use(workerApp);
    },
    { auto: true }
  ]
});
