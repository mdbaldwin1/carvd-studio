const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const {
  MACOS_RELEASE_TEST_WEIGHTS,
  MACOS_RELEASE_SHARD_CAPACITY_RATIOS,
  MACOS_SERIAL_SPECS,
  RELEASE_MACOS_SHARDS,
  caseKey,
  discoverSpecs,
  reportTestWeights,
  weightedCases,
  weightedSpecs,
  shardArguments
} = require('./desktop-shard.cjs');
const weights = require('./desktop-shard-weights.json');
const desktop = path.join(__dirname, '..');

test('every discovered case is assigned to exactly one measured shard with balanced predicted loads', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desktop-shards-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const list = (args) =>
    execFileSync(
      process.execPath,
      [require.resolve('@playwright/test/cli'), 'test', '--list', '--reporter=list', ...args],
      { cwd: desktop, encoding: 'utf8' }
    )
      .split('\n')
      .filter((line) => line.trim().startsWith('[electron]'));
  const all = list([]);
  const union = [];
  const loads = [];
  const sortedWeights = Object.values(weights).sort((a, b) => a - b);
  const defaultWeight = sortedWeights[Math.floor(sortedWeights.length / 2)];
  for (let i = 1; i <= 6; i++) {
    const args = shardArguments([`--weighted-shard=${i}/6`], dir);
    union.push(...list(args));
    loads.push(weightedSpecs(i).reduce((sum, file) => sum + (weights[file] ?? defaultWeight), 0));
  }
  assert.ok(all.length >= 261);
  assert.equal(new Set(union).size, union.length);
  assert.deepEqual(union.sort(), all.sort());
  assert.ok(Math.max(...loads) / Math.min(...loads) < 1.2);
  t.diagnostic(`${union.length} Playwright cases; predicted spec milliseconds ${loads.join('/')}`);
});
test('new specs receive a shard and arbitrary shard counts retain weighted whole-spec partitioning', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desktop-custom-shards-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ['new.spec.ts', 'known.spec.ts'];
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => weightedSpecs(i + 1, files, { 'known.spec.ts': 100 }))
      .flat()
      .sort(),
    files.sort()
  );
  assert.deepEqual(
    Array.from({ length: 12 }, (_, i) => weightedSpecs(i + 1, files, { 'known.spec.ts': 100 }, 12))
      .flat()
      .sort(),
    files.sort()
  );
  assert.deepEqual(shardArguments(['--weighted-shard=4/12', '--headed'], dir), [
    '--test-list',
    path.join(dir, 'desktop-shard.txt'),
    '--headed'
  ]);
  assert.throws(() => shardArguments(['--weighted-shard=1/257'], dir), /1 to 256/);
});

