package com.example.data.science

import org.json.JSONArray
import org.json.JSONObject

/**
 * Lightweight org.json parser & serializer for Science Diagrams catalogs and label lists.
 * Keeps APK lean (no extra Gson/Moshi dependency required) and works offline & in JVM tests.
 */
object ScienceCatalogParser {

    fun parseCatalogJson(rawJson: String): ScienceCatalogBundle {
        val root = JSONObject(rawJson)
        val diagramsArr = root.optJSONArray("diagrams") ?: JSONArray()
        val diagrams = buildList {
            for (i in 0 until diagramsArr.length()) {
                val obj = diagramsArr.optJSONObject(i) ?: continue
                parseDiagramObject(obj)?.let(::add)
            }
        }
        return ScienceCatalogBundle(
            schemaVersion = root.optInt("schemaVersion", 1),
            title = root.optString("title", "رسومات العلوم").ifBlank { "رسومات العلوم" },
            sourceLabel = root.optString("sourceLabel", ""),
            updatedAtMillis = root.optLong("updatedAtMillis", 0L),
            diagrams = diagrams.sortedWith(
                compareBy<ScienceDiagram> { it.unitOrder }
                    .thenBy { it.unitTitle }
                    .thenBy { it.lessonOrder }
                    .thenBy { it.lessonTitle }
                    .thenBy { it.sortOrder }
                    .thenBy { it.title }
            )
        )
    }

    fun parseDiagramObject(obj: JSONObject): ScienceDiagram? {
        val id = obj.optString("id").trim()
        val title = obj.optString("title").trim()
        if (id.isBlank() || title.isBlank()) return null

        val labels = parseLabelsArray(obj.optJSONArray("labels"))
        val solvedPage = if (obj.has("sourcePageSolved") && !obj.isNull("sourcePageSolved")) {
            obj.optInt("sourcePageSolved")
        } else null
        val numberedPage = if (obj.has("sourcePageNumbered") && !obj.isNull("sourcePageNumbered")) {
            obj.optInt("sourcePageNumbered")
        } else null

        return ScienceDiagram(
            id = id,
            gradeId = obj.optString("gradeId", ScienceDiagram.DEFAULT_GRADE_ID)
                .ifBlank { ScienceDiagram.DEFAULT_GRADE_ID },
            gradeTitle = obj.optString("gradeTitle", ScienceDiagram.DEFAULT_GRADE_TITLE)
                .ifBlank { ScienceDiagram.DEFAULT_GRADE_TITLE },
            subjectId = obj.optString("subjectId", ScienceDiagram.DEFAULT_SUBJECT_ID)
                .ifBlank { ScienceDiagram.DEFAULT_SUBJECT_ID },
            subjectTitle = obj.optString("subjectTitle", ScienceDiagram.DEFAULT_SUBJECT_TITLE)
                .ifBlank { ScienceDiagram.DEFAULT_SUBJECT_TITLE },
            unitId = obj.optString("unitId", ""),
            unitTitle = obj.optString("unitTitle", ""),
            unitOrder = obj.optInt("unitOrder", 0),
            lessonId = obj.optString("lessonId", ""),
            lessonTitle = obj.optString("lessonTitle", ""),
            lessonOrder = obj.optInt("lessonOrder", 0),
            title = title,
            description = obj.optString("description", ""),
            solvedImageUrl = obj.optString("solvedImageUrl", ""),
            solvedAssetPath = obj.optString("solvedAssetPath", ""),
            numberedImageUrl = obj.optString("numberedImageUrl", ""),
            numberedAssetPath = obj.optString("numberedAssetPath", ""),
            pairVerified = obj.optBoolean("pairVerified", false),
            quizEnabled = obj.optBoolean("quizEnabled", false),
            published = obj.optBoolean("published", true),
            sourcePageSolved = solvedPage,
            sourcePageNumbered = numberedPage,
            sortOrder = obj.optInt("sortOrder", 0),
            labels = labels,
            updatedAtMillis = obj.optLong("updatedAtMillis", 0L)
        )
    }

