import './userData';
import { app, BrowserWindow, shell, ipcMain, dialog } from 'electron';
import { join, normalize, isAbsolute, dirname } from 'path';
import { setImmediate } from 'node:timers';
import { isTestRuntime } from './runtimeMode';
import { projectFilesFromArguments } from './projectFileArguments';

// Enable CDP for automation when explicitly opted in via env. Off in normal dev,
// so it doesn't keep a debugging port open by default. Set CARVD_REMOTE_DEBUG=1
// before `npm run dev` to expose renderer CDP at port 9333 (used by tests/scripts/*.mjs).
// Note: 9229 is reserved for the Node inspector electron-vite enables on the main
// process, so we use a separate port for the renderer.
if (process.env.CARVD_REMOTE_DEBUG === '1') {
  app.commandLine.appendSwitch('remote-debugging-port', '9333');
}
import { existsSync } from 'fs';
import { readFile, writeFile, unlink, access, readdir, mkdir, stat } from 'fs/promises';
import { pathToFileURL } from 'url';
import log from 'electron-log';
import {
  store,
  getWindowBounds,
  setWindowBounds,
  addRecentProject,
  getRecentProjects,
  clearRecentProjects,
  removeRecentProject,
  updateRecentProjectPath,
  getFavoriteProjects,
  addFavoriteProject,
  removeFavoriteProject,
  isFavoriteProject,
  setFavoriteProjects,
  getHasCompletedWelcome,
  setHasCompletedWelcome,
  getUserTemplates,
  addUserTemplate,
  updateUserTemplate,
  removeUserTemplate,
  trackTemplateUsage,
  UserTemplateItem,
  seedDefaultLibraries,
  getCustomColors,
  addCustomColor,
  removeCustomColor,
  setCustomColors,
  exportAppState,
  importAppState,
  validateAppStateExport,
  previewImport,
  AppStateExport,
  ImportOptions,
  exportTemplate,
  exportAssembly,
  exportStocks,
  validateTemplateExport,
  validateAssemblyExport,
  validateStocksExport,
  importTemplate,
  importAssembly,
  importStocks,
  TemplateExport,
  AssemblyExport,
  StocksExport,
  getTheme
} from './store';
import { createApplicationMenu, refreshMenu } from './menu';
import {
  verifyLicense,
  activateLicenseKey,
  deactivateLicenseKey,
  getStoredLicenseKey,
  getStoredLicenseData,
  provisionDevelopmentLicense
} from './license';
import { initializeAutoUpdater, checkForUpdates, downloadUpdate, quitAndInstall, getUpdateInfo } from './updater';
import { createUpdateRestart } from './updateRestart';
import {
  getTrialStatus,
  acknowledgeTrialExpired,
  resetTrialAcknowledgement,
  resetTrial,
  simulateTrialDaysRemaining,
  simulateTrialExpired
} from './trial';
import {
  captureAnalytics,
  flushAnalytics,
  getAnalyticsConsent,
  initializeAnalytics,
  setAnalyticsConsent,
  shutdownAnalytics
} from './analytics/analyticsService';
import { registerAnalyticsIpcHandlers } from './analytics/analyticsIpc';
import { registerAnalyticsLifecycle } from './analytics/analyticsLifecycle';
import { createDesktopAnalyticsContext } from './analytics/posthogTransport';

declare const __CARVD_LICENSE_FIXTURE__: boolean;

const isTestMode = isTestRuntime();
let reusableWindow: BrowserWindow | undefined;
let pendingProfileOperations = 0;
// Exclusive to the fixture. A still-pending native dialog or persistence request
// cannot prove a clean baseline, even if its requesting document has gone away.
function trackProfileOperation<T>(operation: Promise<T>): Promise<T> {
  if (!__CARVD_LICENSE_FIXTURE__ || !reusableWindow) return operation;
  pendingProfileOperations++;
  return operation.finally(() => {
    pendingProfileOperations--;
  });
}

const queuedTestSaveDialogPaths: string[] = [];
const queuedTestOpenDialogPaths: string[][] = [];

function getQueuedTestSaveDialogResult(): Electron.SaveDialogReturnValue | null {
  if (!isTestMode || queuedTestSaveDialogPaths.length === 0) {
    return null;
  }

  const filePath = queuedTestSaveDialogPaths.shift();
  if (!filePath) {
    return { canceled: true, filePath: '' };
  }

  return { canceled: false, filePath };
}

function getQueuedTestOpenDialogResult(): Electron.OpenDialogReturnValue | null {
  if (!isTestMode || queuedTestOpenDialogPaths.length === 0) {
    return null;
  }

  const filePaths = queuedTestOpenDialogPaths.shift() ?? [];
  return {
    canceled: filePaths.length === 0,
    filePaths
  };
}

async function showSaveDialog(
  win: BrowserWindow,
  options: Electron.SaveDialogOptions
): Promise<Electron.SaveDialogReturnValue> {
  const queuedResult = getQueuedTestSaveDialogResult();
  if (queuedResult) {
    return queuedResult;
  }

  return trackProfileOperation(dialog.showSaveDialog(win, options));
}

async function showOpenDialog(
  win: BrowserWindow,
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const queuedResult = getQueuedTestOpenDialogResult();
  if (queuedResult) {
    return queuedResult;
  }

  return trackProfileOperation(dialog.showOpenDialog(win, options));
}

// =============================================================================
// GPU Acceleration — ensure hardware-accelerated rendering in production
// =============================================================================

// Override Chromium's GPU blocklist so WebGL uses the discrete GPU even when
// the driver/device appears on the blocklist (common with macOS hardened runtime).
app.commandLine.appendSwitch('ignore-gpu-blocklist');

