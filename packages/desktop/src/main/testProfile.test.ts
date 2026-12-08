import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import * as profiles from './testProfile';

let profile: string;
const token = randomUUID();
beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'carvd-harness-unit-'));
  writeFileSync(join(profile, '.reusable-e2e'), token);
});
afterEach(() => rmSync(profile, { recursive: true, force: true }));

function options() {
  return { isPackaged: false, argv: ['--test-mode', '--user-data-dir=' + profile], getProfile: () => profile, token };
}

it('registers only in an unpackaged test runtime with the matching private profile', () => {
  const register = vi.fn();
  for (const overrides of [
    { isPackaged: true },
    { argv: [] },
    { argv: ['--test-mode'] },
    { token: undefined },
    { token: randomUUID() },
    { getProfile: () => tmpdir() }
  ]) {
    expect(profiles.registerTestProfileReset({ ...options(), ...overrides }, register)).toBe(false);
  }
  expect(register).not.toHaveBeenCalled();
  expect(profiles.registerTestProfileReset(options(), register)).toBe(true);
  expect(register).toHaveBeenCalledTimes(1);
});

it('revalidates ownership before every cleanup, including after profile replacement', () => {
  const register = vi.fn();
  expect(profiles.registerTestProfileReset(options(), register)).toBe(true);
  const authorize = register.mock.calls[0][0];
  expect(authorize()).toBe(profiles.assertTestProfile(profile));
  writeFileSync(join(profile, '.reusable-e2e'), randomUUID());
  expect(() => authorize()).toThrow(/profile/i);
});
