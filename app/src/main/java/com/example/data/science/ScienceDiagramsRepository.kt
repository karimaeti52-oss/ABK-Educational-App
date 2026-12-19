package com.example.data.science

import android.content.Context
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.snapshots
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

/**
 * Offline-first repository for «رسومات العلوم» (Science Diagrams).
 * Priority / merge sources:
 * 1. Bundled asset catalog (`assets/science_diagrams/catalog.json`) when present (extracted from real PDF).
 * 2. Room local diagram cache (for previously synced diagrams available offline).
 * 3. Optional read-safe Firestore stream (`scienceDiagrams` collection, published == true) —
 *    gracefully ignores permission/offline errors so existing app sections are never disrupted.
 *
 * All student progress, mastery flags, favorites, and quiz attempts persist locally in Room.
 */
class ScienceDiagramsRepository(
    private val context: Context? = null,
    private val dao: ScienceDiagramsDao,
    private val firestore: FirebaseFirestore? = null,
    private val bundledCatalogLoader: (suspend () -> List<ScienceDiagram>)? = null
) {
    companion object {
        const val COLLECTION_SCIENCE_DIAGRAMS = "scienceDiagrams"
        const val MASTERY_THRESHOLD_PERCENT = 85
        const val REVIEW_THRESHOLD_PERCENT = 65
    }

    private fun bundledDiagramsFlow(): Flow<List<ScienceDiagram>> = flow {
        val loaded = when {
            bundledCatalogLoader != null -> runCatching { bundledCatalogLoader.invoke() }.getOrDefault(emptyList())
            context != null -> loadBundledCatalogFromAssets(context)
            else -> emptyList()
        }
        emit(loaded)
    }.flowOn(Dispatchers.IO)

    private suspend fun loadBundledCatalogFromAssets(appContext: Context): List<ScienceDiagram> =
        withContext(Dispatchers.IO) {
            runCatching {
                val json = appContext.assets.open(ScienceImageCacheManager.CATALOG_ASSET_PATH)
                    .bufferedReader(Charsets.UTF_8)
                    .use { it.readText() }
                ScienceCatalogParser.parseCatalogJson(json).diagrams
            }.getOrDefault(emptyList())
        }

    private fun cachedDiagramsFlow(): Flow<List<ScienceDiagram>> =
        dao.observeCachedDiagrams().map { entities ->
            entities.mapNotNull { entity ->
                runCatching {
                    ScienceCatalogParser.parseDiagramObject(org.json.JSONObject(entity.payloadJson))
                }.getOrNull()
            }
        }

    private fun remoteDiagramsFlow(): Flow<List<ScienceDiagram>> {
        val db = firestore ?: return flow { emit(emptyList()) }
        return db.collection(COLLECTION_SCIENCE_DIAGRAMS)
            .whereEqualTo("published", true)
            .limit(250L)
            .snapshots()
            .map { snapshot ->
                val list = snapshot.documents.mapNotNull { doc -> mapFirestoreDocument(doc) }
                if (list.isNotEmpty()) {
                    val entities = list.map { d ->
                        ScienceDiagramCacheEntity(
                            diagramId = d.id,
                            payloadJson = ScienceCatalogParser.serializeDiagramToJson(d),
                            updatedAtMillis = d.updatedAtMillis.takeIf { it > 0L } ?: System.currentTimeMillis()
                        )
                    }
                    runCatching { dao.upsertCachedDiagrams(entities) }
                }
                list
            }
            // Read-safe: if collection doesn't exist yet, rules aren't deployed yet, or device is offline,
            // never crash or break the rest of the app.
            .catch { emit(emptyList()) }
    }

    /**
     * Merged, sorted stream of all published Science Diagrams from bundled assets, Room cache,
     * and optional Firestore stream. Latest `updatedAtMillis` wins on ID conflict.
     */
    fun observeDiagrams(): Flow<List<ScienceDiagram>> = combine(
        bundledDiagramsFlow(),
        cachedDiagramsFlow(),
        remoteDiagramsFlow()
    ) { bundled, cached, remote ->
        val merged = linkedMapOf<String, ScienceDiagram>()
        bundled.forEach { if (it.published) merged[it.id] = it }
        cached.forEach { d ->
            if (d.published) {
                val existing = merged[d.id]
                if (existing == null || d.updatedAtMillis >= existing.updatedAtMillis) {
                    merged[d.id] = d
                }
            }
        }
        remote.forEach { d ->
            if (d.published) merged[d.id] = d
        }
        merged.values.sortedWith(
            compareBy<ScienceDiagram> { it.gradeTitle }
                .thenBy { it.subjectTitle }
                .thenBy { it.unitOrder }
                .thenBy { it.unitTitle }
                .thenBy { it.lessonOrder }
                .thenBy { it.lessonTitle }
                .thenBy { it.sortOrder }
                .thenBy { it.title }
        )
    }

    fun observeProgressMap(): Flow<Map<String, ScienceDiagramProgress>> =
        dao.observeAllProgress().map { list ->
            list.associate { it.diagramId to it.toDomain() }
        }

    fun observeQuizHistory(): Flow<List<ScienceQuizAttemptRecord>> =
        dao.observeQuizAttempts().map { list -> list.map { it.toDomain() } }

    suspend fun markDiagramStudied(diagramId: String, nowMillis: Long = System.currentTimeMillis()) {
        if (diagramId.isBlank()) return
        val existing = dao.getProgress(diagramId)
        val updated = (existing ?: ScienceDiagramProgressEntity(diagramId = diagramId)).copy(
            studied = true,
            studiedCount = (existing?.studiedCount ?: 0) + 1,
            lastStudiedAtMillis = nowMillis
        )
        dao.upsertProgress(updated)
    }

    suspend fun toggleFavorite(diagramId: String) {
        if (diagramId.isBlank()) return
        val existing = dao.getProgress(diagramId)
        val updated = (existing ?: ScienceDiagramProgressEntity(diagramId = diagramId)).copy(
            isFavorite = !(existing?.isFavorite ?: false)
        )
        dao.upsertProgress(updated)
    }

    suspend fun setNeedsReview(diagramId: String, needsReview: Boolean) {
        if (diagramId.isBlank()) return
        val existing = dao.getProgress(diagramId)
        val updated = (existing ?: ScienceDiagramProgressEntity(diagramId = diagramId)).copy(
            needsReview = needsReview,
            mastered = if (needsReview) false else (existing?.mastered ?: false)
        )
        dao.upsertProgress(updated)
    }

    /**
     * Records a completed Single or Random Quick Quiz attempt and updates per-diagram mastery/review flags.
     */
    suspend fun recordQuizSummary(
        summary: ScienceQuizSummary,
        diagrams: List<ScienceDiagram>,
        detailsJson: String = ""
    ) {
        val attempt = ScienceQuizAttemptEntity(
            mode = summary.mode.name,
            diagramCount = summary.diagramCount,
            totalQuestions = summary.totalQuestions,
            correctCount = summary.correctCount,
            wrongCount = summary.wrongCount,
            skippedCount = summary.skippedCount,
            scorePercent = summary.scorePercent,
            timestampMillis = summary.timestampMillis,
            diagramTitlesSummary = diagrams.joinToString(" • ") { it.title }.take(240),
            detailsJson = detailsJson
        )
        dao.insertQuizAttempt(attempt)

        summary.perDiagramScores.forEach { (diagramId, scorePercent) ->
            val existing = dao.getProgress(diagramId) ?: ScienceDiagramProgressEntity(diagramId = diagramId)
            val newBest = maxOf(existing.bestScorePercent, scorePercent)
            val isMastered = scorePercent >= MASTERY_THRESHOLD_PERCENT || existing.bestScorePercent >= MASTERY_THRESHOLD_PERCENT
            val needsReview = scorePercent < REVIEW_THRESHOLD_PERCENT
            val updated = existing.copy(
                studied = true,
                bestScorePercent = newBest,
                lastScorePercent = scorePercent,
                quizAttemptsCount = existing.quizAttemptsCount + 1,
                mastered = if (needsReview) false else isMastered,
                needsReview = needsReview,
                lastQuizzedAtMillis = summary.timestampMillis
            )
            dao.upsertProgress(updated)
        }
    }

    suspend fun clearQuizHistory() {
        dao.clearQuizHistory()
    }

    suspend fun downloadDiagramForOffline(
        diagram: ScienceDiagram,
        r2WorkerBaseUrl: String = "",
        authTokenProvider: (suspend () -> String?)? = null
    ): Result<Unit> {
        val appContext = context ?: return Result.failure(IllegalStateException("لا يتوفر سياق التطبيق للتخزين."))
        var solvedLocalPath = ""
        var numberedLocalPath = ""

        if (diagram.solvedAssetPath.isBlank() && diagram.solvedImageUrl.isNotBlank()) {
            val res = ScienceImageCacheManager.downloadAndCacheImage(
                context = appContext,
                diagramId = diagram.id,
                kind = "solved",
                rawUrl = diagram.solvedImageUrl,
                r2WorkerBaseUrl = r2WorkerBaseUrl,
                authTokenProvider = authTokenProvider
            )
            val file = res.getOrElse { return Result.failure(it) }
            solvedLocalPath = file.absolutePath
        }
        if (diagram.numberedAssetPath.isBlank() && diagram.numberedImageUrl.isNotBlank()) {
            val res = ScienceImageCacheManager.downloadAndCacheImage(
                context = appContext,
                diagramId = diagram.id,
                kind = "numbered",
                rawUrl = diagram.numberedImageUrl,
                r2WorkerBaseUrl = r2WorkerBaseUrl,
                authTokenProvider = authTokenProvider
            )
            val file = res.getOrElse { return Result.failure(it) }
            numberedLocalPath = file.absolutePath
        }

        dao.upsertCachedDiagram(
            ScienceDiagramCacheEntity(
                diagramId = diagram.id,
                payloadJson = ScienceCatalogParser.serializeDiagramToJson(diagram),
                solvedLocalPath = solvedLocalPath,
                numberedLocalPath = numberedLocalPath,
                updatedAtMillis = maxOf(diagram.updatedAtMillis, System.currentTimeMillis())
            )
        )
        return Result.success(Unit)
    }

    suspend fun removeDiagramOfflineCache(diagramId: String) {
        context?.let { ScienceImageCacheManager.removeCachedDiagramImages(it, diagramId) }
    }

    fun isDiagramOffline(diagram: ScienceDiagram): Boolean {
        val appContext = context ?: return false
        return ScienceImageCacheManager.isDiagramAvailableOffline(appContext, diagram)
    }

    @Suppress("UNCHECKED_CAST")
    private fun mapFirestoreDocument(doc: DocumentSnapshot): ScienceDiagram? {
        if (!doc.exists()) return null
        val title = doc.getString("title")?.trim().orEmpty()
        if (title.isBlank()) return null
        val published = doc.getBoolean("published") ?: false
        if (!published) return null

        val rawLabels = doc.get("labels") as? List<*>
        val labels = rawLabels?.mapNotNull { entry ->
            val map = entry as? Map<*, *> ?: return@mapNotNull null
            val partNumber = (map["partNumber"] as? Number)?.toInt() ?: return@mapNotNull null
            val labelAr = (map["labelAr"] as? String)?.trim().orEmpty()
            if (partNumber <= 0 || labelAr.isBlank()) return@mapNotNull null
            val aliases = (map["acceptedAliases"] as? List<*>)
                ?.mapNotNull { (it as? String)?.trim()?.takeIf(String::isNotBlank) }
                .orEmpty()
            val x = (map["x"] as? Number)?.toFloat()?.takeIf { it in 0f..1f }
            val y = (map["y"] as? Number)?.toFloat()?.takeIf { it in 0f..1f }
            ScienceDiagramLabel(
                partNumber = partNumber,
                labelAr = labelAr,
                acceptedAliases = aliases,
                hint = (map["hint"] as? String)?.trim().orEmpty(),
                x = x,
                y = y
            )
        }?.sortedBy { it.partNumber }.orEmpty()

        return ScienceDiagram(
            id = doc.id,
            gradeId = doc.getString("gradeId")?.ifBlank { ScienceDiagram.DEFAULT_GRADE_ID }
                ?: ScienceDiagram.DEFAULT_GRADE_ID,
            gradeTitle = doc.getString("gradeTitle")?.ifBlank { ScienceDiagram.DEFAULT_GRADE_TITLE }
                ?: ScienceDiagram.DEFAULT_GRADE_TITLE,
            subjectId = doc.getString("subjectId")?.ifBlank { ScienceDiagram.DEFAULT_SUBJECT_ID }
                ?: ScienceDiagram.DEFAULT_SUBJECT_ID,
            subjectTitle = doc.getString("subjectTitle")?.ifBlank { ScienceDiagram.DEFAULT_SUBJECT_TITLE }
                ?: ScienceDiagram.DEFAULT_SUBJECT_TITLE,
            unitId = doc.getString("unitId").orEmpty(),
            unitTitle = doc.getString("unitTitle").orEmpty(),
            unitOrder = (doc.getLong("unitOrder") ?: 0L).toInt(),
            lessonId = doc.getString("lessonId").orEmpty(),
            lessonTitle = doc.getString("lessonTitle").orEmpty(),
            lessonOrder = (doc.getLong("lessonOrder") ?: 0L).toInt(),
            title = title,
            description = doc.getString("description").orEmpty(),
            solvedImageUrl = doc.getString("solvedImageUrl").orEmpty(),
            solvedAssetPath = doc.getString("solvedAssetPath").orEmpty(),
            numberedImageUrl = doc.getString("numberedImageUrl").orEmpty(),
            numberedAssetPath = doc.getString("numberedAssetPath").orEmpty(),
            pairVerified = doc.getBoolean("pairVerified") ?: false,
            quizEnabled = doc.getBoolean("quizEnabled") ?: false,
            published = true,
            sourcePageSolved = doc.getLong("sourcePageSolved")?.toInt(),
            sourcePageNumbered = doc.getLong("sourcePageNumbered")?.toInt(),
            sortOrder = (doc.getLong("sortOrder") ?: 0L).toInt(),
            labels = labels,
            updatedAtMillis = doc.getTimestamp("updatedAt")?.toDate()?.time
                ?: doc.getLong("updatedAtMillis")
                ?: 0L
        )
    }
}
