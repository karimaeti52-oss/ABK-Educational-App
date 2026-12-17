package com.example.util

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.example.MainActivity
import com.example.R

object NotificationHelper {
    const val CHANNEL_ID = "midad_announcements_v2"
    private const val CHANNEL_NAME = "إعلانات وتنبيهات مداد التعليمية"
    const val TOPIC_STUDENTS_ALL = "midad_students_all"

    const val EXTRA_ANNOUNCEMENT_ID = "announcementId"
    const val EXTRA_SUBJECT_ID = "subjectId"
    const val EXTRA_OPEN_NOTIFICATIONS = "openNotifications"

    data class NotificationDeepLink(
        val announcementId: String? = null,
        val subjectId: String? = null,
        val openNotifications: Boolean = false
    )

    fun extractDeepLink(intent: Intent?): NotificationDeepLink? {
        if (intent == null) return null
        val announcementId = intent.getStringExtra(EXTRA_ANNOUNCEMENT_ID)?.trim()?.takeIf { it.isNotEmpty() }
        val subjectId = intent.getStringExtra(EXTRA_SUBJECT_ID)?.trim()?.takeIf { it.isNotEmpty() }
        val openFlag = intent.getBooleanExtra(EXTRA_OPEN_NOTIFICATIONS, false) ||
            intent.getStringExtra(EXTRA_OPEN_NOTIFICATIONS)?.equals("true", ignoreCase = true) == true
        if (announcementId == null && subjectId == null && !openFlag) return null
        return NotificationDeepLink(
            announcementId = announcementId,
            subjectId = subjectId,
            openNotifications = openFlag || subjectId == null
        )
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            runCatching {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    ?: return
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "تنبيهات الدروس الجديدة والملفات والإعلانات الفورية في منصة مداد التعليمية"
                    enableVibration(true)
                    enableLights(true)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
                manager.createNotificationChannel(channel)
            }
        }
    }

    fun hasNotificationPermission(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    fun showAnnouncementNotification(
        context: Context,
        notificationId: Int,
        title: String,
        body: String,
        announcementId: String? = null,
        subjectId: String? = null
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannel(context)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_NOTIFICATIONS, true)
            if (!announcementId.isNullOrBlank()) {
                putExtra(EXTRA_ANNOUNCEMENT_ID, announcementId)
            }
            if (!subjectId.isNullOrBlank()) {
                putExtra(EXTRA_SUBJECT_ID, subjectId)
            }
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            notificationId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val safeTitle = title.ifBlank { "إشعار جديد من مداد التعليمية" }
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_midad_notification)
            .setContentTitle(safeTitle)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        runCatching {
            NotificationManagerCompat.from(context).notify(notificationId, notification)
        }
    }
}
