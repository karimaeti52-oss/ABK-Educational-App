package com.example

import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import com.example.util.NotificationHelper
import com.example.util.ReadAnnouncementsLocalStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NotificationsAndPushTest {

    @Test
    fun `extractDeepLink handles both direct notification intent and FCM background data extras`() {
        val emptyIntent = Intent()
        assertNull(NotificationHelper.extractDeepLink(emptyIntent))

        val localIntent = Intent().apply {
            putExtra(NotificationHelper.EXTRA_ANNOUNCEMENT_ID, "ann_123")
            putExtra(NotificationHelper.EXTRA_SUBJECT_ID, "subj_math")
            putExtra(NotificationHelper.EXTRA_OPEN_NOTIFICATIONS, true)
        }
        val localDeepLink = NotificationHelper.extractDeepLink(localIntent)
        assertEquals("ann_123", localDeepLink?.announcementId)
        assertEquals("subj_math", localDeepLink?.subjectId)
        assertTrue(localDeepLink?.openNotifications == true)

        // FCM delivers notification data map entries as String extras when app is backgrounded or killed
        val fcmKilledIntent = Intent().apply {
            putExtra("announcementId", "ann_bg_99")
            putExtra("subjectId", "subj_chem")
            putExtra("openNotifications", "true")
        }
        val fcmDeepLink = NotificationHelper.extractDeepLink(fcmKilledIntent)
        assertEquals("ann_bg_99", fcmDeepLink?.announcementId)
        assertEquals("subj_chem", fcmDeepLink?.subjectId)
        assertTrue(fcmDeepLink?.openNotifications == true)
    }

    @Test
    fun `ReadAnnouncementsLocalStore persists read IDs and shown notification dedup state per user`() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<android.app.Application>()
        val store = ReadAnnouncementsLocalStore(context)
        val uidA = "user_read_test_a_${System.nanoTime()}"
        val uidB = "user_read_test_b_${System.nanoTime()}"

        assertEquals(emptySet<String>(), store.observeReadIds(uidA).first())

        store.markRead(uidA, listOf("ann_1", "ann_2", "ann_3"))
        assertEquals(setOf("ann_1", "ann_2", "ann_3"), store.observeReadIds(uidA).first())
        assertEquals(emptySet<String>(), store.observeReadIds(uidB).first())

        assertFalse(store.wasNotificationShown(uidA, "ann_1"))
        store.markNotificationShown(uidA, "ann_1")
        assertTrue(store.wasNotificationShown(uidA, "ann_1"))
        assertFalse(store.wasNotificationShown(uidA, "ann_2"))
    }
}
