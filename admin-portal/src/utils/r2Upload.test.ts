import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFileFingerprint,
  buildMultiProviderStorageSummary,
  DEFAULT_R2_LIMITS,
  detectR2FileSpec,
  executeResumableR2Upload,
  formatBytesReadable,
  loadSavedUploadSession,
  normalizeR2WorkerBaseUrl,
  R2UploadError,
  resolveR2StorageLimits,
  validateR2FileLimits,
  validateR2WorkerBaseUrlInput,
  verifyWorkerHealth,
  type SessionStorageLike,
} from './r2Upload.ts';

function createMemoryStorage(): SessionStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function createFakeLargeBlob(sizeBytes: number, name: string, type: string) {
  const realBlob = new Blob([new Uint8Array(Math.min(sizeBytes, 1024))], { type });
  return {
    name,
    size: sizeBytes,
    type,
    lastModified: 1700000000,
    slice(start = 0, end = sizeBytes, contentType = type) {
      const len = Math.max(0, end - start);
      return new Blob([new Uint8Array(Math.min(len, 64))], { type: contentType });
    },
    arrayBuffer: () => realBlob.arrayBuffer(),
    text: () => realBlob.text(),
    stream: () => realBlob.stream(),
    bytes: () => realBlob.bytes(),
  } as unknown as Blob & { name: string; size: number; type: string; lastModified: number };
}

const HEALTH_OK_B2 = {
  ok: true,
  service: 'midad-r2-worker',
  provider: 'backblaze-b2',
  primaryProvider: 'b2',
  b2Bound: true,
  b2Enabled: true,
  b2WorkerConfigured: true,
  b2CredentialsConfigured: true,
  verified: false,
  b2Verified: false,
};

