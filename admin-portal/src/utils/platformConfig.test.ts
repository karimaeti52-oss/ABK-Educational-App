import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSanitizedPlatformConfigPayload,
  extractBrandingPlatformUpdates,
  extractGeneralToggleUpdates,
  formatPlatformSettingsSaveError,
  MIDAD_NAMED_FIRESTORE_DB_ID,
  PLATFORM_CONFIG_ALLOWED_KEYS,
  payloadIncludesStorageSettings,
  runPlatformConfigSavePreflight,
  validatePlatformConfigAgainstRules,
} from './platformConfig.ts';

test('buildSanitizedPlatformConfigPayload preserves primaryStorageProvider and strips unknown legacy keys', () => {
  const payload = buildSanitizedPlatformConfigPayload({
    config: {
      platformName: 'مداد التعليمية',
      homeHeadline: 'ماذا تدرس اليوم؟',
      primaryColorHex: '#142A43',
      secondaryColorHex: '#167D83',
      accentColorHex: '',
      r2WorkerBaseUrl: 'https://midad-worker.example.workers.dev///',
      maxVideoSizeMb: 200,
      maxPdfSizeMb: 100,
      maxImageSizeMb: 20,
      r2StorageLimitGb: 10,
      b2StorageLimitGb: 10,
      b2Enabled: false,
      primaryStorageProvider: 'r2',
      totalStorageLimitGb: 10,
      legacyUnknownExtraKey: 'should-be-stripped',
    },
    scope: 'full',
    updatedBy: 'uid_super_1',
    updatedAt: 'TIMESTAMP_SENTINEL',
  });

  assert.equal(payload.primaryStorageProvider, 'r2');
  assert.equal(payload.r2WorkerBaseUrl, 'https://midad-worker.example.workers.dev');
  assert.equal(payload.accentColorHex, '');
  assert.equal('legacyUnknownExtraKey' in payload, false);
  for (const key of Object.keys(payload)) {
    assert.equal(PLATFORM_CONFIG_ALLOWED_KEYS.has(key), true, `Unexpected key ${key}`);
  }
  assert.equal(payloadIncludesStorageSettings(payload), true);
});

test('branding and general scopes never emit storage keys so ADMIN cannot touch storage config', () => {
  const mixedConfig = {
    platformName: 'مداد التعليمية',
    homeHeadline: 'ماذا تدرس؟',
    primaryColorHex: '#142A43',
    secondaryColorHex: '#167D83',
    allowOfflinePdf: false,
    maintenanceMode: true,
    b2Enabled: true,
    r2WorkerBaseUrl: 'https://attacker.example.workers.dev',
    primaryStorageProvider: 'b2' as const,
  };

  const brandingPayload = buildSanitizedPlatformConfigPayload({
    config: extractBrandingPlatformUpdates(mixedConfig),
    scope: 'branding',
    updatedBy: 'uid_admin_1',
    updatedAt: 'TS',
  });
  assert.equal(payloadIncludesStorageSettings(brandingPayload), false);
  assert.equal('b2Enabled' in brandingPayload, false);

  const generalPayload = buildSanitizedPlatformConfigPayload({
    config: extractGeneralToggleUpdates(mixedConfig),
    scope: 'general',
    updatedBy: 'uid_admin_1',
    updatedAt: 'TS',
  });
  assert.equal(payloadIncludesStorageSettings(generalPayload), false);
  assert.equal(generalPayload.maintenanceMode, true);
  assert.equal('r2WorkerBaseUrl' in generalPayload, false);
});

