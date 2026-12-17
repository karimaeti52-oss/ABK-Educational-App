import { extractYouTubeVideoId, getYouTubeWatchUrl } from './youtube.ts';
import type {
  AnalyzeYouTubePlaylistResponse,
  ContentBlock,
  FetchedPlaylistVideo,
  FetchYouTubePlaylistResponse,
  ImportedPlaylistDraftRow,
  Lesson,
  LessonExplanation,
  PlaylistBulkSaveReport,
  PlaylistDescriptionMode,
  PlaylistDuplicateType,
  PlaylistFetchSessionState,
  PlaylistSaveMode,
  PublishStatus,
  StaffSession,
  Subject,
  Teacher,
  UnitItem,
} from '../types.ts';

export function computeAggregatedPlaylistStats(videos: FetchedPlaylistVideo[]) {
  let playable = 0;
  let embedDisabled = 0;
  let privateOrDeleted = 0;
  let metadataFailed = 0;
  let incompleteData = 0;

  for (const v of videos) {
    if (v.issueStatus === 'embed_disabled') {
      embedDisabled += 1;
    } else if (
      v.issueStatus === 'private_video' ||
      v.issueStatus === 'deleted_video' ||
      v.issueStatus === 'invalid_video'
    ) {
      privateOrDeleted += 1;
    } else if (v.issueStatus === 'metadata_fetch_failed') {
      metadataFailed += 1;
    } else if (v.playableInApp) {
      playable += 1;
      if (v.issueStatus === 'incomplete_data') {
        incompleteData += 1;
      }
    }
  }

  return {
    total: videos.length,
    playable,
    embedDisabled,
    privateOrDeleted,
    metadataFailed,
    incompleteData,
  };
}

export function createEmptyFetchSessionState(playlistUrl: string): PlaylistFetchSessionState {
  return {
    playlistUrl: playlistUrl.trim(),
    playlistMeta: null,
    videos: [],
    nextPageToken: null,
    hasMore: false,
    batchesCompleted: 0,
    totalResultsHint: 0,
    nextPositionOffset: 0,
    warnings: [],
    failedAtBatch: null,
    lastError: null,
  };
}

