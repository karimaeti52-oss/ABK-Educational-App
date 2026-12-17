package com.example.notifications

import com.example.BuildConfig
import com.example.data.repository.StudentRepository
import com.example.ui.resolveAbkFirestore
import com.example.util.NotificationHelper
import com.example.util.ReadAnnouncementsLocalStore
import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class MidadMessagingService : FirebaseMessagingService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        val cleanToken = token.trim()
        if (cleanToken.length < 10) return

        runCatching {
            FirebaseMessaging.getInstance().subscribeToTopic(NotificationHelper.TOPIC_STUDENTS_ALL)
        }

        val currentUser = runCatching { Firebase.auth.currentUser }.getOrNull() ?: return
        val db = runCatching { resolveAbkFirestore(application) }.getOrNull() ?: return
        serviceScope.launch {
            StudentRepository(db).saveFcmToken(
                userId = currentUser.uid,
                token = cleanToken,
                appVersion = BuildConfig.VERSION_NAME,
                topics = listOf(NotificationHelper.TOPIC_STUDENTS_ALL)
            )
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        val announcementId = data[NotificationHelper.EXTRA_ANNOUNCEMENT_ID]?.trim()?.takeIf { it.isNotEmpty() }
            ?: message.messageId?.trim()?.takeIf { it.isNotEmpty() }
        val subjectId = data[NotificationHelper.EXTRA_SUBJECT_ID]?.trim()?.takeIf { it.isNotEmpty() }
        val title = data["title"]?.trim()?.takeIf { it.isNotEmpty() }
            ?: message.notification?.title?.trim()?.takeIf { it.isNotEmpty() }
            ?: "تنبيه جديد من مداد التعليمية"
        val body = data["body"]?.trim()?.takeIf { it.isNotEmpty() }
            ?: message.notification?.body?.trim()
            ?: ""

        if (title.isBlank() && body.isBlank()) return

        val uid = runCatching { Firebase.auth.currentUser?.uid }.getOrNull().orEmpty()
        val localStore = ReadAnnouncementsLocalStore(applicationContext)
        val notifKey = announcementId ?: "${title.hashCode()}_${body.hashCode()}"

        serviceScope.launch {
            val readIds = if (uid.isNotBlank()) localStore.getReadIdsSnapshot(uid) else emptySet()
            val alreadyShown = localStore.wasNotificationShown(uid, notifKey)
            if (announcementId != null && announcementId in readIds) return@launch
            if (alreadyShown) return@launch

            localStore.markNotificationShown(uid, notifKey)
            NotificationHelper.showAnnouncementNotification(
                context = applicationContext,
                notificationId = notifKey.hashCode(),
                title = title,
                body = body,
                announcementId = announcementId,
                subjectId = subjectId
            )
        }
    }
}