test('buildSanitizedPlatformConfigPayload rejects any Backblaze B2 / R2 secret keys', () => {
  assert.throws(
    () =>
      buildSanitizedPlatformConfigPayload({
        config: {
          platformName: 'مداد التعليمية',
          homeHeadline: 'ماذا تدرس؟',
          primaryColorHex: '#142A43',
          secondaryColorHex: '#167D83',
          b2ApplicationKey: 'secret-value-never-allowed',
        },
        scope: 'full',
        updatedBy: 'uid_super_1',
        updatedAt: 'TS',
      }),
    /ممنوع حفظ مفاتيح Backblaze B2/
  );

  assert.throws(
    () =>
      buildSanitizedPlatformConfigPayload({
        config: {
          platformName: 'مداد التعليمية',
          homeHeadline: 'ماذا تدرس؟',
          primaryColorHex: '#142A43',
          secondaryColorHex: '#167D83',
          b2KeyId: 'key-id-never-allowed',
        },
        scope: 'full',
        updatedBy: 'uid_super_1',
        updatedAt: 'TS',
      }),
    /ممنوع حفظ مفاتيح Backblaze B2/
  );
});

test('validatePlatformConfigAgainstRules enforces Firestore rules schema bounds, HTTPS Worker URL, and scope isolation', () => {
  const validPayload = buildSanitizedPlatformConfigPayload({
    config: {
      platformName: 'مداد التعليمية',
      homeHeadline: 'ماذا تدرس اليوم؟',
      primaryColorHex: '#142A43',
      secondaryColorHex: '#167D83',
      r2WorkerBaseUrl: 'https://midad-worker.example.workers.dev',
      maxVideoSizeMb: 200,
      maxPdfSizeMb: 100,
      maxImageSizeMb: 20,
      r2StorageLimitGb: 10,
      b2StorageLimitGb: 10,
      b2Enabled: true,
      primaryStorageProvider: 'b2',
      totalStorageLimitGb: 20,
    },
    scope: 'full',
    updatedBy: 'uid_super_1',
    updatedAt: 'TS',
  });
  assert.equal(validatePlatformConfigAgainstRules(validPayload, 'full').valid, true);

  // Out-of-bounds integer (> 2048 MB)
  assert.equal(
    validatePlatformConfigAgainstRules({ ...validPayload, maxVideoSizeMb: 5000 }, 'full').valid,
    false
  );

  // Non-HTTPS Worker URL
  assert.equal(
    validatePlatformConfigAgainstRules({ ...validPayload, r2WorkerBaseUrl: 'http://insecure.workers.dev' }, 'full').valid,
    false
  );

  // Invalid provider
  assert.equal(
    validatePlatformConfigAgainstRules({ ...validPayload, primaryStorageProvider: 's3' }, 'full').valid,
    false
  );

  // Unknown key
  assert.equal(
    validatePlatformConfigAgainstRules({ ...validPayload, unexpectedField: 123 }, 'full').valid,
    false
  );

  // Branding scope containing storage keys
  assert.equal(
    validatePlatformConfigAgainstRules(validPayload, 'branding').valid,
    false
  );

  // Secret key rejection
  assert.equal(
    validatePlatformConfigAgainstRules({ ...validPayload, b2ApplicationKey: 'secret' }, 'full').valid,
    false
  );
});