// Enable GPU-accelerated rasterization for composited layers.
app.commandLine.appendSwitch('enable-gpu-rasterization');

// =============================================================================
// Global Error Handlers
// =============================================================================

process.on('uncaughtException', (error) => {
  log.error('[Main] Uncaught exception:', error);
  // Show error dialog in production only (not dev or test mode).
  // dialog.showErrorBox() is synchronous and blocks the main thread,
  // which would hang E2E tests and prevent BrowserWindow creation.
  if (process.env.NODE_ENV !== 'development' && !isTestMode) {
    dialog.showErrorBox(
      'Unexpected Error',
      'An unexpected error occurred. The application may be unstable. Please save your work and restart.'
    );
  }
});

process.on('unhandledRejection', (reason, promise) => {
  log.error('[Main] Unhandled rejection at:', promise, 'reason:', reason);
});

// =============================================================================
// Security: Path Validation Utilities
// =============================================================================

/**
 * Validate that a file path is safe for file operations.
 * Prevents path traversal attacks and restricts to allowed directories.
 */
function isPathSafe(filePath: string): boolean {
  if (!filePath || typeof filePath !== 'string') {
    return false;
  }

  // Must be absolute path
  if (!isAbsolute(filePath)) {
    return false;
  }

  // Normalize and check for path traversal
  const normalizedPath = normalize(filePath);
  if (normalizedPath !== filePath.replace(/\\/g, '/').replace(/\/+/g, '/')) {
    // Path contained traversal sequences that got normalized out
    if (filePath.includes('..')) {
      return false;
    }
  }

  // Block null bytes (used in some path traversal attacks)
  if (filePath.includes('\0')) {
    return false;
  }

  return true;
}

/**
 * Validate that a recovery file name is safe (no path separators)
 */
function isRecoveryFileNameSafe(fileName: string): boolean {
  if (!fileName || typeof fileName !== 'string') {
    return false;
  }

  // Must not contain path separators
  if (fileName.includes('/') || fileName.includes('\\')) {
    return false;
  }

  // Must not contain null bytes
  if (fileName.includes('\0')) {
    return false;
  }

  // Must end with expected extension
  if (!fileName.endsWith('.carvd-recovery')) {
    return false;
  }

  return true;
}

/**
 * Validate that a URL is safe to open externally
 */
function isUrlSafe(url: string): boolean {
  if (!url || typeof url !== 'string') {
    return false;
  }

  try {
    const parsed = new URL(url);
    // Only allow safe protocols
    const allowedProtocols = ['https:', 'http:', 'mailto:'];
    return allowedProtocols.includes(parsed.protocol);
  } catch {
    return false;
  }
}

// Auto-recovery directory in user data folder
function getAutoRecoveryDir(): string {
  return join(app.getPath('userData'), 'recovery');
}

// Ensure recovery directory exists
async function ensureRecoveryDir(): Promise<void> {
  try {
    await access(getAutoRecoveryDir());
  } catch {
    await mkdir(getAutoRecoveryDir(), { recursive: true });
  }
}

// Track all open windows
const windows: Set<BrowserWindow> = new Set();

// Track windows that are allowed to close (after user confirmed or chose to discard)
const windowsAllowedToClose: Set<BrowserWindow> = new Set();

// Native file choosers must belong to the renderer window that requested them.
// Keeping one chooser per WebContents also prevents repeated shortcuts from
// creating a backlog of native dialogs while the first chooser is unresolved.
const pendingSaveDialogs = new Map<number, Promise<Electron.SaveDialogReturnValue>>();

// Electron cancels app.quit() when a close listener prevents the first close.
// Keep the user's intent until every window approves, or any renderer cancels.
let quitRequested = false;
const updateRestart = createUpdateRestart({ requestQuit: () => app.quit(), install: quitAndInstall });
app.on('before-quit', () => {
  quitRequested = true;
});
app.on('will-quit', (event) => updateRestart.onWillQuit(event));

// Splash window reference and timing
let splashWindow: BrowserWindow | null = null;
let splashStartTime: number = 0;
const MINIMUM_SPLASH_DURATION = 1500; // 1.5 seconds minimum

function resolveSplashLogoPath(filename: string): string {
  const candidates = [
    join(__dirname, 'branding', filename),
    join(app.getAppPath(), 'src/main/branding', filename),
    join(app.getAppPath(), 'assets', filename),
    join(app.getAppPath(), '../assets', filename),
    join(app.getAppPath(), '../../assets', filename)
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).toString();
    }
  }

  return `./branding/${filename}`;
}