test('release shards reserve two worker lanes for heavyweight indivisible units and cover the inventory', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desktop-release-shards-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const list = (args) =>
    execFileSync(
      process.execPath,
      [require.resolve('@playwright/test/cli'), 'test', '--list', '--reporter=list', ...args],
      { cwd: desktop, encoding: 'utf8' }
    )
      .split('\n')
      .filter((line) => line.trim().startsWith('[electron]'));
  const all = list([]);
  assert.equal(RELEASE_MACOS_SHARDS, 5);
  const loads = [];
  const assignments = Array.from({ length: RELEASE_MACOS_SHARDS }, (_, index) => {
    const shard = index + 1;
    const cases = weightedCases(shard, all, MACOS_RELEASE_TEST_WEIGHTS, RELEASE_MACOS_SHARDS);
    loads.push(cases.reduce((sum, testCase) => sum + MACOS_RELEASE_TEST_WEIGHTS[caseKey(testCase)], 0));
    return cases;
  });
  const union = assignments.flat();
  assert.equal(new Set(union).size, union.length);
  assert.deepEqual(union.sort(), all.sort());
  assert.deepEqual(MACOS_RELEASE_SHARD_CAPACITY_RATIOS, [1, 1, 2, 2, 2]);
  assert.ok(Math.max(...loads.slice(2)) / Math.min(...loads.slice(2)) < 1.05);
  assert.ok(Math.max(...loads.slice(0, 2)) < Math.min(...loads.slice(2)) * 0.6);
  const protectedUnits = [
    'part-cuts-lifecycle.spec.ts › part cuts editing lifecycle › complete custom-cut author, edit, delete, and draft-history matrix › qualifies rectangular operations through real Part Cuts controls',
    'release-joinery-authoring.spec.ts'
  ];
  for (const protectedUnit of protectedUnits) {
    assert.equal(
      assignments.filter((cases) =>
        cases.some((testCase) =>
          protectedUnit.endsWith('.spec.ts')
            ? testCase.includes(`› ${protectedUnit}:`)
            : caseKey(testCase) === protectedUnit
        )
      ).length,
      1
    );
    assert.ok(
      assignments
        .slice(0, 2)
        .some((cases) =>
          cases.some((testCase) =>
            protectedUnit.endsWith('.spec.ts')
              ? testCase.includes(`› ${protectedUnit}:`)
              : caseKey(testCase) === protectedUnit
          )
        )
    );
  }
  for (const serialSpec of MACOS_SERIAL_SPECS) {
    assert.equal(
      assignments.filter((cases) => cases.some((testCase) => testCase.includes(`› ${serialSpec}:`))).length,
      1
    );
  }
  const unknown = '[electron] › future-hosted.spec.ts:1:1 › future hosted case';
  assert.equal(
    Array.from({ length: RELEASE_MACOS_SHARDS }, (_, index) =>
      weightedCases(index + 1, [...all, unknown], MACOS_RELEASE_TEST_WEIGHTS, RELEASE_MACOS_SHARDS)
    )
      .flat()
      .filter((testCase) => testCase === unknown).length,
    1
  );
  const cliUnion = Array.from({ length: RELEASE_MACOS_SHARDS }, (_, index) =>
    list(shardArguments([`--weighted-macos-shard=${index + 1}/${RELEASE_MACOS_SHARDS}`], dir))
  ).flat();
  assert.deepEqual(cliUnion.sort(), all.sort());
  assert.throws(() => shardArguments(['--weighted-macos-shard=6/5'], dir), /Invalid weighted shard/);
  t.diagnostic(`predicted hosted test milliseconds ${loads.join('/')}`);
});

test('discovers both TypeScript spec extensions accepted by the Electron project', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desktop-new-specs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['legacy.spec.ts', 'new.spec.tsx', 'helper.ts']) writeFileSync(path.join(dir, file), '');
  assert.deepEqual(discoverSpecs(dir).sort(), ['legacy.spec.ts', 'new.spec.tsx']);
});

test('generates stable nested case keys from a successful single-attempt report', () => {
  assert.deepEqual(
    reportTestWeights({
      suites: [
        {
          title: 'sample.spec.ts',
          specs: [],
          suites: [
            {
              title: 'nested workflow',
              specs: [
                {
                  file: 'sample.spec.ts',
                  title: 'does the work',
                  tests: [{ expectedStatus: 'passed', results: [{ status: 'passed', duration: 1234 }] }]
                }
              ]
            }
          ]
        }
      ]
    }),
    { 'sample.spec.ts › nested workflow › does the work': 1234 }
  );
});

test('every declared serial Playwright spec remains an indivisible macOS shard unit', () => {
  const declared = discoverSpecs()
    .filter((file) => {
      const source = readFileSync(path.join(desktop, 'tests/e2e', file), 'utf8');
      return (
        source.includes('test.describe.serial') || /test\.describe\.configure\(\{\s*mode:\s*['"]serial['"]/.test(source)
      );
    })
    .sort();
  assert.deepEqual([...MACOS_SERIAL_SPECS].sort(), declared);
});
