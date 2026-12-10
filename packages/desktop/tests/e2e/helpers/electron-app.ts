import { assertTestProfile } from '../../../src/main/testProfile';
import { expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createTestElectronRuntime, removeTestElectronRuntime, type TestElectronRuntime } from './electron-runtime';
import { scaleE2ETimeout } from './e2e-timeout';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

declare global {
  interface Window {
    useProjectStore: {
      getState: () => any;
      temporal: { getState: () => { pastStates: unknown[]; clear: () => void } };
    };
    useSelectionStore: { getState: () => any; setState: (state: Record<string, unknown>) => void };
    useSnapStore: { getState: () => any };
    useUIStore: { getState: () => any };
    useInteractionStore: { getState: () => any };
    useLicenseStore: { getState: () => any };
    usePartCutsEditingStore: { getState: () => any };
    useCameraStore: { getState: () => any; setState: (state: Record<string, unknown>) => void };
    useAssemblyEditingStore: { getState: () => any };
    __carvdE2E?: {
      getPartScreenPoint: (partId?: string) => { x: number; y: number } | null;
      getPartLocalScreenPoint: (
        partId: string,
        point: { x: number; y: number; z: number }
      ) => { x: number; y: number } | null;
      getPartMaterialScreenPoints: (partId: string) => Array<{ x: number; y: number }>;
      getWorldScreenPoint: (point: { x: number; y: number; z: number }) => { x: number; y: number };
      getPartRenderedWorldPosition: (partId: string) => { x: number; y: number; z: number } | null;
      getDowelVisualizations: () => Array<{
        jointId: string;
        memberIndex: number;
        center: { x: number; y: number; z: number };
        axis: { x: number; y: number; z: number };
        diameter: number;
        length: number;
        aligned: boolean;
      }>;
      partsOverlap: (
        firstPartId: string,
        secondPartId: string,
        secondPosition?: { x: number; y: number; z: number }
      ) => boolean | null;
      getResizeHandleScreenPoint: (
        handle: { x: -1 | 0 | 1; y: -1 | 0 | 1; z: -1 | 0 | 1 },
        partId?: string
      ) => { x: number; y: number } | null;
      getRotationHandleScreenPoint: (
        handle: { axis: 'x' | 'y' | 'z'; side: -1 | 1; target?: 'ring' | 'grab' },
        partId?: string
      ) => { x: number; y: number } | null;
      setCameraView: (view: 'isometric' | 'top' | 'front' | 'right') => void;
    };
  }
}

export interface RunningElectronApp {
  electronApp: ElectronApplication;
  window: Page;
  userDataDir: string;
  consoleMessages: string[];
  runtime?: TestElectronRuntime;
  processHandle?: ReturnType<ElectronApplication['process']>;
  quitEvidence?: { quit: boolean; nodeExit: boolean };
}

export interface LaunchElectronAppOptions {
  analyticsMode?: 'success' | 'offline' | 'timeout';
  analyticsConsent?: 'unknown' | 'granted' | 'denied';
  hasCompletedWelcome?: boolean;
  userDataDir?: string;
  projectPaths?: string[];
  reusable?: boolean;
}

export type ProjectSnapshot = {
  projectName: string;
  parts: Array<{
    id: string;
    name: string;
    length: number;
    width: number;
    thickness: number;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    stockId: string | null;
    color: string;
    grainDirection: string;
  }>;
  stocks: Array<{
    id: string;
    name: string;
    length: number;
    width: number;
    thickness: number;
    color: string;
    grainDirection: string;
  }>;
  groups: Array<{ id: string; name: string }>;
  groupMembers: Array<{ id: string; groupId: string; memberId: string; memberType: 'part' | 'group' }>;
  assemblies: Array<{ id: string; name: string }>;
  snapGuides: Array<{ id: string; axis: 'x' | 'y' | 'z'; position: number; label?: string }>;
  customShoppingItems: Array<{ id: string; name: string; quantity: number; unitPrice: number }>;
  cutList: null | {
    instructions: unknown[];
    stockBoards: unknown[];
    statistics: { byStock: unknown[] };
    isStale: boolean;
  };
  units: 'imperial' | 'metric';
  gridSize: number;
  kerfWidth: number;
  overageFactor: number;
  projectNotes: string;
  selectedPartIds: string[];
  selectedGroupIds: string[];
  contextMenu: unknown;
  activeSession: unknown;
};

let electronLaunchCount = 0;
export function getElectronLaunchCount(): number {
  return electronLaunchCount;
}

