import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLicenseStatus } from './useLicenseStatus';

const trial = {
  isTrialActive: false,
  isTrialExpired: true,
  daysRemaining: 0,
  shouldShowBanner: false,
  trialStartDate: null,
  trialEndDate: null
};
describe('verified license mode', () => {
  beforeEach(() => {
    window.electronAPI = {
      getLicenseKey: vi.fn().mockResolvedValue('STORED-KEY'),
      getLicenseData: vi.fn().mockResolvedValue(null),
      checkLicenseValid: vi.fn().mockResolvedValue({ valid: false }),
      getTrialStatus: vi.fn().mockResolvedValue(trial)
    } as never;
  });

  it('cannot grant paid access from a stored key when certificate validation fails', async () => {
    const { result } = renderHook(() => useLicenseStatus());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.mode).toBe('free');
    expect(result.current.hasFullAccess).toBe(false);
    expect(result.current.license).toBeNull();
    expect(result.current.shouldShowExpiredModal).toBe(true);
  });

  it('honors valid offline certificates and migration-pending access without customer email', async () => {
    vi.mocked(window.electronAPI.checkLicenseValid).mockResolvedValue({ valid: true });
    vi.mocked(window.electronAPI.getLicenseData).mockResolvedValue({
      email: '',
      orderId: 0,
      validatedAt: Date.parse('2026-01-01T00:00:00Z')
    } as never);
    const { result } = renderHook(() => useLicenseStatus());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.mode).toBe('licensed');
    expect(result.current.license?.licenseEmail).toBeNull();
    expect(result.current.license?.licenseOrderId).toBeNull();
    expect(result.current.shouldShowExpiredModal).toBe(false);
  });

  it('rechecks validity after refresh rather than trusting the retained key', async () => {
    vi.mocked(window.electronAPI.checkLicenseValid).mockResolvedValue({ valid: true });
    const { result } = renderHook(() => useLicenseStatus());
    await waitFor(() => expect(result.current.mode).toBe('licensed'));
    vi.mocked(window.electronAPI.checkLicenseValid).mockResolvedValue({ valid: false });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.mode).toBe('free'));
  });
});
