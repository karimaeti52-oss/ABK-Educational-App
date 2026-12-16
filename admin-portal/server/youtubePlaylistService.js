const PLAYLIST_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);
const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

export class YouTubePlaylistError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'YouTubePlaylistError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function redactSecretsFromText(text) {
  return String(text || '')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]');
}

export function extractYouTubePlaylistId(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return { valid: false, playlistId: null, reasonAr: 'يرجى إدخال رابط قائمة تشغيل YouTube.' };
  }

  // Allow direct playlist ID paste for well-known prefixes (PL, UU, OLAK, FL, LL)
  if (/^(PL|UU|OL|FL)[a-zA-Z0-9_-]{8,118}$/.test(trimmed)) {
    return { valid: true, playlistId: trimmed, reasonAr: null };
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate) && /(?:youtube\.com|youtu\.be)/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      playlistId: null,
      reasonAr: 'رابط قائمة التشغيل غير صالح. الصق رابطاً كاملاً من YouTube يحتوي على list=...',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      valid: false,
      playlistId: null,
      reasonAr: 'يُسمح فقط بروابط HTTPS/HTTP الرسمية الخاصة بـ YouTube.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_ALLOWED_HOSTS.has(host)) {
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
      reasonAr: 'الرابط لا يحتوي على معرّف قائمة تشغيل صالح (list=...). تأكد أنه رابط Playlist وليس رابط فيديو منفرد.',
    };
  }

  if (/^RD/i.test(listId) || listId.toUpperCase() === 'WL') {
    return {
      valid: false,
      playlistId: null,
      reasonAr:
        listId.toUpperCase() === 'WL'
          ? 'قائمة «المشاهدة لاحقاً» (WL) خاصة ولا تدعم الاستيراد العام عبر YouTube API.'
          : 'قوائم المزيج التلقائي من YouTube (Mix / RD) غير مستقرة للاستيراد. استخدم قائمة تشغيل تعليمية محفوظة (PL...).',
    };
  }

  return { valid: true, playlistId: listId, reasonAr: null };
}

