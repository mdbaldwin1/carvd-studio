import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { ElectronApplication } from 'playwright';
import { closeElectronApp, launchElectronApp, type RunningElectronApp } from '../../tests/e2e/helpers/electron-app';
import { createTestElectronRuntime, removeTestElectronRuntime } from '../../tests/e2e/helpers/electron-runtime';

const { launch, sample } = vi.hoisted(() => ({ launch: vi.fn(), sample: vi.fn() }));
vi.mock('@playwright/test', () => ({ expect: {}, _electron: { launch } }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: sample
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function fakeRunning(exitDelay = 0) {
  const calls: string[] = [];
  const proc = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null as string | null,
    pid: 123,
    kill: vi.fn((_signal?: string) => {
      calls.push('kill');
      return true;
    })
  });
  const nativeWindow = {
    removeAllListeners: () => calls.push('approve-test-close'),
    close: () => calls.push('window-close'),
    destroy: () => calls.push('destroy')
  };
  const quit = () => {
    calls.push('quit');
    setTimeout(() => {
      proc.exitCode = 0;
      proc.emit('exit', 0, null);
    }, exitDelay);
  };
  const exit = () => {
    calls.push('exit');
    setTimeout(() => {
      proc.exitCode = 0;
      proc.emit('exit', 0, null);
    }, exitDelay);
  };
  const electronApp = {
    process: () => proc,
    evaluate: async (callback: (electron: unknown) => void) =>
      callback({ BrowserWindow: { getAllWindows: () => [nativeWindow] }, app: { quit, exit } }),
    close: async () => {
      quit();
      await new Promise<void>((resolve) => proc.once('exit', resolve));
    }
  } as unknown as ElectronApplication;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-harness-unit-'));
  return { running: { electronApp, userDataDir } as RunningElectronApp, proc, calls };
}

test('ordinary synthetic teardown exits in-process without exercising production quit or force-killing', async () => {
  vi.useFakeTimers();
  const { running, proc, calls } = fakeRunning(6000);
  const closing = closeElectronApp(running);
  await vi.advanceTimersByTimeAsync(5100);
  expect(calls).not.toContain('destroy');
  expect(proc.kill).not.toHaveBeenCalled();
  expect(fs.existsSync(running.userDataDir)).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  await closing;
  expect(calls).toContain('approve-test-close');
  expect(calls).toContain('exit');
  expect(calls).not.toContain('quit');
  expect(proc.exitCode).toBe(0);
  expect(fs.existsSync(running.userDataDir)).toBe(false);
});

test('dedicated lifecycle coverage explicitly exercises graceful production quit', async () => {
  vi.useFakeTimers();
  const { running, calls } = fakeRunning(10);
  const closing = closeElectronApp(running, { gracefulShutdown: true });
  await vi.advanceTimersByTimeAsync(11);
  await closing;
  expect(calls).toContain('quit');
  expect(calls).not.toContain('exit');
});

test('teardown rejects an already-exited child with a nonzero code', async () => {
  const { running, proc } = fakeRunning();
  proc.exitCode = 17;
  await expect(closeElectronApp(running)).rejects.toThrow('exit code 17');
  expect(fs.existsSync(running.userDataDir)).toBe(true);
  fs.rmSync(running.userDataDir, { recursive: true, force: true });
});

test('teardown rejects an already-exited child terminated by a signal', async () => {
  const { running, proc } = fakeRunning();
  proc.signalCode = 'SIGABRT';
  await expect(closeElectronApp(running)).rejects.toThrow('signal SIGABRT');
  expect(fs.existsSync(running.userDataDir)).toBe(true);
  fs.rmSync(running.userDataDir, { recursive: true, force: true });
});

test('launches without the local licensing fixture fail before the Electron boundary', async () => {
  vi.stubEnv('CARVD_E2E_LICENSE_URL', undefined);
  vi.stubEnv('NODE_EXTRA_CA_CERTS', undefined);
  launch.mockReset();
  await expect(launchElectronApp()).rejects.toThrow('local HTTPS licensing fixture');
  expect(launch).not.toHaveBeenCalled();
});

