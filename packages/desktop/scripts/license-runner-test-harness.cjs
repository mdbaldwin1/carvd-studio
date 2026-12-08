const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const script = path.join(__dirname, 'test-license-flow.cjs');

// Keep filesystem cleanup real; replace only OS processes and port allocation.
async function exercise({
  cancellation,
  signal = 'SIGTERM',
  failedStop = false,
  failedChildStop = false,
  args = [],
  env = {}
} = {}) {
  const signals = Object.assign(new EventEmitter(), {
    env: { npm_execpath: '/synthetic/npm-cli.js', ...env },
    execPath: process.execPath,
    argv: [process.execPath, script, ...args],
    platform: process.platform,
    exitCode: 0
  });
  const commands = [];
  const children = [];
  const errors = [];
  let directory;
  let thrown;
  const processCommand = (command, args, env) => {
    commands.push({ command, args, env });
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
      const code = processCommand(command, args, options.env);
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

module.exports = { exercise };
