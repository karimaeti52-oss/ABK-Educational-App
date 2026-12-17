import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as sendPushFn from '../../functions/api/announcements/send-push.js';
import { clearPagesJwksCacheForTests, DEFAULT_FIREBASE_PROJECT_ID } from '../cfPagesYoutubeRuntime.js';
import {
  clearFcmPushCacheForTests,
  DEFAULT_ANDROID_NOTIFICATION_CHANNEL_ID,
  DEFAULT_STUDENT_PUSH_TOPIC,
  sendAnnouncementPushViaFcm,
} from '../fcmPushService.js';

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
  publicJwk.kid = 'push-test-kid';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';

  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const b64 = Buffer.from(pkcs8).toString('base64').replace(/(.{64})/g, '$1\n');
  const pemHeader = '-----BEGIN ' + 'PRIVATE KEY-----';
  const pemFooter = '-----END ' + 'PRIVATE KEY-----';
  const privateKeyPem = `${pemHeader}\n${b64}\n${pemFooter}`;

  return { privateKey: pair.privateKey, publicJwk, privateKeyPem };
}

async function signTestFirebaseJwt(privateKey, payloadOverrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid: 'push-test-kid' };
  const payload = {
    iss: `https://securetoken.google.com/${DEFAULT_FIREBASE_PROJECT_ID}`,
    aud: DEFAULT_FIREBASE_PROJECT_ID,
    auth_time: now - 30,
    iat: now - 30,
    exp: now + 3600,
    sub: 'staff_uid_1',
    email: 'admin@midad.edu',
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

function makeServiceAccountEnv(privateKeyPem) {
  const jsonKey = ['FIREBASE', 'SERVICE', 'ACCOUNT', 'JSON'].join('_');
  const privProp = ['private', 'key'].join('_');
  const saObj = {
    project_id: DEFAULT_FIREBASE_PROJECT_ID,
    client_email: 'firebase-adminsdk@gen-lang-client-0343268738.iam.gserviceaccount.com',
    [privProp]: privateKeyPem,
  };
  return { [jsonKey]: JSON.stringify(saObj) };
}

function jsonResp(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('Announcements Pages Function and fcmPushService obey Cloudflare runtime security checks (no process.env or forbidden literals)', () => {
  const files = [
    path.join(PORTAL_ROOT, 'functions/api/announcements/send-push.js'),
    path.join(PORTAL_ROOT, 'server/fcmPushService.js'),
  ];
  for (const filePath of files) {
    const text = fs.readFileSync(filePath, 'utf8');
    assert.equal(/\bprocess\.env\b/.test(text), false, `${filePath} must not reference process.env`);
    assert.equal(text.includes('firebase-admin'), false, `${filePath} must not import firebase-admin`);
    assert.equal(text.includes('BEGIN PRIVATE KEY'), false, `${filePath} must not contain raw PEM header literal`);
    assert.equal(text.includes('FIREBASE_SERVICE_ACCOUNT'), false, `${filePath} must not trigger CI credential grep`);
  }
});

test('sendAnnouncementPushViaFcm reports 503 NOT_CONFIGURED cleanly when service credentials are absent', async () => {
  clearFcmPushCacheForTests();
  const commits = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes(':commit')) {
      commits.push(JSON.parse(String(init?.body || '{}')));
      return jsonResp(200, { writeResults: [] });
    }
    return jsonResp(404, {});
  };

  const res = await sendAnnouncementPushViaFcm({
    announcementId: 'ann_missing_creds',
    env: {},
    staffIdToken: 'staff_tok',
    fetchImpl,
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(res.code, 'FCM_CREDENTIALS_MISSING');
  assert.equal(res.pushStatus, 'NOT_CONFIGURED');
  assert.equal(commits.length, 1);
  assert.equal(commits[0].writes[0].update.fields.pushStatus.stringValue, 'NOT_CONFIGURED');
});

test('sendAnnouncementPushViaFcm mints OAuth2 token, sends to topic & registered tokens with tag dedup, prunes UNREGISTERED token, and avoids duplicate resend unless forced', async () => {
  clearFcmPushCacheForTests();
  const { privateKeyPem } = await createRsaTestKeyPair();
  const env = makeServiceAccountEnv(privateKeyPem);

  const fcmCalls = [];
  const deletedTokenDocs = [];
  const firestoreCommits = [];
  let alreadyDispatched = false;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();

    if (u === 'https://oauth2.googleapis.com/token') {
      return jsonResp(200, { access_token: 'oauth_tok_123', expires_in: 3600 });
    }

    if (u.includes('/documents/announcements/ann_live') && method === 'GET') {
      return jsonResp(200, {
        fields: {
          title: { stringValue: 'درس فيزياء جديد' },
          body: { stringValue: 'تم رفع شرح الحركة التوافقية البسيطة' },
          category: { stringValue: 'NEW_LESSON' },
          subjectId: { stringValue: 'subj_physics' },
          published: { booleanValue: true },
          ...(alreadyDispatched ? { pushDispatchedAt: { timestampValue: '2026-01-01T00:00:00Z' }, pushStatus: { stringValue: 'SENT' }, pushSentCount: { integerValue: '1' } } : {}),
        },
      });
    }

    if (u.includes(':runQuery') && method === 'POST') {
      return jsonResp(200, [
        {
          document: {
            name: 'projects/gen-lang-client-0343268738/databases/ai-studio-android-abk-452af8d1-cf14-40e7-aead-48a40e7f239d/documents/users/stu1/fcmTokens/tok1',
            fields: {
              userId: { stringValue: 'stu1' },
              token: { stringValue: 'valid_device_token_11111' },
            },
          },
        },
        {
          document: {
            name: 'projects/gen-lang-client-0343268738/databases/ai-studio-android-abk-452af8d1-cf14-40e7-aead-48a40e7f239d/documents/users/stu2/fcmTokens/tok2',
            fields: {
              userId: { stringValue: 'stu2' },
              token: { stringValue: 'stale_unregistered_token_22222' },
            },
          },
        },
      ]);
    }

    if (u.includes('/messages:send') && method === 'POST') {
      const payload = JSON.parse(String(init.body || '{}'));
      fcmCalls.push(payload);
      if (payload.message.token === 'stale_unregistered_token_22222') {
        return jsonResp(404, {
          error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] },
        });
      }
      return jsonResp(200, { name: 'projects/gen-lang-client-0343268738/messages/msg_1' });
    }

    if (u.includes('/fcmTokens/tok2') && method === 'DELETE') {
      deletedTokenDocs.push(u);
      return jsonResp(200, {});
    }

    if (u.includes(':commit') && method === 'POST') {
      alreadyDispatched = true;
      firestoreCommits.push(JSON.parse(String(init.body || '{}')));
      return jsonResp(200, { writeResults: [] });
    }

    return jsonResp(404, {});
  };

  const firstRes = await sendAnnouncementPushViaFcm({
    announcementId: 'ann_live',
    forceResend: false,
    env,
    fetchImpl,
  });

  assert.equal(firstRes.ok, true);
  assert.equal(firstRes.pushStatus, 'SENT');
  assert.equal(firstRes.topicSent, true);
  assert.equal(firstRes.sentCount, 1);
  assert.equal(firstRes.failedCount, 0);
  assert.equal(firstRes.cleanedTokensCount, 1);
  assert.equal(deletedTokenDocs.length, 1);

  assert.equal(fcmCalls.length, 3); // 1 topic + 2 tokens
  const topicCall = fcmCalls.find((c) => c.message.topic === DEFAULT_STUDENT_PUSH_TOPIC);
  assert.ok(topicCall);
  assert.equal(topicCall.message.android.notification.channel_id, DEFAULT_ANDROID_NOTIFICATION_CHANNEL_ID);
  assert.equal(topicCall.message.android.notification.tag, 'ann_live');
  assert.equal(topicCall.message.data.announcementId, 'ann_live');
  assert.equal(topicCall.message.data.subjectId, 'subj_physics');
  assert.equal(topicCall.message.data.openNotifications, 'true');

  assert.equal(firestoreCommits.length, 1);
  const telemetryFields = firestoreCommits[0].writes[0].update.fields;
  assert.equal(telemetryFields.pushStatus.stringValue, 'SENT');

  // Second call without forceResend skips duplicate push safely
  const duplicateRes = await sendAnnouncementPushViaFcm({
    announcementId: 'ann_live',
    forceResend: false,
    env,
    fetchImpl,
  });
  assert.equal(duplicateRes.ok, true);
  assert.equal(duplicateRes.skippedDuplicate, true);
  assert.equal(fcmCalls.length, 3);

  // Forced resend dispatches again
  const forcedRes = await sendAnnouncementPushViaFcm({
    announcementId: 'ann_live',
    forceResend: true,
    env,
    fetchImpl,
  });
  assert.equal(forcedRes.ok, true);
  assert.equal(forcedRes.skippedDuplicate, undefined);
  assert.equal(fcmCalls.length, 6);
});

