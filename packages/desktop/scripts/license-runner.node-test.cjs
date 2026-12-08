const { test } = require('node:test');
const assert = require('node:assert/strict');
const { exercise } = require('./license-runner-test-harness.cjs');

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`${signal} during pre-child startup prevents database/service/build/test startup`, async () => {
    const result = await exercise({ cancellation: 'pre-child', signal });
    assert.equal(
      result.commands.some(({ command, args }) => command === 'pg_ctl' && args.includes('start')),
      false
    );
    assert.equal(
      result.commands.some(({ command }) => command === 'fixture-service'),
      false
    );
    assert.notEqual(result.code, 0);
    assert.equal(result.removed, true);
    assert.equal(result.thrown, undefined);
  });

  test(`${signal} during fixture child startup terminates it and prevents build/tests`, async () => {
    const result = await exercise({ cancellation: 'child-startup', signal });
    assert.equal(
      result.commands.some(
        ({ args }) => args.includes('build') || args.includes(require.resolve('@playwright/test/cli'))
      ),
      false
    );
    assert.notEqual(result.code, 0);
    assert.equal(
      result.children.some((child) => child.kills > 0),
      true
    );
    assert.equal(result.removed, true);
    assert.equal(result.thrown, undefined);
  });
}

test('a failed/crashed database stop still removes private material and reports a nonzero result', async () => {
  const result = await exercise({ failedStop: true });
  assert.equal(result.removed, true);
  assert.notEqual(result.code, 0);
  assert.equal(
    result.errors.some((message) => /cleanup/i.test(message)),
    true
  );
  assert.equal(result.thrown, undefined);
});

test('cancellation during a build child prevents Playwright from starting', async () => {
  const result = await exercise({ cancellation: 'build' });
  assert.equal(
    result.commands.some(({ args }) => args.includes(require.resolve('@playwright/test/cli'))),
    false
  );
  assert.notEqual(result.code, 0);
  assert.equal(result.removed, true);
  assert.equal(result.thrown, undefined);
});

test('child and database cleanup failures are both reported and cannot skip private material removal', async () => {
  const result = await exercise({ failedChildStop: true, failedStop: true });
  assert.equal(result.removed, true);
  assert.notEqual(result.code, 0);
  assert.match(result.errors.join('\n'), /child termination/);
  assert.match(result.errors.join('\n'), /database stop/);
  assert.equal(result.thrown, undefined);
});

test('a child termination error event is reported while remaining cleanup still runs', async () => {
  const result = await exercise({ failedChildStop: 'error', failedStop: true });
  assert.equal(result.removed, true);
  assert.notEqual(result.code, 0);
  assert.match(result.errors.join('\n'), /child termination/);
  assert.match(result.errors.join('\n'), /database stop/);
  assert.equal(result.thrown, undefined);
});

test('an uncancelled successful run exits zero and removes its temporary material', async () => {
  const result = await exercise();
  assert.equal(result.code, 0);
  assert.equal(result.removed, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.thrown, undefined);
});

test('the E2E runner enforces the Electron isolation inventory before launching Playwright', async () => {
  const result = await exercise();
  const policy = result.commands.findIndex(
    ({ args }) => args.includes('--test') && args.some((arg) => arg.endsWith('electron-isolation-policy.test.ts'))
  );
  const playwright = result.commands.findIndex(({ args }) => args.includes(require.resolve('@playwright/test/cli')));
  assert.ok(policy >= 0 && policy < playwright);
});
