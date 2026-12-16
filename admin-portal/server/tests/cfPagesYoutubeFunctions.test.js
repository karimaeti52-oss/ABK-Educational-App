import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as statusFn from '../../functions/api/youtube/status.js';
import * as fetchFn from '../../functions/api/youtube/playlist/fetch.js';
import * as analyzeFn from '../../functions/api/youtube/playlist/analyze.js';
import {
  clearPagesJwksCacheForTests,
  DEFAULT_FIREBASE_DATABASE_ID,
  DEFAULT_FIREBASE_PROJECT_ID,
} from '../cfPagesYoutubeRuntime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORTAL_ROOT = path.resolve(__dirname, '../..');

function toBase64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function createRsaTestKeyPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  publicJwk.kid = 'test-kid-1';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';
  return { privateKey: pair.privateKey, publicJwk };
}

async function signTestFirebaseJwt(privateKey, payloadOverrides = {}, expOffsetSeconds = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' };
  const payload = {
    iss: `https://securetoken.google.com/${DEFAULT_FIREBASE_PROJECT_ID}`,
    aud: DEFAULT_FIREBASE_PROJECT_ID,
    auth_time: now - 60,
    iat: now - 60,
    exp: now + expOffsetSeconds,
    sub: 'uid_default',
    email: 'staff@midad.edu',
    email_verified: true,
    ...payloadOverrides,
  };
  const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${toBase64Url(sig)}`;
}

function jsonResp(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeFirestoreAdminDoc(uid, role, active = true, extraFields = {}) {
  const fields = {
    uid: { stringValue: uid },
    role: { stringValue: role },
    active: { booleanValue: active },
    ...extraFields,
  };
  return { fields };
}

function buildContext(url, { method = 'GET', headers = {}, body = undefined, env = {} } = {}) {
  const waitUntilPromises = [];
  const init = {
    method,
    headers: new Headers(headers),
  };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers.has('Content-Type')) {
      init.headers.set('Content-Type', 'application/json');
    }
  }
  return {
    request: new Request(url, init),
    env,
    waitUntil(p) {
      waitUntilPromises.push(p);
    },
    _drainWaitUntil: () => Promise.allSettled(waitUntilPromises),
  };
}

test('Cloudflare Pages Functions files contain zero process.env, express, or firebase-admin references', () => {
  const runtimeFiles = [
    path.join(PORTAL_ROOT, 'functions/api/youtube/status.js'),
    path.join(PORTAL_ROOT, 'functions/api/youtube/playlist/fetch.js'),
    path.join(PORTAL_ROOT, 'functions/api/youtube/playlist/analyze.js'),
    path.join(PORTAL_ROOT, 'server/cfPagesYoutubeRuntime.js'),
    path.join(PORTAL_ROOT, 'server/youtubePlaylistService.js'),
    path.join(PORTAL_ROOT, 'server/aiPlaylistOrganizer.js'),
  ];

  for (const filePath of runtimeFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(
      /\bprocess\.env\b/.test(content),
      false,
      `${path.relative(PORTAL_ROOT, filePath)} must not reference process.env`
    );
    assert.equal(
      /firebase-admin|['"]express['"]|['"]zod['"]/.test(content),
      false,
      `${path.relative(PORTAL_ROOT, filePath)} must stay free of node/express/firebase-admin/zod`
    );
  }
});

test('Pages Functions enforce JWT auth, all 5 RBAC roles, active=true check, CORS, and 405 methods', async () => {
  const { privateKey, publicJwk } = await createRsaTestKeyPair();
  const originalFetch = globalThis.fetch;

  const adminsMap = {
    uid_super: makeFirestoreAdminDoc('uid_super', 'SUPER_ADMIN', true),
    uid_admin: makeFirestoreAdminDoc('uid_admin', 'ADMIN', true),
    uid_mgr: makeFirestoreAdminDoc('uid_mgr', 'CONTENT_MANAGER', true),
    uid_teacher: makeFirestoreAdminDoc('uid_teacher', 'TEACHER', true, {
      teacherId: { stringValue: 't_1' },
    }),
    uid_viewer: makeFirestoreAdminDoc('uid_viewer', 'VIEWER', true),
    uid_disabled: makeFirestoreAdminDoc('uid_disabled', 'SUPER_ADMIN', false),
    uid_mismatch: makeFirestoreAdminDoc('wrong_other_uid', 'ADMIN', true),
  };

  globalThis.fetch = async (input) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    if (u.hostname === 'www.googleapis.com' && u.pathname.includes('securetoken@system')) {
      return jsonResp(200, { keys: [publicJwk] });
    }
    if (u.hostname === 'firestore.googleapis.com' && u.pathname.includes('/documents/admins/')) {
      const uid = decodeURIComponent(u.pathname.split('/documents/admins/')[1]);
      if (adminsMap[uid]) {
        return jsonResp(200, adminsMap[uid]);
      }
      return jsonResp(404, { error: { status: 'NOT_FOUND' } });
    }
    return jsonResp(404, {});
  };

  clearPagesJwksCacheForTests();
  const env = {
    FIREBASE_PROJECT_ID: DEFAULT_FIREBASE_PROJECT_ID,
    FIREBASE_DATABASE_ID: DEFAULT_FIREBASE_DATABASE_ID,
    YOUTUBE_API_KEY: 'AIzaTestPagesKey1234567890123456',
    GEMINI_API_KEY: '',
  };

  try {
    // 1. CORS Preflight on abk-educational-app.pages.dev allowed; rogue origin rejected
    const okCors = await statusFn.onRequestOptions(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/status', {
        method: 'OPTIONS',
        headers: { Origin: 'https://abk-educational-app.pages.dev' },
        env,
      })
    );
    assert.equal(okCors.status, 204);
    assert.equal(okCors.headers.get('Access-Control-Allow-Origin'), 'https://abk-educational-app.pages.dev');

    const badCors = await statusFn.onRequestOptions(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/status', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil-attacker.example' },
        env,
      })
    );
    assert.equal(badCors.status, 403);

    // 2. Method not allowed returns 405 JSON (never falls through to SPA HTML)
    const wrongMethodStatus = await statusFn.onRequest(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/status', { method: 'POST', env })
    );
    assert.equal(wrongMethodStatus.status, 405);
    assert.equal(wrongMethodStatus.headers.get('Content-Type')?.includes('application/json'), true);

    const wrongMethodFetch = await fetchFn.onRequest(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/playlist/fetch', { method: 'GET', env })
    );
    assert.equal(wrongMethodFetch.status, 405);

    const wrongMethodAnalyze = await analyzeFn.onRequest(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/playlist/analyze', { method: 'GET', env })
    );
    assert.equal(wrongMethodAnalyze.status, 405);

    // 3. Missing / Malformed / Expired tokens -> 401
    const unauth = await statusFn.onRequestGet(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/status', { env })
    );
    assert.equal(unauth.status, 401);

    const expiredJwt = await signTestFirebaseJwt(privateKey, { sub: 'uid_super' }, -120);
    const expiredRes = await statusFn.onRequestGet(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/status', {
        headers: { Authorization: `Bearer ${expiredJwt}` },
        env,
      })
    );
    assert.equal(expiredRes.status, 401);

    const wrongAudJwt = await signTestFirebaseJwt(privateKey, { sub: 'uid_super', aud: 'other-project' });
    const wrongAudRes = await statusFn.onRequestGet(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/status', {
        headers: { Authorization: `Bearer ${wrongAudJwt}` },
        env,
      })
    );
    assert.equal(wrongAudRes.status, 401);

    // 4. Role checks: SUPER_ADMIN, ADMIN, CONTENT_MANAGER, TEACHER -> 200; VIEWER, STUDENT, disabled, UID mismatch -> 403
    for (const uid of ['uid_super', 'uid_admin', 'uid_mgr', 'uid_teacher']) {
      const jwt = await signTestFirebaseJwt(privateKey, { sub: uid });
      const res = await statusFn.onRequestGet(
        buildContext('https://abk-educational-app.pages.dev/api/youtube/status', {
          headers: { Authorization: `Bearer ${jwt}` },
          env,
        })
      );
      assert.equal(res.status, 200, `${uid} must be allowed on /api/youtube/status`);
      const text = await res.text();
      assert.equal(text.includes('AIzaTest'), false);
      const body = JSON.parse(text);
      assert.equal(body.ok, true);
      assert.equal(body.runtime, 'cloudflare-pages-functions');
      assert.equal(body.youtubeConfigured, true);
      assert.equal(body.geminiConfigured, false);
      assert.equal(body.batchSize, 50);
    }

    for (const [uid, extra] of [
      ['uid_viewer', { abkRole: 'VIEWER' }],
      ['uid_student', {}],
      ['uid_disabled', { abkRole: 'SUPER_ADMIN' }], // disabled admins/{uid} must block even if token has abkRole!
      ['uid_mismatch', { abkRole: 'ADMIN' }],
    ]) {
      const jwt = await signTestFirebaseJwt(privateKey, { sub: uid, ...extra });
      const res = await statusFn.onRequestGet(
        buildContext('https://abk-educational-app.pages.dev/api/youtube/status', {
          headers: { Authorization: `Bearer ${jwt}` },
          env,
        })
      );
      assert.equal(res.status, 403, `${uid} must be denied with 403`);
    }
  } finally {
    globalThis.fetch = originalFetch;
    clearPagesJwksCacheForTests();
  }
});

test('Pages Functions handle missing YOUTUBE_API_KEY, resumable 2-batch fetch, heuristic analyze, and audit logs', async () => {
  const { privateKey, publicJwk } = await createRsaTestKeyPair();
  const originalFetch = globalThis.fetch;
  const auditWrites = [];

  const totalCount = 65;
  const videoIds = Array.from({ length: totalCount }, (_, i) => `pgV${String(i + 1).padStart(8, '0')}`);

  globalThis.fetch = async (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    if (u.hostname === 'www.googleapis.com' && u.pathname.includes('securetoken@system')) {
      return jsonResp(200, { keys: [publicJwk] });
    }
    if (u.hostname === 'firestore.googleapis.com' && u.pathname.includes('/documents/admins/')) {
      return jsonResp(200, makeFirestoreAdminDoc('uid_mgr', 'CONTENT_MANAGER', true));
    }
    if (u.hostname === 'firestore.googleapis.com' && u.pathname.endsWith('/documents:commit')) {
      const payload = JSON.parse(init.body);
      auditWrites.push(payload);
      return jsonResp(200, { writeResults: [{}] });
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.endsWith('/youtube/v3/playlists')) {
      return jsonResp(200, {
        items: [
          {
            id: 'PLPages65Test12345',
            snippet: { title: 'فيزياء السادس العلمي', description: 'وصف', channelTitle: 'مداد' },
            status: { privacyStatus: 'public' },
            contentDetails: { itemCount: totalCount },
          },
        ],
      });
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.endsWith('/youtube/v3/playlistItems')) {
      const token = u.searchParams.get('pageToken');
      const isSecond = token === 'NEXT_BATCH_2';
      const slice = isSecond ? videoIds.slice(50) : videoIds.slice(0, 50);
      return jsonResp(200, {
        nextPageToken: isSecond ? undefined : 'NEXT_BATCH_2',
        pageInfo: { totalResults: totalCount },
        items: slice.map((id, idx) => ({
          snippet: {
            position: (isSecond ? 50 : 0) + idx,
            title: `درس ${isSecond ? 51 + idx : idx + 1}`,
            description: 'شرح',
            resourceId: { videoId: id },
          },
          contentDetails: { videoId: id },
          status: { privacyStatus: 'public' },
        })),
      });
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname.endsWith('/youtube/v3/videos')) {
      const ids = (u.searchParams.get('id') || '').split(',').filter(Boolean);
      return jsonResp(200, {
        items: ids.map((id) => ({
          id,
          snippet: { title: `عنوان ${id}`, description: 'شرح مفصل' },
          contentDetails: { duration: 'PT10M15S' },
          status: {
            privacyStatus: 'public',
            uploadStatus: 'processed',
            embeddable: id !== videoIds[10], // make 11th video YT_150
          },
        })),
      });
    }
    return jsonResp(404, {});
  };

  clearPagesJwksCacheForTests();
  const mgrJwt = await signTestFirebaseJwt(privateKey, { sub: 'uid_mgr', email: 'mgr@midad.edu' });

  try {
    // 1. Missing YOUTUBE_API_KEY -> clear 503 Arabic message
    const envNoKey = {
      FIREBASE_PROJECT_ID: DEFAULT_FIREBASE_PROJECT_ID,
      FIREBASE_DATABASE_ID: DEFAULT_FIREBASE_DATABASE_ID,
      YOUTUBE_API_KEY: '',
      GEMINI_API_KEY: '',
    };
    const missingKeyRes = await fetchFn.onRequestPost(
      buildContext('https://abk-educational-app.pages.dev/api/youtube/playlist/fetch', {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgrJwt}` },
        body: { playlistUrl: 'https://www.youtube.com/playlist?list=PLPages65Test12345', batchMode: true },
        env: envNoKey,
      })
    );
    assert.equal(missingKeyRes.status, 503);
    const missingKeyJson = await missingKeyRes.json();
    assert.equal(missingKeyJson.error, 'YOUTUBE_API_KEY_NOT_CONFIGURED');

    // 2. Batch 1 & Batch 2 via /api/youtube/playlist/fetch
    const envWithKey = {
      ...envNoKey,
      YOUTUBE_API_KEY: 'AIzaPagesBatchSecretKey1234567890',
    };

    const ctxBatch1 = buildContext('https://abk-educational-app.pages.dev/api/youtube/playlist/fetch', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mgrJwt}`,
        'X-Firebase-AppCheck': 'appcheck-tok-1',
      },
      body: {
        playlistUrl: 'https://www.youtube.com/playlist?list=PLPages65Test12345',
        batchSize: 50,
        batchMode: true,
        includePlaylistMeta: true,
        positionOffset: 0,
      },
      env: envWithKey,
    });
    const res1 = await fetchFn.onRequestPost(ctxBatch1);
    await ctxBatch1._drainWaitUntil();
    assert.equal(res1.status, 200);
    const text1 = await res1.text();
    assert.equal(text1.includes('AIzaPagesBatchSecretKey'), false);
    const json1 = JSON.parse(text1);
    assert.equal(json1.batchMode, true);
    assert.equal(json1.videos.length, 50);
    assert.equal(json1.pageInfo.hasMore, true);
    assert.equal(json1.pageInfo.nextPageToken, 'NEXT_BATCH_2');
    assert.equal(json1.videos[10].issueStatus, 'embed_disabled');

    const ctxBatch2 = buildContext('https://abk-educational-app.pages.dev/api/youtube/playlist/fetch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mgrJwt}` },
      body: {
        playlistUrl: 'https://www.youtube.com/playlist?list=PLPages65Test12345',
        pageToken: json1.pageInfo.nextPageToken,
        batchSize: 50,
        batchMode: true,
        includePlaylistMeta: false,
        positionOffset: json1.pageInfo.nextPositionOffset,
      },
      env: envWithKey,
    });
    const res2 = await fetchFn.onRequestPost(ctxBatch2);
    await ctxBatch2._drainWaitUntil();
    assert.equal(res2.status, 200);
    const json2 = await res2.json();
    assert.equal(json2.videos.length, 15);
    assert.equal(json2.videos[0].originalOrder, 51);
    assert.equal(json2.pageInfo.hasMore, false);
    assert.equal(json2.pageInfo.nextPageToken, null);

    // 3. Heuristic fallback via /api/youtube/playlist/analyze when GEMINI_API_KEY missing
    const ctxAnalyze = buildContext('https://abk-educational-app.pages.dev/api/youtube/playlist/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mgrJwt}` },
      body: {
        playlistTitle: json1.playlist.title,
        subjectName: 'الفيزياء',
        units: [{ id: 'u1', title: 'الفصل الأول', sortOrder: 1 }],
        existingLessons: [],
        existingCatalogVideos: [],
        videos: json2.videos.slice(0, 3),
      },
      env: envWithKey,
    });
    const analyzeRes = await analyzeFn.onRequestPost(ctxAnalyze);
    await ctxAnalyze._drainWaitUntil();
    assert.equal(analyzeRes.status, 200);
    const analyzeJson = await analyzeRes.json();
    assert.equal(analyzeJson.analysisSource, 'HEURISTIC_FALLBACK');
    assert.equal(analyzeJson.summary.totalAnalyzed, 3);

    // 4. Verify Firestore REST audit log writes follow isValidAuditLog structure
    assert.equal(auditWrites.length, 3);
    const firstWrite = auditWrites[0].writes[0];
    assert.equal(firstWrite.currentDocument.exists, false);
    assert.equal(firstWrite.updateTransforms[0].fieldPath, 'createdAt');
    assert.equal(firstWrite.updateTransforms[0].setToServerValue, 'REQUEST_TIME');
    assert.equal(firstWrite.update.fields.actorUid.stringValue, 'uid_mgr');
    assert.equal(firstWrite.update.fields.action.stringValue, 'FETCH_YOUTUBE_PLAYLIST');
  } finally {
    globalThis.fetch = originalFetch;
    clearPagesJwksCacheForTests();
  }
});