test('macOS launches use a dedicated test bundle identity, leaving the installed runtime untouched', async () => {
  vi.stubEnv('CARVD_E2E_LICENSE_URL', 'https://127.0.0.1:34443/v1');
  vi.stubEnv('NODE_EXTRA_CA_CERTS', path.join(os.tmpdir(), 'synthetic-test-ca.pem'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-harness-unit-'));
  launch.mockImplementationOnce(async (options: { executablePath?: string }) => {
    if (process.platform !== 'darwin') {
      expect(options.executablePath).toBeUndefined();
      throw new Error('Intentional launch boundary stop; no Electron process created');
    }
    expect(options.executablePath).toContain('Carvd E2E.app/Contents/MacOS/Electron');
    const plist = fs.readFileSync(path.resolve(options.executablePath!, '../../Info.plist'), 'utf8');
    expect(plist).toMatch(/com\.carvd-studio\.e2e\.[a-zA-Z0-9-]+/);
    expect(plist).not.toContain('<string>com.github.Electron</string>');
    throw new Error('Intentional launch boundary stop; no Electron process created');
  });
  try {
    await expect(launchElectronApp({ userDataDir: profile })).rejects.toThrow('Intentional launch boundary stop');
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}, 30000);

test('launch and teardown refuse a non-test profile without changing its files', async () => {
  vi.stubEnv('CARVD_E2E_LICENSE_URL', 'https://127.0.0.1:34443/v1');
  vi.stubEnv('NODE_EXTRA_CA_CERTS', path.join(os.tmpdir(), 'synthetic-test-ca.pem'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-production-fixture-'));
  const file = path.join(profile, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ license_instance_id: 'production-fixture' }));
  const original = fs.readFileSync(file);
  const { running, proc } = fakeRunning();
  const temp = running.userDataDir;
  proc.exitCode = 0;
  try {
    await expect(launchElectronApp({ userDataDir: profile })).rejects.toThrow('isolated Carvd temporary test profile');
    running.userDataDir = profile;
    await expect(closeElectronApp(running)).rejects.toThrow('isolated Carvd temporary test profile');
    expect(fs.readFileSync(file)).toEqual(original);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('a stuck quit fails visibly and preserves the process and profile without killing it', async () => {
  vi.useFakeTimers();
  const { running, proc } = fakeRunning(60000);
  const closing = closeElectronApp(running, { gracefulShutdown: true });
  const assertion = expect(closing).rejects.toThrow('quit=false, nodeExit=false; no force-kill performed');
  await vi.advanceTimersByTimeAsync(30001);
  await assertion;
  expect(proc.kill).not.toHaveBeenCalled();
  expect(proc.exitCode).toBeNull();
  expect(fs.existsSync(running.userDataDir)).toBe(true);
  fs.rmSync(running.userDataDir, { recursive: true, force: true });
});

test('an already exited application only removes its test profile', async () => {
  const { running, proc, calls } = fakeRunning();
  proc.exitCode = 0;
  await closeElectronApp(running);
  expect(calls).toEqual([]);
  expect(fs.existsSync(running.userDataDir)).toBe(false);
});

test('teardown uses the retained exit handle after Playwright disposes its application wrapper', async () => {
  const { running, proc, calls } = fakeRunning();
  Object.assign(running, { processHandle: proc });
  proc.exitCode = 0;
  vi.spyOn(running.electronApp, 'process').mockImplementation(() => {
    throw new TypeError('disposed wrapper');
  });
  try {
    await expect(closeElectronApp(running)).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    expect(fs.existsSync(running.userDataDir)).toBe(false);
  } finally {
    fs.rmSync(running.userDataDir, { recursive: true, force: true });
  }
});

test('the isolated runtime keeps framework resources and helper identities inside its own bundle', async () => {
  const runtime = createTestElectronRuntime();
  if (!runtime) {
    expect(process.platform).not.toBe('darwin');
    return;
  }
  try {
    const frameworks = path.resolve(runtime.executablePath, '../../Frameworks');
    expect(fs.realpathSync(path.join(frameworks, 'Electron Framework.framework/Resources'))).toContain(
      runtime.directory
    );
    for (const helper of fs.readdirSync(frameworks).filter((name) => name.endsWith('.app'))) {
      const plist = fs.readFileSync(path.join(frameworks, helper, 'Contents/Info.plist'), 'utf8');
      expect(plist).toContain(`${runtime.bundleId}.helper`);
      expect(plist).not.toContain('com.github.Electron');
    }
  } finally {
    await removeTestElectronRuntime(runtime);
  }
}, 30000);

test.each([true, false])('opt-in cleanup requires both shutdown milestones: %s', async (bothObserved) => {
  vi.useFakeTimers();
  vi.stubEnv('CARVD_E2E_ALLOW_POST_QUIT_CLEANUP', '1');
  const { running, proc } = fakeRunning(60000);
  const runtimeDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-cleanup-unit-runtime-'));
  running.runtime = {
    directory: runtimeDirectory,
    executablePath: path.join(runtimeDirectory, 'Electron'),
    loaderPath: 'test',
    bundleId: 'com.carvd-studio.e2e.unit'
  };
  Object.assign(proc, { spawnfile: running.runtime.executablePath });
  running.quitEvidence = { quit: true, nodeExit: bothObserved };
  proc.kill.mockImplementation(() => {
    proc.signalCode = 'SIGKILL';
    proc.emit('exit', null, 'SIGKILL');
    return true;
  });
  const closing = closeElectronApp(running, { gracefulShutdown: true });
  if (process.platform === 'darwin' && bothObserved) {
    await vi.advanceTimersByTimeAsync(30001);
    await closing;
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
  } else {
    const assertion = expect(closing).rejects.toThrow('no force-kill performed');
    await vi.advanceTimersByTimeAsync(30001);
    await assertion;
    expect(proc.kill).not.toHaveBeenCalled();
  }
  fs.rmSync(running.userDataDir, { recursive: true, force: true });
  fs.rmSync(runtimeDirectory, { recursive: true, force: true });
});

test.runIf(process.platform === 'darwin')(
  'opt-in cleanup rejects an external SIGKILL even when shutdown milestones were observed',
  async () => {
    vi.stubEnv('CARVD_E2E_ALLOW_POST_QUIT_CLEANUP', '1');
    const { running, proc } = fakeRunning();
    const runtimeDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-cleanup-unit-runtime-'));
    running.runtime = {
      directory: runtimeDirectory,
      executablePath: path.join(runtimeDirectory, 'Electron'),
      loaderPath: 'test',
      bundleId: 'com.carvd-studio.e2e.unit'
    };
    Object.assign(proc, {
      spawnfile: running.runtime.executablePath,
      signalCode: 'SIGKILL'
    });
    running.quitEvidence = { quit: true, nodeExit: true };

    await expect(closeElectronApp(running, { gracefulShutdown: true })).rejects.toThrow('signal SIGKILL');
    expect(proc.kill).not.toHaveBeenCalled();
    expect(fs.existsSync(running.userDataDir)).toBe(true);

    fs.rmSync(running.userDataDir, { recursive: true, force: true });
    fs.rmSync(runtimeDirectory, { recursive: true, force: true });
  }
);

test.runIf(process.platform === 'darwin').each(['missing', 'empty', 'stack'] as const)(
  'slow-quit diagnostics distinguish command success from a captured %s report',
  async (report) => {
    vi.useFakeTimers();
    vi.stubEnv('CARVD_E2E_TRACE_QUIT', '1');
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { running, proc } = fakeRunning(20000);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-sample-unit-runtime-'));
    running.runtime = {
      directory,
      executablePath: path.join(directory, 'Electron'),
      loaderPath: 'test',
      bundleId: 'com.carvd-studio.e2e.sample-unit'
    };
    Object.assign(proc, { spawnfile: running.runtime.executablePath });
    let samplePath: string | undefined;
    sample.mockImplementationOnce(
      (_command: string, args: string[], _options: unknown, callback: (error: Error | null) => void) => {
        samplePath = args[args.length - 1];
        if (report !== 'missing') fs.writeFileSync(samplePath, report === 'stack' ? 'Call graph:\nThread main\n' : '');
        callback(null);
      }
    );
    try {
      const closing = closeElectronApp(running, { gracefulShutdown: true });
      await vi.advanceTimersByTimeAsync(15001);
      const receipt = warning.mock.calls.find(([label]) => label === 'SLOW_QUIT_SAMPLE');
      expect(receipt).toBeDefined();
      expect(JSON.parse(String(receipt![1]))).toMatchObject({
        commandSucceeded: true,
        captured: report === 'stack'
      });
      expect(proc.kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5000);
      await closing;
      expect(proc.exitCode).toBe(0);
    } finally {
      if (samplePath) fs.rmSync(samplePath, { force: true });
      fs.rmSync(running.userDataDir, { recursive: true, force: true });
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
);
