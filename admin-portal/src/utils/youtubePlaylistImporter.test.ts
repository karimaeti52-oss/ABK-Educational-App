import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAiAnalysisToDraftRows,
  applyDescriptionModeToDraftRows,
  buildImportedLessonPayload,
  buildImportedVideoBlockPayload,
  chunkArray,
  collectExistingVideoIndex,
  computeNextLessonOrder,
  createEmptyFetchSessionState,
  createInitialDraftRows,
  executeBulkPlaylistImport,
  mergeChunkedAiResponses,
  mergeFetchedPlaylistBatch,
  moveDraftRow,
  parseYouTubePlaylistUrl,
  syncDraftRowsWithFetchedVideos,
} from './youtubePlaylistImporter.ts';
import type {
  ContentBlock,
  FetchedPlaylistVideo,
  Lesson,
  LessonExplanation,
  StaffSession,
  Subject,
  Teacher,
  UnitItem,
} from '../types.ts';

const STAFF_MANAGER: StaffSession = {
  uid: 'uid_mgr',
  email: 'mgr@midad.edu',
  name: 'مدير المحتوى',
  role: 'CONTENT_MANAGER',
  permissions: ['manage_lessons', 'manage_blocks'],
  authTime: 1_700_000_000,
  mfaVerified: true,
  backendOnline: true,
};

const STAFF_TEACHER: StaffSession = {
  uid: 'uid_teacher_1',
  email: 'teacher@midad.edu',
  name: 'الأستاذ أحمد',
  role: 'TEACHER',
  permissions: ['manage_blocks'],
  teacherId: 'teacher_1',
  authTime: 1_700_000_000,
  mfaVerified: true,
  backendOnline: true,
};

const SUBJECT: Subject = {
  id: 'subj_phys',
  title: 'الفيزياء',
  description: 'مادة الفيزياء',
  iconKey: 'science',
  sortOrder: 1,
  published: true,
  createdBy: 'uid_mgr',
};

const UNITS: UnitItem[] = [
  {
    id: 'unit_1',
    subjectId: 'subj_phys',
    subjectName: 'الفيزياء',
    title: 'الميكانيك',
    sortOrder: 1,
    published: true,
    createdBy: 'uid_mgr',
  },
];

const TEACHER: Teacher = {
  id: 'teacher_1',
  name: 'الأستاذ أحمد',
  linkedUid: 'uid_teacher_1',
  sortOrder: 1,
  published: true,
  createdBy: 'uid_mgr',
};

const EXISTING_LESSONS: Lesson[] = [
  {
    id: 'lesson_existing_1',
    subjectId: 'subj_phys',
    subjectName: 'الفيزياء',
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    unitOrder: 1,
    lessonOrder: 3,
    title: 'درس قديم لا يتأثر',
    description: 'قديم',
    videoUrl: 'https://www.youtube.com/watch?v=existVid001',
    videoSourceType: 'YOUTUBE',
    published: true,
    createdBy: 'uid_mgr',
  },
];

const EXISTING_BLOCKS: ContentBlock[] = [
  {
    id: 'block_existing_1',
    explanationId: 'exp_1',
    lessonId: 'lesson_existing_1',
    subjectId: 'subj_phys',
    teacherId: 'teacher_1',
    blockType: 'YOUTUBE_VIDEO',
    title: 'كتلة قديمة',
    mediaUrl: 'https://youtu.be/existBlk002',
    sortOrder: 2,
    published: true,
    createdBy: 'uid_mgr',
  },
];