export function mergeFetchedPlaylistBatch(
  prev: PlaylistFetchSessionState,
  batch: FetchYouTubePlaylistResponse
): {
  session: PlaylistFetchSessionState;
  aggregatedResponse: FetchYouTubePlaylistResponse;
} {
  const seenKeys = new Set<string>();
  const mergedVideos: FetchedPlaylistVideo[] = [];

  for (const existing of prev.videos) {
    const dedupKey = existing.videoId ? `vid:${existing.videoId}:${existing.originalOrder}` : `ord:${existing.originalOrder}`;
    if (!seenKeys.has(dedupKey)) {
      seenKeys.add(dedupKey);
      mergedVideos.push(existing);
    }
  }

  for (const incoming of batch.videos) {
    const dedupKey = incoming.videoId ? `vid:${incoming.videoId}:${incoming.originalOrder}` : `ord:${incoming.originalOrder}`;
    if (!seenKeys.has(dedupKey)) {
      seenKeys.add(dedupKey);
      mergedVideos.push(incoming);
    }
  }

  mergedVideos.sort((a, b) => a.originalOrder - b.originalOrder);

  const batchesCompleted = prev.batchesCompleted + 1;
  const stats = computeAggregatedPlaylistStats(mergedVideos);
  const hasMore = Boolean(batch.pageInfo?.hasMore && batch.pageInfo?.nextPageToken);
  const nextPageToken = hasMore ? batch.pageInfo?.nextPageToken || null : null;
  const totalResultsHint = Math.max(
    prev.totalResultsHint,
    Number(batch.pageInfo?.totalResultsHint || batch.playlist.itemCount || 0)
  );
  const nextPositionOffset = Math.max(
    prev.nextPositionOffset + batch.videos.length,
    Number(batch.pageInfo?.nextPositionOffset || 0)
  );

  const baseMeta = prev.playlistMeta || batch.playlist;
  const playlistMeta = {
    ...baseMeta,
    title:
      prev.playlistMeta?.title && prev.playlistMeta.title !== 'قائمة تشغيل YouTube'
        ? prev.playlistMeta.title
        : batch.playlist.title || baseMeta.title,
    description: prev.playlistMeta?.description || batch.playlist.description,
    channelTitle: prev.playlistMeta?.channelTitle || batch.playlist.channelTitle,
    thumbnailUrl: prev.playlistMeta?.thumbnailUrl || batch.playlist.thumbnailUrl,
    itemCount: totalResultsHint || mergedVideos.length,
    pagesFetched: batchesCompleted,
    truncated: hasMore || Boolean(batch.playlist.truncated && !batch.batchMode),
  };

  const warnings = Array.from(new Set([...prev.warnings, ...(batch.warnings || [])]));
  if (!hasMore) {
    if (stats.embedDisabled > 0) {
      warnings.push(
        `تم رصد ${stats.embedDisabled} فيديو يمنع صاحبه التضمين (YT_150) ولن يُعتمد كفيديو صالح داخل التطبيق.`
      );
    }
    if (stats.privateOrDeleted > 0) {
      warnings.push(`تم رصد ${stats.privateOrDeleted} فيديو خاص أو محذوف في قائمة التشغيل وتم تعليمها للتحذير.`);
    }
  }
  const uniqueWarnings = Array.from(new Set(warnings));

  const session: PlaylistFetchSessionState = {
    playlistUrl: prev.playlistUrl,
    playlistMeta,
    videos: mergedVideos,
    nextPageToken,
    hasMore,
    batchesCompleted,
    totalResultsHint,
    nextPositionOffset,
    warnings: uniqueWarnings,
    failedAtBatch: null,
    lastError: null,
  };

  return {
    session,
    aggregatedResponse: {
      playlist: playlistMeta,
      videos: mergedVideos,
      stats,
      warnings: uniqueWarnings,
    },
  };
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const safeSize = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

export function mergeChunkedAiResponses(
  responses: AnalyzeYouTubePlaylistResponse[]
): AnalyzeYouTubePlaylistResponse {
  if (responses.length === 0) {
    return {
      analysisSource: 'HEURISTIC_FALLBACK',
      disclaimerAr: '',
      summary: { totalAnalyzed: 0, duplicatesCount: 0, similarityCount: 0, missingDataCount: 0 },
      suggestions: [],
      warnings: [],
    };
  }
  const usedGemini = responses.some((r) => r.analysisSource === 'GEMINI_AI');
  const suggestions = responses.flatMap((r) => r.suggestions || []);
  const warnings = Array.from(new Set(responses.flatMap((r) => r.warnings || [])));
  const disclaimerAr =
    responses.find((r) => Boolean(r.disclaimerAr))?.disclaimerAr || '';

  return {
    analysisSource: usedGemini ? 'GEMINI_AI' : 'HEURISTIC_FALLBACK',
    disclaimerAr,
    summary: {
      totalAnalyzed: suggestions.length,
      duplicatesCount: suggestions.filter((s) => s.duplicateType !== 'NONE').length,
      similarityCount: suggestions.filter((s) => (s.similarityAlerts || []).length > 0).length,
      missingDataCount: suggestions.filter((s) => (s.missingDataAlerts || []).length > 0).length,
    },
    suggestions,
    warnings,
  };
}

function normalizeStatusFlags(status: PublishStatus) {
  return {
    status,
    published: status === 'PUBLISHED',
  };
}

const PLAYLIST_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const ALLOWED_PLAYLIST_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

export interface ExistingVideoMatch {
  title: string;
  source: 'lesson' | 'block';
}

export function parseYouTubePlaylistUrl(rawInput: string): {
  valid: boolean;
  playlistId: string | null;
  reasonAr: string | null;
} {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return { valid: false, playlistId: null, reasonAr: 'يرجى لصق رابط قائمة تشغيل YouTube.' };
  }
  if (/^(PL|UU|OL|FL)[a-zA-Z0-9_-]{8,118}$/.test(trimmed)) {
    return { valid: true, playlistId: trimmed, reasonAr: null };
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate) && /(?:youtube\.com|youtu\.be)/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      playlistId: null,
      reasonAr: 'رابط قائمة التشغيل غير صالح. تأكد من لصق رابط يبدأ بـ https:// من YouTube.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, playlistId: null, reasonAr: 'يُسمح فقط بروابط HTTPS/HTTP من YouTube.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_PLAYLIST_HOSTS.has(host)) {
    return {
      valid: false,
      playlistId: null,
      reasonAr: 'الرابط لا ينتمي إلى نطاق YouTube الرسمي (youtube.com أو youtu.be).',
    };
  }

  const listId = (parsed.searchParams.get('list') || '').trim();
  if (!listId || !PLAYLIST_ID_RE.test(listId)) {
    return {
      valid: false,
      playlistId: null,
      reasonAr: 'الرابط لا يحتوي على معرّف قائمة تشغيل صالح (list=...).',
    };
  }

  if (/^RD/i.test(listId) || listId.toUpperCase() === 'WL') {
    return {
      valid: false,
      playlistId: null,
      reasonAr:
        listId.toUpperCase() === 'WL'
          ? 'قائمة «المشاهدة لاحقاً» (WL) خاصة ولا يمكن استيرادها.'
          : 'قوائم المزيج التلقائي من YouTube (Mix / RD) غير مدعومة. استخدم قائمة تشغيل محفوظة.',
    };
  }

  return { valid: true, playlistId: listId, reasonAr: null };
}

