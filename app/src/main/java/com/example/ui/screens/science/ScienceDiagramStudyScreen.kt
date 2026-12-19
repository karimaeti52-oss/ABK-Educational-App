package com.example.ui.screens.science

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudDownload
import androidx.compose.material.icons.filled.Quiz
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.science.ScienceDiagram
import com.example.data.science.ScienceDiagramProgress
import com.example.ui.theme.MidadGold
import com.example.ui.theme.MidadSuccess
import com.example.ui.theme.MidadWarning

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScienceDiagramStudyScreen(
    diagram: ScienceDiagram?,
    allDiagrams: List<ScienceDiagram>,
    progress: ScienceDiagramProgress?,
    isOffline: Boolean,
    isDownloading: Boolean,
    onMarkStudied: (String) -> Unit,
    onToggleFavorite: (String) -> Unit,
    onToggleNeedsReview: (String) -> Unit,
    onDownloadOffline: (ScienceDiagram) -> Unit,
    onNavigateDiagram: (ScienceDiagram) -> Unit,
    onStartQuiz: (ScienceDiagram) -> Unit,
    onBack: () -> Unit
) {
    var fullscreenOpen by remember { mutableStateOf(false) }

    LaunchedEffect(diagram?.id) {
        if (diagram != null) {
            onMarkStudied(diagram.id)
        }
    }

    val currentIndex = remember(diagram?.id, allDiagrams) {
        if (diagram == null) -1 else allDiagrams.indexOfFirst { it.id == diagram.id }
    }
    val prevDiagram = allDiagrams.getOrNull(currentIndex - 1)
    val nextDiagram = allDiagrams.getOrNull(currentIndex + 1)

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = diagram?.title ?: "دراسة الرسمة",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (diagram != null) {
                            Text(
                                text = listOf(diagram.unitTitle, diagram.lessonTitle)
                                    .filter { it.isNotBlank() }
                                    .joinToString(" • "),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("study_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "رجوع")
                    }
                },
                actions = {
                    if (diagram != null) {
                        IconButton(
                            onClick = { onToggleFavorite(diagram.id) },
                            modifier = Modifier.testTag("study_favorite_button")
                        ) {
                            val fav = progress?.isFavorite == true
                            Icon(
                                imageVector = if (fav) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,
                                contentDescription = if (fav) "إزالة من المفضلة" else "إضافة للمفضلة",
                                tint = if (fav) MidadGold else MaterialTheme.colorScheme.onSurface
                            )
                        }
                        IconButton(
                            onClick = { if (!isDownloading) onDownloadOffline(diagram) },
                            modifier = Modifier.testTag("study_download_button")
                        ) {
                            if (isDownloading) {
                                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                            } else {
                                Icon(
                                    imageVector = if (isOffline) Icons.Filled.CloudDone else Icons.Filled.CloudDownload,
                                    contentDescription = if (isOffline) "محفوظة دون إنترنت" else "حفظ دون إنترنت",
                                    tint = if (isOffline) MidadSuccess else MaterialTheme.colorScheme.onSurface
                                )
                            }
                        }
                    }
                }
            )
        }
    ) { padding ->
        if (diagram == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center
            ) {
                Text("لم يتم العثور على الرسمة المطلوبة.")
            }
            return@Scaffold
        }

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .testTag("science_study_screen"),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Zoomable Solved Diagram Canvas
            item {
                ZoomableDiagramCanvas(
                    diagramId = diagram.id,
                    kind = "solved",
                    assetPath = diagram.solvedAssetPath,
                    remoteUrl = diagram.solvedImageUrl,
                    contentDescription = "الرسمة المحلولة: ${diagram.title}",
                    onFullscreenClick = { fullscreenOpen = true },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(340.dp)
                )
            }

            // Quick Actions Row (Quiz + Needs Review)
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Button(
                        onClick = { onStartQuiz(diagram) },
                        enabled = diagram.isQuizEligible,
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary),
                        modifier = Modifier
                            .weight(1.3f)
                            .height(50.dp)
                            .testTag("study_start_quiz_button")
                    ) {
                        Icon(Icons.Filled.Quiz, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(if (diagram.isQuizEligible) "اختبر نفسك في الرسمة" else "الاختبار غير مفعّل")
                    }
                    val needsRev = progress?.needsReview == true
                    OutlinedButton(
                        onClick = { onToggleNeedsReview(diagram.id) },
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(
                            1.dp,
                            if (needsRev) MidadWarning else MaterialTheme.colorScheme.outline
                        ),
                        modifier = Modifier
                            .weight(1f)
                            .height(50.dp)
                            .testTag("study_needs_review_button")
                    ) {
                        Icon(
                            Icons.Filled.WarningAmber,
                            contentDescription = null,
                            tint = if (needsRev) MidadWarning else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(Modifier.width(4.dp))
                        Text(
                            text = if (needsRev) "موسومة للمراجعة" else "تحتاج مراجعة",
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }

            if (diagram.description.isNotBlank()) {
                item {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = diagram.description,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(14.dp)
                        )
                    }
                }
            }

            // Ordered Scientific Part Names List
            item {
                Text(
                    text = "المسمّيات العلمية المعتمدة (${diagram.orderedLabels.size})",
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                    color = MaterialTheme.colorScheme.onSurface
                )
            }

            if (diagram.orderedLabels.isEmpty()) {
                item {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = "لم تُعتمد مسمّيات علمية لهذه الرسمة بعد.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp)
                        )
                    }
                }
            } else {
                items(diagram.orderedLabels, key = { it.partNumber }) { label ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Surface(
                                shape = CircleShape,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(30.dp)
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Text(
                                        text = label.partNumber.toString(),
                                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
                                        color = Color.White
                                    )
                                }
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = label.labelAr,
                                    style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
                                    color = MaterialTheme.colorScheme.onSurface
                                )
                                if (label.acceptedAliases.isNotEmpty()) {
                                    Text(
                                        text = "صيغ مقبولة: ${label.acceptedAliases.joinToString("، ")}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Prev / Next Diagram Navigation
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OutlinedButton(
                        onClick = { prevDiagram?.let(onNavigateDiagram) },
                        enabled = prevDiagram != null,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("study_prev_diagram")
                    ) {
                        Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("السابقة")
                    }
                    OutlinedButton(
                        onClick = { nextDiagram?.let(onNavigateDiagram) },
                        enabled = nextDiagram != null,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("study_next_diagram")
                    ) {
                        Text("التالية")
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                }
            }

            item { Spacer(Modifier.height(16.dp)) }
        }
    }

    if (fullscreenOpen && diagram != null) {
        Dialog(
            onDismissRequest = { fullscreenOpen = false },
            properties = DialogProperties(usePlatformDefaultWidth = false)
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.94f))
            ) {
                ZoomableDiagramCanvas(
                    diagramId = diagram.id,
                    kind = "solved",
                    assetPath = diagram.solvedAssetPath,
                    remoteUrl = diagram.solvedImageUrl,
                    contentDescription = diagram.title,
                    showControls = true,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(12.dp)
                )
                IconButton(
                    onClick = { fullscreenOpen = false },
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(12.dp)
                        .testTag("study_close_fullscreen")
                ) {
                    Surface(shape = CircleShape, color = Color.Black.copy(alpha = 0.65f)) {
                        Icon(
                            Icons.Filled.Close,
                            contentDescription = "إغلاق ملء الشاشة",
                            tint = Color.White,
                            modifier = Modifier.padding(8.dp)
                        )
                    }
                }
            }
        }
    }
}
