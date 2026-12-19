package com.example.data.science

import android.content.Context
import com.example.util.UrlUtils
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Offline image cache manager for original high-resolution Science Diagram images
 * (both solved/labeled and numbered/unlabeled).
 * Mirrors PdfCacheManager conventions and never breaks other app screens when offline.
 */
object ScienceImageCacheManager {

    private const val CACHE_DIR_NAME = "midad_science_diagrams"
    const val ASSETS_ROOT = "science_diagrams"
    const val CATALOG_ASSET_PATH = "$ASSETS_ROOT/catalog.json"

    private val client by lazy {
        OkHttpClient.Builder()
            .followRedirects(true)
            .followSslRedirects(true)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .build()
    }

    private fun getCacheDir(context: Context): File {
        val dir = File(context.filesDir, CACHE_DIR_NAME)
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun safeKey(diagramId: String, kind: String): String {
        val cleanId = diagramId.replace(Regex("[^a-zA-Z0-9_-]"), "_")
        val cleanKind = kind.replace(Regex("[^a-zA-Z0-9_-]"), "_")
        return "${cleanId}_${cleanKind}"
    }

    private fun guessExtension(urlOrPath: String): String {
        val clean = urlOrPath.substringBefore('?').substringBefore('#').lowercase()
        return when {
            clean.endsWith(".png") -> "png"
            clean.endsWith(".webp") -> "webp"
            clean.endsWith(".jpeg") || clean.endsWith(".jpg") -> "jpg"
            else -> "png"
        }
    }

    fun getCachedImageFile(context: Context, diagramId: String, kind: String): File? {
        val prefix = safeKey(diagramId, kind) + "."
        return getCacheDir(context).listFiles()
            ?.firstOrNull { it.isFile && it.name.startsWith(prefix) && it.length() > 100L }
    }

    fun hasAsset(context: Context, assetPath: String): Boolean {
        val clean = assetPath.trim().trimStart('/')
        if (clean.isBlank()) return false
        return runCatching {
            context.assets.open(clean).use { true }
        }.getOrDefault(false)
    }

    /**
     * Resolves the best Coil-compatible model string for a diagram image:
     * 1. Bundled asset (`file:///android_asset/...`) if present
     * 2. Downloaded offline file (`file://...`) if cached
     * 3. Remote HTTPS URL (if non-blank)
     */
    fun resolveImageModel(
        context: Context,
        diagramId: String,
        kind: String,
        assetPath: String,
        remoteUrl: String
    ): String? {
        val cleanAsset = assetPath.trim().trimStart('/')
        if (cleanAsset.isNotBlank() && hasAsset(context, cleanAsset)) {
            return "file:///android_asset/$cleanAsset"
        }
        val cached = getCachedImageFile(context, diagramId, kind)
        if (cached != null) {
            return "file://${cached.absolutePath}"
        }
        val cleanUrl = remoteUrl.trim()
        return cleanUrl.takeIf { it.isNotBlank() }
    }

    fun isDiagramAvailableOffline(context: Context, diagram: ScienceDiagram): Boolean {
        val solvedOffline = (diagram.solvedAssetPath.isNotBlank() && hasAsset(context, diagram.solvedAssetPath)) ||
            getCachedImageFile(context, diagram.id, "solved") != null
        val numberedNeeded = diagram.hasNumberedImage
        val numberedOffline = !numberedNeeded ||
            (diagram.numberedAssetPath.isNotBlank() && hasAsset(context, diagram.numberedAssetPath)) ||
            getCachedImageFile(context, diagram.id, "numbered") != null
        return diagram.hasSolvedImage && solvedOffline && numberedOffline
    }

    suspend fun downloadAndCacheImage(
        context: Context,
        diagramId: String,
        kind: String,
        rawUrl: String,
        r2WorkerBaseUrl: String = "",
        authTokenProvider: (suspend () -> String?)? = null,
        httpClient: OkHttpClient = client
    ): Result<File> = withContext(Dispatchers.IO) {
        val url = rawUrl.trim()
        if (!UrlUtils.isSafeHttpsUrl(url)) {
            return@withContext Result.failure(
                IllegalArgumentException("رابط الصورة غير آمن أو لا يستخدم بروتوكول HTTPS.")
            )
        }
        val ext = guessExtension(url)
        val targetFile = File(getCacheDir(context), "${safeKey(diagramId, kind)}.$ext")
        val tempFile = File(getCacheDir(context), "${safeKey(diagramId, kind)}.tmp")
        try {
            val reqBuilder = Request.Builder()
                .url(url)
                .header("User-Agent", "Midad-Android/1.1.1")
            if (authTokenProvider != null && UrlUtils.isSameOriginAsBaseUrl(url, r2WorkerBaseUrl)) {
                val token = runCatching { authTokenProvider() }.getOrNull()
                if (!token.isNullOrBlank()) {
                    reqBuilder.header("Authorization", "Bearer $token")
                }
            }
            httpClient.newCall(reqBuilder.build()).execute().use { response ->
                if (!response.isSuccessful) {
                    return@withContext Result.failure(
                        IllegalStateException("فشل تنزيل الصورة (${response.code})")
                    )
                }
                val body = response.body ?: return@withContext Result.failure(
                    IllegalStateException("محتوى الصورة فارغ")
                )
                body.byteStream().use { input ->
                    tempFile.outputStream().use { output -> input.copyTo(output) }
                }
                if (tempFile.length() < 100L) {
                    tempFile.delete()
                    return@withContext Result.failure(
                        IllegalStateException("حجم الصورة غير صالح")
                    )
                }
                // Remove older cached extension if any
                getCacheDir(context).listFiles()
                    ?.filter { it.isFile && it.name.startsWith(safeKey(diagramId, kind) + ".") }
                    ?.forEach { it.delete() }
                if (!tempFile.renameTo(targetFile)) {
                    tempFile.copyTo(targetFile, overwrite = true)
                    tempFile.delete()
                }
                Result.success(targetFile)
            }
        } catch (e: Exception) {
            runCatching { tempFile.delete() }
            Result.failure(e)
        }
    }

    suspend fun removeCachedDiagramImages(context: Context, diagramId: String) = withContext(Dispatchers.IO) {
        val solvedPrefix = safeKey(diagramId, "solved") + "."
        val numberedPrefix = safeKey(diagramId, "numbered") + "."
        getCacheDir(context).listFiles()
            ?.filter { it.isFile && (it.name.startsWith(solvedPrefix) || it.name.startsWith(numberedPrefix)) }
            ?.forEach { it.delete() }
    }

    fun getTotalCacheSizeBytes(context: Context): Long {
        return getCacheDir(context).listFiles()
            ?.filter { it.isFile }
            ?.sumOf { it.length() }
            ?: 0L
    }
}
