import test from 'node:test';
import assert from 'node:assert/strict';
import cryptoNode from 'node:crypto';
import { createWorkerHandler, clearLimitsCacheForTests } from '../src/index.js';
import { clearJwksCacheForTests } from '../src/auth.js';
import {
  buildCanonicalQueryString,
  createB2S3Client,
  diagnoseB2Config,
  signS3PresignedGetUrl,
  signS3Request,
} from '../src/b2S3Client.js';

function toBase64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function generateTestKeyPair() {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  publicJwk.kid = 'test-key-1';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';
  return { privateKey: kp.privateKey, publicJwk };
}

async function signTestJwt(privateKey, payload) {
  const header = { alg: 'RS256', typ: 'JWT', kid: 'test-key-1' };
  const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${toBase64Url(sig)}`;
}

function createMockB2S3Store(seedObjects = []) {
  const objects = new Map();
  const multiparts = new Map();
  for (const item of seedObjects) {
    objects.set(item.key, {
      key: item.key,
      bytes: item.bytes || new Uint8Array(0),
      size: item.size ?? (item.bytes ? item.bytes.byteLength : 0),
      contentType: item.contentType || 'application/octet-stream',
      metadata: item.metadata || {},
      etag: `"b2-${item.key}"`,
    });
  }
  return { objects, multiparts, forceErrorStatus: 0, forceCompleteXmlError: false, forceLeakMessage: '' };
}

function createMockFetch({ publicJwk, firestoreDocs = {}, firestoreErrorSuffix = null, b2Store = null }) {
  return async (url, init = {}) => {
    const strUrl = String(url);
    if (strUrl.startsWith('https://www.googleapis.com/service_accounts/v1/jwk/')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' },
      });
    }
    if (strUrl.includes('firestore.googleapis.com/v1/')) {
      if (firestoreErrorSuffix && strUrl.includes(firestoreErrorSuffix)) {
        return new Response(JSON.stringify({ error: { status: 'INTERNAL' } }), { status: 500 });
      }
      for (const [suffix, fields] of Object.entries(firestoreDocs)) {
        if (strUrl.endsWith(suffix)) {
          return new Response(JSON.stringify({ fields }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
      }
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (b2Store && /^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com\//.test(strUrl)) {
      const headers = new Headers(init.headers || {});
      const authHeader = headers.get('Authorization') || '';
      assert.ok(authHeader.startsWith('AWS4-HMAC-SHA256 Credential='), 'B2 request must carry AWS4-HMAC-SHA256 SigV4');
      assert.ok(headers.get('x-amz-date'), 'B2 request must carry x-amz-date');
      b2Store.lastUrl = strUrl;
      b2Store.lastAuthHeader = authHeader;

      if (b2Store.forceErrorStatus) {
        return new Response(
          b2Store.forceLeakMessage || 'B2 Service Error',
          { status: b2Store.forceErrorStatus }
        );
      }

      const parsed = new URL(strUrl);
      const method = (init.method || 'GET').toUpperCase();
      const parts = parsed.pathname.split('/').filter(Boolean);
      const objectKey = parts.slice(1).map((s) => decodeURIComponent(s)).join('/');

      if (method === 'GET' && parsed.searchParams.get('list-type') === '2') {
        const itemsXml = Array.from(b2Store.objects.values())
          .map((obj) => `<Contents><Key>${obj.key}</Key><Size>${obj.size}</Size></Contents>`)
          .join('');
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${itemsXml}</ListBucketResult>`,
          { status: 200, headers: { 'content-type': 'application/xml' } }
        );
      }

      if (method === 'POST' && parsed.searchParams.has('uploads')) {
        const uploadId = `b2mp_${crypto.randomUUID().slice(0, 8)}`;
        b2Store.multiparts.set(uploadId, {
          key: objectKey,
          contentType: headers.get('content-type') || 'application/octet-stream',
          metadata: {
            accessLevel: headers.get('x-amz-meta-access-level') || '',
            mediaKind: headers.get('x-amz-meta-media-kind') || '',
            uploadedBy: headers.get('x-amz-meta-uploaded-by') || '',
            originalName: headers.get('x-amz-meta-original-name') || '',
          },
          parts: new Map(),
        });
        return new Response(
          `<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
          { status: 200, headers: { 'content-type': 'application/xml' } }
        );
      }

      if (method === 'PUT' && parsed.searchParams.has('uploadId')) {
        const uploadId = parsed.searchParams.get('uploadId');
        const partNumber = Number(parsed.searchParams.get('partNumber'));
        const session = b2Store.multiparts.get(uploadId);
        if (!session) {
          return new Response(
            '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchUpload</Code><Message>Upload session not found</Message></Error>',
            { status: 404, headers: { 'content-type': 'application/xml' } }
          );
        }
        const bytes = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body || 0);
        const etag = `"b2part-${partNumber}"`;
        session.parts.set(partNumber, { bytes, etag });
        return new Response(null, { status: 200, headers: { ETag: etag } });
      }

      if (method === 'POST' && parsed.searchParams.has('uploadId')) {
        if (b2Store.forceCompleteXmlError) {
          return new Response(
            '<?xml version="1.0" encoding="UTF-8"?><Error><Code>InternalError</Code><Message>Simulated B2 assembly failure</Message></Error>',
            { status: 200, headers: { 'content-type': 'application/xml' } }
          );
        }
        const uploadId = parsed.searchParams.get('uploadId');
        const session = b2Store.multiparts.get(uploadId);
        assert.ok(session, 'Missing B2 multipart session');
        const bodyText = new TextDecoder().decode(init.body);
        const partNums = [...bodyText.matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((m) => Number(m[1]));
        let total = 0;
        const chunks = partNums.map((n) => {
          const p = session.parts.get(n);
          assert.ok(p, `Missing part ${n}`);
          total += p.bytes.byteLength;
          return p.bytes;
        });
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        b2Store.objects.set(objectKey, {
          key: objectKey,
          bytes: merged,
          size: merged.byteLength,
          contentType: session.contentType,
          metadata: session.metadata,
          etag: `"b2mp-complete-${total}"`,
        });
        b2Store.multiparts.delete(uploadId);
        return new Response('<CompleteMultipartUploadResult/>', { status: 200 });
      }

      if (method === 'DELETE' && parsed.searchParams.has('uploadId')) {
        b2Store.multiparts.delete(parsed.searchParams.get('uploadId'));
        return new Response(null, { status: 204 });
      }

      if (method === 'PUT') {
        const bytes = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body || 0);
        const rec = {
          key: objectKey,
          bytes,
          size: bytes.byteLength,
          contentType: headers.get('content-type') || 'application/octet-stream',
          metadata: {
            accessLevel: headers.get('x-amz-meta-access-level') || '',
            mediaKind: headers.get('x-amz-meta-media-kind') || '',
            uploadedBy: headers.get('x-amz-meta-uploaded-by') || '',
            originalName: headers.get('x-amz-meta-original-name') || '',
          },
          etag: `"b2put-${bytes.byteLength}"`,
        };
        b2Store.objects.set(objectKey, rec);
        return new Response(null, { status: 200, headers: { ETag: rec.etag } });
      }

      if (method === 'HEAD') {
        const rec = b2Store.objects.get(objectKey);
        if (!rec) return new Response(null, { status: 404 });
        const respHeaders = {
          'content-length': String(rec.size),
          'content-type': rec.contentType,
          etag: rec.etag,
        };
        if (rec.metadata.accessLevel) respHeaders['x-amz-meta-access-level'] = rec.metadata.accessLevel;
        if (rec.metadata.originalName) respHeaders['x-amz-meta-original-name'] = rec.metadata.originalName;
        return new Response(null, { status: 200, headers: respHeaders });
      }

      if (method === 'GET') {
        const rec = b2Store.objects.get(objectKey);
        if (!rec) return new Response(null, { status: 404 });
        const range = headers.get('Range');
        if (range) {
          const fullMatch = /^bytes=(\d+)-(\d+)$/.exec(range);
          const suffixMatch = /^bytes=-(\d+)$/.exec(range);
          if (fullMatch) {
            const start = Number(fullMatch[1]);
            const end = Number(fullMatch[2]);
            if (start >= rec.size || start > end) {
              return new Response(null, {
                status: 416,
                headers: { 'content-range': `bytes */${rec.size}` },
              });
            }
            const clampedEnd = Math.min(end, rec.size - 1);
            const slice = rec.bytes.slice(start, clampedEnd + 1);
            return new Response(slice, {
              status: 206,
              headers: {
                'content-type': rec.contentType,
                'content-length': String(slice.byteLength),
                'content-range': `bytes ${start}-${clampedEnd}/${rec.size}`,
              },
            });
          }
          if (suffixMatch) {
            const suffix = Number(suffixMatch[1]);
            const start = Math.max(0, rec.size - suffix);
            const slice = rec.bytes.slice(start);
            return new Response(slice, {
              status: 206,
              headers: {
                'content-type': rec.contentType,
                'content-length': String(slice.byteLength),
                'content-range': `bytes ${start}-${rec.size - 1}/${rec.size}`,
              },
            });
          }
        }
        return new Response(rec.bytes, {
          status: 200,
          headers: { 'content-type': rec.contentType, 'content-length': String(rec.size) },
        });
      }

      if (method === 'DELETE') {
        b2Store.objects.delete(objectKey);
        return new Response(null, { status: 204 });
      }
    }

    return new Response('Not Found', { status: 404 });
  };
}

const BASE_ENV_NO_B2 = {
  FIREBASE_PROJECT_ID: 'gen-lang-client-0343268738',
  FIREBASE_DATABASE_ID: 'ai-studio-android-abk-452af8d1-cf14-40e7-aead-48a40e7f239d',
  ALLOWED_ORIGINS: 'https://gen-lang-client-0343268738.web.app,http://localhost:5173',
  READ_ACCESS_MODE: 'authenticated',
  DEFAULT_MAX_VIDEO_MB: '200',
  DEFAULT_MAX_PDF_MB: '100',
  DEFAULT_MAX_IMAGE_MB: '20',
  DEFAULT_TOTAL_LIMIT_GB: '10',
  DEFAULT_B2_LIMIT_GB: '10',
  B2_ENABLED: 'false',
};

const BASE_B2_ENV = {
  ...BASE_ENV_NO_B2,
  B2_ENABLED: 'true',
  B2_ENDPOINT: 'https://s3.us-east-005.backblazeb2.com',
  B2_REGION: 'us-east-005',
  B2_BUCKET_NAME: 'midad-edu-media-2026',
  B2_KEY_ID: '005test_key_id',
  B2_APPLICATION_KEY: 'K005test_app_key_secret',
};

function makeClaims(sub, email, extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: `https://securetoken.google.com/${BASE_ENV_NO_B2.FIREBASE_PROJECT_ID}`,
    aud: BASE_ENV_NO_B2.FIREBASE_PROJECT_ID,
    sub,
    email,
    email_verified: true,
    iat: now - 10,
    exp: now + 3600,
    ...extra,
  };
}

