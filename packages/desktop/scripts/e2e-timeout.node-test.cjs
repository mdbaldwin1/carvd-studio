const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { scaleE2ETimeout } = require('./e2e-timeout.cjs');

test('scales an E2E timeout by a valid hosted-runner multiplier', () => {
  assert.equal(scaleE2ETimeout(120_000, '4'), 480_000);
});

test('falls back to the original timeout for invalid multipliers', () => {
  for (const multiplier of ['', '0', '-1', '1.5', '5', 'nope', 'Infinity']) {
    assert.equal(scaleE2ETimeout(120_000, multiplier), 120_000, String(multiplier));
  }
});

test('an omitted multiplier is isolated from the ambient environment', () => {
  const original = process.env.CARVD_E2E_TIMEOUT_MULTIPLIER;
  delete process.env.CARVD_E2E_TIMEOUT_MULTIPLIER;
  try {
    assert.equal(scaleE2ETimeout(120_000), 120_000);
  } finally {
    if (original === undefined) delete process.env.CARVD_E2E_TIMEOUT_MULTIPLIER;
    else process.env.CARVD_E2E_TIMEOUT_MULTIPLIER = original;
  }
});

test('hosted Intel waits use the validated timeout multiplier', () => {
  const desktop = path.resolve(__dirname, '..');
  const read = (relative) => fs.readFileSync(path.join(desktop, relative), 'utf8');
  const playwrightConfig = read('playwright.config.ts');
  assert.match(
    playwrightConfig,
    /reporter:[\s\S]*actionTimeout: scaleE2ETimeout\(30000\)[\s\S]*use:/
  );
  assert.doesNotMatch(playwrightConfig, /use:\s*\{\s*actionTimeout:/);
  assert.match(playwrightConfig, /expect:\s*\{\s*timeout: scaleE2ETimeout\(30000\)/);
  assert.match(
    read('tests/e2e/helpers/electron-app.ts'),
    /page\.setDefaultTimeout\(scaleE2ETimeout\(30000\)\)/
  );
  assert.doesNotMatch(read('tests/e2e/helpers/electron-app.ts'), /\{ timeout: (?:10000|15000) \}/);
  for (const relative of [
    'tests/e2e/analytics.spec.ts',
    'tests/e2e/part-cuts-lifecycle.spec.ts',
    'tests/e2e/custom-cuts-hands-on-qa.spec.ts',
    'tests/e2e/canvas-selection-edge-cases.spec.ts',
    'tests/e2e/native-import-export-matrix.spec.ts'
  ]) {
    const source = read(relative);
    assert.doesNotMatch(source, /\{ timeout: 5000 \}/, relative);
  }
  assert.match(
    read('tests/e2e/analytics.spec.ts'),
    /expect[\s\S]*poll\(\s*async \(\) => \{[\s\S]*await api\.flush\(\)[\s\S]*scaleE2ETimeout\(35000\)/
  );
  assert.match(read('tests/e2e/helpers/files.ts'), /toPass\(\{ timeout: scaleE2ETimeout\(timeout\) \}\)/);
  assert.doesNotMatch(read('tests/e2e/canvas-selection-edge-cases.spec.ts'), /timeout: 10000/);
  assert.doesNotMatch(read('tests/e2e/cut-list-export-validation-matrix.spec.ts'), /timeout: 5000/);
  assert.match(
    read('tests/e2e/custom-cuts-hands-on-qa.spec.ts'),
    /expect[\s\S]*poll\([\s\S]*getPartScreenPoint\(id\)[\s\S]*reopenedPartId/
  );
  assert.match(
    read('tests/e2e/native-menu-matrix.spec.ts'),
    /filePath\)\)\.toBe\(firstPath\)[\s\S]*sendNativeMenuCommand\(running, 'add-to-favorites'\)/
  );
  assert.match(read('tests/e2e/custom-cuts-hands-on-qa.spec.ts'), /test\.setTimeout\(scaleE2ETimeout\(240000\)\)/);
  assert.match(
    read('tests/e2e/group-camera-workflows.spec.ts'),
    /pastStates\.length === 0[\s\S]*keyboard\.press\('P'\)[\s\S]*pastStates\.length > 0/
  );
});
