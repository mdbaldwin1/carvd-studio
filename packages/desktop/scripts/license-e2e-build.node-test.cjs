const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { exercise } = require('./license-runner-test-harness.cjs');
const { licenseE2EBuild } = require('./license-e2e-build.cjs');

test('ordinary builds ignore fixture trust inputs and endpoint', () => {
  assert.equal(
    licenseE2EBuild({ CARVD_E2E_LICENSE_PUBLIC_KEY: 'invalid', CARVD_E2E_LICENSE_URL: 'http://bad' }),
    undefined
  );
});

test('explicit E2E builds reject malformed trust or a non-loopback HTTPS endpoint', () => {
  assert.throws(() => licenseE2EBuild({ CARVD_LICENSE_E2E_BUILD: '1' }));
  const publicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  const env = {
    CARVD_LICENSE_E2E_BUILD: '1',
    CARVD_E2E_LICENSE_PUBLIC_KEY: publicKey,
    CARVD_E2E_LICENSE_URL: 'https://127.0.0.1:34443/v1'
  };
  assert.equal(licenseE2EBuild(env).publicKey, publicKey);
  assert.throws(() => licenseE2EBuild({ ...env, CARVD_E2E_LICENSE_URL: 'https://example.com/v1' }));
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' });
  assert.throws(() => licenseE2EBuild({ ...env, CARVD_E2E_LICENSE_PUBLIC_KEY: rsa }));
  const privateKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => licenseE2EBuild({ ...env, CARVD_E2E_LICENSE_PUBLIC_KEY: privateKey }));
});

for (const [index, mode] of [
  [1, '--headed'],
  [2, '--debug']
]) {
  test(`the installed Playwright runner receives shard ${index}, its independent outputs and ${mode}`, async () => {
    const args = [mode, `--shard=${index}/4`, '--reporter=line,blob', '--output', `test-results/shard-${index}`];
    const blobDir = `blob-report/shard-${index}`;
    const result = await exercise({ args, env: { PLAYWRIGHT_BLOB_OUTPUT_DIR: blobDir } });
    assert.equal(result.code, 0, result.errors.join('\n'));
    const command = result.commands.find(({ args }) => args.includes('test') && args.includes(mode));
    assert.ok(command);
    assert.deepEqual(Array.from(command.args), [require.resolve('@playwright/test/cli'), 'test', ...args]);
    assert.equal(command.env.PLAYWRIGHT_BLOB_OUTPUT_DIR, blobDir);
    assert.equal(result.removed, true);
  });
}

test('prepares the installed Electron runtime before concurrent Playwright workers can download it', async () => {
  const result = await exercise();
  const prepare = result.commands.findIndex(({ args }) => args.includes(require.resolve('electron')));
  const playwright = result.commands.findIndex(({ args }) => args.includes(require.resolve('@playwright/test/cli')));
  assert.ok(prepare >= 0 && prepare < playwright);
});