const SAMPLE_FETCHED: FetchedPlaylistVideo[] = [
  {
    videoId: 'validVid001',
    watchUrl: 'https://www.youtube.com/watch?v=validVid001',
    originalOrder: 1,
    title: 'الحركة الدائرية المنتظمة',
    originalDescription: 'شرح كامل لقوانين الحركة الدائرية',
    channelTitle: 'منصة مداد',
    thumbnailUrl: 'https://i.ytimg.com/vi/validVid001/hqdefault.jpg',
    durationIso: 'PT15M20S',
    durationLabel: '15:20',
    embeddable: true,
    privacyStatus: 'public',
    issueStatus: 'ok',
    playableInApp: true,
    issueMessageAr: '',
  },
  {
    videoId: 'yt150Vid002',
    watchUrl: 'https://www.youtube.com/watch?v=yt150Vid002',
    originalOrder: 2,
    title: 'فيديو يمنع التضمين YT_150',
    originalDescription: 'وصف',
    channelTitle: 'قناة خارجية',
    thumbnailUrl: 'https://i.ytimg.com/vi/yt150Vid002/hqdefault.jpg',
    durationIso: 'PT08M00S',
    durationLabel: '8:00',
    embeddable: false,
    privacyStatus: 'public',
    issueStatus: 'embed_disabled',
    playableInApp: false,
    issueMessageAr: 'ممنوع التضمين YT_150',
  },
  {
    videoId: 'existVid001',
    watchUrl: 'https://www.youtube.com/watch?v=existVid001',
    originalOrder: 3,
    title: 'فيديو مكرر من قاعدة البيانات',
    originalDescription: 'وصف',
    channelTitle: 'منصة مداد',
    thumbnailUrl: 'https://i.ytimg.com/vi/existVid001/hqdefault.jpg',
    durationIso: 'PT11M00S',
    durationLabel: '11:00',
    embeddable: true,
    privacyStatus: 'public',
    issueStatus: 'ok',
    playableInApp: true,
    issueMessageAr: '',
  },
  {
    videoId: 'validVid004',
    watchUrl: 'https://www.youtube.com/watch?v=validVid004',
    originalOrder: 4,
    title: 'عزم القوة وتوازن جسم صلب',
    originalDescription: '',
    channelTitle: 'منصة مداد',
    thumbnailUrl: 'https://i.ytimg.com/vi/validVid004/hqdefault.jpg',
    durationIso: 'PT19M05S',
    durationLabel: '19:05',
    embeddable: true,
    privacyStatus: 'public',
    issueStatus: 'incomplete_data',
    playableInApp: true,
    issueMessageAr: 'بيانات الفيديو ناقصة: الوصف الأصلي مفقود.',
  },
];

test('parseYouTubePlaylistUrl validates supported URLs and rejects invalid ones', () => {
  assert.equal(parseYouTubePlaylistUrl('https://www.youtube.com/playlist?list=PL1234567890ab').valid, true);
  assert.equal(parseYouTubePlaylistUrl('https://bad.site/playlist?list=PL1234567890ab').valid, false);
  assert.equal(parseYouTubePlaylistUrl('https://www.youtube.com/playlist?list=RD1234567890ab').valid, false);
});

test('collectExistingVideoIndex and createInitialDraftRows block YT_150 and duplicates safely', () => {
  const index = collectExistingVideoIndex(EXISTING_LESSONS, EXISTING_BLOCKS);
  assert.equal(index.byVideoId.has('existVid001'), true);
  assert.equal(index.byVideoId.has('existBlk002'), true);

  const rows = createInitialDraftRows(SAMPLE_FETCHED, index.byVideoId, {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: '',
  });

  assert.equal(rows[0].selected, true);
  assert.equal(rows[1].selected, false); // YT_150 unselected
  assert.equal(rows[2].selected, false); // EXISTING_IN_APP duplicate unselected
  assert.equal(rows[2].duplicateType, 'EXISTING_IN_APP');
  assert.equal(rows[3].selected, true); // Incomplete metadata still allowed for review
});

