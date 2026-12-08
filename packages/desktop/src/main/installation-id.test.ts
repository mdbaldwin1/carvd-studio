import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from 'electron';

const persisted = vi.hoisted(() => new Map<string, unknown>());
vi.mock('electron-store', () => ({
  default: class {
    get(key: string) {
      return persisted.get(key);
    }
    set(key: string, value: unknown) {
      persisted.set(key, value);
    }
  }
}));

describe('random licensing installation identity', () => {
  beforeEach(() => {
    persisted.clear();
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('persists a random UUID across module restarts without reading a path or hardware identity', async () => {
    const first = (await import('./installation-id')).getInstallationId();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    vi.resetModules();
    expect((await import('./installation-id')).getInstallationId()).toBe(first);
    expect(app.getPath).not.toHaveBeenCalled();
  });

  it('creates distinct identities for independent installations', async () => {
    const { getInstallationId } = await import('./installation-id');
    const first = getInstallationId();
    persisted.clear();
    expect(getInstallationId()).not.toBe(first);
  });

  it('replaces malformed stored identity and canonicalizes a valid uppercase UUID', async () => {
    const { getInstallationId } = await import('./installation-id');
    persisted.set('license_installation_id', '/private/user/path');
    expect(getInstallationId()).not.toBe('/private/user/path');
    persisted.set('license_installation_id', '991E3058-70F6-4D37-81AF-50BA9BFF07CC');
    expect(getInstallationId()).toBe('991e3058-70f6-4d37-81af-50ba9bff07cc');
  });
});
