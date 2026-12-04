import { app } from 'electron';

export const DEV_LICENSE_KEY = 'DEV-TEST-LICENSE-KEY';

export function isLocalRuntime(): boolean {
  return !app.isPackaged;
}

export function isTestRuntime(): boolean {
  return isLocalRuntime() && (process.env.NODE_ENV === 'test' || process.argv.includes('--test-mode'));
}

// Defined only by the disposable loopback licensing fixture build.
declare const __CARVD_LICENSE_FIXTURE__: boolean;
export function isLicenseFixtureRuntime(): boolean {
  return typeof __CARVD_LICENSE_FIXTURE__ !== 'undefined' && __CARVD_LICENSE_FIXTURE__ && isTestRuntime();
}

export function isLocalLicenseRuntime(): boolean {
  return isLocalRuntime() && !isLicenseFixtureRuntime();
}
