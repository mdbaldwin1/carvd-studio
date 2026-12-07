import './userData';
import { randomUUID } from 'node:crypto';
import Store from 'electron-store';

const store = new Store();
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Random per-installation licensing identity, independent of analytics consent and hardware. */
export function getInstallationId(): string {
  const stored = store.get('license_installation_id');
  const id = typeof stored === 'string' && UUID_V4.test(stored) ? stored.toLowerCase() : randomUUID();
  if (id !== stored) store.set('license_installation_id', id);
  return id;
}