function resolveAppIconPath(): string | null {
  const candidates = [
    join(app.getAppPath(), 'packages/desktop/build/icon.png'),
    join(app.getAppPath(), 'build/icon.png'),
    join(app.getAppPath(), '../build/icon.png'),
    join(app.getAppPath(), '../../build/icon.png')
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function createSplashWindow(): BrowserWindow {
  splashStartTime = Date.now();
  const splash = new BrowserWindow({
    width: 400,
    height: 300,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    center: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  splash.loadFile(join(__dirname, 'splash.html'), {
    query: {
      theme: getTheme(),
      splashDark: resolveSplashLogoPath('CarvdStudio-Vertical-WHT.svg'),
      splashLight: resolveSplashLogoPath('CarvdStudio-Vertical.svg')
    }
  });
  splash.show();

  return splash;
}

// File to open after window is ready (for file association)
let pendingFileToOpen: string | null = null;

function createWindow(fileToOpen?: string, reusable = false): BrowserWindow {
  const bounds = getWindowBounds();
  const isMac = process.platform === 'darwin';
  const isTest = isTestMode;
  const appIconPath = resolveAppIconPath();

  // Offset new windows slightly from existing ones
  const offset = windows.size * 30;

  const newWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: (bounds.x ?? 100) + offset,
    y: (bounds.y ?? 100) + offset,
    minWidth: 900,
    minHeight: 600,
    // In test mode, show immediately — on Windows CI, show:false combined
    // with titleBarOverlay prevents Chromium's DevTools server from fully
    // initializing, causing Playwright's electron.launch() to hang.
    show: isTest,
    title: 'Carvd Studio',
    // Custom title bar configuration disabled in test mode to avoid
    // Electron bug electron/electron#42409 on Windows.
    titleBarStyle: isMac ? 'hiddenInset' : isTest ? undefined : 'hidden',
    titleBarOverlay:
      !isMac && !isTest
        ? {
            color: '#1e1e1e',
            symbolColor: '#ffffff',
            height: 48
          }
        : undefined,
    trafficLightPosition: isMac ? { x: 16, y: 14 } : undefined,
    icon: appIconPath ?? undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      additionalArguments: [
        ...(analyticsTestControlsEnabled ? ['--analytics-e2e-control'] : []),
        ...(__CARVD_LICENSE_FIXTURE__ && reusable ? ['--carvd-reusable-e2e'] : [])
      ],
      contextIsolation: true,
      nodeIntegration: false,
      // SECURITY NOTE: Sandbox is disabled because the preload script requires
      // access to Node.js APIs (electron-store, fs operations via IPC).
      // Security is maintained through:
      // 1. contextIsolation: true - renderer cannot access preload scope
      // 2. nodeIntegration: false - renderer cannot use Node.js directly
      // 3. All IPC handlers validate their inputs (path traversal, URL protocols)
      // 4. Only specific, validated operations are exposed via contextBridge
      sandbox: false
    }
  });

  windows.add(newWindow);

  let didSendInitialOpenProject = false;
  const sendInitialOpenProject = () => {
    if (!fileToOpen || didSendInitialOpenProject) return;
    didSendInitialOpenProject = true;
    newWindow.webContents.send('open-project', fileToOpen);
  };

  // Show window when ready to avoid flicker
  newWindow.on('ready-to-show', () => {
    const showMainWindow = () => {
      // Close splash screen if it exists
      if (splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.close();
        splashWindow = null;
      }

      newWindow.show();
      // If there's a file to open, send it to the renderer
      sendInitialOpenProject();
    };

    // Ensure splash screen is shown for minimum duration
    const elapsed = Date.now() - splashStartTime;
    const remaining = MINIMUM_SPLASH_DURATION - elapsed;

    if (remaining > 0) {
      setTimeout(showMainWindow, remaining);
    } else {
      showMainWindow();
    }
  });

  newWindow.webContents.once('did-finish-load', () => {
    if (isTest) {
      setTimeout(sendInitialOpenProject, 0);
    }
  });

  let recoveringRenderer = false;
  newWindow.webContents.on('render-process-gone', (_event, details) => {
    log.error(`[Main] Renderer exited (${details.reason}, code ${details.exitCode}); reloading document window`);
    if (details.reason === 'clean-exit' || recoveringRenderer || newWindow.isDestroyed()) return;
    recoveringRenderer = true;
    pendingSaveDialogs.delete(newWindow.webContents.id);
    // A reload preserves the BrowserWindow and lets the renderer's existing
    // auto-recovery flow offer the latest recoverable document state.
    newWindow.webContents.reload();
  });
  newWindow.webContents.on('did-finish-load', () => {
    recoveringRenderer = false;
  });
  newWindow.on('unresponsive', () => {
    log.error('[Main] Document window became unresponsive');
  });
  newWindow.on('responsive', () => {
    log.info('[Main] Document window became responsive again');
  });

  // Fallback: force-show after 5s if ready-to-show never fires.
  // Works around Electron bug on Windows where titleBarOverlay + show:false
  // can prevent the event from firing (electron/electron#42409).
  if (isTest) {
    setTimeout(() => {
      if (!newWindow.isDestroyed() && !newWindow.isVisible()) {
        log.warn('[Main] ready-to-show did not fire in time, force-showing window');
        newWindow.show();
      }
    }, 5000);
  }

  // Intercept close to check for unsaved changes
  newWindow.on('close', (event) => {
    // Save window bounds
    const currentBounds = newWindow.getBounds();
    setWindowBounds(currentBounds);

    // If this window is allowed to close, proceed
    if (windowsAllowedToClose.has(newWindow)) {
      windowsAllowedToClose.delete(newWindow);
      return; // Allow close to proceed
    }

    // Otherwise, ask the renderer if there are unsaved changes
    event.preventDefault();
    newWindow.webContents.send('before-close');
  });

  newWindow.on('closed', () => {
    windows.delete(newWindow);
    windowsAllowedToClose.delete(newWindow);
    if (quitRequested && windows.size === 0) {
      setImmediate(() => {
        if (quitRequested && windows.size === 0) app.quit();
      });
    }
  });

  // Open external links in default browser
  newWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Load the app
  if (process.env.NODE_ENV === 'development') {
    newWindow.loadURL('http://localhost:5173');
    newWindow.webContents.openDevTools();
  } else {
    newWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return newWindow;
}

// Handle file open from OS (double-click .carvd file)
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (filePath.endsWith('.carvd')) {
    addRecentProject(filePath);
    // If app is ready, create a new window with this file
    if (app.isReady()) {
      createWindow(filePath);
    } else {
      // App not ready yet, store for later
      pendingFileToOpen = filePath;
    }
  }
});