test('Worker protects B2 student files by default (authenticated mode), rejects ?token= query param, and allows explicit public branding assets', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/users/banned_student': { accountStatus: { stringValue: 'BANNED' } },
      },
    }),
  });

  const adminToken = await signTestJwt(
    privateKey,
    makeClaims('admin_1', 'admin@midad.test', { abkRole: 'SUPER_ADMIN' })
  );
  const studentToken = await signTestJwt(privateKey, makeClaims('student_1', 'student@midad.test'));
  const bannedToken = await signTestJwt(privateKey, makeClaims('banned_student', 'banned@midad.test'));

  const mp4Bytes = new Uint8Array(64);
  for (let i = 0; i < mp4Bytes.length; i += 1) mp4Bytes[i] = i;

  const uploadRes = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=lesson_01.mp4&folder=videos', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'video/mp4',
      },
      body: mp4Bytes,
    }),
    BASE_B2_ENV
  );
  assert.equal(uploadRes.status, 201);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.storageProvider, 'b2');
  assert.equal(uploadJson.accessLevel, 'private');
  assert.ok(uploadJson.publicUrl.includes('/b2/files/'));

  // Unauthenticated access to private lesson -> 401
  const unauthLesson = await worker.fetch(new Request(uploadJson.publicUrl), BASE_B2_ENV);
  assert.equal(unauthLesson.status, 401);

  // Query param ?token= must be ignored / rejected -> 401
  const queryTokenLesson = await worker.fetch(
    new Request(`${uploadJson.publicUrl}?token=${encodeURIComponent(studentToken)}`),
    BASE_B2_ENV
  );
  assert.equal(queryTokenLesson.status, 401);

  // Unauthenticated access to non-existent private file -> 401 (no enumeration)
  const unauthMissing = await worker.fetch(
    new Request('https://storage.midad.edu/b2/files/videos/does_not_exist.mp4'),
    BASE_B2_ENV
  );
  assert.equal(unauthMissing.status, 401);

  // Banned student -> 403
  const bannedRes = await worker.fetch(
    new Request(uploadJson.publicUrl, { headers: { Authorization: `Bearer ${bannedToken}` } }),
    BASE_B2_ENV
  );
  assert.equal(bannedRes.status, 403);

  // Authenticated active student -> 200 full + 206 Partial Content
  const fullRes = await worker.fetch(
    new Request(uploadJson.publicUrl, { headers: { Authorization: `Bearer ${studentToken}` } }),
    BASE_B2_ENV
  );
  assert.equal(fullRes.status, 200);
  assert.equal(fullRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(fullRes.headers.get('Accept-Ranges'), 'bytes');

  const rangeRes = await worker.fetch(
    new Request(uploadJson.publicUrl, {
      headers: { Authorization: `Bearer ${studentToken}`, Range: 'bytes=10-29' },
    }),
    BASE_B2_ENV
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('Content-Range'), 'bytes 10-29/64');
  assert.deepEqual(Array.from(new Uint8Array(await rangeRes.arrayBuffer())), Array.from(mp4Bytes.slice(10, 30)));

  const suffixRes = await worker.fetch(
    new Request(uploadJson.publicUrl, {
      headers: { Authorization: `Bearer ${studentToken}`, Range: 'bytes=-8' },
    }),
    BASE_B2_ENV
  );
  assert.equal(suffixRes.status, 206);
  assert.equal(suffixRes.headers.get('Content-Range'), 'bytes 56-63/64');

  const badRangeRes = await worker.fetch(
    new Request(uploadJson.publicUrl, {
      headers: { Authorization: `Bearer ${studentToken}`, Range: 'bytes=999-1200' },
    }),
    BASE_B2_ENV
  );
  assert.equal(badRangeRes.status, 416);

  // Public branding asset uploaded explicitly with accessLevel=public is readable without auth token
  const logoBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const logoUploadRes = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=logo.png&folder=branding&accessLevel=public', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'image/png',
      },
      body: logoBytes,
    }),
    BASE_B2_ENV
  );
  assert.equal(logoUploadRes.status, 201);
  const logoJson = await logoUploadRes.json();
  assert.equal(logoJson.accessLevel, 'public');

  const publicLogoRead = await worker.fetch(new Request(logoJson.publicUrl), BASE_B2_ENV);
  assert.equal(publicLogoRead.status, 200);
  assert.equal(publicLogoRead.headers.get('Cache-Control'), 'public, max-age=3600');
});

test('Worker fails CLOSED (503) when Firestore user status check fails on B2 media read', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store([
    {
      key: 'videos/lesson.mp4',
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'video/mp4',
      metadata: { accessLevel: 'private' },
    },
  ]);
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreErrorSuffix: 'documents/users/student_1',
    }),
  });
  const studentToken = await signTestJwt(privateKey, makeClaims('student_1', 'student@midad.test'));

  const res = await worker.fetch(
    new Request('https://storage.midad.edu/b2/files/videos/lesson.mp4', {
      headers: { Authorization: `Bearer ${studentToken}` },
    }),
    BASE_B2_ENV
  );
  assert.equal(res.status, 503);
});

test('Worker strictly removes R2: /files/* returns 410 R2_REMOVED, provider=r2 returns 400 R2_REMOVED, and /health has no r2Bound', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/admins/admin_only_b2': {
          uid: { stringValue: 'admin_only_b2' },
          active: { booleanValue: true },
          role: { stringValue: 'SUPER_ADMIN' },
        },
      },
    }),
  });
  const adminToken = await signTestJwt(privateKey, makeClaims('admin_only_b2', 'admin@midad.test'));

  // /health preserves service:'midad-r2-worker' for CI guard, removes r2Bound, never claims verified
  const healthRes = await worker.fetch(new Request('https://storage.midad.edu/health'), BASE_B2_ENV);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.service, 'midad-r2-worker');
  assert.equal(healthJson.provider, 'backblaze-b2');
  assert.equal(healthJson.primaryProvider, 'b2');
  assert.equal('r2Bound' in healthJson, false);
  assert.equal(healthJson.verified, false);
  assert.equal(healthJson.b2Verified, false);

  // Legacy /files/* route returns 410 R2_REMOVED
  const legacyGet = await worker.fetch(
    new Request('https://storage.midad.edu/files/videos/old_lesson.mp4'),
    BASE_B2_ENV
  );
  assert.equal(legacyGet.status, 410);
  assert.equal((await legacyGet.json()).code, 'R2_REMOVED');

  // provider=r2 rejected cleanly on upload, multipart, and delete
  const r2Upload = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=clip.mp4&folder=videos&provider=r2', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4' },
      body: new Uint8Array([1, 2, 3]),
    }),
    BASE_B2_ENV
  );
  assert.equal(r2Upload.status, 400);
  assert.equal((await r2Upload.json()).code, 'R2_REMOVED');

  const r2Init = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'a.mp4', contentType: 'video/mp4', sizeBytes: 1024, provider: 'r2' }),
    }),
    BASE_B2_ENV
  );
  assert.equal(r2Init.status, 400);
  assert.equal((await r2Init.json()).code, 'R2_REMOVED');

  const r2Del = await worker.fetch(
    new Request('https://storage.midad.edu/object?key=videos/a.mp4&provider=r2', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    BASE_B2_ENV
  );
  assert.equal(r2Del.status, 400);
  assert.equal((await r2Del.json()).code, 'R2_REMOVED');

  const unknownProvider = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=clip.mp4&folder=videos&provider=gcs', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4' },
      body: new Uint8Array([1, 2, 3]),
    }),
    BASE_B2_ENV
  );
  assert.equal(unknownProvider.status, 400);
  assert.equal((await unknownProvider.json()).code, 'INVALID_STORAGE_PROVIDER');
});