export function collectExistingVideoIndex(
  lessons: Lesson[],
  blocks: ContentBlock[]
): {
  byVideoId: Map<string, ExistingVideoMatch>;
  catalogPayload: Array<{
    id: string;
    title: string;
    videoId: string;
    videoUrl?: string;
    mediaUrl?: string;
  }>;
} {
  const byVideoId = new Map<string, ExistingVideoMatch>();
  const catalogPayload: Array<{
    id: string;
    title: string;
    videoId: string;
    videoUrl?: string;
    mediaUrl?: string;
  }> = [];

  for (const lesson of lessons) {
    if (lesson.deletedAt) continue;
    const vid = lesson.videoUrl ? extractYouTubeVideoId(lesson.videoUrl) : null;
    if (vid && !byVideoId.has(vid)) {
      byVideoId.set(vid, { title: lesson.title, source: 'lesson' });
    }
    if (vid || lesson.title) {
      catalogPayload.push({
        id: lesson.id,
        title: lesson.title,
        videoId: vid || '',
        videoUrl: lesson.videoUrl || '',
      });
    }
  }

  for (const block of blocks) {
    if (block.deletedAt) continue;
    if (block.blockType !== 'YOUTUBE_VIDEO' && block.blockType !== 'EXTERNAL_VIDEO') continue;
    const vid = block.mediaUrl ? extractYouTubeVideoId(block.mediaUrl) : null;
    if (vid && !byVideoId.has(vid)) {
      byVideoId.set(vid, { title: block.title, source: 'block' });
    }
    if (vid || block.title) {
      catalogPayload.push({
        id: block.id,
        title: block.title,
        videoId: vid || '',
        mediaUrl: block.mediaUrl || '',
      });
    }
  }

  return { byVideoId, catalogPayload: catalogPayload.slice(0, 1500) };
}

export function applyDescriptionModeToDraftRows(
  rows: ImportedPlaylistDraftRow[],
  descriptionMode: PlaylistDescriptionMode
): ImportedPlaylistDraftRow[] {
  return rows.map((row) => {
    if (row.saveStatus === 'SAVED') return row;
    if (descriptionMode === 'REMOVE_ALL') {
      if (!row.selected) return row;
      return {
        ...row,
        finalDescription: '',
      };
    }
    return {
      ...row,
      finalDescription: row.finalDescription.trim()
        ? row.finalDescription
        : row.originalDescription,
    };
  });
}

export function createInitialDraftRows(
  videos: FetchedPlaylistVideo[],
  existingByVideoId: Map<string, ExistingVideoMatch>,
  defaults: {
    unitId: string;
    unitTitle: string;
    lessonId: string;
    descriptionMode?: PlaylistDescriptionMode;
  }
): ImportedPlaylistDraftRow[] {
  const seenPlaylistIds = new Map<string, string>();
  const descriptionMode: PlaylistDescriptionMode = defaults.descriptionMode || 'KEEP_ORIGINAL';

  return videos.map((video, idx) => {
    let duplicateType: PlaylistDuplicateType = 'NONE';
    let duplicateSourceTitle: string | null = null;

    if (video.videoId && existingByVideoId.has(video.videoId)) {
      duplicateType = 'EXISTING_IN_APP';
      duplicateSourceTitle = existingByVideoId.get(video.videoId)!.title;
    } else if (video.videoId && seenPlaylistIds.has(video.videoId)) {
      duplicateType = 'DUPLICATE_IN_PLAYLIST';
      duplicateSourceTitle = seenPlaylistIds.get(video.videoId)!;
    }

    if (video.videoId && !seenPlaylistIds.has(video.videoId)) {
      seenPlaylistIds.set(video.videoId, `#${video.originalOrder} (${video.title})`);
    }

    const missingDataAlerts: string[] = [];
    if (!video.originalDescription.trim()) {
      missingDataAlerts.push('الوصف الأصلي على YouTube فارغ.');
    }
    if (!video.durationLabel.trim() && video.playableInApp) {
      missingDataAlerts.push('مدة الفيديو غير متوفرة من API.');
    }
    if (video.issueMessageAr && !video.playableInApp) {
      missingDataAlerts.push(video.issueMessageAr);
    }

    const isSelectableDefault = video.playableInApp && duplicateType === 'NONE';
    const initialDescription =
      descriptionMode === 'REMOVE_ALL' && isSelectableDefault ? '' : video.originalDescription;

    return {
      ...video,
      rowKey: `${video.videoId || 'invalid'}_${video.originalOrder}_${idx}`,
      selected: isSelectableDefault,
      editedTitle: video.title,
      finalDescription: initialDescription,
      suggestedDescription: '',
      suggestedUnitId: null,
      targetUnitId: defaults.unitId,
      targetUnitTitle: defaults.unitTitle,
      suggestedLessonId: null,
      targetLessonId: defaults.lessonId,
      duplicateType,
      duplicateSourceTitle,
      similarityAlerts:
        duplicateType !== 'NONE' && duplicateSourceTitle
          ? [
              duplicateType === 'EXISTING_IN_APP'
                ? `موجود مسبقاً في التطبيق: «${duplicateSourceTitle}»`
                : `مكرر داخل قائمة التشغيل (${duplicateSourceTitle})`,
            ]
          : [],
      missingDataAlerts,
      aiSource: 'NONE',
      saveStatus: 'PENDING',
      saveError: null,
      savedEntityId: null,
    };
  });
}

