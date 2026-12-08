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
    'harness-lifecycle',
    'window-app-behavior',
    'custom-cuts-assembly',
    'update-restart',
    'quit-lifecycle-release',
    'recovery-autosave-matrix',
    'analytics',
    'license-trial-lifecycle',
    'project-file-lifecycle',
    'native-import-export-matrix',
    'custom-cuts-round6',
    'custom-cuts-round7',
    'custom-cuts-round8',
    'custom-cuts-round9',
    'canvas-selection-edge-cases',
    'release-joinery-authoring',
    'part-cuts-lifecycle',
    'template-editing-lifecycle'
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