test('Worker supports B2 Resumable Multipart Upload (init -> parts -> complete), abort, and XML error rejection', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({ fetchImpl: createMockFetch({ publicJwk, b2Store }) });
  const adminToken = await signTestJwt(
    privateKey,
    makeClaims('admin_1', 'admin@midad.test', { abkRole: 'SUPER_ADMIN' })
  );
  const studentToken = await signTestJwt(privateKey, makeClaims('student_1', 'student@midad.test'));

  const initRes = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'calculus_full.mp4',
        contentType: 'video/mp4',
        folder: 'videos',
        sizeBytes: 60 * 1024 * 1024,
      }),
    }),
    BASE_B2_ENV
  );
  assert.equal(initRes.status, 201);
  const initJson = await initRes.json();
  assert.equal(initJson.mediaKind, 'VIDEO');
  assert.equal(initJson.storageProvider, 'b2');

  const p1 = await (
    await worker.fetch(
      new Request(
        `https://storage.midad.edu/multipart/part?key=${encodeURIComponent(initJson.objectKey)}&uploadId=${encodeURIComponent(initJson.uploadId)}&partNumber=1`,
        { method: 'PUT', headers: { Authorization: `Bearer ${adminToken}` }, body: new Uint8Array([1, 2, 3, 4]) }
      ),
      BASE_B2_ENV
    )
  ).json();
  const p2 = await (
    await worker.fetch(
      new Request(
        `https://storage.midad.edu/multipart/part?key=${encodeURIComponent(initJson.objectKey)}&uploadId=${encodeURIComponent(initJson.uploadId)}&partNumber=2`,
        { method: 'PUT', headers: { Authorization: `Bearer ${adminToken}` }, body: new Uint8Array([5, 6, 7]) }
      ),
      BASE_B2_ENV
    )
  ).json();

  const completeRes = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/complete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objectKey: initJson.objectKey,
        uploadId: initJson.uploadId,
        parts: [
          { partNumber: 2, etag: p2.etag },
          { partNumber: 1, etag: p1.etag },
        ],
      }),
    }),
    BASE_B2_ENV
  );
  assert.equal(completeRes.status, 200);
  const completed = await completeRes.json();
  assert.equal(completed.storageProvider, 'b2');
  assert.equal(completed.sizeBytes, 7);
  assert.ok(completed.publicUrl.includes('/b2/files/'));

  const getRes = await worker.fetch(
    new Request(completed.publicUrl, { headers: { Authorization: `Bearer ${studentToken}` } }),
    BASE_B2_ENV
  );
  assert.equal(getRes.status, 200);
  assert.deepEqual(Array.from(new Uint8Array(await getRes.arrayBuffer())), [1, 2, 3, 4, 5, 6, 7]);

  // Abort cleans up B2 multipart session
  const init2 = await (
    await worker.fetch(
      new Request('https://storage.midad.edu/multipart/init', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: 'aborted.pdf',
          contentType: 'application/pdf',
          folder: 'materials',
          sizeBytes: 1024,
        }),
      }),
      BASE_B2_ENV
    )
  ).json();
  const abortRes = await worker.fetch(
    new Request(
      `https://storage.midad.edu/multipart/abort?key=${encodeURIComponent(init2.objectKey)}&uploadId=${encodeURIComponent(init2.uploadId)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${adminToken}` } }
    ),
    BASE_B2_ENV
  );
  assert.equal(abortRes.status, 200);
  assert.equal(b2Store.multiparts.size, 0);

  // HTTP 200 XML <Error> in CompleteMultipartUpload MUST fail rather than silently succeeding
  const init3 = await (
    await worker.fetch(
      new Request('https://storage.midad.edu/multipart/init', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: 'xml_fail.mp4',
          contentType: 'video/mp4',
          folder: 'videos',
          sizeBytes: 10 * 1024 * 1024,
        }),
      }),
      BASE_B2_ENV
    )
  ).json();
  const p3 = await (
    await worker.fetch(
      new Request(
        `https://storage.midad.edu/multipart/part?key=${encodeURIComponent(init3.objectKey)}&uploadId=${encodeURIComponent(init3.uploadId)}&partNumber=1`,
        { method: 'PUT', headers: { Authorization: `Bearer ${adminToken}` }, body: new Uint8Array([1, 2, 3]) }
      ),
      BASE_B2_ENV
    )
  ).json();
  b2Store.forceCompleteXmlError = true;
  const xmlCompleteFail = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/complete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objectKey: init3.objectKey,
        uploadId: init3.uploadId,
        parts: [{ partNumber: 1, etag: p3.etag }],
      }),
    }),
    BASE_B2_ENV
  );
  assert.ok(xmlCompleteFail.status >= 400);
});