export function syncDraftRowsWithFetchedVideos(
  prevRows: ImportedPlaylistDraftRow[],
  mergedVideos: FetchedPlaylistVideo[],
  existingByVideoId: Map<string, ExistingVideoMatch>,
  defaults: {
    unitId: string;
    unitTitle: string;
    lessonId: string;
    descriptionMode?: PlaylistDescriptionMode;
  }
): ImportedPlaylistDraftRow[] {
  const prevByKey = new Map<string, ImportedPlaylistDraftRow>();
  for (const row of prevRows) {
    const k = row.videoId ? `vid:${row.videoId}:${row.originalOrder}` : `ord:${row.originalOrder}`;
    if (!prevByKey.has(k)) {
      prevByKey.set(k, row);
    }
  }

  const descriptionMode: PlaylistDescriptionMode = defaults.descriptionMode || 'KEEP_ORIGINAL';
  const freshRows = createInitialDraftRows(mergedVideos, existingByVideoId, defaults);
  return freshRows.map((freshRow) => {
    const k = freshRow.videoId
      ? `vid:${freshRow.videoId}:${freshRow.originalOrder}`
      : `ord:${freshRow.originalOrder}`;
    const prev = prevByKey.get(k);
    if (!prev) return freshRow;

    const enforcedDescription =
      descriptionMode === 'REMOVE_ALL' && prev.selected && prev.saveStatus !== 'SAVED'
        ? ''
        : prev.finalDescription;

    return {
      ...freshRow,
      rowKey: prev.rowKey,
      selected: prev.selected,
      editedTitle: prev.editedTitle,
      finalDescription: enforcedDescription,
      suggestedDescription: prev.suggestedDescription,
      suggestedUnitId: prev.suggestedUnitId,
      targetUnitId: prev.targetUnitId,
      targetUnitTitle: prev.targetUnitTitle,
      suggestedLessonId: prev.suggestedLessonId,
      targetLessonId: prev.targetLessonId,
      aiSource: prev.aiSource,
      saveStatus: prev.saveStatus,
      saveError: prev.saveError,
      savedEntityId: prev.savedEntityId,
    };
  });
}

