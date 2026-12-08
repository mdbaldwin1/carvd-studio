const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { discoverSpecs, weightedSpecs, shardArguments } = require('./desktop-shard.cjs');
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
test('new specs receive a shard before they have hosted timings and custom counts retain Playwright partitioning', () => {
  const files = ['new.spec.ts', 'known.spec.ts'];
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => weightedSpecs(i + 1, files, { 'known.spec.ts': 100 }))
      .flat()
      .sort(),
    files.sort()
  );
  assert.deepEqual(shardArguments(['--weighted-shard=4/8', '--headed'], '/unused'), ['--shard=4/8', '--headed']);
});

test('discovers both TypeScript spec extensions accepted by the Electron project', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desktop-new-specs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['legacy.spec.ts', 'new.spec.tsx', 'helper.ts']) writeFileSync(path.join(dir, file), '');
  assert.deepEqual(discoverSpecs(dir).sort(), ['legacy.spec.ts', 'new.spec.tsx']);
});