test('Worker ignores Firestore b2Enabled=true without B2 secrets, enforces B2 quota strictly, and handles delete/traversal/CORS safely', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();

  const b2Store = createMockB2S3Store([
    {
      key: 'videos/existing_b2.mp4',
      size: Math.round(9.95 * 1024 * 1024 * 1024),
      bytes: new Uint8Array([10, 20, 30, 40]),
      contentType: 'video/mp4',
    },
  ]);

  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/platformConfig/main': {
          b2StorageLimitGb: { integerValue: '10' },
          totalStorageLimitGb: { integerValue: '10' },
          b2Enabled: { booleanValue: true },
          maxVideoSizeMb: { integerValue: '200' },
          maxPdfSizeMb: { integerValue: '100' },
          maxImageSizeMb: { integerValue: '20' },
        },
      },
    }),
  });

  const adminToken = await signTestJwt(
    privateKey,
    makeClaims('admin_1', 'admin@midad.test', { abkRole: 'SUPER_ADMIN' })
  );
  const studentToken = await signTestJwt(privateKey, makeClaims('student_1', 'student@midad.test'));

  // Without B2 secrets, Firestore b2Enabled=true CANNOT enable B2
  const qNoB2 = await (
    await worker.fetch(
      new Request('https://storage.midad.edu/quota', { headers: { Authorization: `Bearer ${adminToken}` } }),
      BASE_ENV_NO_B2
    )
  ).json();
  assert.equal(qNoB2.verified, false);
  assert.equal(qNoB2.b2.enabled, false);
  assert.equal(qNoB2.b2.verified, false);
  assert.equal('r2' in qNoB2, false);
  assert.equal('r2Bound' in qNoB2, false);

  const rejectedUpload = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=clip.mp4&folder=videos', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4' },
      body: new Uint8Array([1, 2, 3]),
    }),
    BASE_ENV_NO_B2
  );
  assert.equal(rejectedUpload.status, 503);
  assert.equal((await rejectedUpload.json()).code, 'B2_NOT_CONFIGURED');

  // With B2 configured: 9.95 GB used of 10 GB -> 150 MB upload rejected with 507
  clearLimitsCacheForTests();
  const qLive = await (
    await worker.fetch(
      new Request('https://storage.midad.edu/quota', { headers: { Authorization: `Bearer ${adminToken}` } }),
      BASE_B2_ENV
    )
  ).json();
  assert.equal(qLive.verified, true);
  assert.equal(qLive.primaryProvider, 'b2');
  assert.equal(qLive.b2.enabled, true);
  assert.equal(qLive.b2.verified, true);
  assert.equal(qLive.totalLimitBytes, 10 * 1024 * 1024 * 1024);

  const overflowRes = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'overflow.mp4', contentType: 'video/mp4', sizeBytes: 150 * 1024 * 1024 }),
    }),
    BASE_B2_ENV
  );
  assert.equal(overflowRes.status, 507);

  // Small upload succeeds, delete removes only that key
  const smallUpload = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=tiny.mp4&folder=videos', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4' },
      body: new Uint8Array([11, 22, 33]),
    }),
    BASE_B2_ENV
  );
  assert.equal(smallUpload.status, 201);
  const tinyJson = await smallUpload.json();
  const delRes = await worker.fetch(
    new Request(`https://storage.midad.edu/object?key=${encodeURIComponent(tinyJson.objectKey)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    BASE_B2_ENV
  );
  assert.equal(delRes.status, 200);
  assert.ok(b2Store.objects.has('videos/existing_b2.mp4'));

  // Path traversal blocked
  const traversalRes = await worker.fetch(
    new Request('https://storage.midad.edu/b2/files/%2e%2e%2fsecret.txt', {
      headers: { Authorization: `Bearer ${studentToken}` },
    }),
    BASE_B2_ENV
  );
  assert.equal(traversalRes.status, 400);

  // Disallowed origin gets no CORS header
  const evilCorsRes = await worker.fetch(
    new Request('https://storage.midad.edu/quota', {
      headers: { Origin: 'https://evil.example.com', Authorization: `Bearer ${adminToken}` },
    }),
    BASE_B2_ENV
  );
  assert.equal(evilCorsRes.headers.get('Access-Control-Allow-Origin'), null);
});

test('Worker auth enforces unified strict /admins/{uid} policy (active === true + valid role) and blocks disabled admin claims', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/admins/doc_active_valid': {
          uid: { stringValue: 'doc_active_valid' },
          active: { booleanValue: true },
          role: { stringValue: 'CONTENT_MANAGER' },
        },
        'documents/admins/doc_super_whitespace': {
          uid: { stringValue: 'doc_super_whitespace' },
          active: { booleanValue: true },
          role: { stringValue: ' \u200FSUPER_ADMIN ' },
        },
        'documents/admins/doc_uid_mismatch': {
          uid: { stringValue: 'other_uid' },
          active: { booleanValue: true },
          role: { stringValue: 'SUPER_ADMIN' },
        },
        'documents/admins/doc_missing_uid': {
          active: { booleanValue: true },
          role: { stringValue: 'SUPER_ADMIN' },
        },
        'documents/admins/doc_viewer': {
          uid: { stringValue: 'doc_viewer' },
          active: { booleanValue: true },
          role: { stringValue: 'VIEWER' },
        },
        'documents/admins/doc_missing_active': {
          uid: { stringValue: 'doc_missing_active' },
          role: { stringValue: 'SUPER_ADMIN' },
        },
        'documents/admins/doc_missing_role': {
          uid: { stringValue: 'doc_missing_role' },
          active: { booleanValue: true },
        },
        'documents/admins/doc_invalid_role': {
          uid: { stringValue: 'doc_invalid_role' },
          active: { booleanValue: true },
          role: { stringValue: 'STUDENT' },
        },
        'documents/admins/doc_disabled_with_claim': {
          uid: { stringValue: 'doc_disabled_with_claim' },
          active: { booleanValue: false },
          role: { stringValue: 'SUPER_ADMIN' },
        },
        'documents/admins/doc_viewer_with_super_claim': {
          uid: { stringValue: 'doc_viewer_with_super_claim' },
          active: { booleanValue: true },
          role: { stringValue: 'VIEWER' },
        },
        'documents/admins/doc_string_active_with_claim': {
          uid: { stringValue: 'doc_string_active_with_claim' },
          active: { stringValue: 'true' },
          role: { stringValue: 'SUPER_ADMIN' },
        },
        'documents/admins/doc_super_with_stale_claim': {
          uid: { stringValue: 'doc_super_with_stale_claim' },
          active: { booleanValue: true },
          role: { stringValue: 'SUPER_ADMIN' },
        },
      },
    }),
  });

  for (const okUid of ['doc_active_valid', 'doc_super_whitespace', 'doc_super_with_stale_claim']) {
    const token = await signTestJwt(privateKey, makeClaims(okUid, `${okUid}@midad.test`, { abkRole: 'VIEWER' }));
    const res = await worker.fetch(
      new Request('https://storage.midad.edu/quota', { headers: { Authorization: `Bearer ${token}` } }),
      BASE_B2_ENV
    );
    assert.equal(res.status, 200, `Expected 200 for ${okUid}`);
  }

  for (const deniedUid of [
    'doc_missing_active',
    'doc_missing_role',
    'doc_invalid_role',
    'doc_disabled_with_claim',
    'doc_viewer_with_super_claim',
    'doc_string_active_with_claim',
    'doc_uid_mismatch',
    'doc_missing_uid',
    'doc_viewer',
  ]) {
    const token = await signTestJwt(
      privateKey,
      makeClaims(deniedUid, `${deniedUid}@midad.test`, { abkRole: 'SUPER_ADMIN' })
    );
    const res = await worker.fetch(
      new Request('https://storage.midad.edu/quota', { headers: { Authorization: `Bearer ${token}` } }),
      BASE_B2_ENV
    );
    assert.equal(res.status, 403, `Expected 403 for ${deniedUid}`);
  }
});

test('Worker CORS permits https://abk-educational-app.pages.dev and preview origins', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/admins/admin_pages': {
          uid: { stringValue: 'admin_pages' },
          active: { booleanValue: true },
          role: { stringValue: 'SUPER_ADMIN' },
        },
      },
    }),
  });
  const env = {
    ...BASE_B2_ENV,
    ALLOWED_ORIGINS: 'https://abk-educational-app.pages.dev',
  };
  const token = await signTestJwt(privateKey, makeClaims('admin_pages', 'pages@midad.test'));

  const preflight = await worker.fetch(
    new Request('https://storage.midad.edu/quota', {
      method: 'OPTIONS',
      headers: { Origin: 'https://abc123.abk-educational-app.pages.dev' },
    }),
    env
  );
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get('Access-Control-Allow-Origin'),
    'https://abc123.abk-educational-app.pages.dev'
  );

  const allowedRes = await worker.fetch(
    new Request('https://storage.midad.edu/quota', {
      headers: { Origin: 'https://abk-educational-app.pages.dev', Authorization: `Bearer ${token}` },
    }),
    env
  );
  assert.equal(allowedRes.status, 200);
  assert.equal(allowedRes.headers.get('Access-Control-Allow-Origin'), 'https://abk-educational-app.pages.dev');

  const blockedRes = await worker.fetch(
    new Request('https://storage.midad.edu/quota', {
      headers: { Origin: 'https://untrusted.pages.dev', Authorization: `Bearer ${token}` },
    }),
    env
  );
  assert.equal(blockedRes.headers.get('Access-Control-Allow-Origin'), null);
});

test('Worker enforces /admins/{uid} RBAC across B2 upload, multipart init, and delete for staff roles without Custom Claims', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/admins/role_super': { uid: { stringValue: 'role_super' }, active: { booleanValue: true }, role: { stringValue: 'SUPER_ADMIN' } },
        'documents/admins/role_admin': { uid: { stringValue: 'role_admin' }, active: { booleanValue: true }, role: { stringValue: 'ADMIN' } },
        'documents/admins/role_cm': { uid: { stringValue: 'role_cm' }, active: { booleanValue: true }, role: { stringValue: 'CONTENT_MANAGER' } },
        'documents/admins/role_teacher': { uid: { stringValue: 'role_teacher' }, active: { booleanValue: true }, role: { stringValue: 'TEACHER' } },
        'documents/admins/role_viewer': { uid: { stringValue: 'role_viewer' }, active: { booleanValue: true }, role: { stringValue: 'VIEWER' } },
        'documents/admins/role_inactive': { uid: { stringValue: 'role_inactive' }, active: { booleanValue: false }, role: { stringValue: 'SUPER_ADMIN' } },
      },
    }),
  });

  for (const uid of ['role_super', 'role_admin', 'role_cm', 'role_teacher']) {
    const token = await signTestJwt(privateKey, makeClaims(uid, `${uid}@midad.test`));
    const upRes = await worker.fetch(
      new Request(`https://storage.midad.edu/upload?fileName=${uid}.png&folder=branding`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
        body: new Uint8Array([1, 2, 3, 4]),
      }),
      BASE_B2_ENV
    );
    assert.equal(upRes.status, 201, `Expected 201 upload for ${uid}`);
    const uploaded = await upRes.json();

    const initRes = await worker.fetch(
      new Request('https://storage.midad.edu/multipart/init', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: `${uid}_lesson.mp4`, contentType: 'video/mp4', folder: 'videos', sizeBytes: 10 * 1024 * 1024 }),
      }),
      BASE_B2_ENV
    );
    assert.equal(initRes.status, 201, `Expected 201 multipart init for ${uid}`);

    const delRes = await worker.fetch(
      new Request(`https://storage.midad.edu/object?key=${encodeURIComponent(uploaded.objectKey)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }),
      BASE_B2_ENV
    );
    assert.equal(delRes.status, 200, `Expected 200 delete for ${uid}`);
  }

  for (const deniedUid of ['role_viewer', 'student_plain', 'role_inactive']) {
    const token = await signTestJwt(privateKey, makeClaims(deniedUid, `${deniedUid}@midad.test`));
    const upRes = await worker.fetch(
      new Request('https://storage.midad.edu/upload?fileName=blocked.png&folder=branding', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
        body: new Uint8Array([1, 2, 3]),
      }),
      BASE_B2_ENV
    );
    assert.equal(upRes.status, 403, `Expected 403 upload for ${deniedUid}`);
  }
});

test('Worker returns CORS-aware 404 UPLOAD_SESSION_NOT_FOUND for expired B2 multipart sessions and permits >50MB, .ppt, and application/x-pdf', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/admins/owner_uid': { uid: { stringValue: 'owner_uid' }, active: { booleanValue: true }, role: { stringValue: 'SUPER_ADMIN' } },
      },
    }),
  });
  const env = {
    ...BASE_B2_ENV,
    ALLOWED_ORIGINS: 'https://abk-educational-app.pages.dev,http://localhost:5173',
  };
  const ownerToken = await signTestJwt(privateKey, makeClaims('owner_uid', 'admin@example.test'));

  const missingPartRes = await worker.fetch(
    new Request(
      'https://storage.midad.edu/multipart/part?key=videos/expired.mp4&uploadId=nonexistent_up_id&partNumber=2',
      {
        method: 'PUT',
        headers: { Origin: 'https://abk-educational-app.pages.dev', Authorization: `Bearer ${ownerToken}` },
        body: new Uint8Array([1, 2, 3, 4]),
      }
    ),
    env
  );
  assert.equal(missingPartRes.status, 404);
  assert.equal(missingPartRes.headers.get('Access-Control-Allow-Origin'), 'https://abk-educational-app.pages.dev');
  assert.equal((await missingPartRes.json()).code, 'UPLOAD_SESSION_NOT_FOUND');

  const largeVideoInit = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'physics_120mb.mp4', contentType: 'video/mp4', folder: 'videos', sizeBytes: 120 * 1024 * 1024 }),
    }),
    env
  );
  assert.equal(largeVideoInit.status, 201);

  const largePdfInit = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'workbook_75mb.pdf', contentType: 'application/x-pdf', folder: 'materials', sizeBytes: 75 * 1024 * 1024 }),
    }),
    env
  );
  assert.equal(largePdfInit.status, 201);
  assert.equal((await largePdfInit.json()).mediaKind, 'PDF');

  const pptUpload = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=deck.ppt&folder=materials', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/vnd.ms-powerpoint' },
      body: new Uint8Array([1, 2, 3, 4]),
    }),
    env
  );
  assert.equal(pptUpload.status, 201);
});

test('Worker /b2/signed-url and /signed-url generate short-lived AWS S3 V4 presigned URLs securely with RBAC & ban checks', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store([
    {
      key: 'materials/book_01.pdf',
      bytes: new Uint8Array([37, 80, 68, 70]),
      contentType: 'application/pdf',
      metadata: { accessLevel: 'private', originalName: 'book_01.pdf' },
    },
  ]);
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/users/banned_u': { accountStatus: { stringValue: 'BANNED' } },
      },
    }),
  });
  const studentToken = await signTestJwt(privateKey, makeClaims('student_ok', 'student@midad.test'));
  const bannedToken = await signTestJwt(privateKey, makeClaims('banned_u', 'banned@midad.test'));

  const noCredsRes = await worker.fetch(
    new Request('https://storage.midad.edu/b2/signed-url?key=materials/book_01.pdf', {
      headers: { Authorization: `Bearer ${studentToken}` },
    }),
    BASE_ENV_NO_B2
  );
  assert.equal(noCredsRes.status, 503);
  assert.equal((await noCredsRes.json()).code, 'B2_NOT_CONFIGURED');

  assert.equal(
    (await worker.fetch(new Request('https://storage.midad.edu/b2/signed-url?key=materials/book_01.pdf'), BASE_B2_ENV)).status,
    401
  );
  assert.equal(
    (await worker.fetch(new Request('https://storage.midad.edu/signed-url?key=materials/book_01.pdf', { headers: { Authorization: `Bearer ${bannedToken}` } }), BASE_B2_ENV)).status,
    403
  );
  assert.equal(
    (await worker.fetch(new Request('https://storage.midad.edu/b2/signed-url?key=materials/missing_file.pdf', { headers: { Authorization: `Bearer ${studentToken}` } }), BASE_B2_ENV)).status,
    404
  );

  const signedRes = await worker.fetch(
    new Request(
      'https://storage.midad.edu/b2/signed-url?url=https://storage.midad.edu/b2/files/materials/book_01.pdf&download=1&expiresIn=180',
      { headers: { Authorization: `Bearer ${studentToken}` } }
    ),
    BASE_B2_ENV
  );
  assert.equal(signedRes.status, 200);
  const signedJson = await signedRes.json();
  assert.equal(signedJson.ok, true);
  assert.equal(signedJson.storageProvider, 'b2');
  const parsedSigned = new URL(signedJson.signedUrl);
  assert.equal(parsedSigned.origin, 'https://s3.us-east-005.backblazeb2.com');
  assert.equal(parsedSigned.pathname, '/midad-edu-media-2026/materials/book_01.pdf');
  assert.equal(parsedSigned.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.ok(parsedSigned.searchParams.get('X-Amz-Credential')?.includes('/us-east-005/s3/aws4_request'));
  assert.equal(parsedSigned.searchParams.get('X-Amz-Expires'), '180');
  assert.equal(parsedSigned.searchParams.get('X-Amz-Signature')?.length, 64);
});

function nodeHmac(key, data) {
  return cryptoNode.createHmac('sha256', key).update(data).digest();
}

function nodeSha256Hex(data) {
  return cryptoNode.createHash('sha256').update(data).digest('hex');
}

test('B2 AWS SigV4 request & presigned URL signing match independent Node crypto reference with strict RFC 3986 encoding', async () => {
  const fixedNow = new Date('2026-12-17T08:30:45.000Z');
  const accessKeyId = 'test_b2_key_id';
  const secretAccessKey = 'test_b2_app_secret';
  const region = 'us-east-005';
  const url = 'https://s3.us-east-005.backblazeb2.com/midad-edu-media-2026/videos/lesson%2001.mp4?uploads=';
  const payload = new TextEncoder().encode('hello-b2');

  const signedHeaders = await signS3Request({
    method: 'POST',
    url,
    region,
    accessKeyId,
    secretAccessKey,
    headers: { 'Content-Type': 'video/mp4', 'x-amz-meta-access-level': 'private' },
    bodyBytes: payload,
    now: fixedNow,
  });

  const auth = signedHeaders.get('Authorization');
  assert.ok(auth);
  const sigMatch = /Signature=([a-f0-9]{64})$/.exec(auth);
  assert.ok(sigMatch);

  const urlObj = new URL(url);
  const amzDate = '20261217T083045Z';
  const dateStamp = '20261217';
  const payloadHash = nodeSha256Hex(payload);
  const canonicalHeaders = [
    `content-type:video/mp4`,
    `host:${urlObj.host}`,
    `x-amz-content-sha256:${payloadHash}`,
    `x-amz-date:${amzDate}`,
    `x-amz-meta-access-level:private`,
  ].join('\n') + '\n';
  const signedHeadersList = 'content-type;host;x-amz-content-sha256;x-amz-date;x-amz-meta-access-level';
  const canonicalRequest = [
    'POST',
    urlObj.pathname,
    'uploads=',
    canonicalHeaders,
    signedHeadersList,
    payloadHash,
  ].join('\n');
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, nodeSha256Hex(canonicalRequest)].join('\n');
  const kDate = nodeHmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = nodeHmac(kDate, region);
  const kService = nodeHmac(kRegion, 's3');
  const kSigning = nodeHmac(kService, 'aws4_request');
  const expectedSig = cryptoNode.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  assert.equal(sigMatch[1], expectedSig);

  const disposition = `attachment; filename="physics summary.pdf"; filename*=UTF-8''${encodeURIComponent('ملخص الفيزياء.pdf')}`;
  const presigned = await signS3PresignedGetUrl({
    url: 'https://s3.us-east-005.backblazeb2.com/midad-edu-media-2026/materials/physics_01.pdf',
    region,
    accessKeyId,
    secretAccessKey,
    expiresInSec: 180,
    responseContentDisposition: disposition,
    now: fixedNow,
  });

  assert.equal(presigned.signedUrl.includes('filename%3D%22physics+summary.pdf'), false);
  assert.ok(presigned.signedUrl.includes('filename%3D%22physics%20summary.pdf'));

  const unsignedUrlObj = new URL(presigned.signedUrl);
  const wireSig = unsignedUrlObj.searchParams.get('X-Amz-Signature');
  unsignedUrlObj.searchParams.delete('X-Amz-Signature');
  const presignedCanonicalQuery = buildCanonicalQueryString(unsignedUrlObj);
  const presignedCanonicalReq = [
    'GET',
    unsignedUrlObj.pathname,
    presignedCanonicalQuery,
    `host:${unsignedUrlObj.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const presignedStringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    nodeSha256Hex(presignedCanonicalReq),
  ].join('\n');
  const expectedPresignedSig = cryptoNode.createHmac('sha256', kSigning).update(presignedStringToSign).digest('hex');
  assert.equal(wireSig, expectedPresignedSig);
});