export function formatIso8601Duration(isoDuration) {
  const raw = String(isoDuration || '').trim();
  if (!raw) return '';
  const match = raw.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return '';
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  if (hours === 0 && minutes === 0 && seconds === 0) return '';
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${minutes}:${pad(seconds)}`;
}

function pickBestThumbnail(thumbnails, videoId) {
  if (thumbnails && typeof thumbnails === 'object') {
    for (const key of ['maxres', 'standard', 'high', 'medium', 'default']) {
      const url = thumbnails[key]?.url;
      if (typeof url === 'string' && /^https:\/\//i.test(url)) {
        return url;
      }
    }
  }
  return videoId && VIDEO_ID_RE.test(videoId)
    ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
    : '';
}

function mapYouTubeApiHttpError(status, payload) {
  const firstError = payload?.error?.errors?.[0] || {};
  const reason = String(firstError.reason || '');
  const rawMsg = redactSecretsFromText(payload?.error?.message || '');

  if (status === 404 || reason === 'playlistNotFound') {
    return new YouTubePlaylistError(
      404,
      'PLAYLIST_NOT_FOUND',
      'لم يتم العثور على قائمة التشغيل المطلوبة، أو أنها محذوفة أو مضبوطة كقائمة خاصة.'
    );
  }
  if (status === 403 && (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded')) {
    return new YouTubePlaylistError(
      429,
      'YOUTUBE_QUOTA_EXCEEDED',
      'تم استنفاد حصة YouTube Data API v3 اليومية في Google Cloud. أعد المحاولة بعد تجديد الحصة.'
    );
  }
  if (
    status === 403 &&
    (reason === 'accessNotConfigured' ||
      reason === 'API_KEY_SERVICE_BLOCKED' ||
      /has not been used in project|is disabled/i.test(rawMsg))
  ) {
    return new YouTubePlaylistError(
      503,
      'YOUTUBE_API_DISABLED',
      'خدمة YouTube Data API v3 غير مفعّلة في مشروع Google Cloud المرتبط بمفتاح YOUTUBE_API_KEY.'
    );
  }
  if (status === 400 && (reason === 'keyInvalid' || /API key not valid/i.test(rawMsg))) {
    return new YouTubePlaylistError(
      503,
      'YOUTUBE_API_KEY_INVALID',
      'مفتاح YOUTUBE_API_KEY المضبوط في الخادم غير صالح أو مقيد برفض الطلبات.'
    );
  }
  if (status === 403 && reason === 'playlistItemsNotAccessible') {
    return new YouTubePlaylistError(
      403,
      'PLAYLIST_PRIVATE',
      'محتويات قائمة التشغيل غير متاحة للوصول العام (خاصة أو مقيدة).'
    );
  }
  if (status === 429) {
    return new YouTubePlaylistError(
      429,
      'YOUTUBE_RATE_LIMITED',
      'تم إرسال طلبات كثيرة إلى YouTube API. انتظر لحظة ثم أعد المحاولة.'
    );
  }
  return new YouTubePlaylistError(
    status >= 500 ? 502 : 400,
    'YOUTUBE_API_ERROR',
    rawMsg
      ? `تعذر جلب بيانات قائمة التشغيل من YouTube (${status}): ${rawMsg}`
      : `تعذر جلب بيانات قائمة التشغيل من YouTube (HTTP ${status}).`
  );
}

async function callYouTubeEndpoint(path, paramsObj, { apiKey, fetchImpl }) {
  const url = new URL(`${YOUTUBE_API_BASE}/${path}`);
  for (const [k, v] of Object.entries(paramsObj)) {
    if (v !== undefined && v !== null && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  url.searchParams.set('key', apiKey);

  let response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
  } catch (err) {
    throw new YouTubePlaylistError(
      502,
      'YOUTUBE_NETWORK_ERROR',
      `تعذر الاتصال بخدمة YouTube Data API v3: ${redactSecretsFromText(err?.message || 'خطأ شبكة')}`
    );
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw mapYouTubeApiHttpError(response.status, data);
  }
  return data;
}

async function fetchPlaylistMetadata({ playlistId, apiKey, fetchImpl }) {
  const playlistRes = await callYouTubeEndpoint(
    'playlists',
    {
      part: 'snippet,status,contentDetails',
      id: playlistId,
    },
    { apiKey, fetchImpl }
  );

  const playlistMeta = Array.isArray(playlistRes.items) ? playlistRes.items[0] : null;
  if (!playlistMeta) {
    throw new YouTubePlaylistError(
      404,
      'PLAYLIST_NOT_FOUND',
      'لم يتم العثور على قائمة التشغيل أو أنها غير متاحة للعامة.'
    );
  }

  const playlistPrivacy = playlistMeta.status?.privacyStatus || 'public';
  if (playlistPrivacy === 'private') {
    throw new YouTubePlaylistError(
      403,
      'PLAYLIST_PRIVATE',
      'قائمة التشغيل مضبوطة كقائمة خاصة ولا يمكن جلب محتوياتها.'
    );
  }

  return playlistMeta;
}

async function fetchBatchVideoDetails(rawItems, { apiKey, fetchImpl, warnings }) {
  const candidateVideoIds = Array.from(
    new Set(
      rawItems
        .map((it) => String(it?.contentDetails?.videoId || it?.snippet?.resourceId?.videoId || '').trim())
        .filter((id) => VIDEO_ID_RE.test(id))
    )
  );

  const videoDetailsMap = new Map();
  const failedDetailIds = new Set();

  for (let i = 0; i < candidateVideoIds.length; i += 50) {
    const chunk = candidateVideoIds.slice(i, i + 50);
    try {
      const videosRes = await callYouTubeEndpoint(
        'videos',
        {
          part: 'snippet,contentDetails,status',
          id: chunk.join(','),
        },
        { apiKey, fetchImpl }
      );
      for (const v of videosRes.items || []) {
        if (v?.id) {
          videoDetailsMap.set(v.id, v);
        }
      }
    } catch (chunkErr) {
      for (const id of chunk) {
        failedDetailIds.add(id);
      }
      warnings.push(
        `تعذر جلب تفاصيل الدفعة (${i + 1}-${i + chunk.length}): ${redactSecretsFromText(chunkErr?.message || 'خطأ جزئي')}`
      );
    }
  }

  return { videoDetailsMap, failedDetailIds };
}

function normalizePlaylistEntries(rawItems, { playlistMeta, videoDetailsMap, failedDetailIds, positionOffset = 0 }) {
  let playableCount = 0;
  let embedDisabledCount = 0;
  let privateOrDeletedCount = 0;
  let metadataFailedCount = 0;
  let incompleteDataCount = 0;

  const videos = rawItems.map((item, idx) => {
    const snippet = item?.snippet || {};
    const statusObj = item?.status || {};
    const videoId = String(item?.contentDetails?.videoId || snippet?.resourceId?.videoId || '').trim();
    const validId = VIDEO_ID_RE.test(videoId) ? videoId : '';
    const originalOrder =
      typeof snippet.position === 'number' && Number.isFinite(snippet.position)
        ? snippet.position + 1
        : positionOffset + idx + 1;

    const itemPrivacy = statusObj.privacyStatus || '';
    const rawSnippetTitle = String(snippet.title || '').trim();
    const detail = validId ? videoDetailsMap.get(validId) || null : null;
    const detailFailed = validId ? failedDetailIds.has(validId) : false;

    const title = String(detail?.snippet?.title || rawSnippetTitle || '').trim();
    const originalDescription = String(detail?.snippet?.description ?? snippet.description ?? '').trim();
    const channelTitle = String(
      detail?.snippet?.channelTitle ||
        snippet.videoOwnerChannelTitle ||
        snippet.channelTitle ||
        playlistMeta?.snippet?.channelTitle ||
        ''
    ).trim();
    const thumbnailUrl = pickBestThumbnail(detail?.snippet?.thumbnails || snippet.thumbnails, validId);
    const durationIso = String(detail?.contentDetails?.duration || '');
    const durationLabel = formatIso8601Duration(durationIso);

    const effectivePrivacy = String(detail?.status?.privacyStatus || itemPrivacy || '');
    const uploadStatus = String(detail?.status?.uploadStatus || '');
    const embeddable = detail?.status?.embeddable;

    let issueStatus = 'ok';
    let playableInApp = true;
    let issueMessageAr = '';

    if (!validId) {
      issueStatus = 'invalid_video';
      playableInApp = false;
      privateOrDeletedCount += 1;
      issueMessageAr = 'معرّف الفيديو غير صالح أو مفقود في عنصر قائمة التشغيل.';
    } else if (
      effectivePrivacy === 'private' ||
      rawSnippetTitle.toLowerCase() === 'private video'
    ) {
      issueStatus = 'private_video';
      playableInApp = false;
      privateOrDeletedCount += 1;
      issueMessageAr = 'هذا الفيديو مضبوط كفيديو خاص (Private) ولن يعمل للطلاب.';
    } else if (
      rawSnippetTitle.toLowerCase() === 'deleted video' ||
      uploadStatus === 'deleted' ||
      uploadStatus === 'rejected' ||
      uploadStatus === 'failed' ||
      (!detail && !detailFailed)
    ) {
      issueStatus = 'deleted_video';
      playableInApp = false;
      privateOrDeletedCount += 1;
      issueMessageAr = 'هذا الفيديو محذوف أو غير متاح على YouTube ولن يعمل للطلاب.';
    } else if (detailFailed && !detail) {
      issueStatus = 'metadata_fetch_failed';
      playableInApp = false;
      metadataFailedCount += 1;
      issueMessageAr = 'تعذر جلب تفاصيل التحقق لهذا الفيديو (المدة وحالة التضمين). يمكنك إعادة المحاولة أو استبعاده.';
    } else if (embeddable === false) {
      issueStatus = 'embed_disabled';
      playableInApp = false;
      embedDisabledCount += 1;
      issueMessageAr =
        'مالك الفيديو منع تشغيله بالتضمين خارج تطبيق YouTube (YT_150). غير صالح للتشغيل داخل تطبيق الطلاب.';
    } else {
      playableCount += 1;
      const missingParts = [];
      if (!originalDescription) missingParts.push('الوصف الأصلي مفقود');
      if (!durationLabel) missingParts.push('مدة الفيديو غير متوفرة');
      if (!title || title.length < 4) missingParts.push('عنوان الفيديو قصير أو غير واضح');
      if (missingParts.length > 0) {
        issueStatus = 'incomplete_data';
        incompleteDataCount += 1;
        issueMessageAr = `بيانات الفيديو ناقصة: ${missingParts.join('، ')}.`;
      }
    }

    return {
      videoId: validId,
      watchUrl: validId ? `https://www.youtube.com/watch?v=${validId}` : '',
      originalOrder,
      title: title || `فيديو رقم ${originalOrder}`,
      originalDescription,
      channelTitle,
      thumbnailUrl,
      durationIso,
      durationLabel,
      embeddable: detail ? detail.status?.embeddable !== false : null,
      privacyStatus: effectivePrivacy || 'unknown',
      issueStatus,
      playableInApp,
      issueMessageAr,
    };
  });

  return {
    videos,
    stats: {
      total: videos.length,
      playable: playableCount,
      embedDisabled: embedDisabledCount,
      privateOrDeleted: privateOrDeletedCount,
      metadataFailed: metadataFailedCount,
      incompleteData: incompleteDataCount,
    },
  };
}

