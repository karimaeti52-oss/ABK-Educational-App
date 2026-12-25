import { firebaseAuth } from '../firebase';
import type { MediaAccessLevel, PlatformConfig, R2QuotaStatus, StorageProviderId } from '../types';
import {
  buildFileFingerprint,
  clearSavedUploadSession,
  executeResumableR2Upload,
  fetchJsonOrThrow,
  loadSavedUploadSession,
  R2UploadError,
  resolveR2StorageLimits,
  validateR2WorkerBaseUrlInput,
  verifyWorkerHealth,
  type R2UploadProgress,
  type R2UploadResult,
  type WorkerHealthCheckResult,
  type WorkerUrlValidationResult,
} from '../utils/r2Upload';

const viteEnv: Record<string, string | undefined> =
  (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

let cachedLiveQuota: { baseUrl: string; data: R2QuotaStatus; fetchedAt: number } | null = null;
let cachedWorkerHealth: { baseUrl: string; data: WorkerHealthCheckResult; fetchedAt: number } | null = null;
const QUOTA_CACHE_TTL_MS = 60_000;

export function resolveActiveR2WorkerUrlStatus(
  platformConfig?: Partial<PlatformConfig> | null
): WorkerUrlValidationResult {
  const fromConfigRaw = platformConfig?.r2WorkerBaseUrl;
  if (typeof fromConfigRaw === 'string' && fromConfigRaw.trim().length > 0) {
    return validateR2WorkerBaseUrlInput(fromConfigRaw);
  }
  const fromEnvRaw = viteEnv.VITE_R2_WORKER_URL;
  if (typeof fromEnvRaw === 'string' && fromEnvRaw.trim().length > 0) {
    return validateR2WorkerBaseUrlInput(fromEnvRaw);
  }
  return validateR2WorkerBaseUrlInput('');
}

export function resolveActiveR2WorkerUrl(platformConfig?: Partial<PlatformConfig> | null): string {
  return resolveActiveR2WorkerUrlStatus(platformConfig).normalizedUrl;
}

export function peekCachedR2QuotaStatus(
  platformConfig?: Partial<PlatformConfig> | null
): R2QuotaStatus | null {
  if (!cachedLiveQuota) return null;
  const activeUrl = resolveActiveR2WorkerUrl(platformConfig);
  if (!activeUrl || cachedLiveQuota.baseUrl !== activeUrl) {
    return null;
  }
  if (Date.now() - cachedLiveQuota.fetchedAt > QUOTA_CACHE_TTL_MS) {
    return null;
  }
  return cachedLiveQuota.data;
}

export function peekCachedWorkerHealthStatus(
  platformConfig?: Partial<PlatformConfig> | null
): WorkerHealthCheckResult | null {
  if (!cachedWorkerHealth) return null;
  const activeUrl = resolveActiveR2WorkerUrl(platformConfig);
  if (!activeUrl || cachedWorkerHealth.baseUrl !== activeUrl) {
    return null;
  }
  if (Date.now() - cachedWorkerHealth.fetchedAt > QUOTA_CACHE_TTL_MS) {
    return null;
  }
  return cachedWorkerHealth.data;
}

export function clearCachedR2QuotaStatus(): void {
  cachedLiveQuota = null;
  cachedWorkerHealth = null;
}

export async function fetchWorkerHealthStatus(
  platformConfig?: Partial<PlatformConfig> | null
): Promise<WorkerHealthCheckResult | null> {
  const urlStatus = resolveActiveR2WorkerUrlStatus(platformConfig);
  if (!urlStatus.valid) {
    return null;
  }
  const cached = peekCachedWorkerHealthStatus(platformConfig);
  if (cached) return cached;

  const baseUrl = urlStatus.normalizedUrl;
  const health = await verifyWorkerHealth({ workerBaseUrl: baseUrl });
  cachedWorkerHealth = { baseUrl, data: health, fetchedAt: Date.now() };
  return health;
}

export function resolvePreferredStorageProvider(
  _quotaStatus?: R2QuotaStatus | null,
  _healthStatus?: WorkerHealthCheckResult | null,
  _fallback: StorageProviderId = 'b2'
): StorageProviderId {
  return 'b2';
}

async function getCurrentIdToken(): Promise<string> {
  const user = firebaseAuth.currentUser;
  if (!user) {
    throw new R2UploadError('UNAUTHENTICATED', 'يرجى تسجيل الدخول بحساب مشرف معتمد أولاً.', false);
  }
  return await user.getIdToken();
}

export async function fetchR2QuotaStatus(
  platformConfig?: Partial<PlatformConfig> | null
): Promise<R2QuotaStatus | null> {
  const urlStatus = resolveActiveR2WorkerUrlStatus(platformConfig);
  if (!urlStatus.valid) {
    if (urlStatus.reason === 'EMPTY') {
      return null;
    }
    throw new R2UploadError('WORKER_INVALID_URL', urlStatus.errorMessage!, false);
  }

  const baseUrl = urlStatus.normalizedUrl;
  // Step 1: Verify Worker HTTP /health + Backblaze B2 configuration
  const health = await verifyWorkerHealth({ workerBaseUrl: baseUrl, storageProvider: 'b2' });
  cachedWorkerHealth = { baseUrl, data: health, fetchedAt: Date.now() };

  // Step 2: Authenticated live quota check against Backblaze B2 (ListObjectsV2)
  const token = await getCurrentIdToken();
  const raw = (await fetchJsonOrThrow(
    fetch,
    `${baseUrl}/quota`,
    { headers: { Authorization: `Bearer ${token}` } },
    20_000
  )) as Partial<R2QuotaStatus>;

  const b2Verified = Boolean(raw.b2?.enabled && raw.b2?.verified);
  const b2Bound = raw.b2Bound === true || Boolean(raw.b2?.workerConfigured) || b2Verified;

  const parsedQuota: R2QuotaStatus = {
    provider: 'backblaze-b2',
    primaryProvider: 'b2',
    verified: b2Verified,
    b2Bound,
    usedBytes: b2Verified ? Number(raw.usedBytes || 0) : 0,
    totalLimitBytes: b2Verified ? Number(raw.totalLimitBytes || 0) : 0,
    remainingBytes: b2Verified ? Number(raw.remainingBytes || 0) : 0,
    fileCount: b2Verified ? Number(raw.fileCount || 0) : 0,
    usedPercent: b2Verified ? Number(raw.usedPercent || 0) : 0,
    nearLimit: b2Verified ? Boolean(raw.nearLimit) : false,
    limits: raw.limits || resolveR2StorageLimits(platformConfig),
    b2: raw.b2,
  };
  cachedLiveQuota = { baseUrl, data: parsedQuota, fetchedAt: Date.now() };
  return parsedQuota;
}

export interface B2LiveVerifyResult {
  ok: boolean;
  configValid: boolean;
  credentialsConfigured: boolean;
  workerConfigured: boolean;
  b2Verified: boolean;
  verificationState: 'verified' | 'failed' | 'not_configured' | 'disabled';
  checkedAt: string | null;
  region?: string;
  sampleObjectCount?: number;
  error: string | null;
  errorCode: string | null;
  httpStatus: number | null;
}

export async function verifyB2ConnectionLive(
  platformConfig?: Partial<PlatformConfig> | null
): Promise<B2LiveVerifyResult | null> {
  const urlStatus = resolveActiveR2WorkerUrlStatus(platformConfig);
  if (!urlStatus.valid) {
    if (urlStatus.reason === 'EMPTY') return null;
    throw new R2UploadError('WORKER_INVALID_URL', urlStatus.errorMessage!, false);
  }
  const baseUrl = urlStatus.normalizedUrl;
  const token = await getCurrentIdToken();
  const res = await fetch(`${baseUrl}/b2/verify`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json().catch(() => ({}))) as Partial<B2LiveVerifyResult>;
  const rawState = String(body.verificationState || '');
  const verificationState: B2LiveVerifyResult['verificationState'] =
    rawState === 'verified' || rawState === 'failed' || rawState === 'not_configured' || rawState === 'disabled'
      ? rawState
      : res.ok && body.b2Verified === true
        ? 'verified'
        : 'failed';
  return {
    ok: res.ok && body.b2Verified === true,
    configValid: Boolean(body.configValid),
    credentialsConfigured: Boolean(body.credentialsConfigured),
    workerConfigured: Boolean(body.workerConfigured),
    b2Verified: Boolean(res.ok && body.b2Verified === true),
    verificationState,
    checkedAt: typeof body.checkedAt === 'string' ? body.checkedAt : null,
    region: typeof body.region === 'string' ? body.region : undefined,
    sampleObjectCount: typeof body.sampleObjectCount === 'number' ? body.sampleObjectCount : undefined,
    error: typeof body.error === 'string' && body.error.trim() ? body.error.trim() : null,
    errorCode: typeof body.errorCode === 'string' && body.errorCode.trim() ? body.errorCode.trim() : null,
    httpStatus: typeof body.httpStatus === 'number' ? body.httpStatus : res.status,
  };
}

export function inferStorageProviderFromUrl(
  _fileUrl?: string | null,
  _explicitProvider?: string | null
): StorageProviderId {
  return 'b2';
}

export function isLegacyR2FileUrl(
  fileUrl?: string | null,
  explicitProvider?: string | null
): boolean {
  if (explicitProvider === 'r2') return true;
  if (fileUrl && /\/files\//.test(fileUrl) && !fileUrl.includes('/b2/files/')) return true;
  return false;
}

export async function fetchSignedB2Url({
  objectKey,
  fileUrl,
  platformConfig,
  download = false,
  expiresInSec = 300,
}: {
  objectKey?: string | null;
  fileUrl?: string | null;
  platformConfig?: Partial<PlatformConfig> | null;
  download?: boolean;
  expiresInSec?: number;
}): Promise<string | null> {
  const baseUrl = resolveActiveR2WorkerUrl(platformConfig);
  if (!baseUrl || (!objectKey && !fileUrl)) return null;
  const token = await getCurrentIdToken();
  const params = new URLSearchParams();
  if (objectKey) params.set('key', objectKey);
  else if (fileUrl) params.set('url', fileUrl);
  if (download) params.set('download', '1');
  if (expiresInSec) params.set('expiresIn', String(expiresInSec));

  const res = await fetchJsonOrThrow(
    fetch,
    `${baseUrl}/b2/signed-url?${params.toString()}`,
    { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
    15_000
  );
  return typeof res.signedUrl === 'string' && res.signedUrl.trim() ? res.signedUrl.trim() : null;
}

export async function deleteR2ObjectIfConfigured(
  objectKey: string | undefined | null,
  platformConfig?: Partial<PlatformConfig> | null,
  provider?: string | null,
  fileUrl?: string | null
): Promise<boolean> {
  if (!objectKey) return false;
  // Never attempt to delete legacy R2 or external HTTPS files through Backblaze B2.
  if (isLegacyR2FileUrl(fileUrl, provider)) return false;
  if (fileUrl && /^https?:\/\//i.test(fileUrl) && !fileUrl.includes('/b2/files/')) return false;
  const baseUrl = resolveActiveR2WorkerUrl(platformConfig);
  if (!baseUrl) return false;
  const token = await getCurrentIdToken();
  const res = await fetch(
    `${baseUrl}/object?key=${encodeURIComponent(objectKey)}&provider=b2`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  return res.ok;
}

export function checkSavedResumableR2Session(
  file: File,
  folderPath: string,
  storageProvider: StorageProviderId = 'b2'
) {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return loadSavedUploadSession(
    window.localStorage,
    buildFileFingerprint(file, folderPath, storageProvider)
  );
}

export async function abortSavedResumableR2Session(
  file: File,
  folderPath: string,
  platformConfig?: Partial<PlatformConfig> | null,
  storageProvider: StorageProviderId = 'b2'
): Promise<void> {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const fp = buildFileFingerprint(file, folderPath, storageProvider);
  const saved = loadSavedUploadSession(window.localStorage, fp);
  clearSavedUploadSession(window.localStorage, fp);
  if (!saved) return;

  const baseUrl = resolveActiveR2WorkerUrl(platformConfig);
  if (!baseUrl || !firebaseAuth.currentUser) return;
  try {
    const token = await firebaseAuth.currentUser.getIdToken();
    await fetch(
      `${baseUrl}/multipart/abort?key=${encodeURIComponent(saved.objectKey)}&uploadId=${encodeURIComponent(saved.uploadId)}&provider=b2`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
    );
  } catch {
    // Best-effort server abort cleanup
  }
}

export interface ActiveR2UploadController {
  promise: Promise<R2UploadResult>;
  pause: () => void;
  cancel: () => Promise<void>;
}

export function startR2ResumableUpload(
  file: File,
  folderPath: string,
  options: {
    platformConfig?: Partial<PlatformConfig> | null;
    quotaStatus?: R2QuotaStatus | null;
    storageProvider?: StorageProviderId;
    accessLevel?: MediaAccessLevel;
    imageOnly?: boolean;
    videoOnly?: boolean;
    onProgress?: (progress: R2UploadProgress) => void;
  } = {}
): ActiveR2UploadController {
  const abortController = new AbortController();
  const effectiveQuota = options.quotaStatus ?? peekCachedR2QuotaStatus(options.platformConfig);
  const storageProvider: StorageProviderId = 'b2';
  let pausedFlag = false;
  const urlStatus = resolveActiveR2WorkerUrlStatus(options.platformConfig);

  const promise = urlStatus.valid
    ? executeResumableR2Upload({
        workerBaseUrl: urlStatus.normalizedUrl,
        file,
        folder: folderPath,
        getAuthToken: getCurrentIdToken,
        storageProvider,
        accessLevel: options.accessLevel,
        limits: resolveR2StorageLimits(options.platformConfig),
        quotaStatus: effectiveQuota,
        imageOnly: options.imageOnly,
        videoOnly: options.videoOnly,
        signal: abortController.signal,
        pauseController: { isPaused: () => pausedFlag },
        storage: typeof window !== 'undefined' ? window.localStorage : undefined,
        onProgress: options.onProgress,
      })
    : Promise.reject(
        new R2UploadError(
          urlStatus.reason === 'EMPTY' ? 'WORKER_NOT_CONFIGURED' : 'WORKER_INVALID_URL',
          urlStatus.errorMessage!,
          false
        )
      );

  return {
    promise,
    pause: () => {
      pausedFlag = true;
    },
    cancel: async () => {
      abortController.abort();
      await abortSavedResumableR2Session(file, folderPath, options.platformConfig, storageProvider);
    },
  };
}