test('applyAiAnalysisToDraftRows and moveDraftRow preserve user control cleanly', () => {
  const index = collectExistingVideoIndex(EXISTING_LESSONS, EXISTING_BLOCKS);
  const rows = createInitialDraftRows(SAMPLE_FETCHED, index.byVideoId, {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: '',
  });

  const merged = applyAiAnalysisToDraftRows(
    rows,
    {
      analysisSource: 'HEURISTIC_FALLBACK',
      disclaimerAr: 'شفافية',
      summary: { totalAnalyzed: 4, duplicatesCount: 1, similarityCount: 0, missingDataCount: 2 },
      warnings: [],
      suggestions: [
        {
          key: 'validVid001',
          videoId: 'validVid001',
          originalOrder: 1,
          suggestedOrder: 1,
          suggestedTitle: 'الحركة الدائرية المنتظمة',
          suggestedUnitId: 'unit_1',
          suggestedUnitTitle: 'الميكانيك',
          suggestedLessonId: null,
          suggestedLessonTitle: 'الحركة الدائرية المنتظمة',
          suggestedDescription: 'وصف مقترح من الذكاء الاصطناعي',
          duplicateType: 'NONE',
          duplicateSourceTitle: null,
          similarityAlerts: [],
          missingDataAlerts: [],
          source: 'HEURISTIC_FALLBACK',
        },
      ],
    },
    UNITS,
    { unitId: 'unit_1', unitTitle: 'الميكانيك', lessonId: '' }
  );

  // Final description remains original until user clicks to apply suggestion
  assert.equal(merged[0].finalDescription, 'شرح كامل لقوانين الحركة الدائرية');
  assert.equal(merged[0].suggestedDescription, 'وصف مقترح من الذكاء الاصطناعي');

  const reordered = moveDraftRow(merged, 0, 1);
  assert.equal(reordered[1].videoId, 'validVid001');
});

test('computeNextLessonOrder and payload builders conform strictly to Firestore rules', () => {
  const nextOrder = computeNextLessonOrder(EXISTING_LESSONS, 'subj_phys', 'unit_1', 'الميكانيك');
  assert.equal(nextOrder, 4);

  const rows = createInitialDraftRows(SAMPLE_FETCHED, new Map(), {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: 'lesson_existing_1',
  });

  const lessonPayload = buildImportedLessonPayload({
    row: rows[0],
    subject: SUBJECT,
    unit: UNITS[0],
    fallbackUnitTitle: 'الميكانيك',
    lessonOrder: nextOrder,
    teacher: TEACHER,
    status: 'PUBLISHED',
  });

  assert.equal(lessonPayload.videoSourceType, 'YOUTUBE');
  assert.equal(lessonPayload.videoUrl, 'https://www.youtube.com/watch?v=validVid001');
  assert.equal(lessonPayload.lessonOrder, 4);
  assert.equal(lessonPayload.published, true);
  assert.equal(lessonPayload.teacherName, 'الأستاذ أحمد');

  const blockPayload = buildImportedVideoBlockPayload({
    row: rows[0],
    explanationId: 'exp_1',
    lessonId: 'lesson_existing_1',
    subjectId: 'subj_phys',
    teacher: TEACHER,
    sortOrder: 3,
    status: 'DRAFT',
  });
  assert.equal(blockPayload.blockType, 'YOUTUBE_VIDEO');
  assert.equal(blockPayload.mediaUrl, 'https://www.youtube.com/watch?v=validVid001');
  assert.equal(blockPayload.published, false);
});