test('resolveR2StorageLimits and validateR2FileLimits enforce Backblaze B2-only limits and live verified quota', () => {
  const defaults = resolveR2StorageLimits(undefined);
  assert.deepEqual(defaults, {
    maxVideoSizeMb: 200,
    maxPdfSizeMb: 100,
    maxImageSizeMb: 20,
    b2StorageLimitGb: 10,
    b2Enabled: false,
    totalStorageLimitGb: 10,
  });

  // Stale totalStorageLimitGb: 20 resolves to b2StorageLimitGb (10 GB)
  const staleLimits = resolveR2StorageLimits({
    b2StorageLimitGb: 10,
    b2Enabled: false,
    totalStorageLimitGb: 20,
  });
  assert.equal(staleLimits.totalStorageLimitGb, 10);

  // Video <= 200 MB OK, > 200 MB fails
  validateR2FileLimits(180 * 1024 * 1024, 'VIDEO', defaults);
  assert.throws(
    () => validateR2FileLimits(201 * 1024 * 1024, 'VIDEO', defaults),
    (err: unknown) => err instanceof R2UploadError && err.code === 'FILE_TOO_LARGE'
  );

  // PDF <= 100 MB OK, > 100 MB fails
  validateR2FileLimits(95 * 1024 * 1024, 'PDF', defaults);
  assert.throws(
    () => validateR2FileLimits(105 * 1024 * 1024, 'PDF', defaults),
    (err: unknown) => err instanceof R2UploadError && err.code === 'FILE_TOO_LARGE'
  );

  // Image <= 20 MB OK, > 20 MB fails
  validateR2FileLimits(19 * 1024 * 1024, 'IMAGE', defaults);
  assert.throws(
    () => validateR2FileLimits(21 * 1024 * 1024, 'IMAGE', defaults),
    (err: unknown) => err instanceof R2UploadError && err.code === 'FILE_TOO_LARGE'
  );

  // Unverified B2 quota rejects preflight upload
  assert.throws(
    () =>
      validateR2FileLimits(5 * 1024 * 1024, 'VIDEO', defaults, {
        verified: false,
        b2Bound: true,
        usedBytes: 0,
        totalLimitBytes: 10 * 1024 * 1024 * 1024,
        remainingBytes: 10 * 1024 * 1024 * 1024,
        fileCount: 0,
        usedPercent: 0,
        nearLimit: false,
        limits: defaults,
        b2: {
          provider: 'backblaze-b2',
          enabled: false,
          verified: false,
          allocatedLimitBytes: 10 * 1024 * 1024 * 1024,
          usedBytes: 0,
        },
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'WORKER_NOT_CONFIGURED'
  );

  // Remaining quota overflow inside verified 10 GB B2 quota rejected
  assert.throws(
    () =>
      validateR2FileLimits(50 * 1024 * 1024, 'VIDEO', defaults, {
        verified: true,
        b2Bound: true,
        usedBytes: 9.98 * 1024 * 1024 * 1024,
        totalLimitBytes: 10 * 1024 * 1024 * 1024,
        remainingBytes: 20 * 1024 * 1024,
        fileCount: 10,
        usedPercent: 99.8,
        nearLimit: true,
        limits: defaults,
        b2: {
          provider: 'backblaze-b2',
          enabled: true,
          verified: true,
          allocatedLimitBytes: 10 * 1024 * 1024 * 1024,
          usedBytes: 9.98 * 1024 * 1024 * 1024,
          remainingBytes: 20 * 1024 * 1024,
        },
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'QUOTA_EXCEEDED'
  );
});

test('buildMultiProviderStorageSummary is Backblaze B2-only and never marks capacity active before live verification', () => {
  const GiB = 1024 * 1024 * 1024;
  const defaults = resolveR2StorageLimits(undefined);

  const unverifiedSummary = buildMultiProviderStorageSummary({ limits: defaults, r2Quota: null });
  assert.equal('r2' in unverifiedSummary, false);
  assert.equal('targetTotalBytes' in unverifiedSummary, false);
  assert.equal(unverifiedSummary.verifiedActiveTotalBytes, 0);
  assert.equal(unverifiedSummary.remainingActiveBytes, 0);
  assert.equal(unverifiedSummary.b2.allocatedBytes, 10 * GiB);
  assert.equal(unverifiedSummary.b2.activeBytes, 0);
  assert.equal(unverifiedSummary.b2.enabled, false);
  assert.equal(unverifiedSummary.b2.status, 'disabled_unlinked');

  // Stale Firestore b2Enabled=true WITHOUT live verified Worker response MUST NOT activate B2!
  const staleB2Limits = resolveR2StorageLimits({ b2Enabled: true });
  const staleSummary = buildMultiProviderStorageSummary({
    limits: staleB2Limits,
    r2Quota: {
      verified: false,
      b2Bound: true,
      usedBytes: 0,
      totalLimitBytes: 0,
      remainingBytes: 0,
      fileCount: 0,
      usedPercent: 0,
      nearLimit: false,
      limits: staleB2Limits,
      b2: {
        provider: 'backblaze-b2',
        enabled: false,
        verified: false,
        credentialsConfigured: true,
        allocatedLimitBytes: 10 * GiB,
        usedBytes: 0,
      },
    },
  });
  assert.equal(staleSummary.verifiedActiveTotalBytes, 0);
  assert.equal(staleSummary.b2.enabled, false);
  assert.equal(staleSummary.b2.verified, false);
  assert.equal(staleSummary.b2.status, 'unverified');

  // Verified live Backblaze B2 -> 10 GB active, 3 GB used, 7 GB remaining
  const verifiedSummary = buildMultiProviderStorageSummary({
    limits: staleB2Limits,
    r2Quota: {
      provider: 'backblaze-b2',
      primaryProvider: 'b2',
      verified: true,
      b2Bound: true,
      usedBytes: 3 * GiB,
      totalLimitBytes: 10 * GiB,
      remainingBytes: 7 * GiB,
      fileCount: 14,
      usedPercent: 30,
      nearLimit: false,
      limits: staleB2Limits,
      b2: {
        provider: 'backblaze-b2',
        enabled: true,
        verified: true,
        workerConfigured: true,
        allocatedLimitBytes: 10 * GiB,
        activeLimitBytes: 10 * GiB,
        usedBytes: 3 * GiB,
        remainingBytes: 7 * GiB,
        fileCount: 14,
      },
    },
  });
  assert.equal(verifiedSummary.verifiedActiveTotalBytes, 10 * GiB);
  assert.equal(verifiedSummary.totalUsedBytes, 3 * GiB);
  assert.equal(verifiedSummary.remainingActiveBytes, 7 * GiB);
  assert.equal(verifiedSummary.b2.enabled, true);
  assert.equal(verifiedSummary.b2.status, 'verified');
});

test('normalizeR2WorkerBaseUrl requires HTTPS (except localhost) and detects MP4/PDF specs cleanly', () => {
  assert.equal(normalizeR2WorkerBaseUrl('https://midad-b2.workers.dev///'), 'https://midad-b2.workers.dev');
  assert.equal(normalizeR2WorkerBaseUrl('http://insecure.example.com'), '');
  assert.equal(normalizeR2WorkerBaseUrl('http://localhost:8787/'), 'http://localhost:8787');

  assert.deepEqual(detectR2FileSpec({ name: 'physics.mp4', type: '' }, { videoOnly: true }), {
    mediaKind: 'VIDEO',
    contentType: 'video/mp4',
  });
  assert.equal(formatBytesReadable(10 * 1024 * 1024 * 1024), '10.00 GB');
});

test('executeResumableR2Upload splits >5MB MP4 into B2 parts, auto-retries transient failures, and resumes after pause', async () => {
  const storage = createMemoryStorage();
  const fake12MbVideo = createFakeLargeBlob(12 * 1024 * 1024, 'calculus.mp4', 'video/mp4');
  const uploadedPartsSeen: number[] = [];
  let transientFailOnce = true;
  let paused = false;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/health')) {
      return new Response(JSON.stringify(HEALTH_OK_B2), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/multipart/init')) {
      const body = JSON.parse(String(init?.body || '{}'));
      assert.equal(body.provider, 'b2');
      return new Response(
        JSON.stringify({
          ok: true,
          storageProvider: 'b2',
          uploadId: 'up_123',
          objectKey: 'videos/up_123_calculus.mp4',
          partSizeBytes: 5 * 1024 * 1024,
        }),
        { status: 201 }
      );
    }
    if (url.includes('/multipart/part')) {
      const u = new URL(url);
      assert.equal(u.searchParams.get('provider'), 'b2');
      const pn = Number(u.searchParams.get('partNumber'));
      if (pn === 2 && transientFailOnce) {
        transientFailOnce = false;
        return new Response(JSON.stringify({ error: 'Temporary edge error' }), { status: 503 });
      }
      uploadedPartsSeen.push(pn);
      if (pn === 1) paused = true;
      return new Response(JSON.stringify({ ok: true, partNumber: pn, etag: `"etag-${pn}"` }), {
        status: 200,
      });
    }
    if (url.endsWith('/multipart/complete')) {
      const body = JSON.parse(String(init?.body || '{}'));
      assert.equal(body.parts.length, 3);
      assert.equal(body.provider, 'b2');
      return new Response(
        JSON.stringify({
          ok: true,
          storageProvider: 'b2',
          objectKey: body.objectKey,
          publicUrl: `https://midad-b2.workers.dev/b2/files/${body.objectKey}`,
          sizeBytes: 12 * 1024 * 1024,
          contentType: 'video/mp4',
          mediaKind: 'VIDEO',
        }),
        { status: 200 }
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  await assert.rejects(
    () =>
      executeResumableR2Upload({
        workerBaseUrl: 'https://midad-b2.workers.dev',
        file: fake12MbVideo,
        folder: 'videos',
        getAuthToken: async () => 'token_abc',
        limits: DEFAULT_R2_LIMITS,
        pauseController: { isPaused: () => paused },
        storage,
        fetchImpl: mockFetch,
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'PAUSED'
  );

  const fp = buildFileFingerprint(fake12MbVideo, 'videos');
  const saved = loadSavedUploadSession(storage, fp);
  assert.ok(saved);
  assert.equal(saved.uploadedParts.length, 1);

  paused = false;
  const result = await executeResumableR2Upload({
    workerBaseUrl: 'https://midad-b2.workers.dev',
    file: fake12MbVideo,
    folder: 'videos',
    getAuthToken: async () => 'token_abc',
    limits: DEFAULT_R2_LIMITS,
    pauseController: { isPaused: () => false },
    storage,
    fetchImpl: mockFetch,
  });

  assert.equal(result.storageProvider, 'b2');
  assert.ok(result.url.includes('/b2/files/'));
  assert.deepEqual(uploadedPartsSeen, [1, 2, 3]);
  assert.equal(loadSavedUploadSession(storage, fp), null);
});

test('validateR2WorkerBaseUrlInput cleans invisible chars and copied Worker paths, and detectR2FileSpec handles .ppt & MIME aliases', () => {
  assert.equal(validateR2WorkerBaseUrlInput('   ').reason, 'EMPTY');
  assert.equal(validateR2WorkerBaseUrlInput('http://midad-worker.example.workers.dev').reason, 'INSECURE_PROTOCOL');
  assert.equal(validateR2WorkerBaseUrlInput('not-a-valid-url').reason, 'INVALID_FORMAT');

  const stripped = validateR2WorkerBaseUrlInput(' \u200Fhttps://midad-worker.example.workers.dev/health///\n ');
  assert.equal(stripped.valid, true);
  assert.equal(stripped.normalizedUrl, 'https://midad-worker.example.workers.dev');

  assert.equal(validateR2WorkerBaseUrlInput('https://midad-worker.example.workers.dev/quota').normalizedUrl, 'https://midad-worker.example.workers.dev');
  assert.equal(validateR2WorkerBaseUrlInput('http://localhost:8787/multipart/init').normalizedUrl, 'http://localhost:8787');

  assert.deepEqual(detectR2FileSpec({ name: 'slides.ppt', type: '' }), {
    mediaKind: 'ATTACHMENT',
    contentType: 'application/vnd.ms-powerpoint',
  });
  assert.deepEqual(detectR2FileSpec({ name: 'book.pdf', type: 'application/x-pdf' }), {
    mediaKind: 'PDF',
    contentType: 'application/pdf',
  });
});

test('verifyWorkerHealth classifies unreachable network, wrong service, Hello world starter, and unconfigured B2', async () => {
  await assert.rejects(
    () =>
      verifyWorkerHealth({
        workerBaseUrl: 'https://midad-worker.example.workers.dev',
        fetchImpl: async () => {
          throw new TypeError('Failed to fetch');
        },
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'WORKER_UNREACHABLE'
  );

  await assert.rejects(
    () =>
      verifyWorkerHealth({
        workerBaseUrl: 'https://midad-worker.example.workers.dev',
        fetchImpl: async () => new Response(JSON.stringify({ ok: true, service: 'other-service' }), { status: 200 }),
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'WORKER_UNREACHABLE'
  );

  await assert.rejects(
    () =>
      verifyWorkerHealth({
        workerBaseUrl: 'https://midad-worker.example.workers.dev',
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: true, service: 'midad-r2-worker', b2Enabled: false }), { status: 200 }),
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'WORKER_NOT_CONFIGURED'
  );

  await assert.rejects(
    () =>
      verifyWorkerHealth({
        workerBaseUrl: 'https://abk-educational-app.karimaeti07.workers.dev',
        fetchImpl: async () => new Response('Hello world', { status: 200, headers: { 'content-type': 'text/plain' } }),
      }),
    (err: unknown) =>
      err instanceof R2UploadError && err.code === 'WORKER_UNREACHABLE' && err.message.includes('Hello world')
  );
});

test('executeResumableR2Upload reports 401/403 explicitly, rejects missing publicUrl, and completes single-shot B2 upload', async () => {
  const smallImg = createFakeLargeBlob(512 * 1024, 'cover.png', 'image/png');

  await assert.rejects(
    () =>
      executeResumableR2Upload({
        workerBaseUrl: 'https://midad-worker.example.workers.dev',
        file: smallImg,
        folder: 'branding',
        getAuthToken: async () => 'bad_token',
        fetchImpl: async (input) =>
          String(input).endsWith('/health')
            ? new Response(JSON.stringify(HEALTH_OK_B2), { status: 200 })
            : new Response(JSON.stringify({ error: 'Token expired' }), { status: 401 }),
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'UNAUTHENTICATED'
  );

  await assert.rejects(
    () =>
      executeResumableR2Upload({
        workerBaseUrl: 'https://midad-worker.example.workers.dev',
        file: smallImg,
        folder: 'branding',
        getAuthToken: async () => 'student_token',
        fetchImpl: async (input) =>
          String(input).endsWith('/health')
            ? new Response(JSON.stringify(HEALTH_OK_B2), { status: 200 })
            : new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'UNAUTHORIZED'
  );

  await assert.rejects(
    () =>
      executeResumableR2Upload({
        workerBaseUrl: 'https://midad-worker.example.workers.dev',
        file: smallImg,
        folder: 'branding',
        getAuthToken: async () => 'admin_token',
        fetchImpl: async (input) =>
          String(input).endsWith('/health')
            ? new Response(JSON.stringify(HEALTH_OK_B2), { status: 200 })
            : new Response(JSON.stringify({ ok: true, storageProvider: 'b2', objectKey: 'branding/x.png', publicUrl: '' }), { status: 201 }),
      }),
    (err: unknown) => err instanceof R2UploadError && err.code === 'UNKNOWN'
  );

  const okRes = await executeResumableR2Upload({
    workerBaseUrl: 'https://midad-worker.example.workers.dev',
    file: smallImg,
    folder: 'branding',
    getAuthToken: async () => 'admin_token',
    fetchImpl: async (input) =>
      String(input).endsWith('/health')
        ? new Response(JSON.stringify(HEALTH_OK_B2), { status: 200 })
        : new Response(
            JSON.stringify({
              ok: true,
              storageProvider: 'b2',
              objectKey: 'branding/1_cover.png',
              publicUrl: 'https://midad-worker.example.workers.dev/b2/files/branding/1_cover.png',
              sizeBytes: 512 * 1024,
              contentType: 'image/png',
              mediaKind: 'IMAGE',
              accessLevel: 'public',
            }),
            { status: 201 }
          ),
  });
  assert.equal(okRes.storageProvider, 'b2');
  assert.equal(okRes.accessLevel, 'public');
  assert.equal(okRes.mediaKind, 'IMAGE');
  assert.ok(okRes.url.includes('/b2/files/'));
});

test('executeResumableR2Upload recovers cleanly from expired B2 multipart sessions and handles >50MB files', async () => {
  const storage = createMemoryStorage();
  const fp = buildFileFingerprint(
    { name: 'textbook_60mb.pdf', size: 60 * 1024 * 1024, lastModified: 1700000000 },
    'materials'
  );
  storage.setItem(
    fp,
    JSON.stringify({
      fingerprint: fp,
      fileName: 'textbook_60mb.pdf',
      sizeBytes: 60 * 1024 * 1024,
      folder: 'materials',
      workerBaseUrl: 'https://old-worker.example.workers.dev',
      uploadId: 'up_stale',
      objectKey: 'materials/up_stale_textbook_60mb.pdf',
      partSizeBytes: 5 * 1024 * 1024,
      totalParts: 12,
      uploadedParts: [{ partNumber: 1, etag: '"old"' }],
      updatedAt: Date.now() - 10000,
    })
  );

  let initCount = 0;
  let expiredOnce = true;
  const pdf60Mb = createFakeLargeBlob(60 * 1024 * 1024, 'textbook_60mb.pdf', 'application/x-pdf');
  const uploadedForSession = new Map<string, number[]>();

  const pdfResult = await executeResumableR2Upload({
    workerBaseUrl: 'https://new-worker.example.workers.dev',
    file: pdf60Mb,
    folder: 'materials',
    getAuthToken: async () => 'token_admin',
    limits: DEFAULT_R2_LIMITS,
    storage,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/health')) return new Response(JSON.stringify(HEALTH_OK_B2), { status: 200 });
      if (url.endsWith('/multipart/init')) {
        initCount += 1;
        const id = `up_session_${initCount}`;
        uploadedForSession.set(id, []);
        return new Response(
          JSON.stringify({
            ok: true,
            storageProvider: 'b2',
            uploadId: id,
            objectKey: `materials/${id}_textbook_60mb.pdf`,
            partSizeBytes: 5 * 1024 * 1024,
          }),
          { status: 201 }
        );
      }
      if (url.includes('/multipart/part')) {
        const u = new URL(url);
        const upId = u.searchParams.get('uploadId')!;
        const pn = Number(u.searchParams.get('partNumber'));
        if (upId === 'up_session_1' && pn === 2 && expiredOnce) {
          expiredOnce = false;
          return new Response(JSON.stringify({ error: 'Session expired', code: 'UPLOAD_SESSION_NOT_FOUND' }), {
            status: 404,
          });
        }
        uploadedForSession.get(upId)?.push(pn);
        return new Response(JSON.stringify({ ok: true, partNumber: pn, etag: `"etag-${upId}-${pn}"` }), { status: 200 });
      }
      if (url.endsWith('/multipart/complete')) {
        const body = JSON.parse(String(init?.body || '{}'));
        assert.equal(body.uploadId, 'up_session_2');
        assert.equal(body.parts.length, 12);
        return new Response(
          JSON.stringify({
            ok: true,
            storageProvider: 'b2',
            objectKey: body.objectKey,
            publicUrl: `https://new-worker.example.workers.dev/b2/files/${body.objectKey}`,
            sizeBytes: 60 * 1024 * 1024,
            contentType: 'application/pdf',
            mediaKind: 'PDF',
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    },
  });

  assert.equal(initCount, 2);
  assert.equal(pdfResult.storageProvider, 'b2');
  assert.equal(pdfResult.objectKey, 'materials/up_session_2_textbook_60mb.pdf');
  assert.deepEqual(uploadedForSession.get('up_session_2'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(loadSavedUploadSession(storage, fp), null);
});
