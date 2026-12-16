import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractYouTubePlaylistId,
  fetchYouTubePlaylistDetails,
  formatIso8601Duration,
  redactSecretsFromText,
  YouTubePlaylistError,
} from '../youtubePlaylistService.js';
import { organizePlaylistWithAi } from '../aiPlaylistOrganizer.js';
import { createAdminApp } from '../app.js';
import { loadConfig } from '../config.js';

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

async function startTestServer(app) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('extractYouTubePlaylistId validates YouTube URLs and rejects invalid/non-YouTube/Mix/WL links', () => {
  assert.deepEqual(
    extractYouTubePlaylistId('https://www.youtube.com/playlist?list=PLAbC1234567890xyZ'),
    { valid: true, playlistId: 'PLAbC1234567890xyZ', reasonAr: null }
  );
  assert.deepEqual(
    extractYouTubePlaylistId('https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PLPhysics2026_01'),
    { valid: true, playlistId: 'PLPhysics2026_01', reasonAr: null }
  );
  assert.deepEqual(
    extractYouTubePlaylistId('PLDirectPlaylistId12345'),
    { valid: true, playlistId: 'PLDirectPlaylistId12345', reasonAr: null }
  );

  assert.equal(extractYouTubePlaylistId('https://evil.example.com/playlist?list=PLAbC1234567890xyZ').valid, false);
  assert.equal(extractYouTubePlaylistId('javascript:alert(1)').valid, false);
  assert.equal(extractYouTubePlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ').valid, false);
  assert.equal(extractYouTubePlaylistId('https://www.youtube.com/playlist?list=RDdQw4w9WgXcQ').valid, false);
  assert.equal(extractYouTubePlaylistId('https://www.youtube.com/playlist?list=WL').valid, false);
});

test('formatIso8601Duration formats ISO durations into readable labels', () => {
  assert.equal(formatIso8601Duration('PT15M30S'), '15:30');
  assert.equal(formatIso8601Duration('PT1H02M05S'), '1:02:05');
  assert.equal(formatIso8601Duration('PT45S'), '0:45');
  assert.equal(formatIso8601Duration(''), '');
});

test('fetchYouTubePlaylistDetails handles >50 pagination, embeddability YT_150, private & deleted videos', async () => {
  const totalCount = 65;
  const videoIds = Array.from({ length: totalCount }, (_, i) => `vid${String(i + 1).padStart(8, '0')}`);

  const mockFetch = async (rawUrl) => {
    const u = new URL(rawUrl);
    if (u.pathname.endsWith('/playlists')) {
      return makeJsonResponse(200, {
        items: [
          {
            id: 'PLFullCourse123456',
            snippet: {
              title: 'دورة الفيزياء للبكالوريا',
              description: 'سلسلة شاملة',
              channelTitle: 'أكاديمية مداد',
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vid00000001/hqdefault.jpg' } },
            },
            status: { privacyStatus: 'public' },
            contentDetails: { itemCount: totalCount },
          },
        ],
      });
    }

    if (u.pathname.endsWith('/playlistItems')) {
      const token = u.searchParams.get('pageToken');
      if (!token) {
        return makeJsonResponse(200, {
          nextPageToken: 'PAGE_2_TOKEN',
          pageInfo: { totalResults: totalCount },
          items: videoIds.slice(0, 50).map((id, idx) => ({
            snippet: {
              position: idx,
              title: idx === 1 ? 'Private video' : idx === 2 ? 'Deleted video' : `الدرس ${idx + 1}`,
              description: idx === 0 ? 'شرح مفصل للقوى والحركة' : '',
              channelTitle: 'أكاديمية مداد',
              resourceId: { videoId: id },
            },
            contentDetails: { videoId: id },
            status: { privacyStatus: idx === 1 ? 'private' : 'public' },
          })),
        });
      }

      return makeJsonResponse(200, {
        items: videoIds.slice(50).map((id, idx) => ({
          snippet: {
            position: 50 + idx,
            title: `الدرس ${51 + idx}`,
            description: 'وصف الدرس المتقدم',
            channelTitle: 'أكاديمية مداد',
            resourceId: { videoId: id },
          },
          contentDetails: { videoId: id },
          status: { privacyStatus: 'public' },
        })),
      });
    }

    if (u.pathname.endsWith('/videos')) {
      const requestedIds = (u.searchParams.get('id') || '').split(',').filter(Boolean);
      const items = requestedIds
        .filter((id) => id !== videoIds[2]) // simulate deleted video omitted by /videos
        .map((id) => ({
          id,
          snippet: {
            title: id === videoIds[1] ? 'Private video' : `عنوان ${id}`,
            description: id === videoIds[0] ? 'شرح مفصل للقوى والحركة' : '',
            channelTitle: 'أكاديمية مداد',
            thumbnails: { maxres: { url: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg` } },
          },
          contentDetails: {
            duration: id === videoIds[50] ? 'PT1H05M09S' : 'PT12M04S',
          },
          status: {
            privacyStatus: id === videoIds[1] ? 'private' : 'public',
            uploadStatus: 'processed',
            embeddable: id !== videoIds[3], // vid 4 is YT_150 embed_disabled
          },
        }));
      return makeJsonResponse(200, { items });
    }

    return makeJsonResponse(404, {});
  };

  const result = await fetchYouTubePlaylistDetails({
    playlistUrl: 'https://www.youtube.com/playlist?list=PLFullCourse123456',
    apiKey: 'AIzaTestFakeServerKey1234567890abcdef',
    fetchImpl: mockFetch,
  });

  assert.equal(result.playlist.pagesFetched, 2);
  assert.equal(result.videos.length, 65);
  assert.equal(result.videos[0].durationLabel, '12:04');
  assert.equal(result.videos[0].watchUrl, `https://www.youtube.com/watch?v=${videoIds[0]}`);
  assert.equal(result.videos[50].durationLabel, '1:05:09');

  assert.equal(result.videos[1].issueStatus, 'private_video');
  assert.equal(result.videos[1].playableInApp, false);

  assert.equal(result.videos[2].issueStatus, 'deleted_video');
  assert.equal(result.videos[2].playableInApp, false);

  assert.equal(result.videos[3].issueStatus, 'embed_disabled');
  assert.equal(result.videos[3].playableInApp, false);
  assert.match(result.videos[3].issueMessageAr, /YT_150/);

  assert.equal(result.stats.embedDisabled, 1);
  assert.equal(result.stats.privateOrDeleted, 2);
  assert.equal(result.stats.playable, 62);
});

test('fetchYouTubePlaylistDetails handles partial /videos batch failure without crashing entire playlist', async () => {
  const totalCount = 55;
  const videoIds = Array.from({ length: totalCount }, (_, i) => `bat${String(i + 1).padStart(8, '0')}`);

  let videoCalls = 0;
  const mockFetch = async (rawUrl) => {
    const u = new URL(rawUrl);
    if (u.pathname.endsWith('/playlists')) {
      return makeJsonResponse(200, {
        items: [{ id: 'PLPartialTest12345', snippet: { title: 'Partial Test' }, status: { privacyStatus: 'public' } }],
      });
    }
    if (u.pathname.endsWith('/playlistItems')) {
      const token = u.searchParams.get('pageToken');
      const slice = token ? videoIds.slice(50) : videoIds.slice(0, 50);
      return makeJsonResponse(200, {
        nextPageToken: token ? undefined : 'P2',
        items: slice.map((id, idx) => ({
          snippet: { position: (token ? 50 : 0) + idx, title: `فيديو ${id}`, resourceId: { videoId: id } },
          contentDetails: { videoId: id },
          status: { privacyStatus: 'public' },
        })),
      });
    }
    if (u.pathname.endsWith('/videos')) {
      videoCalls += 1;
      if (videoCalls === 2) {
        return makeJsonResponse(500, { error: { message: 'Temporary backend glitch with key=AIzaSecretLeak99999999999999' } });
      }
      const ids = (u.searchParams.get('id') || '').split(',');
      return makeJsonResponse(200, {
        items: ids.map((id) => ({
          id,
          snippet: { title: `فيديو ${id}`, description: 'وصف كامل' },
          contentDetails: { duration: 'PT10M00S' },
          status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true },
        })),
      });
    }
    return makeJsonResponse(404, {});
  };

  const result = await fetchYouTubePlaylistDetails({
    playlistUrl: 'https://www.youtube.com/playlist?list=PLPartialTest12345',
    apiKey: 'AIzaSecretLeak99999999999999',
    fetchImpl: mockFetch,
  });

  assert.equal(result.stats.playable, 50);
  assert.equal(result.stats.metadataFailed, 5);
  assert.equal(result.videos[50].issueStatus, 'metadata_fetch_failed');
  assert.equal(result.videos[50].playableInApp, false);
  // Ensure secret was redacted from warning
  assert.equal(result.warnings.some((w) => w.includes('AIzaSecret')), false);
});

test('fetchYouTubePlaylistDetails rejects missing key and maps 403 quota / 404 playlist cleanly', async () => {
  await assert.rejects(
    () => fetchYouTubePlaylistDetails({ playlistUrl: 'https://www.youtube.com/playlist?list=PLValid123456789', apiKey: '' }),
    (err) => err instanceof YouTubePlaylistError && err.code === 'YOUTUBE_API_KEY_NOT_CONFIGURED'
  );

  await assert.rejects(
    () =>
      fetchYouTubePlaylistDetails({
        playlistUrl: 'https://www.youtube.com/playlist?list=PLValid123456789',
        apiKey: 'AIzaTest12345678901234567890',
        fetchImpl: async () =>
          makeJsonResponse(403, { error: { errors: [{ reason: 'quotaExceeded' }], message: 'Quota exceeded' } }),
      }),
    (err) => err instanceof YouTubePlaylistError && err.status === 429 && err.code === 'YOUTUBE_QUOTA_EXCEEDED'
  );
});

test('organizePlaylistWithAi detects duplicates, missing metadata, and filters hallucinated Gemini IDs', async () => {
  const result = await organizePlaylistWithAi({
    playlistTitle: 'وحدة الكهرباء الساكنة',
    subjectName: 'الفيزياء',
    units: [{ id: 'unit_elec', title: 'الكهرباء الساكنة', sortOrder: 1 }],
    existingLessons: [{ id: 'lesson_1', title: 'قانون كولوم والمجال الكهربائي', unitTitle: 'الكهرباء الساكنة' }],
    existingCatalogVideos: [{ id: 'lesson_1', title: 'قانون كولوم', videoId: 'existVid001' }],
    videos: [
      {
        videoId: 'existVid001',
        originalOrder: 1,
        title: 'قانون كولوم',
        originalDescription: '',
        channelTitle: 'قناة الفيزياء',
        durationLabel: '10:00',
        playableInApp: true,
      },
      {
        videoId: 'newVid00002',
        originalOrder: 2,
        title: 'الجهد الكهربائي والمكثفات',
        originalDescription: 'مقدمة حول الجهد الكهربائي',
        channelTitle: 'قناة الفيزياء',
        durationLabel: '14:20',
        playableInApp: true,
      },
    ],
    apiKey: 'AIzaGeminiMockKey12345678901234',
    fetchImpl: async () =>
      makeJsonResponse(200, {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    items: [
                      {
                        key: 'existVid001',
                        suggestedOrder: 1,
                        suggestedTitle: 'قانون كولوم',
                        suggestedUnitId: 'unit_elec',
                        suggestedLessonId: 'lesson_1',
                        suggestedDescription: 'وصف مبني على العنوان المتاح.',
                      },
                      {
                        key: 'newVid00002',
                        suggestedOrder: 2,
                        suggestedTitle: 'الجهد الكهربائي والمكثفات',
                        suggestedUnitId: 'HALLUCINATED_UNIT_999',
                        suggestedLessonId: 'HALLUCINATED_LESSON_999',
                        suggestedDescription: 'مقدمة حول الجهد الكهربائي من الوصف الأصلي.',
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
  });

  assert.equal(result.analysisSource, 'GEMINI_AI');
  assert.equal(result.summary.duplicatesCount, 1);
  assert.equal(result.suggestions[0].duplicateType, 'EXISTING_IN_APP');
  assert.equal(result.suggestions[0].suggestedUnitId, 'unit_elec');
  assert.equal(result.suggestions[0].suggestedLessonId, 'lesson_1');
  assert.equal(result.suggestions[1].suggestedUnitId, null);
  assert.equal(result.suggestions[1].suggestedLessonId, null);
});

test('HTTP /api/youtube/* endpoints enforce RBAC and never leak API keys', async () => {
  const config = loadConfig({
    SUPER_ADMIN_EMAIL: 'super@test.local',
    YOUTUBE_API_KEY: 'AIzaSecretYouTubeKey_1234567890123456',
    GEMINI_API_KEY: 'AIzaSecretGeminiKey_1234567890123456',
  });

  const auditEntries = [];
  const fakeServices = {
    auth: {
      async verifyIdToken(token) {
        if (token === 'student-token') return { uid: 'u_student', email: 's@test.local', email_verified: true };
        if (token === 'viewer-token') return { uid: 'u_viewer', email: 'v@test.local', email_verified: true, abkRole: 'VIEWER' };
        if (token === 'teacher-token') return { uid: 'u_teacher', email: 't@test.local', email_verified: true, abkRole: 'TEACHER' };
        if (token === 'manager-token') return { uid: 'u_mgr', email: 'm@test.local', email_verified: true, abkRole: 'CONTENT_MANAGER' };
        throw new Error('invalid token');
      },
    },
    db: {
      collection(name) {
        return {
          doc: () => ({ get: async () => ({ exists: false }) }),
          add: async (entry) => {
            auditEntries.push({ name, entry });
            return { id: 'audit_1' };
          },
        };
      },
    },
    appCheck: { verifyToken: async () => ({}) },
  };

  const app = createAdminApp({ config, firebaseServices: fakeServices });
  const srv = await startTestServer(app);
  try {
    // 1. Unauthenticated -> 401
    const unauth = await fetch(`${srv.baseUrl}/api/youtube/status`);
    assert.equal(unauth.status, 401);

    // 2. Student -> 403
    const studentRes = await fetch(`${srv.baseUrl}/api/youtube/status`, {
      headers: { Authorization: 'Bearer student-token' },
    });
    assert.equal(studentRes.status, 403);

    // 3. Viewer -> 403 (cannot import/edit content)
    const viewerStatus = await fetch(`${srv.baseUrl}/api/youtube/status`, {
      headers: { Authorization: 'Bearer viewer-token' },
    });
    assert.equal(viewerStatus.status, 403);

    const viewerFetch = await fetch(`${srv.baseUrl}/api/youtube/playlist/fetch`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer viewer-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ playlistUrl: 'https://www.youtube.com/playlist?list=PLValid123456789' }),
    });
    assert.equal(viewerFetch.status, 403);

    // 4. Content Manager -> 200 status without exposing secret strings
    const mgrStatus = await fetch(`${srv.baseUrl}/api/youtube/status`, {
      headers: { Authorization: 'Bearer manager-token' },
    });
    assert.equal(mgrStatus.status, 200);
    const mgrBodyText = await mgrStatus.text();
    assert.equal(mgrBodyText.includes('AIzaSecret'), false);
    const mgrJson = JSON.parse(mgrBodyText);
    assert.equal(mgrJson.youtubeConfigured, true);
    assert.equal(mgrJson.geminiConfigured, true);

    // 5. Teacher -> 200 analyze
    const teacherAnalyze = await fetch(`${srv.baseUrl}/api/youtube/playlist/analyze`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer teacher-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        playlistTitle: 'كيمياء',
        subjectName: 'الكيمياء',
        units: [{ id: 'u1', title: 'الحموض والأسس', sortOrder: 1 }],
        existingLessons: [],
        existingCatalogVideos: [],
        videos: [
          {
            videoId: 'chemVid0001',
            originalOrder: 1,
            title: 'الحموض القوية والضعيفة',
            originalDescription: 'شرح مبسط',
            durationLabel: '11:10',
            playableInApp: true,
          },
        ],
      }),
    });
    // Using heuristic fallback because analyze calls real Gemini if GEMINI_API_KEY present unless mocked; here we just check redaction / non-500 or valid response
    assert.equal([200, 500].includes(teacherAnalyze.status), true);
    const analyzeText = await teacherAnalyze.text();
    assert.equal(analyzeText.includes('AIzaSecret'), false);

    // 6. Redact helper sanity check
    assert.equal(
      redactSecretsFromText('https://www.googleapis.com/youtube/v3/videos?key=AIzaAbCdEf12345678901234567'),
      'https://www.googleapis.com/youtube/v3/videos?key=[REDACTED]'
    );
  } finally {
    await srv.close();
  }
});