test('executeBulkPlaylistImport saves sequentially, handles partial failures, and retries ONLY failed rows', async () => {
  const index = collectExistingVideoIndex(EXISTING_LESSONS, EXISTING_BLOCKS);
  const rows = createInitialDraftRows(SAMPLE_FETCHED, index.byVideoId, {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: '',
  });
  // Even if someone forcefully ticks YT_150 row, bulk save MUST still reject/skip it!
  rows[1].selected = true;

  const savedCalls: Array<{ collection: string; data: Record<string, unknown> }> = [];
  let failSecondVideo = true;

  const firstRun = await executeBulkPlaylistImport({
    rows,
    saveMode: 'NEW_LESSONS',
    subject: SUBJECT,
    units: UNITS,
    lessons: EXISTING_LESSONS,
    explanations: [],
    blocks: EXISTING_BLOCKS,
    teacher: TEACHER,
    defaultUnitId: 'unit_1',
    defaultUnitTitle: 'الميكانيك',
    defaultLessonId: '',
    status: 'PUBLISHED',
    staff: STAFF_MANAGER,
    playlistTitle: 'قائمة الميكانيك',
    upsertFn: async (collection, _id, data) => {
      if (data.videoUrl === 'https://www.youtube.com/watch?v=validVid004' && failSecondVideo) {
        throw new Error('Transient Firestore error');
      }
      savedCalls.push({ collection, data });
      return `doc_${savedCalls.length}`;
    },
    auditFn: async () => {},
  });

  assert.equal(firstRun.report.succeededCount, 1);
  assert.equal(firstRun.report.failedCount, 1);
  assert.equal(firstRun.report.skippedCount, 1); // YT_150 forcefully blocked
  assert.equal(savedCalls.length, 1);
  assert.equal(savedCalls[0].data.lessonOrder, 4); // starts right after existing lessonOrder 3
  assert.equal(firstRun.rows[0].saveStatus, 'SAVED');
  assert.equal(firstRun.rows[1].saveStatus, 'SKIPPED');
  assert.equal(firstRun.rows[3].saveStatus, 'FAILED');

  // Now retry ONLY failed items
  failSecondVideo = false;
  const retryRun = await executeBulkPlaylistImport({
    rows: firstRun.rows,
    saveMode: 'NEW_LESSONS',
    subject: SUBJECT,
    units: UNITS,
    lessons: EXISTING_LESSONS,
    explanations: [],
    blocks: EXISTING_BLOCKS,
    teacher: TEACHER,
    defaultUnitId: 'unit_1',
    defaultUnitTitle: 'الميكانيك',
    defaultLessonId: '',
    status: 'PUBLISHED',
    staff: STAFF_MANAGER,
    playlistTitle: 'قائمة الميكانيك',
    onlyFailed: true,
    upsertFn: async (collection, _id, data) => {
      savedCalls.push({ collection, data });
      return `doc_${savedCalls.length}`;
    },
    auditFn: async () => {},
  });

  assert.equal(retryRun.report.totalAttempted, 1);
  assert.equal(retryRun.report.succeededCount, 1);
  assert.equal(retryRun.report.failedCount, 0);
  // Ensure video #1 was NOT saved again
  assert.equal(savedCalls.length, 2);
});

test('executeBulkPlaylistImport enforces TEACHER draft restrictions & blocks NEW_LESSONS for TEACHER', async () => {
  const rows = createInitialDraftRows([SAMPLE_FETCHED[0]], new Map(), {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: 'lesson_existing_1',
  });

  await assert.rejects(
    () =>
      executeBulkPlaylistImport({
        rows,
        saveMode: 'NEW_LESSONS',
        subject: SUBJECT,
        units: UNITS,
        lessons: EXISTING_LESSONS,
        explanations: [],
        blocks: EXISTING_BLOCKS,
        teacher: TEACHER,
        defaultUnitId: 'unit_1',
        defaultUnitTitle: 'الميكانيك',
        defaultLessonId: 'lesson_existing_1',
        status: 'PUBLISHED',
        staff: STAFF_TEACHER,
        playlistTitle: 'قائمة',
        upsertFn: async () => 'x',
      }),
    /الأستاذ/
  );

  const explanations: LessonExplanation[] = [
    {
      id: 'exp_1',
      lessonId: 'lesson_existing_1',
      subjectId: 'subj_phys',
      teacherId: 'teacher_1',
      teacherName: 'الأستاذ أحمد',
      teacherUid: 'uid_teacher_1',
      title: 'شرح الأستاذ أحمد',
      sortOrder: 1,
      published: false,
      createdBy: 'uid_teacher_1',
    },
  ];

  const saved: Array<{ collection: string; data: Record<string, unknown> }> = [];
  const res = await executeBulkPlaylistImport({
    rows,
    saveMode: 'LESSON_CONTENT_BLOCKS',
    subject: SUBJECT,
    units: UNITS,
    lessons: EXISTING_LESSONS,
    explanations,
    blocks: EXISTING_BLOCKS,
    teacher: TEACHER,
    defaultUnitId: 'unit_1',
    defaultUnitTitle: 'الميكانيك',
    defaultLessonId: 'lesson_existing_1',
    status: 'PUBLISHED', // attempted PUBLISHED, must be downgraded to DRAFT for TEACHER!
    staff: STAFF_TEACHER,
    playlistTitle: 'قائمة',
    upsertFn: async (collection, _id, data) => {
      saved.push({ collection, data });
      return 'blk_new_1';
    },
  });

  assert.equal(res.report.succeededCount, 1);
  assert.equal(saved[0].collection, 'contentBlocks');
  assert.equal(saved[0].data.published, false);
  assert.equal(saved[0].data.status, 'DRAFT');
  assert.equal(saved[0].data.teacherUid, 'uid_teacher_1');
  assert.equal(saved[0].data.sortOrder, 3); // follows existing block sortOrder 2
});

