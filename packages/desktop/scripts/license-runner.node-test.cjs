const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const script = path.join(__dirname, 'test-license-flow.cjs');

// Keep filesystem cleanup real; replace only OS processes and port allocation.
async function exercise({ cancellation, signal = 'SIGTERM', failedStop = false, failedChildStop = false } = {}) {
  const signals = Object.assign(new EventEmitter(), {
    env: { npm_execpath: '/synthetic/npm-cli.js' },
    execPath: process.execPath,
    argv: [process.execPath, script],
    platform: process.platform,
    exitCode: 0
  });
  const commands = [];
  const children = [];
  const errors = [];
  let directory;
  let thrown;
  const processCommand = (command, args) => {
    commands.push({ command, args });
    const keyOutput = args.indexOf('-keyout');
    if (keyOutput >= 0) fs.writeFileSync(args[keyOutput + 1], 'synthetic private test material');
    if (cancellation === 'build' && args.includes('build')) signals.emit(signal);
    return command === 'pg_ctl' && args.includes('stop') && failedStop ? 1 : 0;
  };
  const spawn = (command, args, options) => {
    const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kills: 0 });
    children.push(child);
    const finish = (code, cause) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.exitCode = code;
      child.signalCode = cause ?? null;
      child.emit('exit', code, cause);
    };
    child.kill = (cause) => {
      child.kills += 1;
      if (failedChildStop === 'error' && options.stdio.includes('ipc')) {
        child.emit('error', new Error('Synthetic termination error event'));
        return false;
      }
      if (failedChildStop && options.stdio.includes('ipc')) throw new Error('Synthetic child termination failure');
      setImmediate(() => finish(null, cause));
      return true;
    };
    if (options.stdio.includes('ipc')) {
      commands.push({ command: 'fixture-service', args: [] });
      queueMicrotask(() => {
        if (cancellation === 'child-startup') signals.emit(signal);
        child.emit('message', { url: 'https://127.0.0.1:34443/v1' });
      });
    } else {
      const code = processCommand(command, args);
      queueMicrotask(() => finish(code));
    }
    return child;
  };
  const requireFixture = (name) => {
    if (name === 'node:fs')
      return {
        ...fs,
        mkdtempSync(prefix) {
          directory = fs.mkdtempSync(prefix);
          return directory;
        }
      };
    if (name === 'node:child_process')
      return {
        spawn,
        spawnSync(command, args) {
          return { status: processCommand(command, args) };
        }
      };
    if (name === 'node:net')
      return {
        createServer() {
          return {
            listen(_port, _host, callback) {
              queueMicrotask(() => {
                if (cancellation === 'pre-child') signals.emit(signal);
                callback();
              });
            },
            address() {
              return { port: 34444 };
            },
            close(callback) {
              queueMicrotask(callback);
            }
          };
        }
      };
    return require(name);
  };
  requireFixture.resolve = require.resolve;
  try {
    await vm.runInNewContext(
      fs.readFileSync(script, 'utf8'),
      {
        require: requireFixture,
        __dirname,
        process: signals,
        Buffer,
        console: { error: (message) => errors.push(message) },
        setTimeout,
        clearTimeout,
        setImmediate,
        clearImmediate
      },
      { filename: script }
    );
  } catch (error) {
    thrown = error;
  }
  const removed = !fs.existsSync(directory);
  // Failed RED assertions must not leave their synthetic material behind.
  fs.rmSync(directory, { recursive: true, force: true });
  return { code: signals.exitCode, commands, children, errors, removed, thrown };
}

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
      result.commands.some(({ args }) => args.includes('build') || args.includes('playwright')),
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
    result.commands.some(({ args }) => args.includes('playwright')),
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
