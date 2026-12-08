// Included only in the disposable license fixture build.
import { app, BrowserWindow, ipcMain } from 'electron';
import Store from 'electron-store';
import { readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { registerTestProfileReset } from './testProfile';
import { store } from './store';
import { refreshMenu } from './menu';
import type { TestProfileResetResult } from '../shared/electronAPI';

interface ResetContext {
  workerWindow: () => BrowserWindow | undefined;
  resetDocument: string;
  settle: () => Promise<void>;
  clearDialogQueues: () => number;
}

function projectFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (/\.carvd(?:-(?:recovery|template|assembly|stocks|backup))?$/i.test(entry.name)) {
      if (!entry.isFile()) throw new Error('Expected a regular file in worker project data');
      return [path];
    }
    // Dirent.isDirectory() excludes symbolic links, including Chromium's
    // profile locks. Never follow a reference outside the owned profile.
    return entry.isDirectory() ? projectFiles(path) : [];
  });
}

export function installReusableTestReset(context: ResetContext): boolean {
  return registerTestProfileReset(
    {
      isPackaged: app.isPackaged,
      argv: process.argv,
      getProfile: () => app.getPath('userData'),
      token: process.env.CARVD_E2E_PROFILE_TOKEN
    },
    (authorize) => {
      const license = new Store();
      const initialLicense = license.store;
      const initialPreferences = store.store;
      ipcMain.handle('e2e:reset-profile', async (event): Promise<TestProfileResetResult> => {
        const worker = context.workerWindow();
        if (
          !worker ||
          worker.isDestroyed() ||
          event.sender !== worker.webContents ||
          !event.senderFrame ||
          event.senderFrame !== worker.webContents.mainFrame ||
          event.senderFrame.url !== pathToFileURL(context.resetDocument).href
        ) {
          throw new Error('Expected the worker reset document');
        }
        authorize();
        for (const win of BrowserWindow.getAllWindows()) {
          if (win !== worker) win.destroy();
        }
        await context.settle();
        const profile = authorize();
        const windowCount = BrowserWindow.getAllWindows().length;
        if (windowCount !== 1 || !worker.isEnabled())
          throw new Error('Unresolved window or native dialog during reset');
        const queuedDialogs = context.clearDialogQueues();
        for (const file of projectFiles(profile)) unlinkSync(file);
        license.store = initialLicense;
        store.store = initialPreferences;
        refreshMenu();
        await worker.webContents.session.clearStorageData();
        const remaining = projectFiles(profile).length;
        if (
          remaining ||
          queuedDialogs ||
          !isDeepStrictEqual(license.store, initialLicense) ||
          !isDeepStrictEqual(store.store, initialPreferences)
        ) {
          throw new Error('Could not restore persisted worker data');
        }
        return { profile, windowCount, queuedDialogs, projectFiles: remaining };
      });
    }
  );
}