test('B2 S3 client handles paginated ListObjectsV2, Arabic filenames, error redaction (zero secret leakage), and non-secret /health diagnostics', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();

  let listCalls = 0;
  const continuationTokenSample = 'abc+def/ghi=01';
  const pagedB2Client = createB2S3Client(BASE_B2_ENV, async (url) => {
    listCalls += 1;
    const parsed = new URL(String(url));
    if (listCalls === 1) {
      return new Response(
        `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>${continuationTokenSample}</NextContinuationToken><Contents><Key>a.mp4</Key><Size>100</Size></Contents></ListBucketResult>`,
        { status: 200 }
      );
    }
    assert.equal(parsed.searchParams.get('continuation-token'), continuationTokenSample);
    assert.ok(String(url).includes('abc%2Bdef%2Fghi%3D01'));
    return new Response(
      `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>b.pdf</Key><Size>250</Size></Contents></ListBucketResult>`,
      { status: 200 }
    );
  });
  const usage = await pagedB2Client.computeBucketUsage();
  assert.equal(listCalls, 2);
  assert.equal(usage.fileCount, 2);
  assert.equal(usage.usedBytes, 350);

  const secretKeyId = '005very_secret_key_id_do_not_leak';
  const secretAppKey = 'K005very_secret_app_key_do_not_leak';
  const envSecrets = {
    ...BASE_B2_ENV,
    B2_KEY_ID: secretKeyId,
    B2_APPLICATION_KEY: secretAppKey,
  };
  const b2Store = createMockB2S3Store();
  let forceGetError = false;
  const baseFetch = createMockFetch({
    publicJwk,
    b2Store,
    firestoreDocs: {
      'documents/admins/owner_ar': { uid: { stringValue: 'owner_ar' }, active: { booleanValue: true }, role: { stringValue: 'SUPER_ADMIN' } },
    },
  });

  const worker = createWorkerHandler({
    fetchImpl: async (url, init = {}) => {
      const strUrl = String(url);
      if (strUrl.includes('backblazeb2.com') && forceGetError && (init.method || 'GET').toUpperCase() === 'GET' && !strUrl.includes('list-type=2')) {
        return new Response(
          `<Error><Code>InternalError</Code><Message>Failed with ${secretKeyId} and ${secretAppKey}</Message></Error>`,
          { status: 500 }
        );
      }
      return baseFetch(url, init);
    },
  });

  const healthText = await (await worker.fetch(new Request('https://storage.midad.edu/health'), envSecrets)).text();
  assert.equal(healthText.includes(secretKeyId), false);
  assert.equal(healthText.includes(secretAppKey), false);
  const healthJson = JSON.parse(healthText);
  assert.equal(healthJson.b2ConfigStatus.valid, true);
  assert.equal(healthJson.b2ConfigStatus.hasKeyId, true);
  assert.equal(healthJson.b2ConfigStatus.hasApplicationKey, true);

  const diagMissing = diagnoseB2Config({
    B2_ENABLED: 'true',
    B2_ENDPOINT: 'https://s3.us-east-005.backblazeb2.com',
    B2_BUCKET_NAME: 'midad-edu-media-2026',
  });
  assert.equal(diagMissing.valid, false);
  assert.deepEqual(diagMissing.missingVars, ['B2_KEY_ID', 'B2_APPLICATION_KEY']);

  const ownerToken = await signTestJwt(privateKey, makeClaims('owner_ar', 'owner@midad.test'));
  const studentToken = await signTestJwt(privateKey, makeClaims('student_ar', 'student@midad.test'));

  const upArabicRes = await worker.fetch(
    new Request(
      `https://storage.midad.edu/upload?fileName=${encodeURIComponent('ملخص الفيزياء.pdf')}&folder=materials`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/pdf' },
        body: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]),
      }
    ),
    envSecrets
  );
  assert.equal(upArabicRes.status, 201);
  const upArabicJson = await upArabicRes.json();

  const b2ClientDirect = createB2S3Client(envSecrets, baseFetch);
  const headArabic = await b2ClientDirect.headObject(upArabicJson.objectKey);
  assert.equal(headArabic.customMetadata.originalName, 'ملخص الفيزياء.pdf');

  // Ensure error messages redact accidentally echoed B2 secrets
  forceGetError = true;
  const failedReadRes = await worker.fetch(
    new Request(upArabicJson.publicUrl, { headers: { Authorization: `Bearer ${studentToken}` } }),
    envSecrets
  );
  const failedReadText = await failedReadRes.text();
  assert.equal(failedReadRes.status, 503);
  assert.equal(failedReadText.includes(secretKeyId), false);
  assert.equal(failedReadText.includes(secretAppKey), false);
  assert.equal(JSON.parse(failedReadText).code, 'B2_UNAVAILABLE');
});