// IPC Handlers
ipcMain.handle('get-preference', (_event, key: string) => {
  return store.get(key as keyof typeof store.store);
});

ipcMain.handle('set-preference', (_event, key: string, value: unknown) => {
  store.set(key as keyof typeof store.store, value as never);
});

ipcMain.handle('router-catalog:transact-libraries', async (_event, payload: unknown) => {
  const { transactRouterCatalogLibraries } = await import('./routerCatalogTransaction');
  return transactRouterCatalogLibraries(store as unknown as { store: Record<string, unknown> }, payload, (changes) => {
    BrowserWindow.getAllWindows().forEach((win) => win.webContents.send('settings-changed', changes));
  });
});

ipcMain.handle('router-catalog:verify-signature', async (_event, text: unknown) => {
  if (typeof text !== 'string') return { status: 'invalid', reason: 'Catalog input is invalid.' };
  const { verifyRouterCatalogSignature } = await import('./routerCatalogSignature');
  return verifyRouterCatalogSignature(text, store.get('trustedRouterPublishers', []));
});

ipcMain.handle('show-save-dialog', async (event, options) => {
  const queuedResult = getQueuedTestSaveDialogResult();
  if (queuedResult) {
    return queuedResult;
  }
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) {
    throw new Error('Cannot show Save dialog without an active document window');
  }
  const existing = pendingSaveDialogs.get(event.sender.id);
  if (existing) return existing;

  const pending = showSaveDialog(win, options);
  pendingSaveDialogs.set(event.sender.id, pending);
  try {
    return await pending;
  } finally {
    if (pendingSaveDialogs.get(event.sender.id) === pending) {
      pendingSaveDialogs.delete(event.sender.id);
    }
  }
});

ipcMain.handle('show-open-dialog', async (event, options) => {
  const queuedResult = getQueuedTestOpenDialogResult();
  if (queuedResult) {
    return queuedResult;
  }
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) {
    throw new Error('Cannot show Open dialog without an active document window');
  }
  return showOpenDialog(win, options);
});

ipcMain.handle('queue-test-save-dialog-path', (_event, filePath: string | null) => {
  if (!isTestMode) {
    return { success: false, error: 'Only available in test mode' };
  }
  queuedTestSaveDialogPaths.push(filePath ?? '');
  return { success: true };
});

ipcMain.handle('queue-test-open-dialog-paths', (_event, filePaths: string[] | null) => {
  if (!isTestMode) {
    return { success: false, error: 'Only available in test mode' };
  }
  queuedTestOpenDialogPaths.push(filePaths ?? []);
  return { success: true };
});

ipcMain.handle('read-file', async (_event, filePath: string) => {
  if (!isPathSafe(filePath)) {
    throw new Error('Invalid file path');
  }
  return readFile(filePath, 'utf-8');
});

// Renderer save queues preserve each document's request order. Serialize the
// physical boundary too, so independent windows cannot complete old writes
// after newer writes to the same file (including differently spelled aliases).
let pendingTextWrite = Promise.resolve();
ipcMain.handle('write-file', async (_event, filePath: string, data: string) => {
  if (!isPathSafe(filePath)) {
    throw new Error('Invalid file path');
  }
  if (typeof data !== 'string') {
    throw new Error('Invalid data type');
  }
  const write = pendingTextWrite.then(() => writeFile(filePath, data, 'utf-8'));
  pendingTextWrite = write.catch(() => undefined);
  await write;
});

// Write binary file (for PDFs, images, etc.)
ipcMain.handle('write-binary-file', async (_event, filePath: string, data: number[]) => {
  if (!isPathSafe(filePath)) {
    throw new Error('Invalid file path');
  }
  if (!Array.isArray(data)) {
    throw new Error('Invalid data type');
  }
  const buffer = Buffer.from(data);
  await writeFile(filePath, buffer);
});

ipcMain.handle('show-item-in-folder', async (_event, filePath: string) => {
  if (!isPathSafe(filePath)) {
    throw new Error('Invalid file path');
  }

  try {
    // Prefer revealing the exact file when available.
    if (existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return { success: true };
    }

    // Fallback: open the containing directory if the file path is stale.
    const containingDir = dirname(filePath);
    if (existsSync(containingDir)) {
      const openError = await shell.openPath(containingDir);
      return { success: openError === '' };
    }

    return { success: false };
  } catch (error) {
    log.error('Failed to show item in folder:', error);
    return { success: false };
  }
});

ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

ipcMain.handle('get-platform', () => {
  return process.platform;
});

ipcMain.handle('is-test-mode', () => {
  return isTestMode;
});

ipcMain.handle('open-licenses-file', async () => {
  // In production, the resources folder is in the app bundle
  // In development, it's relative to the project
  const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
  let licensesPath: string;

  if (isDev) {
    licensesPath = join(__dirname, '../../resources/THIRD_PARTY_LICENSES.txt');
  } else {
    // In production, resources are in the app's resources folder
    licensesPath = join(process.resourcesPath, 'THIRD_PARTY_LICENSES.txt');
  }

  try {
    await shell.openPath(licensesPath);
    return { success: true };
  } catch (error) {
    log.error('Failed to open licenses file:', error);
    return { success: false, error: String(error) };
  }
});

// License management
ipcMain.handle('verify-license', async (_event, licenseKey: string) => {
  const result = await trackProfileOperation(verifyLicense(licenseKey));
  // License data is now cached automatically in license.ts
  return result;
});

ipcMain.handle('activate-license', async (_event, licenseKey: string) => {
  return await trackProfileOperation(activateLicenseKey(licenseKey));
});