test('mergeFetchedPlaylistBatch and syncDraftRowsWithFetchedVideos support resumable batching without duplicates', () => {
  const initial = createEmptyFetchSessionState('https://www.youtube.com/playlist?list=PLBatchDemo123456');

  const batch1 = mergeFetchedPlaylistBatch(initial, {
    batchMode: true,
    playlist: {
      id: 'PLBatchDemo123456',
      url: 'https://www.youtube.com/playlist?list=PLBatchDemo123456',
      title: 'سلسلة الرياضيات الشاملة',
      description: 'شرح',
      channelTitle: 'أكاديمية مداد',
      thumbnailUrl: 'https://i.ytimg.com/vi/validVid001/hqdefault.jpg',
      itemCount: 3,
      pagesFetched: 1,
      truncated: true,
    },
    videos: [SAMPLE_FETCHED[0], SAMPLE_FETCHED[1]],
    pageInfo: {
      pageToken: null,
      nextPageToken: 'PAGE_2_TOK',
      hasMore: true,
      fetchedCount: 2,
      totalResultsHint: 3,
      nextPositionOffset: 2,
    },
    stats: { total: 2, playable: 1, embedDisabled: 1, privateOrDeleted: 0, metadataFailed: 0, incompleteData: 0 },
    warnings: [],
  });

  assert.equal(batch1.session.batchesCompleted, 1);
  assert.equal(batch1.session.hasMore, true);
  assert.equal(batch1.session.nextPageToken, 'PAGE_2_TOK');

  let rows = syncDraftRowsWithFetchedVideos([], batch1.session.videos, new Map(), {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: '',
  });
  // Simulate user editing first row and marking it SAVED before batch 2 resumes
  rows[0] = { ...rows[0], editedTitle: 'عنوان معدّل قبل الاستكمال', saveStatus: 'SAVED' };

  // Simulate batch 2 containing an overlapping item (SAMPLE_FETCHED[0]) plus new item (SAMPLE_FETCHED[3])
  const batch2 = mergeFetchedPlaylistBatch(batch1.session, {
    batchMode: true,
    playlist: {
      id: 'PLBatchDemo123456',
      url: 'https://www.youtube.com/playlist?list=PLBatchDemo123456',
      title: 'قائمة تشغيل YouTube',
      description: '',
      channelTitle: '',
      thumbnailUrl: '',
      itemCount: 3,
      pagesFetched: 1,
      truncated: false,
    },
    videos: [SAMPLE_FETCHED[0], SAMPLE_FETCHED[3]],
    pageInfo: {
      pageToken: 'PAGE_2_TOK',
      nextPageToken: null,
      hasMore: false,
      fetchedCount: 2,
      totalResultsHint: 3,
      nextPositionOffset: 4,
    },
    stats: { total: 2, playable: 2, embedDisabled: 0, privateOrDeleted: 0, metadataFailed: 0, incompleteData: 1 },
    warnings: [],
  });

  assert.equal(batch2.session.batchesCompleted, 2);
  assert.equal(batch2.session.hasMore, false);
  assert.equal(batch2.session.playlistMeta?.title, 'سلسلة الرياضيات الشاملة');
  // Deduped cleanly: 3 unique items instead of 4
  assert.equal(batch2.session.videos.length, 3);
  assert.equal(batch2.aggregatedResponse.stats.playable, 2);
  assert.equal(batch2.aggregatedResponse.stats.embedDisabled, 1);

  rows = syncDraftRowsWithFetchedVideos(rows, batch2.session.videos, new Map(), {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: '',
  });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].editedTitle, 'عنوان معدّل قبل الاستكمال');
  assert.equal(rows[0].saveStatus, 'SAVED');
  assert.equal(rows[2].videoId, 'validVid004');
});