test('Worker separates static /health config from live /b2/verify ListObjectsV2 check and classifies S3 errors safely', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  let mode = 'ok';
  let lastListUrl = '';

  const baseFetch = createMockFetch({
    publicJwk,
    b2Store,
    firestoreDocs: {
      'documents/admins/owner_verify': {
        uid: { stringValue: 'owner_verify' },
        active: { booleanValue: true },
        role: { stringValue: 'SUPER_ADMIN' },
      },
    },
  });

  const worker = createWorkerHandler({
    fetchImpl: async (url, init = {}) => {
      const strUrl = String(url);
      if (strUrl.includes('backblazeb2.com') && strUrl.includes('list-type=2')) {
        lastListUrl = strUrl;
        if (mode === 'access_denied') {
          return new Response(
            '<Error><Code>AccessDenied</Code><Message>Key lacks listFiles capability</Message></Error>',
            { status: 403 }
          );
        }
        if (mode === 'bad_xml') {
          return new Response('<html>proxy ok</html>', { status: 200 });
        }
      }
      return baseFetch(url, init);
    },
  });

  const secretKey = 'K005super_secret_verify_key';
  const envB2 = { ...BASE_B2_ENV, B2_APPLICATION_KEY: secretKey };

  // /health never runs ListObjectsV2 and never claims verified:true
  const healthJson = await (await worker.fetch(new Request('https://storage.midad.edu/health'), envB2)).json();
  assert.equal(healthJson.verified, false);
  assert.equal(healthJson.connectionChecked, false);
  assert.equal(healthJson.b2Verified, false);
  assert.equal(healthJson.b2VerificationState, 'not_checked');
  assert.equal(lastListUrl, '');

  const ownerToken = await signTestJwt(privateKey, makeClaims('owner_verify', 'owner@midad.test'));
  const studentToken = await signTestJwt(privateKey, makeClaims('student_verify', 'student@midad.test'));

  assert.equal((await worker.fetch(new Request('https://storage.midad.edu/b2/verify'), envB2)).status, 401);
  assert.equal(
    (await worker.fetch(new Request('https://storage.midad.edu/b2/verify', { headers: { Authorization: `Bearer ${studentToken}` } }), envB2)).status,
    403
  );

  // Success
  const okRes = await worker.fetch(
    new Request('https://storage.midad.edu/b2/verify', { headers: { Authorization: `Bearer ${ownerToken}` } }),
    envB2
  );
  const okText = await okRes.text();
  assert.equal(okText.includes(secretKey), false);
  const okJson = JSON.parse(okText);
  assert.equal(okRes.status, 200);
  assert.equal(okJson.b2Verified, true);
  assert.equal(okJson.verificationState, 'verified');
  assert.ok(lastListUrl.includes('list-type=2') && lastListUrl.includes('max-keys=1'));
  assert.ok(okJson.checkedAt);

  // AccessDenied
  mode = 'access_denied';
  const deniedRes = await worker.fetch(
    new Request('https://storage.midad.edu/b2/verify', { headers: { Authorization: `Bearer ${ownerToken}` } }),
    envB2
  );
  const deniedJson = JSON.parse(await deniedRes.text());
  assert.equal(deniedRes.status, 503);
  assert.equal(deniedJson.b2Verified, false);
  assert.equal(deniedJson.errorCode, 'AccessDenied');

  // /quota stays unverified on AccessDenied and keeps primaryProvider:'b2'
  const quotaFailedJson = await (
    await worker.fetch(
      new Request('https://storage.midad.edu/quota', { headers: { Authorization: `Bearer ${ownerToken}` } }),
      envB2
    )
  ).json();
  assert.equal(quotaFailedJson.verified, false);
  assert.equal(quotaFailedJson.b2.verified, false);
  assert.equal(quotaFailedJson.b2.enabled, false);
  assert.equal(quotaFailedJson.b2.errorCode, 'AccessDenied');
  assert.equal(quotaFailedJson.primaryProvider, 'b2');

  // Non-S3 HTML 200 rejected
  mode = 'bad_xml';
  const badXmlJson = await (
    await worker.fetch(
      new Request('https://storage.midad.edu/b2/verify', { headers: { Authorization: `Bearer ${ownerToken}` } }),
      envB2
    )
  ).json();
  assert.equal(badXmlJson.b2Verified, false);
  assert.equal(badXmlJson.errorCode, 'InvalidXmlResponse');
});

test('B2 AWS SigV4 matches official AWS S3 test vectors bit-for-bit', async () => {
  const accessKeyId = 'AKIAIOSFODNN7EXAMPLE';
  const secretAccessKey = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
  const fixedNow = new Date('2013-05-24T00:00:00.000Z');

  // Official AWS S3 SigV4 vector 1: GET Object with Range header
  const getHeaders = await signS3Request({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    region: 'us-east-1',
    accessKeyId,
    secretAccessKey,
    headers: { Range: 'bytes=0-9' },
    now: fixedNow,
  });
  assert.equal(
    /Signature=([a-f0-9]{64})$/.exec(getHeaders.get('Authorization') || '')?.[1],
    'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
  );

  // Official AWS S3 SigV4 vector 2: GET Bucket List Objects
  const listHeaders = await signS3Request({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J',
    region: 'us-east-1',
    accessKeyId,
    secretAccessKey,
    now: fixedNow,
  });
  assert.equal(
    /Signature=([a-f0-9]{64})$/.exec(listHeaders.get('Authorization') || '')?.[1],
    '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7'
  );
});