ipcMain.handle('get-license-data', () => {
  return getStoredLicenseData();
});

ipcMain.handle('get-license-key', () => {
  return getStoredLicenseKey();
});

ipcMain.handle('check-license-valid', async () => {
  const licenseKey = getStoredLicenseKey();
  if (!licenseKey) {
    return { valid: false };
  }
  return await trackProfileOperation(verifyLicense(licenseKey));
});

ipcMain.handle('deactivate-license', async () => {
  return await trackProfileOperation(deactivateLicenseKey());
});

// Trial system
ipcMain.handle('get-trial-status', () => {
  return getTrialStatus();
});

ipcMain.handle('acknowledge-trial-expired', () => {
  acknowledgeTrialExpired();
});

// Dev only - for testing trial reset
ipcMain.handle('reset-trial', () => {
  resetTrial();
  return getTrialStatus();
});

// Dev only - simulate trial with X days remaining
ipcMain.handle('simulate-trial-days', (_event, daysRemaining: number) => {
  return simulateTrialDaysRemaining(daysRemaining);
});

// Dev only - simulate expired trial
ipcMain.handle('simulate-trial-expired', () => {
  return simulateTrialExpired();
});

// Welcome/onboarding
ipcMain.handle('get-has-completed-welcome', () => {
  return getHasCompletedWelcome();
});

ipcMain.handle('set-has-completed-welcome', (_event, completed: boolean) => {
  setHasCompletedWelcome(completed);
  return { success: true };
});

ipcMain.handle('reset-welcome-tutorial', () => {
  setHasCompletedWelcome(false);
  return { success: true };
});

// User templates
ipcMain.handle('get-user-templates', () => {
  return getUserTemplates();
});

ipcMain.handle('add-user-template', (_event, template: UserTemplateItem) => {
  addUserTemplate(template);
  return { success: true };
});

ipcMain.handle('update-user-template', (_event, id: string, updates: Partial<UserTemplateItem>) => {
  updateUserTemplate(id, updates);
  return { success: true };
});

ipcMain.handle('remove-user-template', (_event, id: string) => {
  removeUserTemplate(id);
  return { success: true };
});

ipcMain.handle('track-template-usage', (_event, id: string) => {
  trackTemplateUsage(id);
  return { success: true };
});

// Custom colors
ipcMain.handle('get-custom-colors', () => {
  return getCustomColors();
});

ipcMain.handle('add-custom-color', (_event, color: string) => {
  return addCustomColor(color);
});

ipcMain.handle('remove-custom-color', (_event, color: string) => {
  removeCustomColor(color);
  return { success: true };
});

ipcMain.handle('set-custom-colors', (_event, colors: string[]) => {
  setCustomColors(colors);
  return { success: true };
});

// App state export/import
ipcMain.handle('export-app-state', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const { canceled, filePath } = await showSaveDialog(win, {
      title: 'Export App State',
      defaultPath: `carvd-backup-${new Date().toISOString().split('T')[0]}.carvd-backup`,
      filters: [{ name: 'Carvd Backup', extensions: ['carvd-backup'] }]
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    const exportData = exportAppState(app.getVersion());
    await writeFile(filePath, JSON.stringify(exportData, null, 2), 'utf-8');

    return { success: true, filePath };
  } catch (error) {
    log.error('Failed to export app state:', error);
    return { success: false, error: String(error) };
  }
});

ipcMain.handle('preview-import-app-state', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const { canceled, filePaths } = await showOpenDialog(win, {
      title: 'Import App State',
      filters: [{ name: 'Carvd Backup', extensions: ['carvd-backup'] }],
      properties: ['openFile']
    });

    if (canceled || !filePaths.length) {
      return { success: false, canceled: true };
    }

    const content = await readFile(filePaths[0], 'utf-8');
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return { success: false, error: 'Invalid JSON format' };
    }

    const validation = validateAppStateExport(data);
    if (!validation.valid) {
      return { success: false, errors: validation.errors };
    }

    const preview = previewImport(data as AppStateExport);
    return {
      success: true,
      filePath: filePaths[0],
      preview
    };
  } catch (error) {
    log.error('Failed to preview import:', error);
    return { success: false, error: String(error) };
  }
});

ipcMain.handle('import-app-state', async (_event, filePath: string, options: ImportOptions) => {
  if (!isPathSafe(filePath)) {
    return { success: false, error: 'Invalid file path' };
  }

  try {
    const content = await readFile(filePath, 'utf-8');
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return { success: false, error: 'Invalid JSON format' };
    }

    const validation = validateAppStateExport(data);
    if (!validation.valid) {
      return { success: false, errors: validation.errors };
    }

    const result = importAppState(data as AppStateExport, options);
    return result;
  } catch (error) {
    log.error('Failed to import app state:', error);
    return { success: false, error: String(error) };
  }
});

// Individual item export/import
ipcMain.handle('export-template', async (event, templateId: string) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const exportData = exportTemplate(templateId, app.getVersion());
    if (!exportData) {
      return { success: false, error: 'Template not found' };
    }

    const { canceled, filePath } = await showSaveDialog(win, {
      title: 'Export Template',
      defaultPath: `${exportData.data.name.replace(/[^a-zA-Z0-9-_ ]/g, '')}.carvd-template`,
      filters: [{ name: 'Carvd Template', extensions: ['carvd-template'] }]
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    await writeFile(filePath, JSON.stringify(exportData, null, 2), 'utf-8');
    return { success: true, filePath };
  } catch (error) {
    log.error('Failed to export template:', error);
    return { success: false, error: String(error) };
  }
});

