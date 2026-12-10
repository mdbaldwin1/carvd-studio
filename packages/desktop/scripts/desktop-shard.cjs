const { globSync, readFileSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const weights = require('./desktop-shard-weights.json');
const MACOS_RELEASE_TEST_WEIGHTS = require('./desktop-shard-macos-test-weights.json');
const desktop = path.resolve(__dirname, '..');
const RELEASE_MACOS_SHARDS = 5;
// Every release shard has two workers. Long Part Cuts lifecycle families are
// individual cases, so no shard needs a protected single-worker lane.
const MACOS_RELEASE_SHARD_CAPACITY_RATIOS = [1, 1, 1, 1, 1];
const MACOS_SERIAL_SPECS = new Set(['analytics.spec.ts']);
// Release authoring declares two independent named serial describes. Preserve
// each lane atomically while allowing the lanes to run on separate runners.
const MACOS_SERIAL_LANES = new Map([['release-joinery-authoring.spec.ts', ['authoring lane 1', 'authoring lane 2']]]);
let discoveredCases;

function discoverSpecs(directory = path.join(desktop, 'tests/e2e')) {
  return globSync('**/*.spec.{ts,tsx}', { cwd: directory });
}

function weightedSpecs(index, files = discoverSpecs(), costs = weights, count = 6) {
  if (!Number.isInteger(count) || count < 1 || count > 256) throw new Error('Expected a shard count from 1 to 256');
  if (!Number.isInteger(index) || index < 1 || index > count) throw new Error(`Expected shard 1 to ${count}`);
  const known = Object.values(costs).sort((a, b) => a - b);
  const weight = (file) => costs[file] ?? known[Math.floor(known.length / 2)] ?? 1;
  const bins = Array.from({ length: count }, () => ({ cost: 0, files: [] }));
  const ordered = files
    .map((file) => file.split(path.sep).join('/'))
    .sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
  for (const file of ordered) {
    const lightest = bins.reduce((best, bin) => (bin.cost < best.cost ? bin : best));
    lightest.files.push(file);
    lightest.cost += weight(file);
  }
  return bins[index - 1].files;
}

function discoverCases() {
  if (discoveredCases) return discoveredCases;
  discoveredCases = execFileSync(
    process.execPath,
    [require.resolve('@playwright/test/cli'), 'test', '--list', '--reporter=list'],
    { cwd: desktop, encoding: 'utf8' }
  )
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\[[^\]]+\]\s+›\s+/.test(line));
  return discoveredCases;
}

function caseParts(testCase) {
  const match = /^\[[^\]]+\]\s+›\s+(.+?):\d+:\d+\s+›\s+(.+)$/.exec(testCase.trim());
  if (!match) throw new Error(`Invalid Playwright case: ${testCase}`);
  return { file: match[1], title: match[2] };
}

function caseKey(testCase) {
  const { file, title } = caseParts(testCase);
  return `${file} › ${title}`;
}

function weightedCases(
  index,
  cases = discoverCases(),
  costs = MACOS_RELEASE_TEST_WEIGHTS,
  count = RELEASE_MACOS_SHARDS
) {
  if (!Number.isInteger(count) || count < 1 || count > 256) throw new Error('Expected a shard count from 1 to 256');
  if (!Number.isInteger(index) || index < 1 || index > count) throw new Error(`Expected shard 1 to ${count}`);
  const known = Object.values(costs).sort((a, b) => a - b);
  const defaultWeight = known[Math.floor(known.length / 2)] ?? 1;
  const weight = (testCase) => costs[caseKey(testCase)] ?? defaultWeight;
  const serial = new Map();
  const serialLanes = new Map();
  const units = [];
  for (const testCase of cases) {
    const file = caseParts(testCase).file;
    if (MACOS_SERIAL_SPECS.has(file)) {
      if (!serial.has(file)) serial.set(file, []);
      serial.get(file).push(testCase);
    } else if (MACOS_SERIAL_LANES.has(file)) {
      if (!serialLanes.has(file))
        serialLanes.set(file, new Map(MACOS_SERIAL_LANES.get(file).map((laneName) => [laneName, []])));
      const lanes = serialLanes.get(file);
      const matches = [...lanes].filter(([laneName]) => caseKey(testCase).includes(`› ${laneName} ›`));
      if (matches.length !== 1) throw new Error(`Expected one declared serial lane for ${caseKey(testCase)}`);
      matches[0][1].push(testCase);
    } else units.push([testCase]);
  }
  units.push(...serial.values());
  for (const lanes of serialLanes.values()) {
    for (const [laneName, laneCases] of lanes) {
      if (laneCases.length === 0) throw new Error(`Declared serial lane has no cases: ${laneName}`);
      units.push(laneCases);
    }
  }
  units.sort(
    (a, b) =>
      b.reduce((sum, testCase) => sum + weight(testCase), 0) - a.reduce((sum, testCase) => sum + weight(testCase), 0) ||
      caseKey(a[0]).localeCompare(caseKey(b[0]))
  );
  const capacities =
    count === RELEASE_MACOS_SHARDS ? MACOS_RELEASE_SHARD_CAPACITY_RATIOS : Array.from({ length: count }, () => 1);
  const bins = Array.from({ length: count }, (_, binIndex) => ({
    capacity: capacities[binIndex],
    cost: 0,
    cases: []
  }));
  for (const unit of units) {
    const lightest = bins.reduce((best, bin) => (bin.cost / bin.capacity < best.cost / best.capacity ? bin : best));
    lightest.cases.push(...unit);
    lightest.cost += unit.reduce((sum, testCase) => sum + weight(testCase), 0);
  }
  return bins[index - 1].cases;
}