test('B2 ListObjectsV2 canonicalizes wire URL, encodes RFC 3986 chars/Arabic/duplicates, and omits Host header override', async () => {
  const fixedNow = new Date('2026-12-25T10:15:30.000Z');
  const accessKeyId = '005test_key_id';
  const secretAccessKey = 'K005test_app_key_secret';
  const region = 'us-east-005';
  const host = 's3.us-east-005.backblazeb2.com';
  const bucketPath = '/midad-edu-media-2026/';

  // Unsorted query params + continuation-token with +, /, = + RFC 3986 special chars + duplicate keys
  const rawUrl =
    `https://${host}${bucketPath}` +
    `?prefix=${encodeURIComponent("درس !'()*~ 01")}` +
    `&list-type=2` +
    `&continuation-token=${encodeURIComponent('abc+def/ghi=01')}` +
    `&max-keys=1000` +
    `&a=2&a=1`;
  const canonicalQuery = buildCanonicalQueryString(new URL(rawUrl));
  assert.equal(
    canonicalQuery,
    `a=1&a=2&continuation-token=abc%2Bdef%2Fghi%3D01&list-type=2&max-keys=1000&prefix=%D8%AF%D8%B1%D8%B3%20%21%27%28%29%2A~%2001`
  );

  // Verify signedFetch sends exact canonicalized wireUrl matching what was signed, without overriding Host header
  const captured = [];
  const client = createB2S3Client(BASE_B2_ENV, async (url, init = {}) => {
    captured.push({ url: String(url), headers: new Headers(init.headers || {}) });
    return new Response(
      '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>',
      { status: 200, headers: { 'content-type': 'application/xml' } }
    );
  });
  await client.verifyConnection();
  assert.equal(captured.length, 1);
  assert.equal(
    captured[0].url,
    'https://s3.us-east-005.backblazeb2.com/midad-edu-media-2026/?list-type=2&max-keys=1'
  );
  // Host header must NOT be explicitly forced on fetch init Headers in Workers runtime
  assert.equal(captured[0].headers.has('host'), false);

  // Cross-check exact SigV4 signature for unsorted ListObjectsV2 URL with special chars & Arabic prefix
  const signedHeaders = await signS3Request({
    method: 'GET',
    url: rawUrl,
    region,
    accessKeyId,
    secretAccessKey,
    now: fixedNow,
  });
  const auth = signedHeaders.get('Authorization') || '';
  const actualSig = /Signature=([a-f0-9]{64})$/.exec(auth)?.[1];
  assert.ok(actualSig);

  const amzDate = '20261225T101530Z';
  const dateStamp = '20261225';
  const emptyHash = nodeSha256Hex('');
  const canonicalRequest = [
    'GET',
    bucketPath,
    canonicalQuery,
    `host:${host}\nx-amz-content-sha256:${emptyHash}\nx-amz-date:${amzDate}\n`,
    'host;x-amz-content-sha256;x-amz-date',
    emptyHash,
  ].join('\n');
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, nodeSha256Hex(canonicalRequest)].join('\n');
  const kDate = nodeHmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = nodeHmac(kDate, region);
  const kService = nodeHmac(kRegion, 's3');
  const kSigning = nodeHmac(kService, 'aws4_request');
  const expectedSig = cryptoNode.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  assert.equal(actualSig, expectedSig);
});

test('diagnoseB2Config flags quotes, whitespace, invisible Unicode, and swapped credentials without leaking secrets', () => {
  const quotedKey = '"005quoted_secret_key_id"';
  const spacedSecret = 'K005secret with space';
  const diag1 = diagnoseB2Config({
    ...BASE_B2_ENV,
    B2_KEY_ID: quotedKey,
    B2_APPLICATION_KEY: spacedSecret,
  });
  assert.equal(diag1.valid, false);
  assert.ok(diag1.invalidVars.includes('B2_KEY_ID'));
  assert.ok(diag1.invalidVars.includes('B2_APPLICATION_KEY'));
  assert.ok(diag1.credentialIssues.some((msg) => msg.includes('B2_KEY_ID')));
  assert.ok(diag1.credentialIssues.some((msg) => msg.includes('B2_APPLICATION_KEY')));
  const serialized1 = JSON.stringify(diag1);
  assert.equal(serialized1.includes('quoted_secret_key_id'), false);
  assert.equal(serialized1.includes('with space'), false);

  const invisibleKey = '005key\u200Bhidden';
  const diag2 = diagnoseB2Config({
    ...BASE_B2_ENV,
    B2_KEY_ID: invisibleKey,
    B2_APPLICATION_KEY: 'K005clean_app_key',
  });
  assert.equal(diag2.valid, false);
  assert.ok(diag2.invalidVars.includes('B2_KEY_ID'));
  assert.equal(JSON.stringify(diag2).includes('hidden'), false);

  const diagSwapped = diagnoseB2Config({
    ...BASE_B2_ENV,
    B2_KEY_ID: 'K005actually_an_app_key',
    B2_APPLICATION_KEY: '005actually_a_key_id',
  });
  assert.ok(diagSwapped.credentialIssues.includes('B2_CREDENTIALS_POSSIBLY_SWAPPED'));
  assert.equal(JSON.stringify(diagSwapped).includes('actually_an_app_key'), false);
  assert.equal(JSON.stringify(diagSwapped).includes('actually_a_key_id'), false);
});

