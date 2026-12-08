import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { JSONReport, JSONReportSuite } from '@playwright/test/reporter';

const e2e = fileURLToPath(new URL('../', import.meta.url));
const policy: typeof import('./electron-isolation-policy') = await import(
  new URL('./electron-isolation-policy.ts', import.meta.url).href
);

let report: JSONReport;
before(() => {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  const directory = mkdtempSync(path.join(tmpdir(), 'carvd-e2e-inventory-'));
  try {
    const inventory = path.join(directory, 'inventory.json');
    execFileSync(process.execPath, [cli, 'test', '--list', '--reporter=json'], {
      cwd: path.resolve(e2e, '../..'),
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: inventory }
    });
    report = JSON.parse(readFileSync(inventory, 'utf8'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.deepEqual(report.errors, []);
});

test('every Electron spec has an explicit, current isolation decision', () => {
  const files = new Set([
    ...globSync('**/*.spec.{ts,tsx}', { cwd: e2e }).map((file) => file.split(path.sep).join('/')),
    ...report.suites.map((suite) => suite.file)
  ]);
  assert.deepEqual(Object.keys(policy.electronSpecFamilies).sort(), [...files].sort());
  for (const file of files) policy.validateElectronSpec(file, readFileSync(path.join(e2e, file), 'utf8'));
  assert.throws(() => policy.validateElectronSpec('new-feature.spec.ts', ''), /unclassified/i);
});

test('lifecycle, native file, and persistence suites require their own Electron session', () => {
  const required = [
    'analytics',
    'canvas-selection-edge-cases',
    'capability-discovery',
    'custom-cuts-assembly',
    'custom-cuts-hands-on-qa',
    'custom-cuts-round6',
    'custom-cuts-round7',
    'custom-cuts-round8',
    'custom-cuts-round9',
    'cut-list-export-validation-matrix',
    'data-license-matrix',
    'form-validation-matrix',
    'happy-path',
    'harness-lifecycle',
    'library-import-prompt',
    'license-trial-lifecycle',
    'native-import-export-matrix',
    'native-menu-matrix',
    'part-cuts-lifecycle',
    'project-file-lifecycle',
    'quit-lifecycle-release',
    'recovery-autosave-matrix',
    'release-joinery-authoring',
    'settings-library-assembly-matrix',
    'template-editing-lifecycle',
    'update-restart',
    'window-app-behavior'
  ];
  for (const name of required) {
    assert.throws(
      () =>
        policy.validateElectronSpec(
          name + '.spec.ts',
          "import { test as sharedTest } from './helpers/reusable-electron-app';"
        ),
      /isolated/i,
      name
    );
  }
});

test('a renderer classification cannot mask native or process lifecycle operations', () => {
  for (const source of [
    "import { queueOpenPaths as open } from './helpers/electron-app';",
    'await running.electronApp.close()',
    'await launchElectronApp({ userDataDir })',
    'await window.electronAPI.saveRecoveryFile(data)',
    'await window.electronAPI.quitAndInstall()',
    'await window.electronAPI.resetTrial()',
    'await window.electronAPI.setAnalyticsConsent(true)'
  ]) {
    assert.throws(
      () => policy.validateElectronSpec('canvas-transforms.spec.ts', source),
      /requires isolation/i,
      source
    );
  }
});

test('migrated renderer specs reject protected preload operations', async (t) => {
  for (const operation of [
    'showOpenDialog',
    'confirmClose',
    'exportAppState',
    'simulateTrialDays',
    'captureAnalytics',
    'readFile',
    'reloadWindow',
    'deleteRecoveryFile',
    'addRecentProject',
    'downloadUpdate',
    'importTemplate',
    'printToPdf',
    'resetTestProfile',
    'analyticsTestFlush'
  ]) {
    await t.test(operation, () => {
      const source = `import { test } from './helpers/reusable-electron-app';
        test('renderer action', async ({ running }) => {
          await running.window.evaluate(() => window.electronAPI.${operation}());
        });`;
      assert.throws(() => policy.validateElectronSpec('canvas-transforms.spec.ts', source), /requires isolation/i);
    });
  }
  assert.throws(
    () =>
      policy.validateElectronSpec(
        'canvas-transforms.spec.ts',
        "const api = window.electronAPI; api['showSaveDialog']({})"
      ),
    /requires isolation/i
  );
  assert.doesNotThrow(() =>
    policy.validateElectronSpec(
      'canvas-transforms.spec.ts',
      "const { getPreference: get } = window.electronAPI; get('brightnessMultiplier')"
    )
  );
});

test('report the pre-migration launch baseline for renderer specs from the expanded Playwright inventory', (t) => {
  function countTests(suite: JSONReportSuite): number {
    return (
      suite.specs.reduce((sum, spec) => sum + spec.tests.length, 0) +
      (suite.suites ?? []).reduce((sum, nested) => sum + countTests(nested), 0)
    );
  }
  let baseline = 0;
  let migrated = 0;
  for (const suite of report.suites) {
    const file = suite.file;
    if (policy.electronSpecFamilies[file] !== 'renderer') continue;
    const count = countTests(suite);
    const { usesReusableFixture } = policy.validateElectronSpec(file, readFileSync(path.join(e2e, file), 'utf8'));
    t.diagnostic(
      `${file}: ${count} tests / ${count} pre-migration launches; now ${usesReusableFixture ? 'worker-scoped' : 'per-test'}`
    );
    baseline += count;
    if (usesReusableFixture) migrated += count;
  }
  assert.ok(baseline > 0);
  t.diagnostic(
    `Full renderer inventory: ${baseline} pre-migration launches; ${migrated} tests now share worker sessions.`
  );
});

test('protected preload names remain available to unrelated filesystem code', () => {
  policy.validateElectronSpec(
    'canvas-transforms.spec.ts',
    `
    import { readFile } from 'node:fs/promises';
    import * as fs from 'node:fs/promises';
    const contents = await readFile('asset.svg');
    await fs.readFile('another.svg');
    const { readFile: load } = fs;
  `
  );
  for (const access of [
    'const {readFile: load} = window.electronAPI; load(file)',
    "const api = window.electronAPI; const alias = api; alias['readFile'](file)",
    'const { electronAPI: api } = window; api.readFile(file)'
  ])
    assert.throws(() => policy.validateElectronSpec('canvas-transforms.spec.ts', access), /requires isolation/);
});

test('lifecycle checks follow harness and preload bindings, leaving unrelated local names available', () => {
  policy.validateElectronSpec(
    'canvas-transforms.spec.ts',
    `
    import * as fs from 'node:fs/promises';
    function renderer() { const api=window.electronAPI; return api.getPreference('theme'); }
    function readFixture(userDataDir: string) { const api=fs; return api.readFile(userDataDir); }
    const unrelated = {processHandle: 1}; unrelated.processHandle;
  `
  );
  for (const source of [
    "import {launchElectronApp as launch} from './helpers/electron-app'; await launch({})",
    "import * as harness from './helpers/electron-app'; harness.queueSavePath(page, null)",
    'const app = await launchElectronApp(); const {processHandle} = app;',
    'let app; app=await launchElectronApp(); app.processHandle;',
    'let api; api=window.electronAPI; api.readFile(file);',
    'async function check(api: ElectronAPI) { return api.readFile(file); }',
    'test("x", async ({running: app}) => app.userDataDir)'
  ])
    assert.throws(
      () => policy.validateElectronSpec('canvas-transforms.spec.ts', source),
      /requires isolation/i,
      source
    );
});

test('nested fixture bindings retain protected app receiver origins', () => {
  assert.throws(
    () =>
      policy.validateElectronSpec(
        'canvas-transforms.spec.ts',
        'test("x", async ({running: {electronApp}}) => electronApp.close())'
      ),
    /requires isolation/i
  );
});

test('preload type queries retain protected receiver origins', () => {
  assert.throws(
    () =>
      policy.validateElectronSpec(
        'canvas-transforms.spec.ts',
        'async function check(api: typeof window.electronAPI) { return api.readFile(file); }'
      ),
    /requires isolation/i
  );
});

test('local preload type aliases retain protected receiver origins', () => {
  const source =
    'type Bridge = typeof window.electronAPI; async function check(api: Bridge) { return api.readFile(file); }';
  assert.throws(() => policy.validateElectronSpec('canvas-transforms.spec.ts', source), /requires isolation/i, source);
});

test('parenthesized preload types retain protected receiver origins', () => {
  const source = 'async function check(api: (typeof window.electronAPI)) { return api.readFile(file); }';
  assert.throws(() => policy.validateElectronSpec('canvas-transforms.spec.ts', source), /requires isolation/i, source);
});

test('computed nested fixture bindings retain protected app receiver origins', () => {
  assert.throws(
    () =>
      policy.validateElectronSpec(
        'canvas-transforms.spec.ts',
        'test("x", async ({running: {["electronApp"]: app}}) => app.close())'
      ),
    /requires isolation/i
  );
});