ipcMain.handle('export-assembly', async (event, assemblyId: string) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const exportData = exportAssembly(assemblyId, app.getVersion());
    if (!exportData) {
      return { success: false, error: 'Assembly not found' };
    }

    const { canceled, filePath } = await showSaveDialog(win, {
      title: 'Export Assembly',
      defaultPath: `${exportData.data.name.replace(/[^a-zA-Z0-9-_ ]/g, '')}.carvd-assembly`,
      filters: [{ name: 'Carvd Assembly', extensions: ['carvd-assembly'] }]
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    await writeFile(filePath, JSON.stringify(exportData, null, 2), 'utf-8');
    return { success: true, filePath, stocksIncluded: exportData.referencedStocks.length };
  } catch (error) {
    log.error('Failed to export assembly:', error);
    return { success: false, error: String(error) };
  }
});

ipcMain.handle('export-stocks', async (event, stockIds: string[]) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const exportData = exportStocks(stockIds, app.getVersion());
    if (!exportData) {
      return { success: false, error: 'No stocks found' };
    }

    const defaultName = stockIds.length === 1 ? exportData.data[0].name : `stocks-${stockIds.length}`;
    const { canceled, filePath } = await showSaveDialog(win, {
      title: 'Export Stocks',
      defaultPath: `${defaultName.replace(/[^a-zA-Z0-9-_ ]/g, '')}.carvd-stocks`,
      filters: [{ name: 'Carvd Stocks', extensions: ['carvd-stocks'] }]
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    await writeFile(filePath, JSON.stringify(exportData, null, 2), 'utf-8');
    return { success: true, filePath, count: exportData.data.length };
  } catch (error) {
    log.error('Failed to export stocks:', error);
    return { success: false, error: String(error) };
  }
});

ipcMain.handle('import-template', async (event, options?: { replaceIfExists?: boolean }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const { canceled, filePaths } = await showOpenDialog(win, {
      title: 'Import Template',
      filters: [{ name: 'Carvd Template', extensions: ['carvd-template'] }],
      properties: ['openFile']
    });

    if (canceled || !filePaths.length) {
      return { success: false, canceled: true };
    }

    const content = await readFile(filePaths[0], 'utf-8');
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return { success: false, error: 'Invalid file format' };
    }

    const validation = validateTemplateExport(data);
    if (!validation.valid) {
      return { success: false, error: validation.errors.join(', ') };
    }

    const result = importTemplate(data as TemplateExport, {
      replaceIfExists: options?.replaceIfExists ?? false
    });
    return result;
  } catch (error) {
    log.error('Failed to import template:', error);
    return { success: false, error: String(error) };
  }
});

ipcMain.handle('import-assembly', async (event, options?: { replaceIfExists?: boolean; importStocks?: boolean }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const { canceled, filePaths } = await showOpenDialog(win, {
      title: 'Import Assembly',
      filters: [{ name: 'Carvd Assembly', extensions: ['carvd-assembly'] }],
      properties: ['openFile']
    });

    if (canceled || !filePaths.length) {
      return { success: false, canceled: true };
    }

    const content = await readFile(filePaths[0], 'utf-8');
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return { success: false, error: 'Invalid file format' };
    }

    const validation = validateAssemblyExport(data);
    if (!validation.valid) {
      return { success: false, error: validation.errors.join(', ') };
    }

    const result = importAssembly(data as AssemblyExport, {
      replaceIfExists: options?.replaceIfExists ?? false,
      importStocks: options?.importStocks ?? true
    });
    return result;
  } catch (error) {
    log.error('Failed to import assembly:', error);
    return { success: false, error: String(error) };
  }
});

ipcMain.handle('import-stocks', async (event, options?: { replaceIfExists?: boolean }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    const { canceled, filePaths } = await showOpenDialog(win, {
      title: 'Import Stocks',
      filters: [{ name: 'Carvd Stocks', extensions: ['carvd-stocks'] }],
      properties: ['openFile']
    });

    if (canceled || !filePaths.length) {
      return { success: false, canceled: true };
    }

    const content = await readFile(filePaths[0], 'utf-8');
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return { success: false, error: 'Invalid file format' };
    }

    const validation = validateStocksExport(data);
    if (!validation.valid) {
      return { success: false, error: validation.errors.join(', ') };
    }

    const result = importStocks(data as StocksExport, {
      replaceIfExists: options?.replaceIfExists ?? false
    });
    return result;
  } catch (error) {
    log.error('Failed to import stocks:', error);
    return { success: false, error: String(error) };
  }
});

// Recent projects
ipcMain.handle('get-recent-projects', () => {
  return getRecentProjects();
});

ipcMain.handle('add-recent-project', (_event, filePath: string) => {
  addRecentProject(filePath);
  refreshMenu(); // Update Open Recent menu
});

ipcMain.handle('clear-recent-projects', () => {
  clearRecentProjects();
  refreshMenu(); // Update Open Recent menu
});

ipcMain.handle('remove-recent-project', (_event, filePath: string) => {
  removeRecentProject(filePath);
  refreshMenu(); // Update Open Recent menu
  return { success: true };
});

ipcMain.handle('update-recent-project-path', (_event, oldPath: string, newPath: string) => {
  updateRecentProjectPath(oldPath, newPath);
  refreshMenu(); // Update Open Recent menu
  return { success: true };
});

// Get file modification times for a list of paths
ipcMain.handle('get-file-stats', async (_event, filePaths: string[]) => {
  const results: { path: string; modifiedAt: string | null }[] = [];
  for (const filePath of filePaths) {
    if (!isPathSafe(filePath)) {
      log.warn('[get-file-stats] Path failed safety check:', filePath);
      results.push({ path: filePath, modifiedAt: null });
      continue;
    }
    try {
      const stats = await stat(filePath);
      results.push({ path: filePath, modifiedAt: stats.mtime.toISOString() });
    } catch (error) {
      log.warn('[get-file-stats] Failed to stat file:', filePath, error);
      results.push({ path: filePath, modifiedAt: null });
    }
  }
  return results;
});