export async function fetchYouTubePlaylistBatch({
  playlistUrl,
  apiKey,
  fetchImpl = globalThis.fetch,
  pageToken = '',
  batchSize = 50,
  includePlaylistMeta,
  positionOffset = 0,
}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new YouTubePlaylistError(
      503,
      'YOUTUBE_API_KEY_NOT_CONFIGURED',
      'مفتاح YOUTUBE_API_KEY غير مهيأ في متغيرات بيئة الخادم. أضف YOUTUBE_API_KEY بعد تفعيل YouTube Data API v3.'
    );
  }

  const parsedUrl = extractYouTubePlaylistId(playlistUrl);
  if (!parsedUrl.valid || !parsedUrl.playlistId) {
    throw new YouTubePlaylistError(400, 'INVALID_PLAYLIST_URL', parsedUrl.reasonAr);
  }

  const playlistId = parsedUrl.playlistId;
  const cleanPageToken = String(pageToken || '').trim();
  const shouldFetchMeta = includePlaylistMeta !== undefined ? Boolean(includePlaylistMeta) : !cleanPageToken;
  const safeBatchSize = Math.max(1, Math.min(50, Math.floor(Number(batchSize) || 50)));
  const safeOffset = Math.max(0, Math.floor(Number(positionOffset) || 0));

  const playlistMeta = shouldFetchMeta
    ? await fetchPlaylistMetadata({ playlistId, apiKey: cleanKey, fetchImpl })
    : null;

  const pageData = await callYouTubeEndpoint(
    'playlistItems',
    {
      part: 'snippet,contentDetails,status',
      playlistId,
      maxResults: safeBatchSize,
      pageToken: cleanPageToken || undefined,
    },
    { apiKey: cleanKey, fetchImpl }
  );

  const rawItems = Array.isArray(pageData.items) ? pageData.items : [];
  if (rawItems.length === 0 && !cleanPageToken) {
    throw new YouTubePlaylistError(
      404,
      'PLAYLIST_EMPTY',
      'قائمة التشغيل لا تحتوي على أي فيديوهات.'
    );
  }

  const warnings = [];
  const { videoDetailsMap, failedDetailIds } = await fetchBatchVideoDetails(rawItems, {
    apiKey: cleanKey,
    fetchImpl,
    warnings,
  });

  const { videos, stats } = normalizePlaylistEntries(rawItems, {
    playlistMeta,
    videoDetailsMap,
    failedDetailIds,
    positionOffset: safeOffset,
  });

  const nextPageToken = typeof pageData.nextPageToken === 'string' && pageData.nextPageToken.trim()
    ? pageData.nextPageToken.trim()
    : null;
  const totalResultsHint = Number(
    playlistMeta?.contentDetails?.itemCount || pageData.pageInfo?.totalResults || 0
  );

  return {
    batchMode: true,
    playlist: {
      id: playlistId,
      url: `https://www.youtube.com/playlist?list=${playlistId}`,
      title: String(playlistMeta?.snippet?.title || '').trim() || 'قائمة تشغيل YouTube',
      description: String(playlistMeta?.snippet?.description || '').trim(),
      channelTitle: String(playlistMeta?.snippet?.channelTitle || videos[0]?.channelTitle || '').trim(),
      thumbnailUrl: pickBestThumbnail(playlistMeta?.snippet?.thumbnails, videos[0]?.videoId || ''),
      itemCount: totalResultsHint || safeOffset + videos.length,
      pagesFetched: 1,
      truncated: Boolean(nextPageToken),
    },
    videos,
    pageInfo: {
      pageToken: cleanPageToken || null,
      nextPageToken,
      hasMore: Boolean(nextPageToken),
      fetchedCount: videos.length,
      totalResultsHint,
      nextPositionOffset: safeOffset + videos.length,
    },
    stats,
    warnings,
  };
}

