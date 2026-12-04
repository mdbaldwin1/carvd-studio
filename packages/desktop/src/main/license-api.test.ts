import { app } from 'electron';
import log from 'electron-log';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateRemoteLicense, validateRemoteLicense, deactivateRemoteLicense } from './license-api';

const key = 'PRIVATE-KEY-FOR-TRANSPORT';
const installationId = '991e3058-70f6-4d37-81af-50ba9bff07cc';
const activated = { licenseId: 'license-id', activationId: 'activation-id', certificate: 'compact.signed.certificate' };
const fetchMock = vi.fn<typeof fetch>();
function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe('provider-neutral Carvd licensing transport', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    vi.clearAllMocks();
    vi.stubEnv('MAIN_VITE_LICENSE_API_URL', '');
    Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('activates against the stable production URL with the exact migration payload', async () => {
    fetchMock.mockResolvedValue(response(activated));
    expect(await activateRemoteLicense(key, installationId, 'legacy-instance')).toEqual(activated);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.carvd-studio.com/v1/licenses/activate',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey: key,
          installationId,
          deviceName: `Carvd Studio (${process.platform})`,
          legacyInstanceId: 'legacy-instance',
          client: { version: '1.0.0', platform: process.platform }
        })
      })
    );
  });

  it('ignores overrides in a packaged production app', async () => {
    Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
    vi.stubEnv('MAIN_VITE_LICENSE_API_URL', 'https://untrusted.example.test/v1');
    fetchMock.mockResolvedValue(response(activated));
    await activateRemoteLicense(key, installationId);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.carvd-studio.com/v1/licenses/activate');
  });

  it.each([false, true])('blocks unpackaged requests and packaged reserved keys: %s', async (packaged) => {
    Object.defineProperty(app, 'isPackaged', { value: packaged, configurable: true });
    const blockedKey = packaged ? ' DEV-TEST-LICENSE-KEY ' : key;
    for (const operation of [activateRemoteLicense, validateRemoteLicense, deactivateRemoteLicense]) {
      await expect(operation(blockedKey, installationId)).rejects.toMatchObject({ code: 'local_runtime' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('permits only loopback HTTPS for the explicit disposable test build', async () => {
    Object.defineProperty(app, 'isPackaged', { value: false, configurable: true });
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubGlobal('__CARVD_LICENSE_FIXTURE__', true);
    vi.stubEnv('MAIN_VITE_LICENSE_API_URL', 'https://127.0.0.1:43210/v1');
    fetchMock.mockResolvedValue(response(activated));
    expect(await activateRemoteLicense(key, installationId)).toEqual(activated);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://127.0.0.1:43210/v1/licenses/activate');
    fetchMock.mockClear();
    for (const url of ['https://api.carvd-studio.com/v1', 'http://127.0.0.1/v1', 'https://user:pass@127.0.0.1/v1']) {
      vi.stubEnv('MAIN_VITE_LICENSE_API_URL', url);
      await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({ code: 'invalid_configuration' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubEnv('NODE_ENV', 'development');
    await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({ code: 'local_runtime' });
  });

  it('validates with only key and installation identity', async () => {
    fetchMock.mockResolvedValue(
      response({ valid: true, licenseId: 'license-id', activationId: 'activation-id', entitlements: ['desktop_v1'] })
    );
    expect(await validateRemoteLicense(key, installationId)).toMatchObject({ valid: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/licenses\/validate$/),
      expect.objectContaining({ body: JSON.stringify({ licenseKey: key, installationId }) })
    );
  });

  it('deactivates idempotently with the exact identity payload', async () => {
    fetchMock.mockResolvedValue(response({ deactivated: true }));
    expect(await deactivateRemoteLicense(key, installationId)).toEqual({ deactivated: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/licenses\/deactivate$/),
      expect.objectContaining({ body: JSON.stringify({ licenseKey: key, installationId }) })
    );
  });

  it('includes retained legacy identity only for an unmigrated deactivation', async () => {
    fetchMock.mockResolvedValue(response({ deactivated: true }));
    expect(await deactivateRemoteLicense(key, installationId, 'legacy-instance')).toEqual({ deactivated: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/licenses\/deactivate$/),
      expect.objectContaining({
        body: JSON.stringify({ licenseKey: key, installationId, legacyInstanceId: 'legacy-instance' })
      })
    );
  });

  it.each([
    {},
    { ...activated, certificate: 5 },
    { ...activated, certificate: '' },
    null,
    { ...activated, licenseKey: key }
  ])('rejects malformed or unexpected activation response %j', async (body) => {
    fetchMock.mockResolvedValue(response(body));
    await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('rejects a validation response lacking desktop entitlement and a false deactivation', async () => {
    fetchMock.mockResolvedValueOnce(
      response({ valid: true, licenseId: 'license-id', activationId: 'activation-id', entitlements: ['cloud_sync'] })
    );
    await expect(validateRemoteLicense(key, installationId)).rejects.toMatchObject({ code: 'invalid_response' });
    fetchMock.mockResolvedValueOnce(response({ deactivated: false }));
    await expect(deactivateRemoteLicense(key, installationId)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('maps authoritative API errors without returning server-provided sensitive messages', async () => {
    fetchMock.mockResolvedValue(
      response(
        { error: { code: 'invalid_license', message: `${key} ${installationId}` }, requestId: 'request-id' },
        404
      )
    );
    await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({
      code: 'invalid_license',
      unavailable: false,
      message: 'License key was not recognized.'
    });
    expect(JSON.stringify([log.info, log.error, log.warn].map((method) => vi.mocked(method).mock.calls))).not.toContain(
      key
    );
  });

  it.each([
    { error: { code: 'license_revoked' } },
    { error: { code: 'license_revoked', message: 'License request could not be completed.' } },
    { error: { code: 'license_revoked' }, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: '' }, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: '   ' }, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: null }, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: {} }, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: ['message'] }, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: 'message', extra: true }, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: 'message' }, requestId: 'request-id', extra: true },
    { error: [{ code: 'license_revoked', message: 'message' }], requestId: 'request-id' },
    { error: null, requestId: 'request-id' },
    { error: { code: 'license_revoked', message: 'message' }, requestId: '' },
    { error: { code: 'license_revoked', message: 'message' }, requestId: 'a'.repeat(65) },
    { error: { code: 'license_revoked', message: 'message' }, requestId: 'with spaces' },
    { error: { code: 'license_revoked', message: 'message' }, requestId: 'unsafe\n' },
    { error: { code: 'license_revoked', message: 'message' }, requestId: 123 },
    { error: { code: 'not_supported', message: 'message' }, requestId: 'request-id' },
    { error: { code: 'timeout', message: 'message' }, requestId: 'request-id' }
  ])('treats malformed or unsupported error envelopes as an unavailable service: %j', async (body) => {
    fetchMock.mockResolvedValue(response(body, 403));
    await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({
      code: 'invalid_response',
      unavailable: true
    });
  });

  it('treats a non-JSON error response as unavailable', async () => {
    fetchMock.mockResolvedValue(new Response('<html>upstream failed</html>', { status: 403 }));
    await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({
      code: 'invalid_response',
      unavailable: true
    });
  });

  it.each(['r', 'A'.repeat(64)])(
    'accepts the server request-id boundary %s for an authoritative error',
    async (requestId) => {
      fetchMock.mockResolvedValue(
        response(
          { error: { code: 'license_revoked', message: 'License request could not be completed.' }, requestId },
          403
        )
      );
      await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({
        code: 'license_revoked',
        unavailable: false
      });
    }
  );

  it.each([408, 429, 500, 503])('classifies HTTP %i as unavailable, never an invalid key', async (status) => {
    fetchMock.mockResolvedValue(response({ error: { code: 'internal_error', message: key } }, status));
    await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({
      code: 'service_unavailable',
      unavailable: true
    });
  });

  it('does not expose raw network exceptions containing request secrets', async () => {
    fetchMock.mockRejectedValue(new Error(`${key} ${installationId}`));
    await expect(activateRemoteLicense(key, installationId)).rejects.toMatchObject({
      code: 'network_error',
      unavailable: true,
      message: 'Unable to reach the licensing service. Please try again when connected.'
    });
    expect([log.info, log.warn, log.error].flatMap((method) => vi.mocked(method).mock.calls)).toEqual([]);
  });

  it('aborts a stalled request after 15 seconds', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new globalThis.DOMException('aborted', 'AbortError')));
        })
    );
    const result = activateRemoteLicense(key, installationId).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15000);
    expect(await result).toMatchObject({ code: 'timeout', unavailable: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});