function shardArguments(args, directory) {
  return args.flatMap((arg) => {
    const isMacos = arg.startsWith('--weighted-macos-shard=');
    const prefix = isMacos ? '--weighted-macos-shard=' : '--weighted-shard=';
    if (!arg.startsWith(prefix)) return [arg];
    const spec = arg.slice(prefix.length);
    const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(spec);
    if (!match || Number(match[1]) > Number(match[2])) throw new Error('Invalid weighted shard index/count');
    const list = path.join(directory, 'desktop-shard.txt');
    writeFileSync(
      list,
      (isMacos
        ? weightedCases(Number(match[1]), undefined, undefined, Number(match[2]))
        : weightedSpecs(Number(match[1]), undefined, undefined, Number(match[2]))
      ).join('\n') + '\n'
    );
    return ['--test-list', list];
  });
}

function reportWeights(report) {
  const result = {};
  function collect(suite) {
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        if (test.results.length !== 1 || test.results[0].status !== test.expectedStatus)
          throw new Error('Use a complete successful single-attempt desktop report');
        result[spec.file] = (result[spec.file] ?? 0) + test.results[0].duration;
      }
    }
    for (const child of suite.suites ?? []) collect(child);
  }
  for (const suite of report.suites) collect(suite);
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

function reportTestWeights(report) {
  const result = {};
  function collect(suite, parents = []) {
    const nextParents = /\.spec\.[cm]?[jt]sx?$/.test(suite.title ?? '')
      ? parents
      : [...parents, suite.title].filter(Boolean);
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        if (test.results.length !== 1 || test.results[0].status !== test.expectedStatus)
          throw new Error('Use a complete successful single-attempt desktop report');
        const key = `${spec.file} › ${[...nextParents, spec.title].join(' › ')}`;
        if (result[key] !== undefined) throw new Error(`Duplicate desktop test key: ${key}`);
        result[key] = test.results[0].duration;
      }
    }
    for (const child of suite.suites ?? []) collect(child, nextParents);
  }
  for (const suite of report.suites) collect(suite);
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

module.exports = {
  MACOS_RELEASE_TEST_WEIGHTS,
  MACOS_RELEASE_SHARD_CAPACITY_RATIOS,
  MACOS_SERIAL_LANES,
  MACOS_SERIAL_SPECS,
  RELEASE_MACOS_SHARDS,
  caseKey,
  discoverCases,
  discoverSpecs,
  weightedCases,
  weightedSpecs,
  shardArguments,
  reportTestWeights
};
if (require.main === module) {
  if (process.argv[2] === '--weights')
    console.log(JSON.stringify(reportWeights(JSON.parse(readFileSync(process.argv[3], 'utf8'))), null, 2));
  else if (process.argv[2] === '--test-weights')
    console.log(JSON.stringify(reportTestWeights(JSON.parse(readFileSync(process.argv[3], 'utf8'))), null, 2));
  else console.log(weightedSpecs(Number(process.argv[2])).join('\n'));
}