export async function launchElectronApp(options: LaunchElectronAppOptions = {}): Promise<RunningElectronApp> {
  if (
    !/^https:\/\/127\.0\.0\.1:\d+\/v1$/.test(process.env.CARVD_E2E_LICENSE_URL ?? '') ||
    !process.env.NODE_EXTRA_CA_CERTS
  ) {
    throw new Error('Use npm run test:e2e: the local HTTPS licensing fixture and trusted test CA are required.');
  }
  if (options.reusable && options.userDataDir !== undefined)
    throw new Error('Reusable workers require a fresh profile');
  const appPath = path.resolve(__dirname, '../../..');
  const isNewProfile = options.userDataDir === undefined;
  const userDataDir = options.userDataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-e2e-'));
  assertTestProfile(userDataDir);
  const profileToken = options.reusable ? randomUUID() : undefined;
  if (profileToken) {
    fs.writeFileSync(path.join(userDataDir, '.reusable-e2e'), profileToken, { flag: 'wx', mode: 0o600 });
  }
  const analyticsConsent = options.analyticsConsent ?? (isNewProfile ? 'denied' : undefined);
  // A fresh profile otherwise schedules the welcome tutorial, which seeds the
  // "Simple Writing Desk" project and lands in the editor. waitForAppReady
  // races to skip it, and when the tutorial wins, createBlankProject finds no
  // start screen and fails ten seconds later on a dialog that never opens.
  // Settle it before launch, as the round 6-9 specs already do by hand. Specs
  // that exercise the tutorial pass hasCompletedWelcome: false explicitly.
  const hasCompletedWelcome = options.hasCompletedWelcome ?? (isNewProfile ? true : undefined);
  if (analyticsConsent || hasCompletedWelcome !== undefined) {
    const preferencesPath = path.join(userDataDir, 'preferences.json');
    const existingPreferences = fs.existsSync(preferencesPath)
      ? (JSON.parse(fs.readFileSync(preferencesPath, 'utf8')) as Record<string, unknown>)
      : {};
    fs.writeFileSync(
      preferencesPath,
      JSON.stringify({
        ...existingPreferences,
        ...(analyticsConsent ? { analyticsConsent } : {}),
        ...(hasCompletedWelcome !== undefined ? { hasCompletedWelcome } : {})
      }),
      'utf8'
    );
  }
  const args = [appPath, '--test-mode', '--analytics-e2e-control', `--user-data-dir=${userDataDir}`];
  args.push(...(options.projectPaths ?? []));
  if (process.env.CI) {
    args.unshift('--no-sandbox');
  }

  const runtime = createTestElectronRuntime();
  if (runtime) args.unshift('-r', runtime.loaderPath);
  let electronApp: ElectronApplication | undefined;
  let processHandle: ReturnType<ElectronApplication['process']> | undefined;
  const consoleMessages: string[] = [];
  const quitEvidence = { quit: false, nodeExit: false };
  try {
    electronApp = await electron.launch({
      args,
      ...(runtime ? { executablePath: runtime.executablePath } : {}),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        CARVD_E2E_PROFILE_TOKEN: profileToken ?? '',
        CARVD_E2E_ANALYTICS_MODE: options.analyticsMode ?? 'success'
      }
    });

    electronLaunchCount++;
    const launchLog = process.env.CARVD_E2E_LAUNCH_LOG;
    if (launchLog) {
      fs.mkdirSync(path.dirname(launchLog), { recursive: true });
      fs.appendFileSync(launchLog, options.reusable ? 'reusable\n' : 'isolated\n');
    }
    processHandle = electronApp.process();
    processHandle.stderr?.on('data', (chunk: Buffer) => {
      consoleMessages.push(`[main] ${chunk.toString()}`);
    });

    const page = await getMainWindow(electronApp);
    page.setDefaultTimeout(scaleE2ETimeout(30000));
    await page.setViewportSize({ width: 1400, height: 900 });
    await waitForAutomationHooks(page);

    if (
      process.platform === 'win32' ||
      process.env.CARVD_E2E_ALLOW_POST_QUIT_CLEANUP === '1' ||
      process.env.CARVD_E2E_TRACE_QUIT === '1'
    ) {
      const marker = `CARVD_TEST_QUIT_${randomUUID()}`;
      let output = '';
      processHandle.stderr?.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-8192);
        quitEvidence.quit ||= output.includes(`${marker}:QUIT`);
        quitEvidence.nodeExit ||= output.includes(`${marker}:NODE_EXIT:0`);
      });
      await electronApp.evaluate(({ app }, marker) => {
        app.once('quit', () => process.stderr.write(`${marker}:QUIT\n`));
        process.once('exit', (code) => process.stderr.write(`${marker}:NODE_EXIT:${code}\n`));
      }, marker);
    }
    page.on('console', (msg) => {
      const text = `[${msg.type()}] ${msg.text()}`;
      consoleMessages.push(text);
      if (msg.type() === 'error') {
        console.log(`[E2E Console] ${text}`);
      }
    });
    page.on('pageerror', (error) => {
      const text = `[pageerror] ${error.message}`;
      consoleMessages.push(text);
      console.log(`[E2E] ${text}`);
    });

    return { electronApp, window: page, userDataDir, consoleMessages, runtime, processHandle, quitEvidence };
  } catch (error) {
    try {
      await closeElectronProcess(electronApp, processHandle, runtime, quitEvidence);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Electron launch and graceful cleanup failed: ${String(error)}; ${String(cleanupError)}. Recent main output: ${consoleMessages.slice(-20).join('').slice(-8000)}`
      );
    }
    await removeTestElectronRuntime(runtime);
    if (isNewProfile) {
      try {
        assertTestProfile(userDataDir);
        await fs.promises.rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      } catch {
        // Cleanup is best-effort; preserve the original launch error for diagnosis.
      }
    }
    throw error;
  }
}

export async function waitForAutomationHooks(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      !!window.useProjectStore &&
      !!window.useSelectionStore &&
      !!window.useUIStore &&
      !!window.useInteractionStore &&
      !!window.useLicenseStore &&
      !!window.useAssemblyEditingStore,
    null,
    { timeout: scaleE2ETimeout(30000) }
  );
}

export async function closeElectronApp(
  running: RunningElectronApp | undefined,
  options: { removeUserData?: boolean; gracefulShutdown?: boolean } = {}
): Promise<void> {
  if (!running) return;
  await closeElectronProcess(
    running.electronApp,
    running.processHandle,
    running.runtime,
    running.quitEvidence,
    options.gracefulShutdown === true
  );
  await removeTestElectronRuntime(running.runtime);
  if (options.removeUserData === false) return;
  assertTestProfile(running.userDataDir);
  try {
    await fs.promises.rm(running.userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 500
    });
  } catch {
    // Best-effort cleanup: a stray temp profile is harmless and must never
    // fail a test from teardown.
  }
}

async function closeElectronProcess(
  electronApp: ElectronApplication | undefined,
  processHandle?: ReturnType<ElectronApplication['process']>,
  runtime?: TestElectronRuntime,
  quitEvidence?: RunningElectronApp['quitEvidence'],
  gracefulShutdown = false
): Promise<void> {
  if (!electronApp) return;
  // app.quit can dispose Playwright's channel before afterEach. Its original
  // ChildProcess still owns the authoritative exit status and exit event.
  const proc = processHandle ?? electronApp.process();
  // Opt-in functional testing only: this host independently reproduces Electron's
  // post-quit native hang without Carvd or Playwright. Never relax the default gate.
  const allowPostQuitCleanup =
    process.env.CARVD_E2E_ALLOW_POST_QUIT_CLEANUP === '1' &&
    process.platform === 'darwin' &&
    !!runtime &&
    runtime.bundleId.startsWith('com.carvd-studio.e2e.') &&
    proc.spawnfile === runtime.executablePath;
  let teardownSentPostQuitKill = false;
  const assertSuccessfulExit = () => {
    if (proc.exitCode === null && proc.signalCode === null) return;
    if (proc.exitCode === 0 && proc.signalCode === null) return;
    // This opt-in macOS-only path is allowed only after both JavaScript
    // shutdown milestones completed; its owned SIGKILL cleans up a native
    // Electron process that remained after Node had already exited normally.
    if (
      allowPostQuitCleanup &&
      teardownSentPostQuitKill &&
      quitEvidence?.quit === true &&
      quitEvidence.nodeExit === true &&
      proc.exitCode === null &&
      proc.signalCode === 'SIGKILL'
    )
      return;
    if (proc.signalCode !== null) {
      throw new Error(`Test Electron PID ${proc.pid} terminated by signal ${proc.signalCode}`);
    }
    throw new Error(`Test Electron PID ${proc.pid} exited with exit code ${proc.exitCode}`);
  };
  if (proc.exitCode !== null || proc.signalCode !== null) {
    assertSuccessfulExit();
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let diagnosticTimer: ReturnType<typeof setTimeout> | undefined;
  let shutdownDeadlineReached = false;
  const exited = new Promise<void>((resolve) => {
    // The process can exit between the check above and this listener.
    if (proc.exitCode !== null || proc.signalCode !== null) {
      resolve();
      return;
    }
    proc.once('exit', () => resolve());
  });
  if (
    process.env.CARVD_E2E_TRACE_QUIT === '1' &&
    process.platform === 'darwin' &&
    runtime?.bundleId.startsWith('com.carvd-studio.e2e.') &&
    proc.spawnfile === runtime.executablePath
  ) {
    // Capture before the strict deadline: runner teardown can remove a hung
    // process before a human-triggered sample reaches it. This only observes
    // our owned test process and never changes the shutdown/cleanup policy.
    // Symbolication can take longer than the two-second sampling interval;
    // begin early enough to preserve the report before the 30-second deadline.
    diagnosticTimer = setTimeout(() => {
      if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return;
      const samplePath = path.join(os.tmpdir(), `carvd-shutdown-${proc.pid}-${Date.now()}.sample.txt`);
      console.warn('SLOW_QUIT_DIAGNOSTIC', JSON.stringify({ pid: proc.pid, samplePath, ...quitEvidence }));
      execFile(
        '/usr/bin/sample',
        [String(proc.pid), '2', '1', '-mayDie', '-file', samplePath],
        { timeout: 14000 },
        (error) => {
          // sample -mayDie can exit successfully without writing a report when
          // the process exits during attachment. Only claim an actual stack.
          let captured = false;
          try {
            captured = fs.readFileSync(samplePath, 'utf8').includes('Call graph:');
          } catch {
            // A missing report is diagnostic information, not a teardown error.
          }
          console.warn(
            'SLOW_QUIT_SAMPLE',
            JSON.stringify({ samplePath, captured, commandSucceeded: !error, error: error?.message })
          );
        }
      );
    }, 15000);
  }
  try {
    await Promise.race([
      (async () => {
        // Ordinary teardown approves discarding this synthetic test session.
        // Exit through Electron itself so Windows does not run hundreds of
        // production quit lifecycles in one serial qualification job. Dedicated
        // lifecycle specs opt into app.quit via gracefulShutdown and continue to
        // prove the real close/quit path. Neither route sends an OS kill signal.
        //
        // Off macOS the app quits with its last window, so a test that closed
        // the window has already started tearing the process down: Playwright's
        // channel is gone while ChildProcess.exitCode is still null. Clearing
        // close guards is only meaningful while the app is alive, and closing an
        // app that is already exiting is a no-op, so neither may fail teardown.
        //
        // Tolerate only that departure. Anything else -- notably on macOS, where
        // the app outlives its last window and is still answering -- is a real
        // teardown failure and must surface exactly as it did before.
        const ignoreIfAppDeparted = async (error: unknown) => {
          // Electron can destroy its main execution context before Node reports
          // process exit. Confirm the actual exit instead of treating this as a
          // live-app error. The outer 30-second deadline still rejects a hang.
          if (/Execution context was destroyed/i.test(String(error))) {
            await exited;
            return;
          }
          const departed =
            proc.exitCode !== null ||
            proc.signalCode !== null ||
            /Target (page|closed)|context or browser has been closed|Electron app is closed/i.test(String(error));
          if (!departed) throw error;
        };
        await electronApp
          .evaluate(({ BrowserWindow }) => {
            for (const browserWindow of BrowserWindow.getAllWindows()) browserWindow.removeAllListeners('close');
          })
          .catch(ignoreIfAppDeparted);
        if (gracefulShutdown) {
          await electronApp.close().catch(ignoreIfAppDeparted);
        } else {
          // Return the Playwright RPC before exiting. Calling app.exit() inside
          // the RPC can tear down its transport mid-response and occasionally
          // leave a loaded macOS renderer alive until the strict deadline.
          await electronApp
            .evaluate(({ app }) => {
              setImmediate(() => app.exit(0));
            })
            .catch(ignoreIfAppDeparted);
        }
        await exited;
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          shutdownDeadlineReached = true;
          reject(
            new Error(
              `Test Electron PID ${proc.pid} did not exit within 30s; process and profile preserved. ` +
                `Shutdown evidence: quit=${quitEvidence?.quit === true}, nodeExit=${quitEvidence?.nodeExit === true}; ` +
                `no force-kill performed.`
            )
          );
        }, 30000);
      })
    ]);
  } catch (error) {
    if (
      !allowPostQuitCleanup ||
      !shutdownDeadlineReached ||
      !quitEvidence?.quit ||
      !quitEvidence?.nodeExit ||
      proc.exitCode !== null ||
      proc.signalCode !== null
    )
      throw error;
    // ChildProcess.kill targets the original owned process handle, never a name,
    // PID search or unrelated app. Both JS shutdown milestones already completed.
    console.warn(
      'POST_QUIT_PLATFORM_CLEANUP',
      JSON.stringify({
        pid: proc.pid,
        bundleId: runtime!.bundleId,
        observedQuit: true,
        observedNodeExit: 0,
        gracefulShutdownPassed: false,
        reason: 'Native process remained after the 30s strict shutdown deadline'
      })
    );
    teardownSentPostQuitKill = proc.kill('SIGKILL');
    if (!teardownSentPostQuitKill) throw error;
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        exited,
        new Promise<never>((_, reject) => {
          cleanupTimer = setTimeout(
            () => reject(new Error(`Owned post-quit process ${proc.pid} did not exit after cleanup`)),
            5000
          );
        })
      ]);
    } finally {
      if (cleanupTimer) clearTimeout(cleanupTimer);
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (diagnosticTimer) clearTimeout(diagnosticTimer);
  }
  assertSuccessfulExit();
}

export async function getMainWindow(electronApp: ElectronApplication): Promise<Page> {
  for (let i = 0; i < 90; i += 1) {
    for (const win of electronApp.windows()) {
      const hasApp = await win
        .evaluate(() => {
          const el = document.querySelector('.app');
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        })
        .catch(() => false);

      if (hasApp) {
        await win.waitForFunction(() => document.readyState === 'complete', null, {
          timeout: scaleE2ETimeout(30000)
        });
        return win;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const states = await Promise.all(
    electronApp.windows().map(async (win) => {
      try {
        return await win.evaluate(() => ({
          url: location.href,
          ready: document.readyState,
          root: document.getElementById('root')?.innerHTML.slice(0, 2000),
          app: document.querySelector('.app')?.getBoundingClientRect().toJSON()
        }));
      } catch (error) {
        return { error: String(error) };
      }
    })
  );
  throw new Error(`Main application window with .app root not found after 90s: ${JSON.stringify(states)}`);
}

export async function isElementVisible(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }, selector);
}

export async function isEmptyStateVisible(page: Page): Promise<boolean> {
  return isElementVisible(page, '.empty-state-overlay');
}

export async function waitForAppReady(page: Page): Promise<'start-screen' | 'editor'> {
  for (let i = 0; i < 60; i += 1) {
    const state = await page.evaluate(() => {
      function isVisible(el: Element | null): boolean {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }

      const errorBoundary = document.querySelector('.error-boundary');
      if (isVisible(errorBoundary)) {
        const details = document.querySelector('.error-boundary-details pre');
        const errorMsg = details?.textContent || 'unknown error';
        const tryAgainBtn = document.querySelector('.error-boundary-actions .btn-secondary') as HTMLElement | null;
        tryAgainBtn?.click();
        return { type: 'error-boundary' as const, error: errorMsg };
      }

      const skipBtn = document.querySelector('.tutorial-tooltip-skip') as HTMLElement | null;
      if (isVisible(skipBtn)) {
        skipBtn?.click();
        return { type: 'skipped-tutorial' as const };
      }

      const trialModal = document.querySelector('.trial-expired-modal');
      if (isVisible(trialModal)) {
        const buttons = trialModal!.querySelectorAll('button');
        const lastBtn = buttons[buttons.length - 1] as HTMLElement | undefined;
        lastBtn?.click();
        return { type: 'dismissed-trial' as const };
      }

      if (isVisible(document.querySelector('.start-screen'))) {
        return { type: 'start-screen' as const };
      }
      if (isVisible(document.querySelector('.app-header'))) {
        return { type: 'editor' as const };
      }
      return { type: 'waiting' as const };
    });

    if (state.type === 'start-screen') return 'start-screen';
    if (state.type === 'editor') return 'editor';
    if (state.type === 'error-boundary') {
      console.log(`[E2E] Error boundary detected: ${(state as { error: string }).error}`);
      await page.waitForTimeout(2000);
      continue;
    }
    if (state.type === 'skipped-tutorial' || state.type === 'dismissed-trial') {
      await page.waitForTimeout(500);
      continue;
    }
    await page.waitForTimeout(1000);
  }

  const bodyHTML = await page.evaluate(() => document.body.innerHTML.substring(0, 1000));
  throw new Error(`App did not reach a usable state after 60s. Page content: ${bodyHTML}`);
}

export async function createBlankProject(page: Page, name = 'E2E Project'): Promise<void> {
  const state = await waitForAppReady(page);
  const startScreenVisible = await isElementVisible(page, '.start-screen');
  const usesStockDialog =
    state === 'start-screen' || startScreenVisible || (await page.locator('.new-project-dialog').isVisible());

  if (state === 'start-screen' || startScreenVisible) {
    await expect(page.locator('.blank-template')).toBeVisible({ timeout: scaleE2ETimeout(10000) });
    // querySelector()?.click() is a silent no-op when React has re-rendered the
    // tile between the visibility check above and this evaluate, and the loss
    // only surfaces ten seconds later as a missing dialog. Re-click until the
    // dialog is actually up, so a slow renderer costs a retry, not the test.
    await expect
      .poll(
        async () => {
          if (await page.locator('.new-project-dialog').isVisible()) return true;
          await page.evaluate(() => {
            (document.querySelector('.blank-template') as HTMLElement | null)?.click();
          });
          return page.locator('.new-project-dialog').isVisible();
        },
        { timeout: 20000, message: 'blank template click never opened the new project dialog' }
      )
      .toBe(true);
  } else if (!(await page.locator('.new-project-dialog').isVisible())) {
    // Skipping the first-run tutorial can leave its demo project open. The
    // editor is ready, but a new project still has to be requested explicitly.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n');
  }

  if (usesStockDialog) {
    await expect(page.locator('.new-project-dialog')).toBeVisible({ timeout: scaleE2ETimeout(10000) });
    // The dialog only chooses starting stock; it has no name field. Its first
    // input is a stock checkbox, so naming happens through the header below.
    await page.evaluate(() => {
      const dialog = document.querySelector('.new-project-dialog');
      const buttons = Array.from(dialog?.querySelectorAll('button') ?? []);
      const createButton = buttons.find((button) => button.textContent?.trim() === 'Create Project') as
        | HTMLButtonElement
        | undefined;
      createButton?.click();
    });
  } else {
    // Cmd+N creates an empty editor directly; only the start-screen tile
    // opens the stock chooser. Wait for the new project, not a nonexistent dialog.
    await expect(page.getByRole('button', { name: 'Untitled Project', exact: true })).toBeVisible();
    await expect(page.getByText('No parts yet. Click + to add one.', { exact: true })).toBeVisible();
  }

  await expect(page.locator('.app-header')).toBeVisible({ timeout: scaleE2ETimeout(15000) });
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.locator('canvas')).toBeVisible();
  await waitForCanvasLayout(page);

  // The dialog has no name field, so set the name for the tests that assert
  // it. Deliberately the store and not the header editor: this runs before
  // every seeded project, including specs where a license modal or free-mode
  // state covers the header, and setup must not depend on that. The header
  // editor has its own test in project-file-lifecycle.
  await page.evaluate((projectName) => {
    window.useProjectStore.getState().setProjectName(projectName);
  }, name);
  await expect.poll(async () => (await getProjectSnapshot(page)).projectName).toBe(name);
}

/**
 * Name a project the way a user does: click the header name and type.
 *
 * Polls the committed name rather than trusting the keystroke, because the
 * inline editor mounts on click and autofocuses, so a slow renderer can
 * swallow the first fill.
 */
export async function renameProjectFromHeader(page: Page, name: string): Promise<void> {
  await expect
    .poll(
      async () => {
        if ((await getProjectSnapshot(page)).projectName === name) return true;
        await page.locator('.project-name').click();
        const input = page.locator('.header-name-editor input');
        if (!(await input.isVisible())) return false;
        await input.fill(name);
        await input.press('Enter');
        return (await getProjectSnapshot(page)).projectName === name;
      },
      { timeout: scaleE2ETimeout(15000), message: `header rename never committed "${name}"` }
    )
    .toBe(true);
}

export async function ensureEditorReady(page: Page): Promise<void> {
  const state = await waitForAppReady(page);
  if (state === 'start-screen' || (await isElementVisible(page, '.start-screen'))) {
    await createBlankProject(page);
  }
  await expect(page.locator('.app-header')).toBeVisible({ timeout: scaleE2ETimeout(15000) });
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.locator('canvas')).toBeVisible();
  await waitForCanvasLayout(page);
}

export async function addPartFromSidebar(page: Page): Promise<void> {
  await page.locator('button[title="Add Part"]').first().click({ force: true });
  await page.waitForTimeout(500);
}

type ElectronAPIWithTestDialogs = Window['electronAPI'] & {
  queueTestSaveDialogPath: (filePath: string | null) => Promise<{ success: boolean; error?: string }>;
  queueTestOpenDialogPaths: (filePaths: string[] | null) => Promise<{ success: boolean; error?: string }>;
};

export async function queueSavePath(page: Page, filePath: string | null): Promise<void> {
  const result = await page.evaluate(async (queuedPath) => {
    const api = window.electronAPI as ElectronAPIWithTestDialogs;
    return api.queueTestSaveDialogPath(queuedPath);
  }, filePath);
  expect(result).toMatchObject({ success: true });
}

export async function queueOpenPaths(page: Page, filePaths: string[] | null): Promise<void> {
  const result = await page.evaluate(async (queuedPaths) => {
    const api = window.electronAPI as ElectronAPIWithTestDialogs;
    return api.queueTestOpenDialogPaths(queuedPaths);
  }, filePaths);
  expect(result).toMatchObject({ success: true });
}

export async function sendNativeMenuCommand(
  running: RunningElectronApp,
  command: string,
  ...args: unknown[]
): Promise<void> {
  await running.electronApp.evaluate(
    async ({ BrowserWindow }, payload) => {
      const targetWindow = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
      if (!targetWindow) {
        throw new Error('No Electron window available for native menu command');
      }
      targetWindow.webContents.send('menu-command', payload.command, ...payload.args);
    },
    { command, args }
  );
  await running.window.waitForTimeout(300);
}

export async function getProjectSnapshot(page: Page): Promise<ProjectSnapshot> {
  return page.evaluate(() => {
    const project = window.useProjectStore.getState();
    const selection = window.useSelectionStore.getState();
    const ui = window.useUIStore.getState();
    const interaction = window.useInteractionStore.getState();
    return {
      projectName: project.projectName,
      parts: project.parts,
      stocks: project.stocks,
      groups: project.groups,
      groupMembers: project.groupMembers,
      assemblies: project.assemblies.map((assembly: { id: string; name: string }) => ({
        id: assembly.id,
        name: assembly.name
      })),
      snapGuides: project.snapGuides,
      customShoppingItems: project.customShoppingItems,
      cutList: project.cutList,
      units: project.units,
      gridSize: project.gridSize,
      kerfWidth: project.kerfWidth,
      overageFactor: project.overageFactor,
      projectNotes: project.projectNotes,
      selectedPartIds: selection.selectedPartIds,
      selectedGroupIds: selection.selectedGroupIds,
      contextMenu: ui.contextMenu,
      activeSession: interaction.activeSession
    };
  });
}

export async function seedProject(
  page: Page,
  seed:
    | 'empty'
    | 'one-part'
    | 'two-parts'
    | 'stocked-one-part'
    | 'one-group'
    | 'two-groups'
    | 'mixed-part-and-group'
    | 'guide' = 'one-part'
) {
  await ensureEditorReady(page);
  await page.evaluate((seedKind) => {
    const project = window.useProjectStore.getState();
    const selection = window.useSelectionStore.getState();
    project.newProject();

    let stockId: string | null = null;
    if (seedKind === 'stocked-one-part') {
      stockId = project.addStock({
        name: 'E2E Plywood',
        length: 96,
        width: 48,
        thickness: 2,
        color: '#d4a574',
        grainDirection: 'length'
      });
    }

    const addTestPart = (name: string, position: { x: number; y: number; z: number }) =>
      project.addPart({
        name,
        length: 24,
        width: 10,
        thickness: 2,
        stockId,
        position,
        color: stockId ? '#d4a574' : '#c4a574',
        grainDirection: 'length'
      });

    if (seedKind !== 'empty' && seedKind !== 'guide') {
      const firstPartId = addTestPart('E2E Part', { x: 0, y: 1, z: 0 });
      const partIds = firstPartId ? [firstPartId] : [];
      if (seedKind === 'two-parts' || seedKind === 'one-group' || seedKind === 'mixed-part-and-group') {
        const secondPartId = addTestPart('E2E Part 2', { x: 30, y: 1, z: 0 });
        if (secondPartId) partIds.push(secondPartId);
      }
      if (seedKind === 'two-groups') {
        const secondPartId = addTestPart('E2E Part 2', { x: 30, y: 1, z: 0 });
        const thirdPartId = addTestPart('E2E Part 3', { x: 60, y: 1, z: 0 });
        if (secondPartId) partIds.push(secondPartId);
        if (thirdPartId) partIds.push(thirdPartId);
      }

      if (seedKind === 'one-group' && partIds.length >= 2) {
        const groupId = project.createGroup(
          'Group 1',
          partIds.map((id) => ({ id, type: 'part' as const }))
        );
        if (groupId) selection.selectGroup(groupId);
        return;
      }

      if (seedKind === 'two-groups' && partIds.length >= 3) {
        const firstGroupId = project.createGroup('Group 1', [{ id: partIds[0], type: 'part' as const }]);
        const secondGroupId = project.createGroup('Group 2', [
          { id: partIds[1], type: 'part' as const },
          { id: partIds[2], type: 'part' as const }
        ]);
        if (firstGroupId && secondGroupId) {
          window.useSelectionStore.setState({ selectedPartIds: [], selectedGroupIds: [firstGroupId, secondGroupId] });
        }
        return;
      }

      if (seedKind === 'mixed-part-and-group' && partIds.length >= 2) {
        const groupId = project.createGroup('Group 1', [{ id: partIds[0], type: 'part' as const }]);
        if (groupId) {
          window.useSelectionStore.setState({ selectedPartIds: [partIds[1]], selectedGroupIds: [groupId] });
        }
        return;
      }

      if (partIds.length === 1) selection.selectPart(partIds[0]);
      if (partIds.length > 1) selection.selectParts(partIds);
    } else if (seedKind === 'guide') {
      project.addSnapGuide('x', 12);
      selection.clearSelection();
    } else {
      selection.clearSelection();
    }
  }, seed);
  // newProject() clears temporal history on a renderer-side zero-delay timer.
  // A fixed host-side delay does not guarantee that timer has run when the
  // renderer is saturated, so drain its timer queue and establish the seeded
  // project as the explicit undo baseline before the test continues.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          window.useProjectStore.temporal.getState().clear();
          resolve();
        }, 0);
      })
  );
  await page.waitForTimeout(500);
}

/**
 * Wait until the 3D canvas has been laid out.
 *
 * A canvas element mounts at its intrinsic 300x150 and only takes the size of
 * its container on a later layout pass. Anything measuring it before then gets
 * a box a fifth of the real width, sitting under the toolbar rather than over
 * the scene -- so a "background" click computed from it lands on a toolbar
 * button and the test fails somewhere far from the cause.
 */
export async function waitForCanvasLayout(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return false;
      const rect = canvas.getBoundingClientRect();
      // Anything above the 300x150 intrinsic box means a real layout pass ran.
      return rect.width > 400 && rect.height > 300;
    },
    null,
    { timeout: scaleE2ETimeout(15000) }
  );
}

export async function getCanvasPoint(page: Page, xRatio = 0.5, yRatio = 0.5): Promise<{ x: number; y: number }> {
  await waitForCanvasLayout(page);
  return page.locator('canvas').evaluate(
    (canvas, ratios) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + rect.width * ratios.xRatio,
        y: rect.top + rect.height * ratios.yRatio
      };
    },
    { xRatio, yRatio }
  );
}

export async function getSelectedPartCanvasPoint(page: Page): Promise<{ x: number; y: number }> {
  await page.waitForFunction(() => !!window.__carvdE2E?.getPartScreenPoint(), null, {
    timeout: scaleE2ETimeout(10000)
  });
  const point = await page.evaluate(() => window.__carvdE2E?.getPartScreenPoint() ?? null);
  if (!point) {
    throw new Error('No selected part screen point is available');
  }
  return point;
}

export async function getResizeHandleCanvasPoint(
  page: Page,
  handle: { x: -1 | 0 | 1; y: -1 | 0 | 1; z: -1 | 0 | 1 }
): Promise<{ x: number; y: number }> {
  await page.waitForFunction(() => typeof window.__carvdE2E?.getResizeHandleScreenPoint === 'function', null, {
    timeout: scaleE2ETimeout(10000)
  });
  const point = await page.evaluate(
    (targetHandle) => window.__carvdE2E?.getResizeHandleScreenPoint(targetHandle) ?? null,
    handle
  );
  if (!point) {
    throw new Error('No resize handle screen point is available');
  }
  return point;
}

export async function getActionableResizeHandleCanvasPoint(
  page: Page,
  handle: { x: -1 | 0 | 1; y: -1 | 0 | 1; z: -1 | 0 | 1 },
  expectedCursor: 'nwse-resize' | 'ns-resize' | 'ew-resize' | 'nesw-resize'
): Promise<{ x: number; y: number }> {
  const partPoint = await getSelectedPartCanvasPoint(page);
  await page.mouse.move(partPoint.x, partPoint.y);

  let point: { x: number; y: number } | null = null;
  const offsets = [
    { x: 0, y: 0 },
    { x: -2, y: 0 },
    { x: 2, y: 0 },
    { x: 0, y: -2 },
    { x: 0, y: 2 },
    { x: -3, y: -3 },
    { x: 3, y: -3 },
    { x: -3, y: 3 },
    { x: 3, y: 3 }
  ];
  await expect
    .poll(async () => {
      await page.mouse.move(partPoint.x, partPoint.y);
      const projected = await getResizeHandleCanvasPoint(page, handle);

      // Board handles mount only after the part is hovered. Re-enter the
      // projected handle on each poll so React Three Fiber performs fresh hit
      // tests after that conditional render has committed. The projected edge
      // and the part body overlap, so probe within the handle's hit target and
      // return the coordinate the canvas itself identifies as actionable.
      for (const offset of offsets) {
        const candidate = { x: projected.x + offset.x, y: projected.y + offset.y };
        await page.mouse.move(candidate.x, candidate.y);
        const cursor = await page.evaluate(() => document.body.style.cursor);
        if (cursor === expectedCursor) {
          point = candidate;
          return cursor;
        }
      }
      return '';
    })
    .toBe(expectedCursor);

  if (!point) throw new Error('No actionable resize handle screen point is available');
  return point;
}

export async function getRotationHandleCanvasPoint(
  page: Page,
  handle: { axis: 'x' | 'y' | 'z'; side: -1 | 1; target?: 'ring' | 'grab' }
): Promise<{ x: number; y: number }> {
  await page.waitForFunction(() => typeof window.__carvdE2E?.getRotationHandleScreenPoint === 'function', null, {
    timeout: scaleE2ETimeout(10000)
  });
  const point = await page.evaluate(
    (targetHandle) => window.__carvdE2E?.getRotationHandleScreenPoint(targetHandle) ?? null,
    handle
  );
  if (!point) {
    throw new Error('No rotation handle screen point is available');
  }
  return point;
}

export async function dragCanvas(
  page: Page,
  start: { x: number; y: number },
  delta: { x: number; y: number },
  expectedSessionKind?: 'move' | 'resize' | 'rotate'
) {
  let started = !expectedSessionKind;
  for (let attempt = 0; attempt < (expectedSessionKind ? 3 : 1); attempt += 1) {
    await page.mouse.move(start.x, start.y);
    await page.waitForTimeout(150);
    await page.mouse.down();
    if (!expectedSessionKind) break;
    started = await page
      .waitForFunction(
        (kind) => window.useInteractionStore.getState().activeSession?.kind === kind,
        expectedSessionKind,
        { timeout: 3000 }
      )
      .then(() => true)
      .catch(() => false);
    if (started) break;
    await page.mouse.up();
    await page.mouse.move(start.x - 20, start.y - 20);
  }
  if (!started) throw new Error(`Canvas drag did not start a ${expectedSessionKind} interaction session.`);
  await page.waitForTimeout(250);
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(start.x + (delta.x * i) / 12, start.y + (delta.y * i) / 12);
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  await page.waitForTimeout(500);
}

export async function rightClickCanvas(page: Page, point: { x: number; y: number }) {
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await page.waitForTimeout(300);
}

export async function clickMenuItem(page: Page, label: string) {
  await page.evaluate((text) => {
    const item = Array.from(document.querySelectorAll('button, [role="menuitem"]')).find(
      (el) => el.textContent?.trim() === text
    ) as HTMLElement | undefined;
    item?.click();
  }, label);
  await page.waitForTimeout(300);
}

export async function openSelectionContextMenu(page: Page, point = { x: 500, y: 300 }) {
  await page.evaluate(({ x, y }) => {
    window.useUIStore.getState().openContextMenu({ x, y, type: 'part' });
  }, point);
  await expect(page.locator('[role="menu"], .context-menu')).toBeVisible({ timeout: scaleE2ETimeout(5000) });
}

/**
 * Save the open cut draft from the app header.
 *
 * Exit and Save moved to the one header that already owned them for the
 * project, template, and assembly editors, so the cuts workspace no longer
 * renders its own "Save Part"/"Back to Project" pair.
 */
export async function savePartCutsFromHeader(page: Page): Promise<void> {
  await page.getByTitle('Apply cuts to project (Cmd+S)', { exact: true }).click();
}

/** Skip the library import prompt when a project write raises it. */
export async function dismissLibraryImportPrompt(page: Page): Promise<void> {
  const skip = page.getByRole('dialog', { name: 'Import to Library' }).getByRole('button', { name: 'Skip' });
  if (await skip.isVisible({ timeout: 2000 }).catch(() => false)) await skip.click();
}

/** Leave the cuts workspace from the app header (Exit, or Cancel when dirty). */
export async function exitPartCutsFromHeader(page: Page): Promise<void> {
  const exit = page.getByRole('button', { name: /^(Exit|Cancel)$/ });
  await exit.first().click();
}