test('chunkArray and mergeChunkedAiResponses combine multi-chunk AI responses cleanly', () => {
  const chunks = chunkArray([1, 2, 3, 4, 5], 2);
  assert.deepEqual(chunks, [[1, 2], [3, 4], [5]]);

  const merged = mergeChunkedAiResponses([
    {
      analysisSource: 'HEURISTIC_FALLBACK',
      disclaimerAr: 'تنبيه',
      summary: { totalAnalyzed: 1, duplicatesCount: 1, similarityCount: 0, missingDataCount: 0 },
      warnings: ['w1'],
      suggestions: [
        {
          key: 'k1',
          videoId: 'v1',
          originalOrder: 1,
          suggestedOrder: 1,
          suggestedTitle: 'درس 1',
          suggestedUnitId: null,
          suggestedUnitTitle: null,
          suggestedLessonId: null,
          suggestedLessonTitle: 'درس 1',
          suggestedDescription: 'وصف',
          duplicateType: 'EXISTING_IN_APP',
          duplicateSourceTitle: 'درس سابق',
          similarityAlerts: [],
          missingDataAlerts: [],
          source: 'HEURISTIC_FALLBACK',
        },
      ],
    },
    {
      analysisSource: 'GEMINI_AI',
      disclaimerAr: 'تنبيه',
      summary: { totalAnalyzed: 1, duplicatesCount: 0, similarityCount: 1, missingDataCount: 1 },
      warnings: ['w1', 'w2'],
      suggestions: [
        {
          key: 'k2',
          videoId: 'v2',
          originalOrder: 2,
          suggestedOrder: 2,
          suggestedTitle: 'درس 2',
          suggestedUnitId: 'unit_1',
          suggestedUnitTitle: 'الميكانيك',
          suggestedLessonId: null,
          suggestedLessonTitle: 'درس 2',
          suggestedDescription: 'وصف 2',
          duplicateType: 'NONE',
          duplicateSourceTitle: null,
          similarityAlerts: ['متشابه'],
          missingDataAlerts: ['ناقص'],
          source: 'GEMINI_AI',
        },
      ],
    },
  ]);

  assert.equal(merged.analysisSource, 'GEMINI_AI');
  assert.equal(merged.summary.totalAnalyzed, 2);
  assert.equal(merged.summary.duplicatesCount, 1);
  assert.equal(merged.summary.similarityCount, 1);
  assert.equal(merged.summary.missingDataCount, 1);
  assert.deepEqual(merged.warnings, ['w1', 'w2']);
});

