package com.example.ui.screens.science

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Science
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.example.data.science.ScienceDiagram
import com.example.data.science.ScienceDiagramFilter
import com.example.data.science.ScienceDiagramProgress
import com.example.data.science.ScienceDiagramsStats
import com.example.data.science.ScienceRandomQuizBuilder
import com.example.ui.components.AbkSearchBar
import com.example.ui.theme.MidadGold
import com.example.ui.theme.MidadGoldLight
import com.example.ui.theme.MidadNavyDeep
import com.example.ui.theme.MidadSuccess
import com.example.ui.theme.MidadTurquoise
import com.example.ui.theme.MidadWarning

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScienceDiagramsHomeScreen(
    diagrams: List<ScienceDiagram>,
    progressMap: Map<String, ScienceDiagramProgress>,
    stats: ScienceDiagramsStats,
    searchQuery: String,
    activeFilter: ScienceDiagramFilter,
    selectedGradeId: String,
    selectedSubjectId: String,
    isDiagramOffline: (ScienceDiagram) -> Boolean,
    onSelectGrade: (String) -> Unit,
    onSelectSubject: (String) -> Unit,
    onSearchQueryChange: (String) -> Unit,
    onFilterChange: (ScienceDiagramFilter) -> Unit,
    onOpenStudy: (ScienceDiagram) -> Unit,
    onStartSingleQuiz: (ScienceDiagram) -> Unit,
    onStartRandomQuiz: (Int) -> Unit,
    onToggleFavorite: (String) -> Unit,
    onOpenHistory: () -> Unit,
    onBack: () -> Unit
) {
    val expandedUnits = remember { mutableStateMapOf<String, Boolean>() }
    var showRandomQuizSheet by remember { mutableStateOf(false) }
    var selectedRandomCount by remember { mutableIntStateOf(5) }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    // Available grades/subjects dynamically built from data (always keeps Grade 9 slot visible & extensible)
    val grades = remember(diagrams) {
        val found = diagrams.map { it.gradeId to it.gradeTitle }.distinctBy { it.first }
        val base = listOf(ScienceDiagram.DEFAULT_GRADE_ID to ScienceDiagram.DEFAULT_GRADE_TITLE)
        (found + base).distinctBy { it.first }
    }
    val subjectsForGrade = remember(diagrams, selectedGradeId) {
        val found = diagrams
            .filter { it.gradeId == selectedGradeId }
            .map { it.subjectId to it.subjectTitle }
            .distinctBy { it.first }
        found.ifEmpty { listOf(ScienceDiagram.DEFAULT_SUBJECT_ID to ScienceDiagram.DEFAULT_SUBJECT_TITLE) }
    }

    val filteredDiagrams = remember(
        diagrams,
        progressMap,
        searchQuery,
        activeFilter,
        selectedGradeId,
        selectedSubjectId
    ) {
        val query = searchQuery.trim().lowercase()
        diagrams.filter { d ->
            val matchGrade = d.gradeId == selectedGradeId
            val matchSubject = d.subjectId == selectedSubjectId
            val prog = progressMap[d.id]
            val matchFilter = when (activeFilter) {
                ScienceDiagramFilter.ALL -> true
                ScienceDiagramFilter.QUIZ_READY -> d.isQuizEligible
                ScienceDiagramFilter.FAVORITES -> prog?.isFavorite == true
                ScienceDiagramFilter.STUDIED -> prog?.studied == true
                ScienceDiagramFilter.MASTERED -> prog?.mastered == true
                ScienceDiagramFilter.NEEDS_REVIEW -> prog?.needsReview == true
                ScienceDiagramFilter.OFFLINE -> isDiagramOffline(d)
            }
            val matchSearch = query.isEmpty() ||
                d.title.lowercase().contains(query) ||
                d.unitTitle.lowercase().contains(query) ||
                d.lessonTitle.lowercase().contains(query) ||
                d.labels.any { it.labelAr.lowercase().contains(query) }
            matchGrade && matchSubject && matchFilter && matchSearch
        }
    }

    val groupedByUnit = remember(filteredDiagrams) {
        filteredDiagrams.groupBy { it.unitTitle.ifBlank { "الوحدة الأساسية" } }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = "رسومات العلوم",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                        )
                        val gradeLabel = grades.firstOrNull { it.first == selectedGradeId }?.second
                            ?: ScienceDiagram.DEFAULT_GRADE_TITLE
                        val subjLabel = subjectsForGrade.firstOrNull { it.first == selectedSubjectId }?.second
                            ?: ScienceDiagram.DEFAULT_SUBJECT_TITLE
                        Text(
                            text = "$gradeLabel ← $subjLabel",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("science_home_back")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "رجوع")
                    }
                },
                actions = {
                    IconButton(
                        onClick = onOpenHistory,
                        modifier = Modifier.testTag("science_history_button")
                    ) {
                        Icon(Icons.Filled.History, contentDescription = "سجل الاختبارات والتقدم")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface)
            )
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .testTag("science_diagrams_home_screen"),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Hero & Progress Stats Card
            item {
                Card(
                    shape = RoundedCornerShape(22.dp),
                    colors = CardDefaults.cardColors(containerColor = MidadNavyDeep),
                    border = BorderStroke(1.dp, MidadGoldLight.copy(alpha = 0.25f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(
                                Brush.horizontalGradient(
                                    listOf(MidadNavyDeep, MidadTurquoise.copy(alpha = 0.85f))
                                )
                            )
                            .padding(16.dp)
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Surface(
                                    shape = RoundedCornerShape(14.dp),
                                    color = MidadGold.copy(alpha = 0.2f),
                                    modifier = Modifier.size(46.dp)
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Icon(
                                            Icons.Filled.Science,
                                            contentDescription = null,
                                            tint = MidadGoldLight,
                                            modifier = Modifier.size(26.dp)
                                        )
                                    }
                                }
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "مكتبة رسومات العلوم التفاعلية",
                                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                                        color = Color.White
                                    )
                                    Text(
                                        text = "${stats.totalDiagrams} رسمة • ${stats.quizReadyCount} جاهزة للاختبار",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = Color.White.copy(alpha = 0.86f)
                                    )
                                }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                MiniStatTile("مدروسة", stats.studiedCount, Icons.Filled.MenuBook, Color.White, Modifier.weight(1f))
                                MiniStatTile("متقنة", stats.masteredCount, Icons.Filled.CheckCircle, Color(0xFF6EE7B7), Modifier.weight(1f))
                                MiniStatTile("مراجعة", stats.needsReviewCount, Icons.Filled.WarningAmber, MidadGoldLight, Modifier.weight(1f))
                                MiniStatTile("المفضلة", stats.favoritesCount, Icons.Filled.Bookmark, Color(0xFFFDE68A), Modifier.weight(1f))
                            }
                        }
                    }
                }
            }

            // Random Quick Quiz Entry Card (opens clean Bottom Sheet matching reference screenshot #4)
            item {
                Card(
                    onClick = { if (stats.quizReadyCount > 0) showRandomQuizSheet = true },
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.secondary.copy(alpha = 0.35f)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("random_quiz_card")
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.secondary.copy(alpha = 0.14f),
                            modifier = Modifier.size(46.dp)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.Filled.Shuffle,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.secondary,
                                    modifier = Modifier.size(22.dp)
                                )
                            }
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "اختبار عشوائي سريع",
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                            )
                            Text(
                                text = if (stats.quizReadyCount > 0) {
                                    "اختر 3 أو 5 أو 10 رسمات موثّقة دون تكرار (المتاح: ${stats.quizReadyCount})"
                                } else {
                                    "يتفعّل الاختبار العشوائي فور إضافة أزواج رسومات موثّقة"
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        Button(
                            onClick = { showRandomQuizSheet = true },
                            enabled = stats.quizReadyCount > 0,
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary),
                            modifier = Modifier
                                .height(48.dp)
                                .testTag("open_random_quiz_sheet_btn")
                        ) {
                            Text("ابدأ")
                        }
                    }
                }
            }

            // Extensible Grade / Subject chips (only shows selectors when >1 exists or cleanly displays current)
            if (grades.size > 1 || subjectsForGrade.size > 1) {
                item {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(grades, key = { it.first }) { (id, title) ->
                            FilterChip(
                                selected = selectedGradeId == id,
                                onClick = { onSelectGrade(id) },
                                label = { Text(title) }
                            )
                        }
                        items(subjectsForGrade, key = { "${selectedGradeId}_${it.first}" }) { (id, title) ->
                            FilterChip(
                                selected = selectedSubjectId == id,
                                onClick = { onSelectSubject(id) },
                                label = { Text(title) }
                            )
                        }
                    }
                }
            }

            // Search bar
            item {
                AbkSearchBar(
                    query = searchQuery,
                    onQueryChange = onSearchQueryChange
                )
            }

            // Filter Chips
            item {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(ScienceDiagramFilter.entries) { filter ->
                        FilterChip(
                            selected = activeFilter == filter,
                            onClick = { onFilterChange(filter) },
                            label = { Text(filter.labelAr) },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
                                selectedLabelColor = MaterialTheme.colorScheme.onPrimaryContainer
                            ),
                            modifier = Modifier.testTag("science_filter_${filter.name.lowercase()}")
                        )
                    }
                }
            }

            // Content or Honest Empty State
            if (filteredDiagrams.isEmpty()) {
                item {
                    Surface(
                        shape = RoundedCornerShape(20.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("science_empty_state")
                    ) {
                        Column(
                            modifier = Modifier.padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Science,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.secondary,
                                modifier = Modifier.size(52.dp)
                            )
                            Text(
                                text = when {
                                    selectedGradeId == ScienceDiagram.DEFAULT_GRADE_ID && diagrams.isNotEmpty() ->
                                        "بانتظار إرفاق ملف رسومات الصف التاسع"
                                    diagrams.isEmpty() ->
                                        "بانتظار استيراد رسومات كتاب العلوم"
                                    else ->
                                        "لا توجد رسومات مطابقة للبحث أو الفلتر"
                                },
                                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                                textAlign = TextAlign.Center
                            )
                            Text(
                                text = when {
                                    selectedGradeId == ScienceDiagram.DEFAULT_GRADE_ID && diagrams.isNotEmpty() ->
                                        "الملف المرفق حالياً يخصّ منهج «الثالث الثانوي العلمي – علم الأحياء» (82 رسمة حقيقية مقتطعة). لم يتم اختلاق أي رسومات للصف التاسع، ويمكنك التبديل إلى الثالث الثانوي العلمي أو إضافة رسومات التاسع لاحقاً من لوحة الإدارة."
                                    diagrams.isEmpty() ->
                                        "تم تجهيز قسم «رسومات العلوم» بالكامل (الدراسة، التكبير، الاختبار بالتسميات، الاختبار العشوائي، وحفظ التقدم دون إنترنت). أضف ملف PDF المصدري أو ارفع الرسومات الموثّقة من لوحة الإدارة لتظهر هنا فوراً دون أي بيانات مختلقة."
                                    else ->
                                        "جرّب إزالة الفلتر أو البحث بكلمة أخرى."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center
                            )
                        }
                    }
                }
            } else {
                var runningIndex = 0
                val indexedEntries = groupedByUnit.entries.toList()
                indexedEntries.forEachIndexed { unitIdx, (unitTitle, unitDiagrams) ->
                    val isExpanded = expandedUnits[unitTitle] ?: (unitIdx == 0 || searchQuery.isNotBlank() || activeFilter != ScienceDiagramFilter.ALL)
                    item(key = "unit_header_$unitTitle") {
                        Surface(
                            onClick = { expandedUnits[unitTitle] = !isExpanded },
                            shape = RoundedCornerShape(16.dp),
                            color = MaterialTheme.colorScheme.surface,
                            border = BorderStroke(1.dp, if (isExpanded) MaterialTheme.colorScheme.secondary.copy(alpha = 0.5f) else MaterialTheme.colorScheme.outline),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("science_unit_$unitTitle")
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Surface(
                                    shape = RoundedCornerShape(12.dp),
                                    color = MaterialTheme.colorScheme.secondary.copy(alpha = 0.14f),
                                    modifier = Modifier.size(44.dp)
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Icon(
                                            imageVector = Icons.Filled.Science,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.secondary,
                                            modifier = Modifier.size(22.dp)
                                        )
                                    }
                                }
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = unitTitle,
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                                        color = MaterialTheme.colorScheme.onSurface
                                    )
                                    val lessonCount = unitDiagrams.map { it.lessonTitle }.distinct().size
                                    Text(
                                        text = "$lessonCount دروس • ${unitDiagrams.size} رسمة",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Icon(
                                    imageVector = if (isExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                                    contentDescription = if (isExpanded) "طي الوحدة" else "توسيع الوحدة"
                                )
                            }
                        }
                    }

                    if (isExpanded) {
                        val byLesson = unitDiagrams.groupBy { it.lessonTitle.ifBlank { "رسومات متنوعة" } }
                        byLesson.forEach { (lessonTitle, lessonDiagrams) ->
                            val lessonStartIndex = runningIndex
                            item(key = "lesson_header_${unitTitle}_$lessonTitle") {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 4.dp, vertical = 2.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = lessonTitle,
                                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
                                        color = MaterialTheme.colorScheme.secondary
                                    )
                                    Text(
                                        text = "${lessonDiagrams.size} رسمة",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }

                            val indexedPairs = lessonDiagrams.mapIndexed { idx, d -> (lessonStartIndex + idx + 1) to d }.chunked(2)
                            items(indexedPairs, key = { pair -> pair.joinToString("_") { it.second.id } }) { pair ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                                ) {
                                    pair.forEach { (displayIdx, diagram) ->
                                        ScienceDiagramCard(
                                            diagram = diagram,
                                            progress = progressMap[diagram.id],
                                            isOffline = isDiagramOffline(diagram),
                                            displayIndex = displayIdx,
                                            onStudyClick = { onOpenStudy(diagram) },
                                            onQuizClick = { onStartSingleQuiz(diagram) },
                                            onToggleFavorite = { onToggleFavorite(diagram.id) },
                                            modifier = Modifier.weight(1f)
                                        )
                                    }
                                    if (pair.size == 1) {
                                        Spacer(Modifier.weight(1f))
                                    }
                                }
                            }
                            runningIndex += lessonDiagrams.size
                        }
                    } else {
                        runningIndex += unitDiagrams.size
                    }
                }
            }

            item { Spacer(Modifier.height(20.dp)) }
        }
    }

    if (showRandomQuizSheet) {
        ModalBottomSheet(
            onDismissRequest = { showRandomQuizSheet = false },
            sheetState = sheetState,
            containerColor = MaterialTheme.colorScheme.surface
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 28.dp)
                    .testTag("random_quiz_modal_sheet"),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.secondary.copy(alpha = 0.14f),
                            modifier = Modifier.size(40.dp)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.Filled.Shuffle,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.secondary
                                )
                            }
                        }
                        Text(
                            text = "اختبار عشوائي سريع",
                            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold)
                        )
                    }
                    IconButton(onClick = { showRandomQuizSheet = false }) {
                        Icon(Icons.Filled.Close, contentDescription = "إغلاق")
                    }
                }

                Text(
                    text = "رسمات مختارة عشوائياً دون تكرار لاختبار جاهزيتك الشاملة لكافة الدروس الموثّقة (المتاح: ${stats.quizReadyCount}).",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                Text(
                    text = "اختر عدد الرسمات في الاختبار:",
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                )

                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(4.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        ScienceRandomQuizBuilder.ALLOWED_COUNTS.forEach { count ->
                            val selected = selectedRandomCount == count
                            Surface(
                                onClick = { selectedRandomCount = count },
                                shape = RoundedCornerShape(10.dp),
                                color = if (selected) MaterialTheme.colorScheme.surface else Color.Transparent,
                                shadowElevation = if (selected) 2.dp else 0.dp,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("random_quiz_${count}_btn")
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Text(
                                        text = "$count رسمات",
                                        style = MaterialTheme.typography.labelLarge.copy(
                                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
                                        ),
                                        color = if (selected) MaterialTheme.colorScheme.secondary else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                    }
                }

                Button(
                    onClick = {
                        showRandomQuizSheet = false
                        onStartRandomQuiz(selectedRandomCount)
                    },
                    enabled = stats.quizReadyCount > 0,
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp)
                        .testTag("start_random_quiz_confirm_btn")
                ) {
                    Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("ابدأ الاختبار الآن", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold))
                }
            }
        }
    }
}

@Composable
private fun MiniStatTile(
    label: String,
    value: Int,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    tint: Color,
    modifier: Modifier = Modifier
) {
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = Color.White.copy(alpha = 0.12f),
        modifier = modifier
    ) {
        Column(
            modifier = Modifier.padding(vertical = 8.dp, horizontal = 4.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp))
            Text(
                text = value.toString(),
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                color = Color.White
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = Color.White.copy(alpha = 0.85f),
                maxLines = 1
            )
        }
    }
}
