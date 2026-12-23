package app.homejam.update

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.core.app.NotificationCompat
import androidx.core.content.IntentCompat
import app.homejam.App
import app.homejam.BuildConfig
import app.homejam.MainActivity
import app.homejam.R

/** Hears from the system how the installation goes, and in the new version that it is there. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as App
        when (intent.action) {
            ANSWER -> app.update.answered(
                intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE),
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java),
            )
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                // Newer versions of Android open the app again when it was in front.
                if (app.settings.updatingTo == BuildConfig.VERSION_CODE && app.account?.inFront != true) say(app)
                app.settings.updatingTo = 0
            }
        }
    }

    /** Where the system does not open the app again, a notification leads back to it. */
    private fun say(app: App) {
        val manager = app.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, app.getString(R.string.update_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        val open = Intent(app, MainActivity::class.java)
        val notification = NotificationCompat.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(app.getString(R.string.update_done))
            .setContentText(app.getString(R.string.update_done_text, BuildConfig.VERSION_NAME))
            .setContentIntent(PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .setAutoCancel(true)
            .build()
        // Without the permission it is simply not shown.
        manager.notify(NOTIFICATION, notification)
    }

    companion object {
        const val ANSWER = "app.homejam.UPDATE_ANSWER"
        private const val CHANNEL = "updates"
        private const val NOTIFICATION = 2001

        fun hide(app: App) = app.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION)
    }
}