export function applyAiAnalysisToDraftRows(
  rows: ImportedPlaylistDraftRow[],
  analysis: AnalyzeYouTubePlaylistResponse,
  units: UnitItem[],
  defaults: {
    unitId: string;
    unitTitle: string;
    lessonId: string;
    descriptionMode?: PlaylistDescriptionMode;
  }
): ImportedPlaylistDraftRow[] {
  const byVideoId = new Map<string, (typeof analysis.suggestions)[number]>();
  const byOrder = new Map<number, (typeof analysis.suggestions)[number]>();
  const descriptionMode: PlaylistDescriptionMode = defaults.descriptionMode || 'KEEP_ORIGINAL';

  for (const s of analysis.suggestions) {
    if (s.videoId && !byVideoId.has(s.videoId)) {
      byVideoId.set(s.videoId, s);
    }
    byOrder.set(s.originalOrder, s);
  }

  const unitMap = new Map(units.map((u) => [u.id, u]));

  const weighted: Array<{ row: ImportedPlaylistDraftRow; sortWeight: number }> = rows.map(
    (row, index) => {
      const sug =
        (row.videoId ? byVideoId.get(row.videoId) : undefined) || byOrder.get(row.originalOrder);
      if (!sug) {
        return { row, sortWeight: row.originalOrder || index + 1 };
      }

      const sugUnit = sug.suggestedUnitId ? unitMap.get(sug.suggestedUnitId) : undefined;
      const useSuggestedUnit = Boolean(
        sugUnit && (!row.targetUnitId || row.targetUnitId === defaults.unitId)
      );
      const useSuggestedLesson = Boolean(
        sug.suggestedLessonId && (!row.targetLessonId || row.targetLessonId === defaults.lessonId)
      );

      const nextDuplicateType =
        sug.duplicateType && sug.duplicateType !== 'NONE' ? sug.duplicateType : row.duplicateType;
      const shouldUnselectDuplicate = nextDuplicateType !== 'NONE';
      const nextSelected = shouldUnselectDuplicate ? false : row.selected;
      const nextDescription =
        descriptionMode === 'REMOVE_ALL' && nextSelected && row.saveStatus !== 'SAVED'
          ? ''
          : row.finalDescription;

      return {
        sortWeight: Number.isFinite(sug.suggestedOrder)
          ? sug.suggestedOrder
          : row.originalOrder || index + 1,
        row: {
          ...row,
          editedTitle:
            row.editedTitle === row.title && sug.suggestedTitle
              ? sug.suggestedTitle
              : row.editedTitle,
          finalDescription: nextDescription,
          suggestedDescription: sug.suggestedDescription || '',
          suggestedUnitId: sugUnit?.id || null,
          targetUnitId: useSuggestedUnit && sugUnit ? sugUnit.id : row.targetUnitId,
          targetUnitTitle: useSuggestedUnit && sugUnit ? sugUnit.title : row.targetUnitTitle,
          suggestedLessonId: sug.suggestedLessonId || null,
          targetLessonId:
            useSuggestedLesson && sug.suggestedLessonId
              ? sug.suggestedLessonId
              : row.targetLessonId,
          duplicateType: nextDuplicateType,
          duplicateSourceTitle: sug.duplicateSourceTitle ?? row.duplicateSourceTitle,
          similarityAlerts: sug.similarityAlerts || row.similarityAlerts,
          missingDataAlerts: sug.missingDataAlerts || row.missingDataAlerts,
          aiSource: sug.source || analysis.analysisSource,
          selected: nextSelected,
        },
      };
    }
  );

  return weighted
    .sort((a, b) => a.sortWeight - b.sortWeight || a.row.originalOrder - b.row.originalOrder)
    .map((entry) => entry.row);
}

export function moveDraftRow(
  rows: ImportedPlaylistDraftRow[],
  index: number,
  delta: -1 | 1
): ImportedPlaylistDraftRow[] {
  const targetIndex = index + delta;
  if (index < 0 || index >= rows.length || targetIndex < 0 || targetIndex >= rows.length) {
    return rows;
  }
  const copy = [...rows];
  const [item] = copy.splice(index, 1);
  copy.splice(targetIndex, 0, item);
  return copy;
}

export function validateRowForBulkSave(
  row: ImportedPlaylistDraftRow,
  options: {
    saveMode: PlaylistSaveMode;
    subjectId: string;
    teacherId: string;
    defaultLessonId: string;
    allowDuplicates?: boolean;
  }
): { valid: boolean; reasonAr: string | null } {
  if (!options.subjectId) {
    return { valid: false, reasonAr: 'يرجى تحديد المادة الدراسية المستهدفة.' };
  }
  if (!row.playableInApp || !row.videoId || !VIDEO_ID_RE.test(row.videoId)) {
    return {
      valid: false,
      reasonAr:
        row.issueMessageAr ||
        'هذا الفيديو غير صالح للتضمين أو التشغيل داخل تطبيق الطلاب (خاص/محذوف/YT_150).',
    };
  }
  if (!row.editedTitle.trim()) {
    return { valid: false, reasonAr: 'عنوان الفيديو مطلوب قبل الحفظ.' };
  }
  if (!options.allowDuplicates && row.duplicateType !== 'NONE') {
    return {
      valid: false,
      reasonAr: `تم تخطيه لمنع التكرار (${row.duplicateSourceTitle || row.videoId}).`,
    };
  }
  if (options.saveMode === 'LESSON_CONTENT_BLOCKS') {
    const lessonId = row.targetLessonId || options.defaultLessonId;
    if (!lessonId) {
      return { valid: false, reasonAr: 'يرجى تحديد الدرس الهدف لحفظ الفيديو ككتلة محتوى.' };
    }
    if (!options.teacherId) {
      return { valid: false, reasonAr: 'يرجى تحديد الأستاذ المرتبط بشرح الدرس.' };
    }
  }
  return { valid: true, reasonAr: null };
}

