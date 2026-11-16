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
const desktop = path.resolve(__dirname, '..');
const root = path.resolve(desktop, '../..');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'carvd-license-e2e-'));
let service;
let databaseStarted = false;
let activeTests;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    activeTests?.kill('SIGTERM');
    service?.kill('SIGTERM');
  });
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: desktop, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`Local fixture step failed: ${command}`);
}
function quiet(command, args) {
  run(command, args, { stdio: 'pipe' });
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function main() {
  const data = path.join(directory, 'postgres');
  const caKey = path.join(directory, 'ca-key.pem');
  const ca = path.join(directory, 'ca.pem');
  const tlsKey = path.join(directory, 'tls-key.pem');
  const csr = path.join(directory, 'tls.csr');
  const cert = path.join(directory, 'tls.pem');
  quiet('openssl', [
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
  quiet('openssl', [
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
  quiet('openssl', [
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
  quiet('initdb', ['-D', data, '-A', 'trust', '-U', username, '--no-locale', '--encoding=UTF8']);
  const port = await freePort();
  quiet('pg_ctl', [
    '-D',
    data,
    '-l',
    path.join(directory, 'postgres.log'),
    '-o',
    `-h 127.0.0.1 -p ${port}${process.platform === 'win32' ? '' : ` -k "${directory}"`}`,
    '-w',
    'start'
  ]);
  databaseStarted = true;
  const databaseUrl = `postgresql://${encodeURIComponent(os.userInfo().username)}@127.0.0.1:${port}/carvd_license_e2e_test?sslmode=disable`;
  quiet('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', username, 'carvd_license_e2e_test']);
  // Execute committed schema unchanged; the production migrator uses remote Neon TLS.
  for (const migration of fs
    .readdirSync(path.join(root, 'packages/api/drizzle'))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    quiet('psql', [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', path.join(root, 'packages/api/drizzle', migration)]);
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
  service = spawn(
    process.execPath,
    [
      '--import',
      pathToFileURL(require.resolve('tsx')).href,
      path.join(root, 'packages/api/test/e2e/license-service.ts')
    ],
    { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }
  );
  const ready = await Promise.race([
    once(service, 'message').then(([message]) => message),
    once(service, 'exit').then(() => {
      throw new Error('Local license fixture exited before readiness');
    }),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Local license fixture readiness timeout')), 30000).unref();
    })
  ]);
  const testEnv = {
    ...process.env,
    NODE_EXTRA_CA_CERTS: ca,
    CARVD_E2E_LICENSE_URL: ready.url,
    CARVD_LICENSE_E2E_BUILD: '1',
    CARVD_E2E_LICENSE_PUBLIC_KEY: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    MAIN_VITE_ANALYTICS_E2E: '1',
    PRELOAD_VITE_ANALYTICS_E2E: '1'
  };
  run(process.execPath, ['--test', path.join(__dirname, 'license-e2e-build.node-test.cjs')]);
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Start this runner with npm run test:e2e or npm run test:license');
  run(process.execPath, [npmCli, 'run', 'build'], { env: testEnv });
  activeTests = spawn(
    process.execPath,
    [path.join(path.dirname(npmCli), 'npx-cli.js'), 'playwright', 'test', ...process.argv.slice(2)],
    { cwd: desktop, env: testEnv, stdio: 'inherit' }
  );
  const [code] = await once(activeTests, 'exit');
  process.exitCode = code ?? 1;
}
main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (service && service.exitCode === null && service.signalCode === null) {
      service.kill('SIGTERM');
      await once(service, 'exit');
    }
    if (databaseStarted) quiet('pg_ctl', ['-D', path.join(directory, 'postgres'), '-w', 'stop', '-m', 'fast']);
    fs.rmSync(directory, { recursive: true });
  });
