const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export function normalizeTitleForSimilarity(rawTitle) {
  return String(rawTitle || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic diacritics
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleTokens(normalized) {
  return new Set(
    normalized
      .split(' ')
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
  );
}

export function computeTitleSimilarity(titleA, titleB) {
  const normA = normalizeTitleForSimilarity(titleA);
  const normB = normalizeTitleForSimilarity(titleB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokensA = titleTokens(normA);
  const tokensB = titleTokens(normB);
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection += 1;
  }
  const union = new Set([...tokensA, ...tokensB]).size;
  return union > 0 ? intersection / union : 0;
}

export function extractVideoIdFromUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(
    /(?:youtu\.be\/|(?:m\.|www\.|music\.)?youtube(?:-nocookie)?\.com\/(?:embed\/|shorts\/|live\/|v\/|watch\?(?:[^#]*&)?v=))([a-zA-Z0-9_-]{11})/
  );
  return match?.[1] || null;
}

export function detectDuplicatesAndSimilarities(videos, existingCatalogItems = []) {
  const existingByVideoId = new Map();
  const existingTitleEntries = [];
  for (const item of existingCatalogItems) {
    const vid = item.videoId || extractVideoIdFromUrl(item.videoUrl || item.mediaUrl || '');
    if (vid && !existingByVideoId.has(vid)) {
      existingByVideoId.set(vid, item.title || vid);
    }
    if (item.title) {
      existingTitleEntries.push({
        id: item.id || vid || '',
        title: String(item.title),
      });
    }
  }

  const seenPlaylistIds = new Map();
  const results = new Map();

  for (let i = 0; i < videos.length; i += 1) {
    const v = videos[i];
    const alerts = [];
    let duplicateType = 'NONE';
    let duplicateSourceTitle = null;

    if (v.videoId && existingByVideoId.has(v.videoId)) {
      duplicateType = 'EXISTING_IN_APP';
      duplicateSourceTitle = existingByVideoId.get(v.videoId);
      alerts.push(`هذا الفيديو مكرر وموجود مسبقاً في التطبيق بعنوان: «${duplicateSourceTitle}».`);
    } else if (v.videoId && seenPlaylistIds.has(v.videoId)) {
      duplicateType = 'DUPLICATE_IN_PLAYLIST';
      duplicateSourceTitle = seenPlaylistIds.get(v.videoId);
      alerts.push(`مكرر داخل نفس قائمة التشغيل (ظهر سابقاً في الترتيب ${duplicateSourceTitle}).`);
    }

    if (v.videoId && !seenPlaylistIds.has(v.videoId)) {
      seenPlaylistIds.set(v.videoId, `#${v.originalOrder} (${v.title})`);
    }

    const similarMatches = [];
    for (let j = 0; j < videos.length; j += 1) {
      if (i === j) continue;
      const other = videos[j];
      const score = computeTitleSimilarity(v.title, other.title);
      if (score >= 0.72) {
        similarMatches.push(`#${other.originalOrder} ${other.title}`);
      }
    }
    for (const ex of existingTitleEntries) {
      const score = computeTitleSimilarity(v.title, ex.title);
      if (score >= 0.78 && ex.title !== duplicateSourceTitle) {
        similarMatches.push(`درس حالي: ${ex.title}`);
      }
    }

    if (similarMatches.length > 0) {
      alerts.push(`عنوان متشابه مع: ${similarMatches.slice(0, 2).join(' ، ')}`);
    }

    const missingDataAlerts = [];
    if (!String(v.originalDescription || '').trim()) {
      missingDataAlerts.push('الوصف الأصلي على YouTube فارغ؛ اعتمد فقط على العنوان أو حرّر الوصف يدوياً.');
    }
    if (!String(v.durationLabel || '').trim() && v.playableInApp !== false) {
      missingDataAlerts.push('مدة الفيديو غير متوفرة من API.');
    }
    if (!String(v.title || '').trim() || String(v.title || '').trim().length < 5) {
      missingDataAlerts.push('عنوان الفيديو قصير جداً أو عام ويُفضّل توضيحه.');
    }
    if (v.issueMessageAr && v.playableInApp === false) {
      missingDataAlerts.push(v.issueMessageAr);
    }

    results.set(v.videoId || `idx_${i}`, {
      duplicateType,
      duplicateSourceTitle,
      similarityAlerts: alerts,
      missingDataAlerts,
    });
  }

  return results;
}

function buildHeuristicSuggestion(video, units, existingLessons, subjectName) {
  const normTitle = normalizeTitleForSimilarity(video.title);
  const normDesc = normalizeTitleForSimilarity(video.originalDescription || '');
  const haystack = `${normTitle} ${normDesc}`.trim();

  let matchedUnit = null;
  let bestUnitScore = 0;
  for (const unit of units) {
    const score = computeTitleSimilarity(haystack, unit.title);
    if (score > bestUnitScore && score >= 0.25) {
      bestUnitScore = score;
      matchedUnit = unit;
    }
  }

  let matchedLesson = null;
  let bestLessonScore = 0;
  for (const lesson of existingLessons) {
    const score = computeTitleSimilarity(video.title, lesson.title);
    if (score > bestLessonScore && score >= 0.45) {
      bestLessonScore = score;
      matchedLesson = lesson;
    }
  }

  const firstOriginalSentence = String(video.originalDescription || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length >= 12 && !/^https?:\/\//i.test(line));

  const cleanTitle = String(video.title || '').trim().slice(0, 140);
  const parts = [];
  if (cleanTitle) {
    parts.push(`درس بعنوان: ${cleanTitle}.`);
  }
  if (firstOriginalSentence) {
    parts.push(`ملخص مستند إلى الوصف الأصلي: ${firstOriginalSentence.slice(0, 220)}`);
  } else if (subjectName) {
    parts.push(`مرتبط بمادة ${subjectName} (اقتراح أولي من العنوان المتاح فقط لعدم توفر وصف أصلي).`);
  }

  return {
    suggestedOrder: video.originalOrder,
    suggestedTitle: cleanTitle,
    suggestedUnitId: matchedUnit?.id || null,
    suggestedUnitTitle: matchedUnit?.title || null,
    suggestedLessonId: matchedLesson?.id || null,
    suggestedLessonTitle: cleanTitle,
    suggestedDescription: parts.join(' ').slice(0, 400),
    source: 'HEURISTIC_FALLBACK',
  };
}

function safeJsonParse(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

export async function organizePlaylistWithAi({
  playlistTitle = '',
  subjectName = '',
  units = [],
  existingLessons = [],
  videos = [],
  existingCatalogVideos = [],
  apiKey = '',
  model = 'gemini-2.5-flash',
  fetchImpl = globalThis.fetch,
}) {
  const deterministicMap = detectDuplicatesAndSimilarities(videos, existingCatalogVideos);
  const validUnitById = new Map(units.map((u) => [u.id, u]));
  const validLessonById = new Map(existingLessons.map((l) => [l.id, l]));

  const cleanKey = String(apiKey || '').trim();
  const aiResultByKey = new Map();
  let usedGemini = false;
  const warnings = [];

  if (!cleanKey) {
    warnings.push(
      'مفتاح GEMINI_API_KEY غير مضبوط في بيئة الخادم؛ تم تشغيل التحليل القواعدي المحايد (كشف التكرار، التنبيهات، ومطابقة الوحدات) دون استدعاء نموذج الذكاء الاصطناعي.'
    );
  } else {
    const unitListText = units.length
      ? units.map((u) => `- id: "${u.id}", title: "${u.title}", sortOrder: ${u.sortOrder}`).join('\n')
      : 'لا توجد وحدات مسجلة مسبقاً.';
    const lessonListText = existingLessons.length
      ? existingLessons
          .slice(0, 80)
          .map((l) => `- id: "${l.id}", title: "${l.title}", unitTitle: "${l.unitTitle || ''}"`)
          .join('\n')
      : 'لا توجد دروس مسجلة مسبقاً.';

    for (let i = 0; i < videos.length; i += 35) {
      const batch = videos.slice(i, i + 35);
      const batchInput = batch.map((v, idx) => ({
        key: v.videoId || `idx_${i + idx}`,
        originalOrder: v.originalOrder,
        title: String(v.title || '').slice(0, 160),
        originalDescription: String(v.originalDescription || '').slice(0, 600),
        channelTitle: String(v.channelTitle || '').slice(0, 100),
        durationLabel: String(v.durationLabel || ''),
        playableInApp: v.playableInApp !== false,
      }));

      const prompt = [
        'أنت مساعد لتنظيم بيانات قوائم تشغيل YouTube في منصة مداد التعليمية.',
        'قواعد صارمة لا يجوز مخالفتها أبداً:',
        '1. اعتمد حصراً على البيانات النصية المرفقة (العنوان، الوصف الأصلي، اسم القناة، المدة).',
        '2. يُمنع منعاً باتاً ادّعاء أنك شاهدت الفيديو أو سمعت الصوت أو استنتجت تفاصيل علمية غير مذكورة في العنوان أو الوصف الأصلي.',
        '3. إذا كان الوصف الأصلي فارغاً أو مقتضباً، فاكتب suggestedDescription قصيراً جداً ومحايداً اعتماداً على العنوان المتاح فقط دون اختراع أي محاور أو أمثلة.',
        '4. suggestedUnitId يجب أن يكون إما أحد المعرفات الدقيقة من قائمة الوحدات المتاحة أدناه، أو null إذا لم تتطابق.',
        '5. suggestedLessonId يجب أن يكون إما أحد المعرفات الدقيقة من قائمة الدروس المتاحة أدناه عند وجود تطابق واضح، أو null.',
        '6. حافظ على الترتيب التربوي المناسب (عادةً نفس originalOrder إلا إذا دلت الأرقام في العنوان على خلاف ذلك).',
        '',
        `المادة: ${subjectName || 'غير محددة'}`,
        `عنوان القائمة: ${playlistTitle || 'غير محدد'}`,
        'الوحدات المتاحة:',
        unitListText,
        'الدروس المسجلة حالياً في المادة:',
        lessonListText,
        '',
        'الفيديوهات المطلوب تنظيمها (JSON):',
        JSON.stringify(batchInput),
        '',
        'أرجع JSON فقط بالبنية التالية:',
        '{"items":[{"key":"string","suggestedOrder":1,"suggestedTitle":"string","suggestedUnitId":"string|null","suggestedLessonId":"string|null","suggestedDescription":"string","missingDataNote":"string","similarityNote":"string"}]}',
      ].join('\n');

      try {
        const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: 'application/json',
            },
          }),
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined,
        });

        if (!response.ok) {
          const errBody = await response.json().catch(() => ({}));
          const msg = String(errBody?.error?.message || `HTTP ${response.status}`).replace(
            /AIza[0-9A-Za-z_-]{20,}/g,
            '[REDACTED]'
          );
          warnings.push(`تعذر إتمام تحليل Gemini للدفعة (${i + 1}-${i + batch.length}): ${msg}`);
          continue;
        }

        const data = await response.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = safeJsonParse(text);
        if (Array.isArray(parsed?.items)) {
          usedGemini = true;
          for (const item of parsed.items) {
            if (item && typeof item.key === 'string') {
              aiResultByKey.set(item.key, item);
            }
          }
        }
      } catch (err) {
        warnings.push(
          `تعذر إتمام تحليل الذكاء الاصطناعي للدفعة (${i + 1}-${i + batch.length}): ${err?.message || 'خطأ غير متوقع'}`
        );
      }
    }
  }

  const suggestions = videos.map((video, idx) => {
    const key = video.videoId || `idx_${idx}`;
    const det = deterministicMap.get(key) || {
      duplicateType: 'NONE',
      duplicateSourceTitle: null,
      similarityAlerts: [],
      missingDataAlerts: [],
    };
    const heuristic = buildHeuristicSuggestion(video, units, existingLessons, subjectName);
    const aiItem = aiResultByKey.get(key);

    const validatedUnit =
      aiItem?.suggestedUnitId && validUnitById.has(aiItem.suggestedUnitId)
        ? validUnitById.get(aiItem.suggestedUnitId)
        : heuristic.suggestedUnitId && validUnitById.has(heuristic.suggestedUnitId)
          ? validUnitById.get(heuristic.suggestedUnitId)
          : null;

    const validatedLesson =
      aiItem?.suggestedLessonId && validLessonById.has(aiItem.suggestedLessonId)
        ? validLessonById.get(aiItem.suggestedLessonId)
        : heuristic.suggestedLessonId && validLessonById.has(heuristic.suggestedLessonId)
          ? validLessonById.get(heuristic.suggestedLessonId)
          : null;

    const mergedMissingAlerts = [...det.missingDataAlerts];
    if (aiItem?.missingDataNote && typeof aiItem.missingDataNote === 'string' && aiItem.missingDataNote.trim()) {
      const note = aiItem.missingDataNote.trim().slice(0, 220);
      if (!mergedMissingAlerts.some((m) => m.includes(note))) {
        mergedMissingAlerts.push(note);
      }
    }

    const mergedSimilarityAlerts = [...det.similarityAlerts];
    if (aiItem?.similarityNote && typeof aiItem.similarityNote === 'string' && aiItem.similarityNote.trim()) {
      const note = aiItem.similarityNote.trim().slice(0, 220);
      if (!mergedSimilarityAlerts.some((m) => m.includes(note))) {
        mergedSimilarityAlerts.push(note);
      }
    }

    const suggestedDescription =
      typeof aiItem?.suggestedDescription === 'string' && aiItem.suggestedDescription.trim()
        ? aiItem.suggestedDescription.trim().slice(0, 500)
        : heuristic.suggestedDescription;

    const suggestedTitle =
      typeof aiItem?.suggestedTitle === 'string' && aiItem.suggestedTitle.trim()
        ? aiItem.suggestedTitle.trim().slice(0, 140)
        : heuristic.suggestedTitle;

    const suggestedOrder =
      typeof aiItem?.suggestedOrder === 'number' && Number.isFinite(aiItem.suggestedOrder) && aiItem.suggestedOrder >= 1
        ? Math.round(aiItem.suggestedOrder)
        : heuristic.suggestedOrder;

    return {
      key,
      videoId: video.videoId || '',
      originalOrder: video.originalOrder,
      suggestedOrder,
      suggestedTitle,
      suggestedUnitId: validatedUnit?.id || null,
      suggestedUnitTitle: validatedUnit?.title || null,
      suggestedLessonId: validatedLesson?.id || null,
      suggestedLessonTitle: validatedLesson?.title || suggestedTitle,
      suggestedDescription,
      duplicateType: det.duplicateType,
      duplicateSourceTitle: det.duplicateSourceTitle,
      similarityAlerts: mergedSimilarityAlerts,
      missingDataAlerts: mergedMissingAlerts,
      source: aiItem ? 'GEMINI_AI' : 'HEURISTIC_FALLBACK',
    };
  });

  const duplicatesCount = suggestions.filter((s) => s.duplicateType !== 'NONE').length;
  const missingDataCount = suggestions.filter((s) => s.missingDataAlerts.length > 0).length;
  const similarityCount = suggestions.filter((s) => s.similarityAlerts.length > 0).length;

  return {
    analysisSource: usedGemini ? 'GEMINI_AI' : 'HEURISTIC_FALLBACK',
    disclaimerAr:
      'تنبيه الشفافية: الاقتراحات مبنية حصراً على العنوان والوصف الأصلي والبيانات الوصفية المتاحة من YouTube؛ لم يتم ادّعاء مشاهدة الفيديو أو استخراج محتوى غير مذكور، واعتماد الوصف المقترح اختياري بالكامل.',
    summary: {
      totalAnalyzed: suggestions.length,
      duplicatesCount,
      similarityCount,
      missingDataCount,
    },
    suggestions,
    warnings,
  };
}