export function computeNextLessonOrder(
  lessons: Lesson[],
  subjectId: string,
  unitId: string,
  unitTitle: string
): number {
  const normalizedTitle = unitTitle.trim().toLowerCase();
  const matching = lessons.filter((l) => {
    if (l.deletedAt || l.subjectId !== subjectId) return false;
    if (unitId && l.unitId) return l.unitId === unitId;
    return l.unitTitle.trim().toLowerCase() === normalizedTitle;
  });
  const maxOrder = matching.reduce((max, item) => Math.max(max, Number(item.lessonOrder) || 0), 0);
  return Math.min(500, maxOrder + 1);
}

export function computeNextBlockSortOrder(
  blocks: ContentBlock[],
  explanationId: string
): number {
  const matching = blocks.filter((b) => !b.deletedAt && b.explanationId === explanationId);
  const maxOrder = matching.reduce((max, item) => Math.max(max, Number(item.sortOrder) || 0), 0);
  return Math.min(5000, maxOrder + 1);
}

export function buildImportedLessonPayload(params: {
  row: ImportedPlaylistDraftRow;
  subject: Subject;
  unit: UnitItem | null;
  fallbackUnitTitle: string;
  lessonOrder: number;
  teacher: Teacher | null;
  status: PublishStatus;
  descriptionMode?: PlaylistDescriptionMode;
}): Record<string, unknown> {
  const watchUrl = getYouTubeWatchUrl(params.row.videoId);
  const safeUnitTitle = (
    params.unit?.title ||
    params.row.targetUnitTitle ||
    params.fallbackUnitTitle ||
    'الوحدة الأولى'
  )
    .trim()
    .slice(0, 100);
  const unitOrder = Math.max(0, Math.min(500, Math.round(Number(params.unit?.sortOrder || 1))));
  const safeLessonOrder = Math.max(0, Math.min(500, Math.round(params.lessonOrder)));
  const finalDesc =
    params.descriptionMode === 'REMOVE_ALL' && params.row.selected
      ? ''
      : params.row.finalDescription.trim().slice(0, 1000);

  return {
    subjectId: params.subject.id,
    subjectName: params.subject.title.trim().slice(0, 80) || 'مادة دراسية',
    unitId: params.unit?.id || undefined,
    unitTitle: safeUnitTitle || 'الوحدة الأولى',
    unitOrder,
    lessonOrder: safeLessonOrder,
    title: params.row.editedTitle.trim().slice(0, 140),
    description: finalDesc,
    teacherName: params.teacher?.name?.trim().slice(0, 100) || undefined,
    durationLabel: params.row.durationLabel.trim().slice(0, 30) || undefined,
    thumbnailUrl: params.row.thumbnailUrl.trim().slice(0, 1000) || undefined,
    videoUrl: watchUrl.slice(0, 1000),
    videoSourceType: 'YOUTUBE',
    ...normalizeStatusFlags(params.status),
  };
}

export function buildImportedVideoBlockPayload(params: {
  row: ImportedPlaylistDraftRow;
  explanationId: string;
  lessonId: string;
  subjectId: string;
  teacher: Teacher;
  staffUid?: string;
  sortOrder: number;
  status: PublishStatus;
  descriptionMode?: PlaylistDescriptionMode;
}): Record<string, unknown> {
  const watchUrl = getYouTubeWatchUrl(params.row.videoId);
  const effectiveStatus = params.status;
  const finalBodyText =
    params.descriptionMode === 'REMOVE_ALL' && params.row.selected
      ? undefined
      : params.row.finalDescription.trim().slice(0, 10000) || undefined;
  return {
    explanationId: params.explanationId,
    lessonId: params.lessonId,
    subjectId: params.subjectId,
    teacherId: params.teacher.id,
    teacherUid: params.teacher.linkedUid || params.staffUid || undefined,
    blockType: 'YOUTUBE_VIDEO',
    title: params.row.editedTitle.trim().slice(0, 160),
    subtitle: params.row.channelTitle
      ? `قناة: ${params.row.channelTitle}`.slice(0, 300)
      : undefined,
    bodyText: finalBodyText,
    mediaUrl: watchUrl.slice(0, 1000),
    thumbnailUrl: params.row.thumbnailUrl.trim().slice(0, 1000) || undefined,
    durationLabel: params.row.durationLabel.trim().slice(0, 40) || undefined,
    sortOrder: Math.max(0, Math.min(5000, Math.round(params.sortOrder))),
    ...normalizeStatusFlags(effectiveStatus),
  };
}