    fun parseLabelsJson(rawJson: String): List<ScienceDiagramLabel> {
        if (rawJson.isBlank()) return emptyList()
        return runCatching { parseLabelsArray(JSONArray(rawJson)) }.getOrDefault(emptyList())
    }

    private fun parseLabelsArray(arr: JSONArray?): List<ScienceDiagramLabel> {
        if (arr == null) return emptyList()
        return buildList {
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val partNumber = item.optInt("partNumber", 0)
                val labelAr = item.optString("labelAr", "").trim()
                if (partNumber <= 0 || labelAr.isBlank()) continue
                val aliasesArr = item.optJSONArray("acceptedAliases")
                val aliases = buildList {
                    if (aliasesArr != null) {
                        for (j in 0 until aliasesArr.length()) {
                            val alias = aliasesArr.optString(j).trim()
                            if (alias.isNotBlank()) add(alias)
                        }
                    }
                }
                val x = if (item.has("x") && !item.isNull("x")) item.optDouble("x").toFloat() else null
                val y = if (item.has("y") && !item.isNull("y")) item.optDouble("y").toFloat() else null
                add(
                    ScienceDiagramLabel(
                        partNumber = partNumber,
                        labelAr = labelAr,
                        acceptedAliases = aliases,
                        hint = item.optString("hint", "").trim(),
                        x = x?.takeIf { it in 0f..1f },
                        y = y?.takeIf { it in 0f..1f }
                    )
                )
            }
        }.sortedBy { it.partNumber }
    }

    fun serializeLabelsJson(labels: List<ScienceDiagramLabel>): String {
        val arr = JSONArray()
        labels.sortedBy { it.partNumber }.forEach { label ->
            val obj = JSONObject().apply {
                put("partNumber", label.partNumber)
                put("labelAr", label.labelAr)
                put("acceptedAliases", JSONArray(label.acceptedAliases))
                if (label.hint.isNotBlank()) put("hint", label.hint)
                if (label.x != null) put("x", label.x.toDouble())
                if (label.y != null) put("y", label.y.toDouble())
            }
            arr.put(obj)
        }
        return arr.toString()
    }

    fun serializeDiagramToJson(diagram: ScienceDiagram): String {
        val obj = JSONObject().apply {
            put("id", diagram.id)
            put("gradeId", diagram.gradeId)
            put("gradeTitle", diagram.gradeTitle)
            put("subjectId", diagram.subjectId)
            put("subjectTitle", diagram.subjectTitle)
            put("unitId", diagram.unitId)
            put("unitTitle", diagram.unitTitle)
            put("unitOrder", diagram.unitOrder)
            put("lessonId", diagram.lessonId)
            put("lessonTitle", diagram.lessonTitle)
            put("lessonOrder", diagram.lessonOrder)
            put("title", diagram.title)
            put("description", diagram.description)
            put("solvedImageUrl", diagram.solvedImageUrl)
            put("solvedAssetPath", diagram.solvedAssetPath)
            put("numberedImageUrl", diagram.numberedImageUrl)
            put("numberedAssetPath", diagram.numberedAssetPath)
            put("pairVerified", diagram.pairVerified)
            put("quizEnabled", diagram.quizEnabled)
            put("published", diagram.published)
            diagram.sourcePageSolved?.let { put("sourcePageSolved", it) }
            diagram.sourcePageNumbered?.let { put("sourcePageNumbered", it) }
            put("sortOrder", diagram.sortOrder)
            put("labels", JSONArray(serializeLabelsJson(diagram.labels)))
            put("updatedAtMillis", diagram.updatedAtMillis)
        }
        return obj.toString()
    }

    fun serializeCatalogJson(bundle: ScienceCatalogBundle): String {
        val root = JSONObject().apply {
            put("schemaVersion", bundle.schemaVersion)
            put("title", bundle.title)
            put("sourceLabel", bundle.sourceLabel)
            put("updatedAtMillis", bundle.updatedAtMillis)
            val arr = JSONArray()
            bundle.diagrams.forEach { d -> arr.put(JSONObject(serializeDiagramToJson(d))) }
            put("diagrams", arr)
        }
        return root.toString()
    }
}