test('runPlatformConfigSavePreflight covers SUPER_ADMIN success, denials, App Check, DB mismatch, and never leaks secrets or raw tokens', async () => {
  const basePayload = buildSanitizedPlatformConfigPayload({
    config: {
      platformName: 'مداد التعليمية',
      homeHeadline: 'ماذا تدرس اليوم؟',
      primaryColorHex: '#142A43',
      secondaryColorHex: '#167D83',
      r2WorkerBaseUrl: 'https://midad-worker.example.workers.dev',
      b2Enabled: false,
      primaryStorageProvider: 'r2',
    },
    scope: 'full',
    updatedBy: 'uid_super_1',
    updatedAt: 'TS',
  });

  const SENTINEL_SECRET_TOKEN = 'SENTINEL_RAW_TOKEN_987654321';
  const SENTINEL_SITE_KEY = 'SENTINEL_RECAPTCHA_KEY_123456';

  // 1. Active SUPER_ADMIN /admins/{uid} even with stale ADMIN claim -> READY
  const okPreflight = await runPlatformConfigSavePreflight({
    uid: 'uid_super_1',
    databaseId: MIDAD_NAMED_FIRESTORE_DB_ID,
    payload: basePayload,
    scope: 'full',
    readIdTokenResult: async () => ({
      claims: { abkRole: 'ADMIN', rawSecretHint: SENTINEL_SECRET_TOKEN },
    }),
    readOwnAdminDoc: async (targetUid) => ({
      exists: () => true,
      data: () => ({ uid: targetUid, active: true, role: 'SUPER_ADMIN' }),
    }),
    probeAppCheck: async () => ({
      siteKeyConfigured: true,
      sdkInitialized: true,
      initError: null,
      tokenReady: true,
      tokenError: null,
    }),
  });
  assert.equal(okPreflight.ok, true);
  assert.equal(okPreflight.reasonCode, 'READY');
  assert.equal(okPreflight.resolvedRole, 'SUPER_ADMIN');
  assert.equal(JSON.stringify(okPreflight).includes(SENTINEL_SECRET_TOKEN), false);
  assert.equal(JSON.stringify(okPreflight).includes(SENTINEL_SITE_KEY), false);

  // 2. ADMIN doc CANNOT be elevated by SUPER_ADMIN claim -> NOT_SUPER_ADMIN
  const loweredByDoc = await runPlatformConfigSavePreflight({
    uid: 'uid_admin_lower',
    databaseId: MIDAD_NAMED_FIRESTORE_DB_ID,
    payload: basePayload,
    scope: 'full',
    readIdTokenResult: async () => ({ claims: { abkRole: 'SUPER_ADMIN' } }),
    readOwnAdminDoc: async (targetUid) => ({
      exists: () => true,
      data: () => ({ uid: targetUid, active: true, role: 'ADMIN' }),
    }),
  });
  assert.equal(loweredByDoc.ok, false);
  assert.equal(loweredByDoc.reasonCode, 'NOT_SUPER_ADMIN');
  assert.equal(loweredByDoc.resolvedRole, 'ADMIN');

  // 3. Inactive /admins/{uid} -> ACCESS_DENIED
  const inactivePreflight = await runPlatformConfigSavePreflight({
    uid: 'uid_disabled',
    databaseId: MIDAD_NAMED_FIRESTORE_DB_ID,
    payload: basePayload,
    scope: 'full',
    readIdTokenResult: async () => ({ claims: { abkRole: 'SUPER_ADMIN' } }),
    readOwnAdminDoc: async (targetUid) => ({
      exists: () => true,
      data: () => ({ uid: targetUid, active: false, role: 'SUPER_ADMIN' }),
    }),
  });
  assert.equal(inactivePreflight.ok, false);
  assert.equal(inactivePreflight.reasonCode, 'ACCESS_DENIED');

  // 4. Formatting artifacts in /admins/{uid} role -> FORMATTING_ARTIFACTS
  const artifactPreflight = await runPlatformConfigSavePreflight({
    uid: 'uid_dirty',
    databaseId: MIDAD_NAMED_FIRESTORE_DB_ID,
    payload: basePayload,
    scope: 'full',
    readIdTokenResult: async () => ({ claims: {} }),
    readOwnAdminDoc: async (targetUid) => ({
      exists: () => true,
      data: () => ({ uid: targetUid, active: true, role: '\nSUPER_ADMIN' as unknown as 'SUPER_ADMIN' }),
    }),
  });
  assert.equal(artifactPreflight.ok, false);
  assert.equal(artifactPreflight.reasonCode, 'FORMATTING_ARTIFACTS');

  // 5. Wrong Firestore database ID -> WRONG_DATABASE_ID
  const wrongDbPreflight = await runPlatformConfigSavePreflight({
    uid: 'uid_super_1',
    databaseId: '(default)',
    payload: basePayload,
    scope: 'full',
  });
  assert.equal(wrongDbPreflight.ok, false);
  assert.equal(wrongDbPreflight.reasonCode, 'WRONG_DATABASE_ID');

  // 6. App Check siteKey configured but token failed -> APP_CHECK_TOKEN_FAILED
  const appCheckFail = await runPlatformConfigSavePreflight({
    uid: 'uid_super_1',
    databaseId: MIDAD_NAMED_FIRESTORE_DB_ID,
    payload: basePayload,
    scope: 'full',
    probeAppCheck: async () => ({
      siteKeyConfigured: true,
      sdkInitialized: true,
      initError: null,
      tokenReady: false,
      tokenError: `appCheck/recaptcha-error (key omitted, never ${SENTINEL_SITE_KEY})`.replace(SENTINEL_SITE_KEY, 'redacted'),
    }),
  });
  assert.equal(appCheckFail.ok, false);
  assert.equal(appCheckFail.reasonCode, 'APP_CHECK_TOKEN_FAILED');
  assert.equal(JSON.stringify(appCheckFail).includes(SENTINEL_SITE_KEY), false);

  // 7. Missing App Check site key adds non-blocking warning while still returning READY
  const noAppCheckKey = await runPlatformConfigSavePreflight({
    uid: 'uid_super_1',
    databaseId: MIDAD_NAMED_FIRESTORE_DB_ID,
    payload: basePayload,
    scope: 'full',
    readIdTokenResult: async () => ({ claims: {} }),
    readOwnAdminDoc: async (targetUid) => ({
      exists: () => true,
      data: () => ({ uid: targetUid, active: true, role: 'SUPER_ADMIN' }),
    }),
    probeAppCheck: async () => ({
      siteKeyConfigured: false,
      sdkInitialized: false,
      initError: null,
      tokenReady: null,
      tokenError: null,
    }),
  });
  assert.equal(noAppCheckKey.ok, true);
  assert.equal(noAppCheckKey.warnings.some((w) => w.includes('VITE_RECAPTCHA_SITE_KEY')), true);
});