// Get thumbnails from project files (for StartScreen display)
ipcMain.handle('get-project-thumbnails', async (_event, filePaths: string[]) => {
  const results: { path: string; thumbnail: { data: string; width: number; height: number } | null }[] = [];
  for (const filePath of filePaths) {
    if (!isPathSafe(filePath)) {
      results.push({ path: filePath, thumbnail: null });
      continue;
    }
    try {
      const content = await readFile(filePath, 'utf-8');
      const data = JSON.parse(content);
      if (data.thumbnail && data.thumbnail.data) {
        results.push({
          path: filePath,
          thumbnail: {
            data: data.thumbnail.data,
            width: data.thumbnail.width || 400,
            height: data.thumbnail.height || 300
          }
        });
      } else {
        results.push({ path: filePath, thumbnail: null });
      }
    } catch {
      results.push({ path: filePath, thumbnail: null });
    }
  }
  return results;
});

// Favorite projects
ipcMain.handle('get-favorite-projects', () => {
  return getFavoriteProjects();
});

ipcMain.handle('add-favorite-project', (_event, filePath: string) => {
  addFavoriteProject(filePath);
  return { success: true };
});

ipcMain.handle('remove-favorite-project', (_event, filePath: string) => {
  removeFavoriteProject(filePath);
  return { success: true };
});

ipcMain.handle('is-favorite-project', (_event, filePath: string) => {
  return isFavoriteProject(filePath);
});

ipcMain.handle('reorder-favorite-projects', (_event, filePaths: string[]) => {
  setFavoriteProjects(filePaths);
  return { success: true };
});

// Window title
ipcMain.handle('set-window-title', (event, title: string) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) {
    win.setTitle(title);
  }
});

// Update title bar overlay colors (Windows/Linux only)
ipcMain.handle('set-title-bar-overlay', (event, options: { color: string; symbolColor: string }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && process.platform !== 'darwin' && !isTestMode) {
    win.setTitleBarOverlay({
      color: options.color,
      symbolColor: options.symbolColor,
      height: 48
    });
  }
});

// Window close confirmation - called by renderer to proceed with close
ipcMain.handle('confirm-close', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) {
    windowsAllowedToClose.add(win);
    win.close();
  }
});

// Window close cancellation - called by renderer to cancel close
ipcMain.handle('cancel-close', (_event, reason?: 'save-failed') => {
  // The save-error dialog remains open and can retry Save. Keep its quit/update
  // intent until the user explicitly cancels; never start installation here.
  if (reason === 'save-failed') return;
  if (reason !== undefined) throw new Error('Invalid close cancellation reason');
  quitRequested = false;
  updateRestart.cancel();
});

// Called only after the renderer's unsaved-change guard approves the action.
// Reload directly: dispatching another menu command would recurse into the guard.
ipcMain.handle('reload-window', (event, ignoreCache: boolean) => {
  if (typeof ignoreCache !== 'boolean') throw new Error('Invalid reload mode');
  if (ignoreCache) event.sender.reloadIgnoringCache();
  else event.sender.reload();
});

// Print to PDF - uses Electron's native PDF generation
ipcMain.handle('print-to-pdf', async (event, options: { defaultFileName?: string; landscape?: boolean }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { success: false, error: 'No window available' };

  try {
    // Show save dialog
    const result = await trackProfileOperation(
      dialog.showSaveDialog(win, {
        defaultPath: options.defaultFileName || 'document.pdf',
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
      })
    );

    if (result.canceled || !result.filePath) {
      return { success: false, canceled: true };
    }

    // Generate PDF from current window content
    const pdfData = await win.webContents.printToPDF({
      landscape: options.landscape ?? false,
      printBackground: true,
      margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 }
    });

    // Write to file
    await writeFile(result.filePath, pdfData);

    return { success: true, filePath: result.filePath };
  } catch (error) {
    return { success: false, error: String(error) };
  }
});

// Auto-recovery file operations
ipcMain.handle('get-recovery-dir', () => {
  return getAutoRecoveryDir();
});

async function saveRecoveryFile(fileName: string, data: string) {
  if (!isRecoveryFileNameSafe(fileName)) {
    throw new Error('Invalid recovery file name');
  }
  if (typeof data !== 'string') {
    throw new Error('Invalid data type');
  }
  await ensureRecoveryDir();
  const filePath = join(getAutoRecoveryDir(), fileName);
  await writeFile(filePath, data, 'utf-8');
  return filePath;
}
ipcMain.handle('save-recovery-file', (_event, fileName: string, data: string) =>
  trackProfileOperation(saveRecoveryFile(fileName, data))
);