export async function executeBulkPlaylistImport(params: {
  rows: ImportedPlaylistDraftRow[];
  saveMode: PlaylistSaveMode;
  descriptionMode?: PlaylistDescriptionMode;
  subject: Subject;
  units: UnitItem[];
  lessons: Lesson[];
  explanations: LessonExplanation[];
  blocks: ContentBlock[];
  teacher: Teacher | null;
  defaultUnitId: string;
  defaultUnitTitle: string;
  defaultLessonId: string;
  status: PublishStatus;
  staff: StaffSession;
  playlistTitle: string;
  allowDuplicates?: boolean;
  onlyFailed?: boolean;
  upsertFn: (
    collectionName: string,
    existingId: string | undefined,
    data: Record<string, unknown>,
    staff: StaffSession | null,
    auditLabel: string
  ) => Promise<string>;
  auditFn?: (
    staff: StaffSession | null,
    action: string,
    entityType: string,
    entityId: string,
    summary: string
  ) => Promise<void>;
  onProgress?: (done: number, total: number) => void;
}): Promise<{
  rows: ImportedPlaylistDraftRow[];
  report: PlaylistBulkSaveReport;
}> {
  const upsertFn = params.upsertFn;
  const auditFn = params.auditFn;
  const effectiveStatus: PublishStatus =
    params.staff.role === 'TEACHER' ? 'DRAFT' : params.status;

  if (params.staff.role === 'TEACHER' && params.saveMode === 'NEW_LESSONS') {
    throw new Error('صلاحية الأستاذ تقتصر على إضافة فيديوهات إلى شروحات الدروس القائمة بصيغة مسودة.');
  }

  const unitById = new Map(params.units.map((u) => [u.id, u]));
  const lessonById = new Map(params.lessons.map((l) => [l.id, l]));

  const { byVideoId } = collectExistingVideoIndex(params.lessons, params.blocks);
  const committedVideoIds = new Set(byVideoId.keys());

  const targetRowIndices = params.rows
    .map((row, idx) => ({ row, idx }))
    .filter(({ row }) => {
      if (params.onlyFailed) {
        return row.selected && row.saveStatus === 'FAILED';
      }
      return row.selected && row.saveStatus !== 'SAVED';
    });

  const nextLessonOrderByUnitKey = new Map<string, number>();
  const nextBlockSortOrderByExpId = new Map<string, number>();
  const explanationCacheByLessonTeacher = new Map<string, string>();
  for (const exp of params.explanations) {
    if (!exp.deletedAt) {
      explanationCacheByLessonTeacher.set(`${exp.lessonId}::${exp.teacherId}`, exp.id);
    }
  }

  const updatedRows = [...params.rows];
  const itemResults: PlaylistBulkSaveReport['itemResults'] = [];
  let succeededCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let firstCreatedExplanationId: string | null = null;

  for (let step = 0; step < targetRowIndices.length; step += 1) {
    const { idx } = targetRowIndices[step];
    const row = updatedRows[idx];
    params.onProgress?.(step + 1, targetRowIndices.length);

    if (row.videoId && committedVideoIds.has(row.videoId) && !params.allowDuplicates) {
      skippedCount += 1;
      updatedRows[idx] = {
        ...row,
        saveStatus: 'SKIPPED',
        saveError: 'تم التخطي لمنع تكرار الفيديو.',
      };
      itemResults.push({
        rowKey: row.rowKey,
        title: row.editedTitle,
        status: 'SKIPPED',
        error: 'تم التخطي لمنع تكرار الفيديو.',
      });
      continue;
    }

    const validation = validateRowForBulkSave(row, {
      saveMode: params.saveMode,
      subjectId: params.subject.id,
      teacherId: params.teacher?.id || '',
      defaultLessonId: params.defaultLessonId,
      allowDuplicates: params.allowDuplicates,
    });

    if (!validation.valid) {
      skippedCount += 1;
      updatedRows[idx] = {
        ...row,
        saveStatus: 'SKIPPED',
        saveError: validation.reasonAr,
      };
      itemResults.push({
        rowKey: row.rowKey,
        title: row.editedTitle,
        status: 'SKIPPED',
        error: validation.reasonAr || 'غير مؤهل للحفظ.',
      });
      continue;
    }

    try {
      let savedEntityId: string;

      if (params.saveMode === 'NEW_LESSONS') {
        const unitId = row.targetUnitId || params.defaultUnitId;
        const unitObj = unitId ? unitById.get(unitId) || null : null;
        const unitTitle = unitObj?.title || row.targetUnitTitle || params.defaultUnitTitle || 'الوحدة الأولى';
        const orderKey = unitObj?.id || unitTitle.trim().toLowerCase();

        if (!nextLessonOrderByUnitKey.has(orderKey)) {
          nextLessonOrderByUnitKey.set(
            orderKey,
            computeNextLessonOrder(params.lessons, params.subject.id, unitObj?.id || '', unitTitle)
          );
        }
        const lessonOrder = nextLessonOrderByUnitKey.get(orderKey)!;
        nextLessonOrderByUnitKey.set(orderKey, Math.min(500, lessonOrder + 1));

        const payload = buildImportedLessonPayload({
          row,
          subject: params.subject,
          unit: unitObj,
          fallbackUnitTitle: params.defaultUnitTitle,
          lessonOrder,
          teacher: params.teacher,
          status: effectiveStatus,
          descriptionMode: params.descriptionMode,
        });

        savedEntityId = await upsertFn('lessons', undefined, payload, params.staff, row.editedTitle.trim());
      } else {
        if (!params.teacher) {
          throw new Error('الأستاذ المحدد غير موجود.');
        }
        const targetLessonId = row.targetLessonId || params.defaultLessonId;
        const targetLesson = lessonById.get(targetLessonId);
        if (!targetLesson) {
          throw new Error('الدرس المحدد غير موجود.');
        }

        const expKey = `${targetLesson.id}::${params.teacher.id}`;
        let explanationId = explanationCacheByLessonTeacher.get(expKey);
        if (!explanationId) {
          const existingExpCount = params.explanations.filter(
            (e) => !e.deletedAt && e.lessonId === targetLesson.id
          ).length;
          const expPayload = {
            lessonId: targetLesson.id,
            lessonTitle: targetLesson.title.slice(0, 140),
            subjectId: params.subject.id,
            subjectName: params.subject.title.slice(0, 80),
            teacherId: params.teacher.id,
            teacherName: params.teacher.name.slice(0, 120),
            teacherPhotoUrl: params.teacher.photoUrl || undefined,
            teacherUid:
              params.teacher.linkedUid ||
              (params.staff.role === 'TEACHER' ? params.staff.uid : undefined),
            title: `شرح الأستاذ ${params.teacher.name} — ${targetLesson.title}`.slice(0, 160),
            sortOrder: Math.min(1000, existingExpCount + 1),
            ...normalizeStatusFlags(effectiveStatus),
          };
          explanationId = await upsertFn(
            'lessonExplanations',
            undefined,
            expPayload,
            params.staff,
            String(expPayload.title)
          );
          explanationCacheByLessonTeacher.set(expKey, explanationId);
          if (!firstCreatedExplanationId) firstCreatedExplanationId = explanationId;
        }

        if (!nextBlockSortOrderByExpId.has(explanationId)) {
          nextBlockSortOrderByExpId.set(
            explanationId,
            computeNextBlockSortOrder(params.blocks, explanationId)
          );
        }
        const sortOrder = nextBlockSortOrderByExpId.get(explanationId)!;
        nextBlockSortOrderByExpId.set(explanationId, Math.min(5000, sortOrder + 1));

        const blockPayload = buildImportedVideoBlockPayload({
          row,
          explanationId,
          lessonId: targetLesson.id,
          subjectId: params.subject.id,
          teacher: params.teacher,
          staffUid: params.staff.role === 'TEACHER' ? params.staff.uid : undefined,
          sortOrder,
          status: effectiveStatus,
          descriptionMode: params.descriptionMode,
        });

        savedEntityId = await upsertFn(
          'contentBlocks',
          undefined,
          blockPayload,
          params.staff,
          row.editedTitle.trim()
        );
      }

      if (row.videoId) {
        committedVideoIds.add(row.videoId);
      }
      succeededCount += 1;
      updatedRows[idx] = {
        ...row,
        saveStatus: 'SAVED',
        saveError: null,
        savedEntityId,
      };
      itemResults.push({
        rowKey: row.rowKey,
        title: row.editedTitle,
        status: 'SAVED',
        entityId: savedEntityId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر حفظ هذا الفيديو في Firestore.';
      failedCount += 1;
      updatedRows[idx] = {
        ...row,
        saveStatus: 'FAILED',
        saveError: msg,
      };
      itemResults.push({
        rowKey: row.rowKey,
        title: row.editedTitle,
        status: 'FAILED',
        error: msg,
      });
    }
  }

  if (auditFn) {
    await auditFn(
      params.staff,
      'BULK_IMPORT_YOUTUBE_PLAYLIST',
      params.saveMode === 'NEW_LESSONS' ? 'lessons' : 'contentBlocks',
      params.subject.id,
      `استيراد قائمة "${params.playlistTitle}" إلى ${params.subject.title}: نجح ${succeededCount}، فشل ${failedCount}، تم تخطي ${skippedCount}`
    );
  }

  return {
    rows: updatedRows,
    report: {
      totalAttempted: targetRowIndices.length,
      succeededCount,
      failedCount,
      skippedCount,
      createdExplanationId: firstCreatedExplanationId,
      itemResults,
    },
  };
}