test('formatPlatformSettingsSaveError diagnoses permission-denied clearly per staff role, warnings, and App Check context', () => {
  const permErr = Object.assign(new Error('Missing or insufficient permissions'), {
    code: 'permission-denied',
  });

  const nonSuperMsg = formatPlatformSettingsSaveError(permErr, { role: 'ADMIN', warnings: [] });
  assert.match(nonSuperMsg, /SUPER_ADMIN/);

  const warningMsg = formatPlatformSettingsSaveError(permErr, {
    role: 'SUPER_ADMIN',
    warnings: ['role has newline'],
  });
  assert.match(warningMsg, /مشكلة تنسيق في وثيقة admins/);

  const superMsg = formatPlatformSettingsSaveError(permErr, { role: 'SUPER_ADMIN', warnings: [] });
  assert.match(superMsg, /active=true/);

  const appCheckCtxMsg = formatPlatformSettingsSaveError(
    permErr,
    { role: 'SUPER_ADMIN', warnings: [] },
    {
      preflight: {
        ok: true,
        reasonCode: 'READY',
        userMessage: 'OK',
        databaseId: MIDAD_NAMED_FIRESTORE_DB_ID,
        documentPath: 'platformConfig/main',
        includesStorageSettings: true,
        resolvedRole: 'SUPER_ADMIN',
        requiredRole: 'SUPER_ADMIN',
        diagnosis: null,
        schemaValidation: { valid: true, errors: [], includesStorageSettings: true },
        appCheck: {
          siteKeyConfigured: false,
          sdkInitialized: false,
          initError: null,
          tokenReady: null,
          tokenError: null,
        },
        findings: [],
        warnings: [],
      },
    }
  );
  assert.match(appCheckCtxMsg, /فرض App Check/);
  assert.match(appCheckCtxMsg, new RegExp(MIDAD_NAMED_FIRESTORE_DB_ID));
});

