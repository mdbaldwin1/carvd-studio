const { globSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const weights = require('./desktop-shard-weights.json');
const MACOS_RELEASE_WEIGHTS = require('./desktop-shard-macos-weights.json');
const desktop = path.resolve(__dirname, '..');
const RELEASE_MACOS_SHARDS = 5;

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
      weightedSpecs(Number(match[1]), undefined, isMacos ? MACOS_RELEASE_WEIGHTS : undefined, Number(match[2])).join(
        '\n'
      ) + '\n'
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

module.exports = { MACOS_RELEASE_WEIGHTS, RELEASE_MACOS_SHARDS, discoverSpecs, weightedSpecs, shardArguments };
if (require.main === module) {
  if (process.argv[2] === '--weights')
    console.log(JSON.stringify(reportWeights(JSON.parse(readFileSync(process.argv[3], 'utf8'))), null, 2));
  else console.log(weightedSpecs(Number(process.argv[2])).join('\n'));
}