test('Worker /b2/verify handles 403 SignatureDoesNotMatch XML attributes, gives actionable hint, and redacts credentials/signatures', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const secretKeyId = '005sig_test_key_id_secret';
  const secretAppKey = 'K005sig_test_app_key_secret';
  const fakeSignature = 'a'.repeat(64);
  const envB2 = {
    ...BASE_B2_ENV,
    B2_KEY_ID: secretKeyId,
    B2_APPLICATION_KEY: secretAppKey,
  };

  const baseFetch = createMockFetch({
    publicJwk,
    b2Store,
    firestoreDocs: {
      'documents/admins/owner_sig': {
        uid: { stringValue: 'owner_sig' },
        active: { booleanValue: true },
        role: { stringValue: 'SUPER_ADMIN' },
      },
    },
  });

  const worker = createWorkerHandler({
    fetchImpl: async (url, init = {}) => {
      const strUrl = String(url);
      if (strUrl.includes('backblazeb2.com') && strUrl.includes('list-type=2')) {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><Error xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated does not match for AWS4-HMAC-SHA256 Credential=${secretKeyId}/20261225/us-east-005/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=${fakeSignature} secret=${secretAppKey}</Message></Error>`,
          { status: 403, headers: { 'content-type': 'application/xml' } }
        );
      }
      return baseFetch(url, init);
    },
  });

  const ownerToken = await signTestJwt(privateKey, makeClaims('owner_sig', 'owner@midad.test'));
  const res = await worker.fetch(
    new Request('https://storage.midad.edu/b2/verify', {
      headers: { Authorization: `Bearer ${ownerToken}` },
    }),
    envB2
  );
  const rawBody = await res.text();
  assert.equal(res.status, 503);
  assert.equal(rawBody.includes(secretKeyId), false);
  assert.equal(rawBody.includes(secretAppKey), false);
  assert.equal(rawBody.includes(fakeSignature), false);
  assert.equal(rawBody.includes('AWS4-HMAC-SHA256 Credential='), false);

  const json = JSON.parse(rawBody);
  assert.equal(json.b2Verified, false);
  assert.equal(json.errorCode, 'SignatureDoesNotMatch');
  assert.ok(String(json.error || '').includes('B2_APPLICATION_KEY'));
});

test('LEGACY_R2_READONLY_BUCKET allows GET/HEAD /files/* with full auth/ban/Range 206 parity and strictly blocks all R2 writes/deletes', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();

  const legacyObjects = new Map([
    [
      'videos/legacy_lesson.mp4',
      {
        bytes: new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]),
        contentType: 'video/mp4',
        customMetadata: { accessLevel: 'private' },
        etag: '"legacy-vid-1"',
      },
    ],
    [
      'branding/legacy_logo.png',
      {
        bytes: new Uint8Array([137, 80, 78, 71]),
        contentType: 'image/png',
        customMetadata: { accessLevel: 'public' },
        etag: '"legacy-logo-1"',
      },
    ],
  ]);

  let forbiddenWriteCalls = 0;
  const legacyReadOnlyBucket = {
    async head(key) {
      const rec = legacyObjects.get(key);
      if (!rec) return null;
      return {
        key,
        size: rec.bytes.byteLength,
        httpMetadata: { contentType: rec.contentType },
        customMetadata: rec.customMetadata,
        httpEtag: rec.etag,
      };
    },
    async get(key, opts) {
      const rec = legacyObjects.get(key);
      if (!rec) return null;
      const slice = opts?.range
        ? rec.bytes.slice(opts.range.offset, opts.range.offset + opts.range.length)
        : rec.bytes;
      return {
        key,
        size: rec.bytes.byteLength,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(slice);
            controller.close();
          },
        }),
      };
    },
    async put() {
      forbiddenWriteCalls += 1;
      throw new Error('R2 put must never be called');
    },
    async delete() {
      forbiddenWriteCalls += 1;
      throw new Error('R2 delete must never be called');
    },
    async createMultipartUpload() {
      forbiddenWriteCalls += 1;
      throw new Error('R2 multipart must never be called');
    },
  };

  const envWithLegacyR2 = {
    ...BASE_B2_ENV,
    LEGACY_R2_READONLY_BUCKET: legacyReadOnlyBucket,
  };

  let firestoreErrorSuffix = null;
  const worker = createWorkerHandler({
    fetchImpl: async (url, init = {}) =>
      createMockFetch({
        publicJwk,
        b2Store,
        firestoreErrorSuffix,
        firestoreDocs: {
          'documents/users/banned_legacy': { accountStatus: { stringValue: 'BANNED' } },
          'documents/admins/admin_legacy': {
            uid: { stringValue: 'admin_legacy' },
            active: { booleanValue: true },
            role: { stringValue: 'SUPER_ADMIN' },
          },
        },
      })(url, init),
  });

  const studentToken = await signTestJwt(privateKey, makeClaims('student_legacy', 'student@midad.test'));
  const bannedToken = await signTestJwt(privateKey, makeClaims('banned_legacy', 'banned@midad.test'));
  const adminToken = await signTestJwt(privateKey, makeClaims('admin_legacy', 'admin@midad.test'));

  // /health keeps B2 as primaryProvider, removes r2Bound, reports legacyR2ReadOnlyBound: true
  const healthJson = await (
    await worker.fetch(new Request('https://storage.midad.edu/health'), envWithLegacyR2)
  ).json();
  assert.equal(healthJson.primaryProvider, 'b2');
  assert.equal('r2Bound' in healthJson, false);
  assert.equal(healthJson.legacyR2ReadOnlyBound, true);

  // Unauthenticated read to private legacy file -> 401
  assert.equal(
    (
      await worker.fetch(
        new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4'),
        envWithLegacyR2
      )
    ).status,
    401
  );

  // Query param ?token= must be ignored / rejected -> 401
  assert.equal(
    (
      await worker.fetch(
        new Request(
          `https://storage.midad.edu/files/videos/legacy_lesson.mp4?token=${encodeURIComponent(studentToken)}`
        ),
        envWithLegacyR2
      )
    ).status,
    401
  );

  // Unauthenticated missing key -> 401 (no enumeration)
  assert.equal(
    (
      await worker.fetch(
        new Request('https://storage.midad.edu/files/videos/nonexistent.mp4'),
        envWithLegacyR2
      )
    ).status,
    401
  );

  // Banned student -> 403
  assert.equal(
    (
      await worker.fetch(
        new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4', {
          headers: { Authorization: `Bearer ${bannedToken}` },
        }),
        envWithLegacyR2
      )
    ).status,
    403
  );

  // Firestore status check failure -> 503 fail-closed
  firestoreErrorSuffix = 'documents/users/student_legacy';
  assert.equal(
    (
      await worker.fetch(
        new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4', {
          headers: { Authorization: `Bearer ${studentToken}` },
        }),
        envWithLegacyR2
      )
    ).status,
    503
  );
  firestoreErrorSuffix = null;

  // Authenticated student: full GET 200
  const getRes = await worker.fetch(
    new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4', {
      headers: { Authorization: `Bearer ${studentToken}` },
    }),
    envWithLegacyR2
  );
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(getRes.headers.get('X-Storage-Provider'), 'r2-legacy-readonly');
  assert.deepEqual(
    Array.from(new Uint8Array(await getRes.arrayBuffer())),
    [10, 20, 30, 40, 50, 60, 70, 80]
  );

  // Authenticated student: Range 206 GET & HEAD + 416 invalid range
  const rangeRes = await worker.fetch(
    new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4', {
      headers: { Authorization: `Bearer ${studentToken}`, Range: 'bytes=2-5' },
    }),
    envWithLegacyR2
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('Content-Range'), 'bytes 2-5/8');
  assert.deepEqual(Array.from(new Uint8Array(await rangeRes.arrayBuffer())), [30, 40, 50, 60]);

  const headRes = await worker.fetch(
    new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4', {
      method: 'HEAD',
      headers: { Authorization: `Bearer ${studentToken}`, Range: 'bytes=0-3' },
    }),
    envWithLegacyR2
  );
  assert.equal(headRes.status, 206);
  assert.equal(headRes.headers.get('Content-Length'), '4');

  const badRangeRes = await worker.fetch(
    new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4', {
      headers: { Authorization: `Bearer ${studentToken}`, Range: 'bytes=100-200' },
    }),
    envWithLegacyR2
  );
  assert.equal(badRangeRes.status, 416);

  // Explicit public legacy branding asset readable without auth token
  const publicRes = await worker.fetch(
    new Request('https://storage.midad.edu/files/branding/legacy_logo.png'),
    envWithLegacyR2
  );
  assert.equal(publicRes.status, 200);
  assert.equal(publicRes.headers.get('Cache-Control'), 'public, max-age=3600');

  // Authenticated missing key -> 404
  assert.equal(
    (
      await worker.fetch(
        new Request('https://storage.midad.edu/files/videos/missing.mp4', {
          headers: { Authorization: `Bearer ${studentToken}` },
        }),
        envWithLegacyR2
      )
    ).status,
    404
  );

  // All non-GET/HEAD/OPTIONS methods on /files/* MUST fail with 405 R2_READONLY
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const blockedRes = await worker.fetch(
      new Request('https://storage.midad.edu/files/videos/legacy_lesson.mp4', {
        method,
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      envWithLegacyR2
    );
    assert.equal(blockedRes.status, 405, `Expected 405 for ${method} /files/*`);
    assert.equal(blockedRes.headers.get('Allow'), 'GET, HEAD, OPTIONS');
    assert.equal((await blockedRes.json()).code, 'R2_READONLY');
  }

  // Write/multipart/delete routes still reject provider=r2 (400 R2_REMOVED) and route new uploads to B2 only
  const r2Upload = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=new.mp4&folder=videos&provider=r2', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4' },
      body: new Uint8Array([1, 2, 3]),
    }),
    envWithLegacyR2
  );
  assert.equal(r2Upload.status, 400);
  assert.equal((await r2Upload.json()).code, 'R2_REMOVED');

  const r2Init = await worker.fetch(
    new Request('https://storage.midad.edu/multipart/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'a.mp4', contentType: 'video/mp4', sizeBytes: 1024, provider: 'r2' }),
    }),
    envWithLegacyR2
  );
  assert.equal(r2Init.status, 400);
  assert.equal((await r2Init.json()).code, 'R2_REMOVED');

  const r2Del = await worker.fetch(
    new Request('https://storage.midad.edu/object?key=videos/a.mp4&provider=r2', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    envWithLegacyR2
  );
  assert.equal(r2Del.status, 400);
  assert.equal((await r2Del.json()).code, 'R2_REMOVED');

  const normalUpload = await worker.fetch(
    new Request('https://storage.midad.edu/upload?fileName=fresh_b2.mp4&folder=videos', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'video/mp4' },
      body: new Uint8Array([9, 8, 7]),
    }),
    envWithLegacyR2
  );
  assert.equal(normalUpload.status, 201);
  const normalJson = await normalUpload.json();
  assert.equal(normalJson.storageProvider, 'b2');
  assert.ok(normalJson.publicUrl.includes('/b2/files/'));
  assert.equal(forbiddenWriteCalls, 0);
});

test('Worker GET /b2/verify strictly restricts access to active SUPER_ADMIN and rejects ADMIN, CONTENT_MANAGER, TEACHER, VIEWER, inactive SUPER_ADMIN, and STUDENT', async () => {
  clearJwksCacheForTests();
  clearLimitsCacheForTests();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const b2Store = createMockB2S3Store();
  const worker = createWorkerHandler({
    fetchImpl: createMockFetch({
      publicJwk,
      b2Store,
      firestoreDocs: {
        'documents/admins/v_super': {
          uid: { stringValue: 'v_super' },
          active: { booleanValue: true },
          role: { stringValue: 'SUPER_ADMIN' },
        },
        'documents/admins/v_admin': {
          uid: { stringValue: 'v_admin' },
          active: { booleanValue: true },
          role: { stringValue: 'ADMIN' },
        },
        'documents/admins/v_cm': {
          uid: { stringValue: 'v_cm' },
          active: { booleanValue: true },
          role: { stringValue: 'CONTENT_MANAGER' },
        },
        'documents/admins/v_teacher': {
          uid: { stringValue: 'v_teacher' },
          active: { booleanValue: true },
          role: { stringValue: 'TEACHER' },
        },
        'documents/admins/v_viewer': {
          uid: { stringValue: 'v_viewer' },
          active: { booleanValue: true },
          role: { stringValue: 'VIEWER' },
        },
        'documents/admins/v_disabled_super': {
          uid: { stringValue: 'v_disabled_super' },
          active: { booleanValue: false },
          role: { stringValue: 'SUPER_ADMIN' },
        },
      },
    }),
  });

  // Unauthenticated -> 401
  assert.equal(
    (await worker.fetch(new Request('https://storage.midad.edu/b2/verify'), BASE_B2_ENV)).status,
    401
  );

  // Active SUPER_ADMIN (even without Custom Claim) -> 200
  const superToken = await signTestJwt(privateKey, makeClaims('v_super', 'super@midad.test'));
  const superRes = await worker.fetch(
    new Request('https://storage.midad.edu/b2/verify', {
      headers: { Authorization: `Bearer ${superToken}` },
    }),
    BASE_B2_ENV
  );
  assert.equal(superRes.status, 200);
  assert.equal((await superRes.json()).b2Verified, true);

  // Lower roles, inactive SUPER_ADMIN with stale claim, and plain STUDENT -> 403
  const deniedCases = [
    ['v_admin', { abkRole: 'SUPER_ADMIN' }], // admins/{uid} overrides stale claim
    ['v_cm', {}],
    ['v_teacher', {}],
    ['v_viewer', {}],
    ['v_disabled_super', { abkRole: 'SUPER_ADMIN' }],
    ['v_student', {}],
  ];
  for (const [uid, extraClaims] of deniedCases) {
    const token = await signTestJwt(privateKey, makeClaims(uid, `${uid}@midad.test`, extraClaims));
    const res = await worker.fetch(
      new Request('https://storage.midad.edu/b2/verify', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      BASE_B2_ENV
    );
    assert.equal(res.status, 403, `Expected 403 for ${uid} on GET /b2/verify`);
  }
});

