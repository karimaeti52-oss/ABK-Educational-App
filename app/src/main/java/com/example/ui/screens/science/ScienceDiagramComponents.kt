package com.example.ui.screens.science

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.Quiz
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.RestartAlt
import androidx.compose.material.icons.filled.Science
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.example.data.science.ScienceDiagram
import com.example.data.science.ScienceDiagramLabel
import com.example.data.science.ScienceDiagramProgress
import com.example.data.science.ScienceImageCacheManager
import com.example.ui.theme.MidadGold
import com.example.ui.theme.MidadSuccess
import com.example.ui.theme.MidadTurquoise
import com.example.ui.theme.MidadWarning
import kotlin.math.roundToInt

/**
 * Reusable interactive diagram canvas supporting:
 * - Pinch-to-zoom & pan (up to 4x)
 * - Double-tap reset/zoom
 * - Accessible zoom +/-/reset controls and optional fullscreen trigger
 * - Optional tappable numbered overlay pins when normalized (x, y) coordinates exist
 */
@Composable
fun ZoomableDiagramCanvas(
    diagramId: String,
    kind: String,
    assetPath: String,
    remoteUrl: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    showControls: Boolean = true,
    onFullscreenClick: (() -> Unit)? = null,
    overlayLabels: List<ScienceDiagramLabel> = emptyList(),
    selectedPartNumber: Int? = null,
    answeredStateByPart: Map<Int, Boolean> = emptyMap(),
    onPartPinClick: ((Int) -> Unit)? = null
) {
    val context = LocalContext.current
    val imageModel = remember(diagramId, kind, assetPath, remoteUrl) {
        ScienceImageCacheManager.resolveImageModel(
            context = context,
            diagramId = diagramId,
            kind = kind,
            assetPath = assetPath,
            remoteUrl = remoteUrl
        )
    }

    var scale by remember(diagramId, kind) { mutableFloatStateOf(1f) }
    var offset by remember(diagramId, kind) { mutableStateOf(Offset.Zero) }

    val transformableState = rememberTransformableState { zoomChange, panChange, _ ->
        val newScale = (scale * zoomChange).coerceIn(1f, 4f)
        scale = newScale
        offset = if (newScale > 1.01f) {
            val maxOffset = (newScale - 1f) * 320f
            Offset(
                x = (offset.x + panChange.x).coerceIn(-maxOffset, maxOffset),
                y = (offset.y + panChange.y).coerceIn(-maxOffset, maxOffset)
            )
        } else {
            Offset.Zero
        }
    }

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = modifier
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .background(Color.White)
                    .clip(RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp))
                    .pointerInput(diagramId, kind) {
                        detectTapGestures(
                            onDoubleTap = {
                                if (scale > 1.2f) {
                                    scale = 1f
                                    offset = Offset.Zero
                                } else {
                                    scale = 2.2f
                                }
                            }
                        )
                    }
                    .transformable(state = transformableState),
                contentAlignment = Alignment.Center
            ) {
                if (imageModel != null) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .graphicsLayer(
                                scaleX = scale,
                                scaleY = scale,
                                translationX = offset.x,
                                translationY = offset.y
                            )
                    ) {
                        AsyncImage(
                            model = imageModel,
                            contentDescription = contentDescription,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize()
                        )

                        // Optional tappable overlay pins if source data provides normalized coordinates
                        val positionedLabels = overlayLabels.filter { it.x != null && it.y != null }
                        if (positionedLabels.isNotEmpty() && onPartPinClick != null) {
                            BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                                val widthPx = constraints.maxWidth.toFloat()
                                val heightPx = constraints.maxHeight.toFloat()
                                positionedLabels.forEach { label ->
                                    val px = (label.x!! * widthPx).roundToInt() - 22
                                    val py = (label.y!! * heightPx).roundToInt() - 22
                                    val isSelected = selectedPartNumber == label.partNumber
                                    val resultState = answeredStateByPart[label.partNumber]
                                    val pinBg = when {
                                        resultState == true -> MidadSuccess
                                        resultState == false -> MaterialTheme.colorScheme.error
                                        isSelected -> MidadGold
                                        else -> MaterialTheme.colorScheme.primary
                                    }
                                    Surface(
                                        onClick = { onPartPinClick(label.partNumber) },
                                        shape = CircleShape,
                                        color = pinBg,
                                        border = BorderStroke(if (isSelected) 2.dp else 1.dp, Color.White),
                                        shadowElevation = 3.dp,
                                        modifier = Modifier
                                            .offset { IntOffset(px, py) }
                                            .size(28.dp)
                                            .testTag("diagram_pin_${label.partNumber}")
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Text(
                                                text = label.partNumber.toString(),
                                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                                color = Color.White
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    Column(
                        modifier = Modifier.padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Science,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.secondary,
                            modifier = Modifier.size(48.dp)
                        )
                        Text(
                            text = if (kind == "numbered") {
                                "الصورة المرقّمة غير متوفرة حالياً"
                            } else {
                                "صورة الرسمة غير متوفرة حالياً"
                            },
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            textAlign = TextAlign.Center
                        )
                        Text(
                            text = "تظهر الرسومات الأصلية عالية الدقة بعد استيراد ملف PDF أو مزامنتها من لوحة الإدارة.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center
                        )
                    }
                }
            }

            if (showControls) {
                Surface(
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconButton(
                                onClick = {
                                    scale = (scale - 0.5f).coerceIn(1f, 4f)
                                    if (scale <= 1.01f) offset = Offset.Zero
                                },
                                modifier = Modifier.testTag("diagram_zoom_out")
                            ) {
                                Icon(Icons.Filled.Remove, contentDescription = "تصغير")
                            }
                            Text(
                                text = "${(scale * 100).roundToInt()}%",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            IconButton(
                                onClick = { scale = (scale + 0.5f).coerceIn(1f, 4f) },
                                modifier = Modifier.testTag("diagram_zoom_in")
                            ) {
                                Icon(Icons.Filled.Add, contentDescription = "تكبير")
                            }
                            IconButton(
                                onClick = {
                                    scale = 1f
                                    offset = Offset.Zero
                                },
                                modifier = Modifier.testTag("diagram_zoom_reset")
                            ) {
                                Icon(Icons.Filled.RestartAlt, contentDescription = "إعادة ضبط الحجم")
                            }
                        }

                        if (onFullscreenClick != null) {
                            IconButton(
                                onClick = onFullscreenClick,
                                modifier = Modifier.testTag("diagram_fullscreen_button")
                            ) {
                                Icon(Icons.Filled.Fullscreen, contentDescription = "ملء الشاشة")
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * 2-column grid card for a Science Diagram displaying thumbnail, title, label count badge,
 * mastery/offline badges, favorite toggle, and Study / Quiz actions.
 */
@Composable
fun ScienceDiagramCard(
    diagram: ScienceDiagram,
    progress: ScienceDiagramProgress?,
    isOffline: Boolean,
    onStudyClick: () -> Unit,
    onQuizClick: () -> Unit,
    onToggleFavorite: () -> Unit,
    modifier: Modifier = Modifier,
    displayIndex: Int? = null
) {
    val context = LocalContext.current
    val thumbModel = remember(diagram.id, diagram.solvedAssetPath, diagram.solvedImageUrl) {
        ScienceImageCacheManager.resolveImageModel(
            context = context,
            diagramId = diagram.id,
            kind = "solved",
            assetPath = diagram.solvedAssetPath,
            remoteUrl = diagram.solvedImageUrl
        )
    }
    val isFavorite = progress?.isFavorite == true

    Card(
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = modifier
            .fillMaxWidth()
            .clickable(onClick = onStudyClick)
            .testTag("science_diagram_card_${diagram.id}")
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(1.25f)
                    .background(Color.White)
            ) {
                if (thumbModel != null) {
                    AsyncImage(
                        model = thumbModel,
                        contentDescription = diagram.title,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(6.dp)
                    )
                } else {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(MaterialTheme.colorScheme.surfaceVariant),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Science,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.secondary,
                            modifier = Modifier.size(36.dp)
                        )
                    }
                }

                // Diagram index badge (matching reference card layout)
                if (displayIndex != null) {
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.primary.copy(alpha = 0.92f),
                        modifier = Modifier
                            .align(Alignment.TopStart)
                            .padding(8.dp)
                            .size(26.dp)
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(
                                text = displayIndex.toString(),
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                color = Color.White
                            )
                        }
                    }
                }

                // Favorite IconButton with full 48dp touch target
                IconButton(
                    onClick = onToggleFavorite,
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .testTag("diagram_favorite_${diagram.id}")
                ) {
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.88f)
                    ) {
                        Icon(
                            imageVector = if (isFavorite) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,
                            contentDescription = if (isFavorite) "إزالة من المفضلة" else "إضافة إلى المفضلة",
                            tint = if (isFavorite) MidadGold else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier
                                .padding(6.dp)
                                .size(18.dp)
                        )
                    }
                }

                // Label count badge
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.primary.copy(alpha = 0.9f),
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(8.dp)
                ) {
                    Text(
                        text = "${diagram.labels.size} تسميات",
                        style = MaterialTheme.typography.labelSmall,
                        color = Color.White,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
            }

            Column(
                modifier = Modifier.padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(
                    text = diagram.title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.height(38.dp)
                )

                // Compact status badges
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    when {
                        progress?.mastered == true -> StatusPill(
                            text = "متقنة",
                            color = MidadSuccess,
                            icon = Icons.Filled.CheckCircle
                        )
                        progress?.needsReview == true -> StatusPill(
                            text = "مراجعة",
                            color = MidadWarning,
                            icon = Icons.Filled.WarningAmber
                        )
                        progress?.studied == true -> StatusPill(
                            text = "مدروسة",
                            color = MidadTurquoise,
                            icon = Icons.Filled.MenuBook
                        )
                        !diagram.isQuizEligible -> StatusPill(
                            text = "قيد التحقق",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            icon = Icons.Filled.VerifiedUser
                        )
                    }
                    if (isOffline) {
                        Icon(
                            imageVector = Icons.Filled.CloudDone,
                            contentDescription = "متاحة دون إنترنت",
                            tint = MidadSuccess,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }

                // Study & Quiz buttons
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    OutlinedButton(
                        onClick = onStudyClick,
                        shape = RoundedCornerShape(10.dp),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("diagram_study_btn_${diagram.id}")
                    ) {
                        Icon(Icons.Filled.MenuBook, contentDescription = null, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(3.dp))
                        Text("دراسة", style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    }
                    Button(
                        onClick = onQuizClick,
                        enabled = diagram.isQuizEligible,
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("diagram_quiz_btn_${diagram.id}")
                    ) {
                        Icon(Icons.Filled.Quiz, contentDescription = null, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(3.dp))
                        Text("اختبار", style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
private fun StatusPill(
    text: String,
    color: Color,
    icon: androidx.compose.ui.graphics.vector.ImageVector
) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = color.copy(alpha = 0.14f)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(12.dp))
            Text(
                text = text,
                style = MaterialTheme.typography.labelSmall,
                color = color,
                maxLines = 1
            )
        }
    }
}