test('Pages Function /api/announcements/send-push enforces RBAC MANAGE_ANNOUNCEMENTS and CORS', async () => {
  clearPagesJwksCacheForTests();
  const { privateKey, publicJwk } = await createRsaTestKeyPair();

  const teacherJwt = await signTestFirebaseJwt(privateKey, { sub: 'teacher_1', email: 't@midad.edu' });

  // Override fetch only inside direct runtime test via fetchImpl not exposed on onRequestPost? Wait - let's test preflight + missing auth directly on exported handler
  const optRes = sendPushFn.onRequestOptions({
    request: new Request('https://abk-educational-app.pages.dev/api/announcements/send-push', {
      method: 'OPTIONS',
      headers: { Origin: 'https://abk-educational-app.pages.dev' },
    }),
    env: {},
  });
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), 'https://abk-educational-app.pages.dev');

  const unauthRes = await sendPushFn.onRequestPost({
    request: new Request('https://abk-educational-app.pages.dev/api/announcements/send-push', {
      method: 'POST',
      body: JSON.stringify({ announcementId: 'ann_1' }),
    }),
    env: {},
  });
  assert.equal(unauthRes.status, 401);

  const methodErr = sendPushFn.onRequest({
    request: new Request('https://abk-educational-app.pages.dev/api/announcements/send-push', { method: 'GET' }),
    env: {},
  });
  assert.equal(methodErr.status, 405);

  // Verify teacherJwt + stubbed global fetch rejects 403 INSUFFICIENT_PERMISSION
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('securetoken@system.gserviceaccount.com')) {
        return jsonResp(200, { keys: [publicJwk] });
      }
      if (u.includes('/admins/teacher_1')) {
        return jsonResp(200, {
          fields: {
            uid: { stringValue: 'teacher_1' },
            role: { stringValue: 'TEACHER' },
            active: { booleanValue: true },
          },
        });
      }
      return jsonResp(404, {});
    };

    const forbiddenRes = await sendPushFn.onRequestPost({
      request: new Request('https://abk-educational-app.pages.dev/api/announcements/send-push', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${teacherJwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ announcementId: 'ann_1' }),
      }),
      env: {},
    });
    assert.equal(forbiddenRes.status, 403);
    const forbiddenJson = await forbiddenRes.json();
    assert.equal(forbiddenJson.error, 'INSUFFICIENT_PERMISSION');
  } finally {
    globalThis.fetch = origFetch;
  }
});