test('PlaylistDescriptionMode defaults to keeping original descriptions and cleanly clears selected rows when REMOVE_ALL is chosen', async () => {
  const rows = createInitialDraftRows([SAMPLE_FETCHED[0], SAMPLE_FETCHED[3]], new Map(), {
    unitId: 'unit_1',
    unitTitle: 'الميكانيك',
    lessonId: '',
  });
  // Default keeps original descriptions
  assert.equal(rows[0].finalDescription, SAMPLE_FETCHED[0].originalDescription);
  assert.equal(rows[1].finalDescription, SAMPLE_FETCHED[3].originalDescription);

  // Switch to REMOVE_ALL: selected rows clear finalDescription while preserving originalDescription
  const removedRows = applyDescriptionModeToDraftRows(rows, 'REMOVE_ALL');
  assert.equal(removedRows[0].finalDescription, '');
  assert.equal(removedRows[0].originalDescription, SAMPLE_FETCHED[0].originalDescription);

  // AI analysis does not auto-apply suggestedDescription when REMOVE_ALL is active
  const afterAi = applyAiAnalysisToDraftRows(
    removedRows,
    {
      analysisSource: 'GEMINI_AI',
      disclaimerAr: 'تجربة',
      summary: { totalAnalyzed: 2, duplicatesCount: 0, similarityCount: 0, missingDataCount: 0 },
      suggestions: [
        {
          key: 'k1',
          videoId: SAMPLE_FETCHED[0].videoId,
          originalOrder: SAMPLE_FETCHED[0].originalOrder,
          suggestedOrder: 1,
          suggestedTitle: 'عنوان محسن',
          suggestedUnitId: 'unit_1',
          suggestedUnitTitle: 'الميكانيك',
          suggestedLessonId: null,
          suggestedLessonTitle: 'عنوان محسن',
          suggestedDescription: 'وصف مقترح بالذكاء الاصطناعي',
          duplicateType: 'NONE',
          duplicateSourceTitle: null,
          similarityAlerts: [],
          missingDataAlerts: [],
          source: 'GEMINI_AI',
        },
      ],
      warnings: [],
    },
    UNITS,
    { unitId: 'unit_1', unitTitle: 'الميكانيك', lessonId: '', descriptionMode: 'REMOVE_ALL' }
  );
  assert.equal(afterAi[0].finalDescription, '');
  assert.equal(afterAi[0].suggestedDescription, 'وصف مقترح بالذكاء الاصطناعي');

  // Batch sync also preserves REMOVE_ALL
  const synced = syncDraftRowsWithFetchedVideos(
    afterAi,
    [SAMPLE_FETCHED[0], SAMPLE_FETCHED[3]],
    new Map(),
    { unitId: 'unit_1', unitTitle: 'الميكانيك', lessonId: '', descriptionMode: 'REMOVE_ALL' }
  );
  assert.equal(synced[0].finalDescription, '');

  // Bulk save with REMOVE_ALL saves empty description while keeping title, watchUrl, thumbnail, duration, order
  const savedPayloads: Array<Record<string, unknown>> = [];
  const bulkRes = await executeBulkPlaylistImport({
    rows: synced,
    saveMode: 'NEW_LESSONS',
    descriptionMode: 'REMOVE_ALL',
    subject: SUBJECT,
    units: UNITS,
    lessons: EXISTING_LESSONS,
    explanations: [],
    blocks: [],
    teacher: TEACHER,
    defaultUnitId: 'unit_1',
    defaultUnitTitle: 'الميكانيك',
    defaultLessonId: '',
    status: 'PUBLISHED',
    staff: STAFF_MANAGER,
    playlistTitle: 'قائمة اختبار الوصف',
    upsertFn: async (_c, _id, data) => {
      savedPayloads.push(data);
      return `les_saved_${savedPayloads.length}`;
    },
  });

  assert.equal(bulkRes.report.succeededCount, 2);
  assert.equal(savedPayloads[0].description, '');
  assert.equal(savedPayloads[0].title, 'عنوان محسن');
  assert.equal(savedPayloads[0].videoUrl, 'https://www.youtube.com/watch?v=validVid001');
  assert.equal(savedPayloads[0].durationLabel, '15:20');
  assert.equal(savedPayloads[0].thumbnailUrl, 'https://i.ytimg.com/vi/validVid001/hqdefault.jpg');

  // Block payload also omits bodyText under REMOVE_ALL
  const blockPayload = buildImportedVideoBlockPayload({
    row: { ...rows[0], selected: true },
    explanationId: 'exp_1',
    lessonId: 'les_1',
    subjectId: SUBJECT.id,
    teacher: TEACHER,
    sortOrder: 1,
    status: 'PUBLISHED',
    descriptionMode: 'REMOVE_ALL',
  });
  assert.equal(blockPayload.bodyText, undefined);
  assert.equal(blockPayload.mediaUrl, 'https://www.youtube.com/watch?v=validVid001');

  // Switching back to KEEP_ORIGINAL restores originalDescription for unsaved rows
  const restored = applyDescriptionModeToDraftRows(removedRows, 'KEEP_ORIGINAL');
  assert.equal(restored[0].finalDescription, SAMPLE_FETCHED[0].originalDescription);
});


