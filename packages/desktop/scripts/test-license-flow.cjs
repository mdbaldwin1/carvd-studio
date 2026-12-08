#!/usr/bin/env node
// Disposable HTTPS + real Nest/Postgres migration qualification. No live services.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { shardArguments } = require('./desktop-shard.cjs');
const desktop = path.resolve(__dirname, '..');
const root = path.resolve(desktop, '../..');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-license-e2e-'));
let service;
let databaseStarted = false;
let activeTests;
let cancelledSignal;
let terminationFailed = false;
let resolveCancellation;
const cancellation = new Promise((resolve) => {
  resolveCancellation = resolve;
});
const children = new Set();
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    cancelledSignal ??= signal;
    process.exitCode = cancelledSignal === 'SIGINT' ? 130 : 143;
    resolveCancellation();
    for (const record of children) {
      record.stopping = true;
      try {
        record.child.kill('SIGTERM');
      } catch {
        terminationFailed = true;
      }
    }
  });
function checkCancellation() {
  if (cancelledSignal) throw new Error(`Local license fixture cancelled by ${cancelledSignal}`);
}
async function waitForWork(promise) {
  checkCancellation();
  const result = await Promise.race([promise, cancellation]);
  checkCancellation();
  return result;
}
function startChild(command, args, options) {
  checkCancellation();
  const child = spawn(command, args, options);
  const record = { child };
  record.completion = new Promise((resolve) => {
    const finish = (result) => {
      children.delete(record);
      resolve(result);
    };
    child.once('exit', (code) => finish({ code }));
    child.once('error', () => {
      if (record.stopping) terminationFailed = true;
      finish({ error: true });
    });
  });
  children.add(record);
  checkCancellation();
  return record;
}
async function run(command, args, options = {}) {
  const record = startChild(command, args, { cwd: desktop, stdio: 'inherit', ...options });
  const result = await waitForWork(record.completion);
  if (result.error || result.code !== 0) throw new Error(`Local fixture step failed: ${command}`);
}
function quiet(command, args) {
  return run(command, args, { stdio: 'ignore' });
}
async function stopChild(record) {
  if (!children.has(record)) return;
  record.stopping = true;
  record.child.kill('SIGTERM');
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), 5000);
  });
  try {
    const result = await Promise.race([record.completion, timeout]);
    if (result === 'timeout') {
      record.child.kill('SIGKILL');
      throw new Error('Child did not stop within cleanup deadline');
    }
    if (result.error) throw new Error('Child termination failed');
  } finally {
    clearTimeout(timer);
  }
}
async function cleanup() {
  const failures = [];
  for (const record of [...children]) {
    try {
      await stopChild(record);
    } catch {
      failures.push('child termination');
    }
  }
  if (terminationFailed && !failures.includes('child termination')) failures.push('child termination');
  try {
    if (databaseStarted) {
      const result = spawnSync(
        'pg_ctl',
        ['-D', path.join(directory, 'postgres'), '-w', '-t', '10', 'stop', '-m', 'fast'],
        {
          cwd: desktop,
          stdio: 'pipe',
          timeout: 15000
        }
      );
      if (result.status !== 0) throw new Error('Database stop failed');
    }
  } catch {
    failures.push('database stop');
  }
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch {
    failures.push('temporary material removal');
  }
  if (failures.length) {
    console.error(`Local fixture cleanup failed: ${failures.join(', ')}.`);
    process.exitCode = process.exitCode || 1;
  }
}
async function freePort() {
  checkCancellation();
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  checkCancellation();
  return port;
}
async function main() {
  checkCancellation();
  const data = path.join(directory, 'postgres');
  const caKey = path.join(directory, 'ca-key.pem');
  const ca = path.join(directory, 'ca.pem');
  const tlsKey = path.join(directory, 'tls-key.pem');
  const csr = path.join(directory, 'tls.csr');
  const cert = path.join(directory, 'tls.pem');
  await quiet('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    caKey,
    '-out',
    ca,
    '-days',
    '2',
    '-subj',
    '/CN=Carvd disposable E2E CA'
  ]);
  await quiet('openssl', [
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    tlsKey,
    '-out',
    csr,
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1'
  ]);
  await quiet('openssl', [
    'x509',
    '-req',
    '-in',
    csr,
    '-CA',
    ca,
    '-CAkey',
    caKey,
    '-CAcreateserial',
    '-out',
    cert,
    '-days',
    '2',
    '-copy_extensions',
    'copy'
  ]);
  const username = os.userInfo().username;
  await quiet('initdb', ['-D', data, '-A', 'trust', '-U', username, '--no-locale', '--encoding=UTF8']);
  const port = await waitForWork(freePort());
  checkCancellation();
  // A cancelled/failed pg_ctl start may already have launched the daemon.
  databaseStarted = true;
  await quiet('pg_ctl', [
    '-D',
    data,
    '-l',
    path.join(directory, 'postgres.log'),
    '-o',
    `-h 127.0.0.1 -p ${port}${process.platform === 'win32' ? '' : ` -k "${directory}"`}`,
    '-w',
    'start'
  ]);
  const databaseUrl = `postgresql://${encodeURIComponent(os.userInfo().username)}@127.0.0.1:${port}/carvd_license_e2e_test?sslmode=disable`;
  await quiet('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', username, 'carvd_license_e2e_test']);
  // Execute committed schema unchanged; the production migrator uses remote Neon TLS.
  for (const migration of fs
    .readdirSync(path.join(root, 'packages/api/drizzle'))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    await quiet('psql', [
      databaseUrl,
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      path.join(root, 'packages/api/drizzle', migration)
    ]);
  checkCancellation();
  const pair = generateKeyPairSync('ed25519');
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    TEST_DATABASE_URL: databaseUrl,
    LICENSE_KEY_HMAC_PEPPER: 'synthetic-e2e-key-pepper',
    DEVICE_ID_HMAC_PEPPER: 'synthetic-e2e-device-pepper',
    LICENSE_SIGNING_KEY_ID: 'carvd-e2e-ephemeral',
    LICENSE_SIGNING_PRIVATE_KEY: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    CARVD_E2E_TLS_KEY: tlsKey,
    CARVD_E2E_TLS_CERT: cert,
    NODE_EXTRA_CA_CERTS: ca,
    TSX_TSCONFIG_PATH: path.join(root, 'packages/api/tsconfig.json')
  };
  service = startChild(
    process.execPath,
    [
      '--import',
      pathToFileURL(require.resolve('tsx')).href,
      path.join(root, 'packages/api/test/e2e/license-service.ts')
    ],
    { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }
  );
  let readinessTimer;
  let ready;
  try {
    ready = await waitForWork(
      Promise.race([
        once(service.child, 'message').then(([message]) => message),
        service.completion.then(() => {
          throw new Error('Local license fixture exited before readiness');
        }),
        new Promise((_, reject) => {
          readinessTimer = setTimeout(() => reject(new Error('Local license fixture readiness timeout')), 30000);
          readinessTimer.unref();
        })
      ])
    );
  } finally {
    clearTimeout(readinessTimer);
  }
  const testEnv = {
    ...process.env,
    NODE_EXTRA_CA_CERTS: ca,
    CARVD_E2E_LICENSE_URL: ready.url,
    CARVD_LICENSE_E2E_BUILD: '1',
    CARVD_E2E_LICENSE_PUBLIC_KEY: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    MAIN_VITE_ANALYTICS_E2E: '1',
    PRELOAD_VITE_ANALYTICS_E2E: '1'
  };
  await run(process.execPath, [
    '--test',
    path.join(__dirname, 'license-e2e-build.node-test.cjs'),
    path.join(__dirname, 'license-runner.node-test.cjs'),
    path.join(desktop, 'tests/e2e/helpers/electron-isolation-policy.test.ts')
  ]);
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Start this runner with npm run test:e2e or npm run test:license');
  await run(process.execPath, [npmCli, 'run', 'build'], { env: testEnv });
  // Electron installs its binary on first require. Finish that once before
  // concurrent Playwright workers can race to extract the same distribution.
  await run(process.execPath, [require.resolve('electron')], { env: testEnv });
  activeTests = startChild(
    process.execPath,
    [require.resolve('@playwright/test/cli'), 'test', ...shardArguments(process.argv.slice(2), directory)],
    { cwd: desktop, env: testEnv, stdio: 'inherit' }
  );
  const result = await waitForWork(activeTests.completion);
  process.exitCode = result.error ? 1 : (result.code ?? 1);
}
main()
  .catch((error) => {
    console.error(error.message);
    if (!cancelledSignal) process.exitCode = 1;
  })
  .finally(cleanup);
