import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

let allocation: string | undefined;
let keys: Record<string, string> = {};
let legacyInstanceId: string;

// Each Playwright attempt (including retries/repeats and parallel workers) gets
// independent provider identities, activation history, modes, and counters.
export async function allocateLicenseFixture(): Promise<void> {
  const result = await licenseFixture({ action: 'allocate' });
  allocation = result.allocation;
  keys = result.keys;
  legacyInstanceId = result.legacyInstanceId;
}
export function fixtureKey(name: string): string {
  if (!keys[name]) throw new Error('License fixture allocation required');
  return keys[name];
}
export function fixtureLegacyInstance(): string {
  if (!legacyInstanceId) throw new Error('License fixture allocation required');
  return legacyInstanceId;
}
export async function licenseFixture(command: Record<string, string>): Promise<Record<string, any>> {
  if (!process.env.CARVD_E2E_LICENSE_URL || !process.env.NODE_EXTRA_CA_CERTS)
    throw new Error('Run licensing E2E through npm run test:e2e (local HTTPS fixture required)');
  return new Promise((resolve, reject) => {
    const request = https.request(
      `${process.env.CARVD_E2E_LICENSE_URL}/__fixture`,
      {
        method: 'POST',
        ca: fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS!),
        headers: { 'content-type': 'application/json' }
      },
      (response) => {
        let body = '';
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => {
          if (response.statusCode !== 200) return reject(new Error('Local license fixture control failed'));
          resolve(JSON.parse(body));
        });
      }
    );
    request.on('error', reject);
    request.end(JSON.stringify({ ...command, allocation }));
  });
}
export function readLicenseProfile(directory: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(directory, 'config.json'), 'utf8'));
}
export function seedLegacyProfile(directory: string, key?: string, instance?: string): void {
  fs.writeFileSync(
    path.join(directory, 'preferences.json'),
    JSON.stringify({
      analyticsConsent: 'denied',
      hasCompletedWelcome: true,
      trialFirstLaunchDate: Date.now() - 30 * 86400000,
      trialAcknowledgedExpired: true
    })
  );
  fs.writeFileSync(
    path.join(directory, 'config.json'),
    JSON.stringify({
      ...(key
        ? {
            license_key: key,
            ...(instance ? { license_instance_id: instance } : {}),
            license_data: {
              email: 'synthetic@example.invalid',
              customerName: 'Synthetic Buyer',
              orderId: 401,
              productName: 'Carvd Studio',
              variantName: 'Carvd Studio',
              status: 'active',
              activationLimit: 1,
              activationUsage: 1,
              expiresAt: null,
              validatedAt: 1
            }
          }
        : {})
    })
  );
}
