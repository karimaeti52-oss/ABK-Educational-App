package com.example

import com.example.data.science.ScienceAnswerState
import com.example.data.science.ScienceDiagram
import com.example.data.science.ScienceDiagramLabel
import com.example.data.science.ScienceLabelFeedback
import com.example.data.science.ScienceLabelGrader
import com.example.data.science.ScienceQuizAnswer
import com.example.data.science.ScienceRandomQuizBuilder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.random.Random

class ScienceDiagramsTest {

    @Test
    fun grader_normalizesArabicDiacriticsAndForms() {
        val label = ScienceDiagramLabel(
            partNumber = 1,
            labelAr = "الغدة النخامية",
            acceptedAliases = listOf("نخامة")
        )
        assertTrue(ScienceLabelGrader.isCorrect("الغدة النخامية", label))
        assertTrue(ScienceLabelGrader.isCorrect("الغُدَّة النُخامِيّة", label))
        assertTrue(ScienceLabelGrader.isCorrect("غده نخاميه", label))
        assertTrue(ScienceLabelGrader.isCorrect("نخامة", label))
        assertFalse(ScienceLabelGrader.isCorrect("الغدة الدرقية", label))

        val feedback = ScienceLabelGrader.evaluate("  ", label)
        assertEquals(ScienceLabelFeedback.EmptyInput, feedback)

        val wrongFeedback = ScienceLabelGrader.evaluate("المخيخ", label)
        assertTrue(wrongFeedback is ScienceLabelFeedback.Wrong)
        assertEquals("الغدة النخامية", (wrongFeedback as ScienceLabelFeedback.Wrong).approvedLabel)
    }

    @Test
    fun grader_hintUsesApprovedLabelWithoutInventing() {
        val label = ScienceDiagramLabel(partNumber = 1, labelAr = "البصلة السيسائية")
        val hint = ScienceLabelGrader.buildHint(label)
        assertTrue(hint.contains("2 كلمات"))
        assertTrue(hint.contains("ا"))

        val customHintLabel = label.copy(hint = "تصل الدماغ بالنخاع الشوكي")
        assertEquals("تصل الدماغ بالنخاع الشوكي", ScienceLabelGrader.buildHint(customHintLabel))
    }

    @Test
    fun randomQuizBuilder_enforcesVerificationGateAndNoDuplicates() {
        val verifiedPool = (1..12).map { i ->
            ScienceDiagram(
                id = "d_$i",
                title = "رسمة $i",
                solvedAssetPath = "solved_$i.jpg",
                numberedAssetPath = "numbered_$i.jpg",
                pairVerified = true,
                quizEnabled = true,
                published = true,
                labels = listOf(
                    ScienceDiagramLabel(1, "جزء أ"),
                    ScienceDiagramLabel(2, "جزء ب")
                )
            )
        }
        val unverified = ScienceDiagram(
            id = "bad_1",
            title = "غير موثقة",
            solvedAssetPath = "s.jpg",
            numberedAssetPath = "n.jpg",
            pairVerified = false,
            quizEnabled = true,
            published = true,
            labels = listOf(ScienceDiagramLabel(1, "جزء"))
        )
        val disabled = unverified.copy(id = "bad_2", pairVerified = true, quizEnabled = false)
        val noNumbered = unverified.copy(id = "bad_3", pairVerified = true, numberedAssetPath = "")
        val all = verifiedPool + listOf(unverified, disabled, noNumbered)

        for (count in listOf(3, 5, 10)) {
            val res = ScienceRandomQuizBuilder.buildRandomQuizSession(all, count, Random(42))
            val session = requireNotNull(res.session)
            assertEquals(12, res.eligiblePoolCount)
            assertEquals(count, res.selectedCount)
            assertEquals(count, session.diagrams.map { it.id }.distinct().size)
            assertNull(res.shortageNoticeAr)
            assertTrue(session.diagrams.all { it.isQuizEligible })
        }

        val shortage = ScienceRandomQuizBuilder.buildRandomQuizSession(verifiedPool.take(2), 5, Random(1))
        assertNotNull(shortage.session)
        assertEquals(2, shortage.selectedCount)
        assertNotNull(shortage.shortageNoticeAr)
    }

    @Test
    fun quizSummary_tracksMutuallyExclusiveBuckets() {
        val d = ScienceDiagram(
            id = "d1",
            title = "رسمة تجريبية",
            numberedAssetPath = "n.jpg",
            pairVerified = true,
            quizEnabled = true,
            labels = listOf(
                ScienceDiagramLabel(1, "المخ"),
                ScienceDiagramLabel(2, "المخيخ"),
                ScienceDiagramLabel(3, "الوطاء"),
                ScienceDiagramLabel(4, "المهاد")
            )
        )
        val base = ScienceRandomQuizBuilder.buildSingleQuizSession(d)!!
        val session = base.copy(
            answers = mapOf(
                base.answerKey("d1", 1) to ScienceQuizAnswer("d1", d.title, 1, "المخ", "المخ", ScienceAnswerState.CORRECT),
                base.answerKey("d1", 2) to ScienceQuizAnswer("d1", d.title, 2, "المخيخ", "خطأ", ScienceAnswerState.WRONG),
                base.answerKey("d1", 3) to ScienceQuizAnswer("d1", d.title, 3, "الوطاء", "", ScienceAnswerState.REVEALED)
            )
        )
        val summary = ScienceRandomQuizBuilder.computeSummary(session, 1000L)
        assertEquals(4, summary.totalQuestions)
        assertEquals(1, summary.correctCount)
        assertEquals(1, summary.wrongCount)
        assertEquals(1, summary.revealedCount)
        assertEquals(1, summary.skippedCount)
        assertEquals(25, summary.scorePercent)
    }

