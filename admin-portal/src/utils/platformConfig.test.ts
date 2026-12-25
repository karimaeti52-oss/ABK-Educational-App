import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSanitizedPlatformConfigPayload,
  extractBrandingPlatformUpdates,
  extractGeneralToggleUpdates,
  findStrayPlatformConfigKeys,
  formatPlatformSettingsSaveError,
  MIDAD_NAMED_FIRESTORE_DB_ID,
  PLATFORM_CONFIG_ALLOWED_KEYS,
  payloadIncludesStorageSettings,
  runPlatformConfigSavePreflight,
  validatePlatformConfigAgainstRules,
} from './platformConfig.ts';

test('buildSanitizedPlatformConfigPayload enforces Backblaze B2-only, strips r2StorageLimitGb and unknown keys', () => {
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
      b2StorageLimitGb: 12,
      b2Enabled: false,
      primaryStorageProvider: 'r2' as 'b2',
      totalStorageLimitGb: 22,
      legacyUnknownExtraKey: 'should-be-stripped',
    } as Record<string, unknown>,
    scope: 'full',
    updatedBy: 'uid_super_1',
    updatedAt: 'TIMESTAMP_SENTINEL',
  });

  assert.equal(payload.primaryStorageProvider, 'b2');
  assert.equal(payload.b2StorageLimitGb, 12);
  assert.equal(payload.totalStorageLimitGb, 12);
  assert.equal('r2StorageLimitGb' in payload, false);
  assert.equal(payload.r2WorkerBaseUrl, 'https://midad-worker.example.workers.dev');
  assert.equal(payload.accentColorHex, '');
  assert.equal('legacyUnknownExtraKey' in payload, false);
  for (const key of Object.keys(payload)) {
    assert.equal(PLATFORM_CONFIG_ALLOWED_KEYS.has(key), true, `Unexpected key ${key}`);
  }
  assert.equal(payloadIncludesStorageSettings(payload), true);
});

test('findStrayPlatformConfigKeys detects legacy keys outside Firestore rules allowlist while allowing legacy r2StorageLimitGb reads', () => {
  assert.deepEqual(
    findStrayPlatformConfigKeys({
      platformName: 'مداد التعليمية',
      r2StorageLimitGb: 10,
      oldCustomFlag: true,
      tempNote: 'x',
    }),
    ['oldCustomFlag', 'tempNote']
  );
  assert.deepEqual(findStrayPlatformConfigKeys(null), []);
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

test('buildSanitizedPlatformConfigPayload rejects any Backblaze B2 secret keys', () => {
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

test('validatePlatformConfigAgainstRules enforces Firestore rules schema bounds, HTTPS Worker URL, B2 provider, and scope isolation', () => {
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
      b2StorageLimitGb: 10,
      b2Enabled: true,
      primaryStorageProvider: 'b2',
      totalStorageLimitGb: 10,
    },
    scope: 'full',
    updatedBy: 'uid_super_1',
    updatedAt: 'TS',
  });
  assert.equal(validatePlatformConfigAgainstRules(validPayload, 'full').valid, true);

  assert.equal(validatePlatformConfigAgainstRules({ ...validPayload, maxVideoSizeMb: 5000 }, 'full').valid, false);
  assert.equal(
    validatePlatformConfigAgainstRules({ ...validPayload, r2WorkerBaseUrl: 'http://insecure.workers.dev' }, 'full').valid,
    false
  );
  assert.equal(validatePlatformConfigAgainstRules({ ...validPayload, primaryStorageProvider: 'r2' }, 'full').valid, false);
  assert.equal(validatePlatformConfigAgainstRules({ ...validPayload, primaryStorageProvider: 's3' }, 'full').valid, false);
  assert.equal(validatePlatformConfigAgainstRules({ ...validPayload, unexpectedField: 123 }, 'full').valid, false);
  assert.equal(validatePlatformConfigAgainstRules(validPayload, 'branding').valid, false);
  assert.equal(validatePlatformConfigAgainstRules({ ...validPayload, b2ApplicationKey: 'secret' }, 'full').valid, false);
});

test('runPlatformConfigSavePreflight covers SUPER_ADMIN success, denials, App Check, DB mismatch, and never leaks secrets', async () => {
  const basePayload = buildSanitizedPlatformConfigPayload({
    config: {
      platformName: 'مداد التعليمية',
      homeHeadline: 'ماذا تدرس اليوم؟',
      primaryColorHex: '#142A43',
      secondaryColorHex: '#167D83',
      r2WorkerBaseUrl: 'https://midad-worker.example.workers.dev',
      b2Enabled: false,
      primaryStorageProvider: 'b2',
    },
    scope: 'full',
    updatedBy: 'uid_super_1',
    updatedAt: 'TS',
  });

  const SENTINEL_SECRET_TOKEN = 'SENTINEL_RAW_TOKEN_987654321';
  const SENTINEL_SITE_KEY = 'SENTINEL_RECAPTCHA_KEY_123456';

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
  assert.equal(JSON.stringify(okPreflight).includes(SENTINEL_SECRET_TOKEN), false);
  assert.equal(JSON.stringify(okPreflight).includes(SENTINEL_SITE_KEY), false);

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

  const wrongDbPreflight = await runPlatformConfigSavePreflight({
    uid: 'uid_super_1',
    databaseId: '(default)',
    payload: basePayload,
    scope: 'full',
  });
  assert.equal(wrongDbPreflight.ok, false);
  assert.equal(wrongDbPreflight.reasonCode, 'WRONG_DATABASE_ID');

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

test('formatPlatformSettingsSaveError diagnoses permission-denied clearly per staff role and App Check context', () => {
  const permErr = Object.assign(new Error('Missing or insufficient permissions'), {
    code: 'permission-denied',
  });
  assert.match(formatPlatformSettingsSaveError(permErr, { role: 'ADMIN', warnings: [] }), /SUPER_ADMIN/);
  assert.match(formatPlatformSettingsSaveError(permErr, { role: 'SUPER_ADMIN', warnings: [] }), /active=true/);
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

  const docWithoutClaimMsg = formatPlatformSettingsSaveError(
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
        diagnosis: {
          hasActiveAdminDoc: true,
          docRole: 'SUPER_ADMIN',
          claimRole: null,
          resolvedRole: 'SUPER_ADMIN',
          conflictCheck: {
            hasConflict: true,
            conflictType: 'DOC_WITHOUT_VALID_CLAIM',
            summary: 'Active admins/{uid} without abkRole claim',
          },
          warnings: [],
        } as never,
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
  assert.match(docWithoutClaimMsg, /firestore\.rules/);
  assert.match(docWithoutClaimMsg, /abkRole/);
  assert.match(docWithoutClaimMsg, /B2/);
  assert.match(docWithoutClaimMsg, /VITE_RECAPTCHA_SITE_KEY/);
  assert.match(docWithoutClaimMsg, /تحقق هل App Check Enforcement مفعّل/);
});