ipcMain.handle('read-recovery-file', async (_event, fileName: string) => {
  if (!isRecoveryFileNameSafe(fileName)) {
    throw new Error('Invalid recovery file name');
  }
  const filePath = join(getAutoRecoveryDir(), fileName);
  try {
    return await readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
});

ipcMain.handle('delete-recovery-file', async (_event, fileName: string) => {
  if (!isRecoveryFileNameSafe(fileName)) {
    throw new Error('Invalid recovery file name');
  }
  const filePath = join(getAutoRecoveryDir(), fileName);
  try {
    await unlink(filePath);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('list-recovery-files', async () => {
  try {
    await ensureRecoveryDir();
    const files = await readdir(getAutoRecoveryDir());
    return files.filter((f) => f.endsWith('.carvd-recovery'));
  } catch {
    return [];
  }
});

// Open external links (mailto, https, etc.)
ipcMain.handle('open-external', async (_event, url: string) => {
  if (!isUrlSafe(url)) {
    throw new Error('Invalid or disallowed URL protocol');
  }
  await shell.openExternal(url);
});

// Auto-updater
ipcMain.handle('check-for-updates', async () => {
  await checkForUpdates();
});

ipcMain.handle('download-update', async () => {
  await downloadUpdate();
});

ipcMain.handle('quit-and-install', () => {
  updateRestart.request();
});

ipcMain.handle('get-update-info', () => {
  return getUpdateInfo();
});

registerAnalyticsIpcHandlers(ipcMain, {
  capture: captureAnalytics,
  getConsent: getAnalyticsConsent,
  setConsent: setAnalyticsConsent
});

const analyticsTestControlsEnabled =
  import.meta.env.MAIN_VITE_ANALYTICS_E2E === '1' &&
  process.argv.includes('--test-mode') &&
  process.argv.includes('--analytics-e2e-control') &&
  !app.isPackaged;
const analyticsTestControlsReady = analyticsTestControlsEnabled
  ? import('./analytics/analyticsTestControl').then((controls) => {
      controls.registerAnalyticsTestControl(ipcMain, true, flushAnalytics);
      return controls.analyticsTestTransport;
    })
  : Promise.resolve(null);

registerAnalyticsLifecycle(app, {
  initialize: async () => {
    const transport = await analyticsTestControlsReady;
    initializeAnalytics(
      transport ? { transport } : { context: createDesktopAnalyticsContext(process.platform, app.getVersion()) }
    );
  },
  capture: captureAnalytics,
  shutdown: shutdownAnalytics
});

// Watch for settings changes from other instances (cross-process sync)
// The settings keys we want to sync across instances
const syncedSettingsKeys = [
  'theme',
  'confirmBeforeDelete',
  'showHotkeyHints',
  'defaultUnits',
  'defaultGridSize',
  'stockLibrary',
  'routerProfileLibrary',
  'routerToolLibrary',
  'assemblyLibrary'
];

store.onDidAnyChange((newValue, oldValue) => {
  // Find which keys changed
  const changedKeys = syncedSettingsKeys.filter((key) => {
    const newVal = newValue?.[key as keyof typeof newValue];
    const oldVal = oldValue?.[key as keyof typeof oldValue];
    return JSON.stringify(newVal) !== JSON.stringify(oldVal);
  });

  // Broadcast changes to all windows
  if (changedKeys.length > 0) {
    const changes: Record<string, unknown> = {};
    for (const key of changedKeys) {
      changes[key] = newValue?.[key as keyof typeof newValue];
    }
    BrowserWindow.getAllWindows().forEach((win) => {
      win.webContents.send('settings-changed', changes);
    });
  }
});

app.whenReady().then(async () => {
  // In E2E builds, register test-only IPC before exposing the renderer bridge.
  await analyticsTestControlsReady;
  const isTest = isTestMode;
  await provisionDevelopmentLicense();
  if (isTest) {
    log.info('[Main] Test mode detected — skipping splash screen and auto-updater');
  }

  // Show splash screen (skip in test mode for faster startup)
  if (!isTest) {
    splashWindow = createSplashWindow();
  }

  // Ensure dev builds show branded dock icon on macOS.
  if (process.platform === 'darwin') {
    const appIconPath = resolveAppIconPath();
    if (appIconPath) {
      try {
        // `dock` is only present on macOS, which this branch already checks.
        app.dock?.setIcon(appIconPath);
      } catch (error) {
        log.warn('[Main] Failed to set dock icon:', error);
      }
    }
  }

  // Reset trial acknowledgement so expired modal shows each launch
  resetTrialAcknowledgement();

  // Seed default stock and assembly libraries if empty (first run)
  seedDefaultLibraries();

  // Create application menu
  createApplicationMenu();

  // macOS sends open-file; Windows/Linux launchers pass project paths in argv.
  const launchFiles = pendingFileToOpen
    ? [pendingFileToOpen]
    : projectFilesFromArguments(process.argv.slice(app.isPackaged ? 1 : 2));
  pendingFileToOpen = null;
  if (launchFiles.length > 0) {
    for (const filePath of launchFiles) {
      addRecentProject(filePath);
      createWindow(filePath);
    }
  } else {
    const reusable =
      __CARVD_LICENSE_FIXTURE__ &&
      !!process.env.CARVD_E2E_PROFILE_TOKEN &&
      (await import('./reusableTestReset')).installReusableTestReset({
        workerWindow: () => reusableWindow,
        resetDocument: join(__dirname, 'splash.html'),
        settle: async () => {
          await pendingTextWrite;
          if (pendingProfileOperations || pendingSaveDialogs.size || quitRequested || windowsAllowedToClose.size) {
            throw new Error('Unresolved native operation during worker reset');
          }
        },
        clearDialogQueues: () => {
          queuedTestSaveDialogPaths.length = 0;
          queuedTestOpenDialogPaths.length = 0;
          return queuedTestSaveDialogPaths.length + queuedTestOpenDialogPaths.length;
        }
      });
    const firstWindow = createWindow(undefined, reusable);
    if (reusable) reusableWindow = firstWindow;
  }

  // Initialize auto-updater (skip in development and test)
  if (!isTest) {
    initializeAutoUpdater();
  }

  app.on('activate', () => {
    // macOS: re-create window when dock icon clicked
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  // Quit on all platforms except macOS
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