    @Test
    fun bundledCatalogAndAssets_areCompleteAndVerified() {
        val catalogFile = listOf(
            File("src/main/assets/science_diagrams/catalog.json"),
            File("app/src/main/assets/science_diagrams/catalog.json")
        ).firstOrNull { it.exists() }
        assertNotNull("Bundled catalog.json must exist", catalogFile)

        val assetsRoot = catalogFile!!.parentFile!!.parentFile!!
        @Suppress("UNCHECKED_CAST")
        val root = TestJsonParser(catalogFile.readText(Charsets.UTF_8)).parse() as Map<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val diagrams = root["diagrams"] as List<Map<String, Any?>>

        assertEquals(82, diagrams.size)
        val quizReady = diagrams.filter { d ->
            val verified = d["pairVerified"] == true
            val quizEnabled = d["quizEnabled"] == true
            val published = d["published"] != false
            val numberedPath = (d["numberedAssetPath"] as? String).orEmpty()
            @Suppress("UNCHECKED_CAST")
            val labels = (d["labels"] as? List<Map<String, Any?>>).orEmpty()
            verified && quizEnabled && published && numberedPath.isNotBlank() && labels.isNotEmpty()
        }
        assertEquals(79, quizReady.size)

        // Flagged duplicate-number source PDF diagrams must NOT enter quizzes
        val flaggedIds = setOf("bio_p029", "bio_p058", "bio_p091")
        flaggedIds.forEach { fid ->
            val found = diagrams.firstOrNull { it["id"] == fid }
            assertNotNull("Expected flagged study-only diagram $fid", found)
            assertFalse("Flagged diagram $fid must not be quiz eligible", found!!["quizEnabled"] == true)
        }

        // Verify zero duplicate partNumbers on quiz-eligible diagrams & every asset file exists
        diagrams.forEach { d ->
            val id = d["id"] as String
            val solvedFile = File(assetsRoot, d["solvedAssetPath"] as String)
            val numberedFile = File(assetsRoot, d["numberedAssetPath"] as String)
            assertTrue("Missing solved asset for $id: ${solvedFile.path}", solvedFile.exists() && solvedFile.length() > 1000L)
            assertTrue("Missing numbered asset for $id: ${numberedFile.path}", numberedFile.exists() && numberedFile.length() > 1000L)
            if (d["pairVerified"] == true && d["quizEnabled"] == true) {
                @Suppress("UNCHECKED_CAST")
                val labels = d["labels"] as List<Map<String, Any?>>
                val nums = labels.map { (it["partNumber"] as Number).toInt() }
                assertEquals("Duplicate part numbers in $id", nums.size, nums.toSet().size)
                assertTrue("Empty label text in $id", labels.all { (it["labelAr"] as? String).orEmpty().isNotBlank() })
            }
        }
    }

    private class TestJsonParser(private val src: String) {
        private var pos = 0

        fun parse(): Any? {
            skipWs()
            return parseValue()
        }

        private fun skipWs() {
            while (pos < src.length && src[pos].isWhitespace()) pos++
        }

        private fun parseValue(): Any? {
            skipWs()
            return when (val c = src[pos]) {
                '{' -> parseObject()
                '[' -> parseArray()
                '"' -> parseString()
                't' -> { pos += 4; true }
                'f' -> { pos += 5; false }
                'n' -> { pos += 4; null }
                else -> if (c == '-' || c.isDigit()) parseNumber() else error("Unexpected char '$c' at $pos")
            }
        }

        private fun parseObject(): Map<String, Any?> {
            val map = LinkedHashMap<String, Any?>()
            pos++ // '{'
            skipWs()
            if (src[pos] == '}') { pos++; return map }
            while (true) {
                skipWs()
                val key = parseString()
                skipWs()
                require(src[pos] == ':')
                pos++
                map[key] = parseValue()
                skipWs()
                if (src[pos] == ',') { pos++; continue }
                require(src[pos] == '}')
                pos++
                return map
            }
        }

        private fun parseArray(): List<Any?> {
            val list = ArrayList<Any?>()
            pos++ // '['
            skipWs()
            if (src[pos] == ']') { pos++; return list }
            while (true) {
                list.add(parseValue())
                skipWs()
                if (src[pos] == ',') { pos++; continue }
                require(src[pos] == ']')
                pos++
                return list
            }
        }

        private fun parseString(): String {
            pos++ // '"'
            val sb = StringBuilder()
            while (pos < src.length) {
                val c = src[pos++]
                if (c == '"') return sb.toString()
                if (c == '\\') {
                    when (val e = src[pos++]) {
                        '"', '\\', '/' -> sb.append(e)
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000C')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            sb.append(src.substring(pos, pos + 4).toInt(16).toChar())
                            pos += 4
                        }
                        else -> sb.append(e)
                    }
                } else {
                    sb.append(c)
                }
            }
            error("Unterminated string")
        }

        private fun parseNumber(): Number {
            val start = pos
            if (src[pos] == '-') pos++
            while (pos < src.length && src[pos].isDigit()) pos++
            var isFloat = false
            if (pos < src.length && src[pos] == '.') {
                isFloat = true
                pos++
                while (pos < src.length && src[pos].isDigit()) pos++
            }
            if (pos < src.length && (src[pos] == 'e' || src[pos] == 'E')) {
                isFloat = true
                pos++
                if (src[pos] == '+' || src[pos] == '-') pos++
                while (pos < src.length && src[pos].isDigit()) pos++
            }
            val raw = src.substring(start, pos)
            return if (isFloat) raw.toDouble() else raw.toLong()
        }
    }
}