export async function fetchYouTubePlaylistDetails({
  playlistUrl,
  apiKey,
  fetchImpl = globalThis.fetch,
  maxPages = 10,
  maxVideos = 500,
}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new YouTubePlaylistError(
      503,
      'YOUTUBE_API_KEY_NOT_CONFIGURED',
      'مفتاح YOUTUBE_API_KEY غير مهيأ في متغيرات بيئة الخادم. أضف YOUTUBE_API_KEY بعد تفعيل YouTube Data API v3.'
    );
  }

  const parsedUrl = extractYouTubePlaylistId(playlistUrl);
  if (!parsedUrl.valid || !parsedUrl.playlistId) {
    throw new YouTubePlaylistError(400, 'INVALID_PLAYLIST_URL', parsedUrl.reasonAr);
  }

  const playlistId = parsedUrl.playlistId;
  const safeMaxPages = Math.max(1, Math.min(20, Math.floor(Number(maxPages) || 10)));
  const safeMaxVideos = Math.max(1, Math.min(500, Math.floor(Number(maxVideos) || 500)));

  const playlistMeta = await fetchPlaylistMetadata({ playlistId, apiKey: cleanKey, fetchImpl });

  const rawItems = [];
  const warnings = [];
  let pageToken = '';
  let pagesFetched = 0;
  let truncated = false;
  let totalResultsHint = Number(playlistMeta.contentDetails?.itemCount || 0);

  while (pagesFetched < safeMaxPages && rawItems.length < safeMaxVideos) {
    const pageLimit = Math.min(50, safeMaxVideos - rawItems.length);
    const pageData = await callYouTubeEndpoint(
      'playlistItems',
      {
        part: 'snippet,contentDetails,status',
        playlistId,
        maxResults: pageLimit,
        pageToken: pageToken || undefined,
      },
      { apiKey: cleanKey, fetchImpl }
    );

    pagesFetched += 1;
    if (!totalResultsHint && pageData.pageInfo?.totalResults) {
      totalResultsHint = Number(pageData.pageInfo.totalResults);
    }

    const items = Array.isArray(pageData.items) ? pageData.items : [];
    for (const item of items) {
      rawItems.push(item);
      if (rawItems.length >= safeMaxVideos) break;
    }

    if (pageData.nextPageToken) {
      if (pagesFetched >= safeMaxPages || rawItems.length >= safeMaxVideos) {
        truncated = true;
        warnings.push(
          `تم إيقاف الجلب عند الحد الآمن (${rawItems.length} فيديو / ${pagesFetched} صفحات) حمايةً لحصة API.`
        );
        break;
      }
      pageToken = pageData.nextPageToken;
    } else {
      break;
    }
  }

  if (rawItems.length === 0) {
    throw new YouTubePlaylistError(
      404,
      'PLAYLIST_EMPTY',
      'قائمة التشغيل لا تحتوي على أي فيديوهات.'
    );
  }

  const { videoDetailsMap, failedDetailIds } = await fetchBatchVideoDetails(rawItems, {
    apiKey: cleanKey,
    fetchImpl,
    warnings,
  });

  const { videos, stats } = normalizePlaylistEntries(rawItems, {
    playlistMeta,
    videoDetailsMap,
    failedDetailIds,
    positionOffset: 0,
  });

  if (stats.embedDisabled > 0) {
    warnings.push(`تم رصد ${stats.embedDisabled} فيديو يمنع صاحبه التضمين (YT_150) ولن يُعتمد كفيديو صالح داخل التطبيق.`);
  }
  if (stats.privateOrDeleted > 0) {
    warnings.push(`تم رصد ${stats.privateOrDeleted} فيديو خاص أو محذوف في قائمة التشغيل وتم تعليمها للتحذير.`);
  }

  return {
    playlist: {
      id: playlistId,
      url: `https://www.youtube.com/playlist?list=${playlistId}`,
      title: String(playlistMeta.snippet?.title || 'قائمة تشغيل YouTube').trim(),
      description: String(playlistMeta.snippet?.description || '').trim(),
      channelTitle: String(playlistMeta.snippet?.channelTitle || '').trim(),
      thumbnailUrl: pickBestThumbnail(playlistMeta.snippet?.thumbnails, ''),
      itemCount: totalResultsHint || videos.length,
      pagesFetched,
      truncated,
    },
    videos,
    stats,
    warnings,
  };
}
