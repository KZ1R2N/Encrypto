package com.kz1r2n.encrypto.assistant;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.kz1r2n.encrypto.MainActivity;
import com.kz1r2n.encrypto.R;

/**
 * Displays quiet, password-safe notification panel prompts for copying or saving passwords
 * alongside Google Password Manager. Passwords are NEVER shown in notifications.
 */
public final class EncryptoNotificationHelper {

    public static final String CHANNEL_ID = "encrypto_assistant";
    public static final int NOTIFICATION_ID = 4201;

    public static final String EXTRA_ACTION = "encrypto_action";
    public static final String EXTRA_ITEM_ID = "encrypto_item_id";
    public static final String EXTRA_TITLE = "encrypto_title";
    public static final String EXTRA_URL = "encrypto_url";
    public static final String EXTRA_USERNAME = "encrypto_username";
    public static final String EXTRA_PASSWORD = "encrypto_password";
    public static final String EXTRA_RETURN_AFTER = "encrypto_return_after";
    public static final String EXTRA_CONTEXT_KEY = "encrypto_context_key";

    public static final String ACTION_QUICK_COPY = "quick_copy";
    public static final String ACTION_QUICK_SAVE = "quick_save";
    public static final String ACTION_QUICK_GENERATE_SAVE = "quick_generate_save";
    public static final String ACTION_DISMISS = "com.kz1r2n.encrypto.ACTION_DISMISS_ASSISTANT";

    private EncryptoNotificationHelper() {}

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            if (manager == null) return;

            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Encrypto Password Assistant",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription(
                "Quietly offers to copy or save passwords from the notification panel while keeping Google Password Manager active."
            );
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }
    }

    public static boolean canPostNotifications(Context context) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            return false;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return (
                ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
            );
        }
        return true;
    }

    public static void showCopyNotification(
        Context context,
        EncryptoIndexStore.IndexEntry entry,
        String siteTitle,
        String siteUrl,
        String detectedUsername,
        boolean hasPasswordField,
        String contextKey
    ) {
        if (!canPostNotifications(context)) return;
        ensureChannel(context);

        Intent copyIntent = new Intent(context, MainActivity.class);
        copyIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        copyIntent.putExtra(EXTRA_ACTION, ACTION_QUICK_COPY);
        copyIntent.putExtra(EXTRA_ITEM_ID, entry.id);
        copyIntent.putExtra(EXTRA_TITLE, entry.title);
        copyIntent.putExtra(EXTRA_RETURN_AFTER, true);

        PendingIntent copyPendingIntent = PendingIntent.getActivity(
            context,
            101,
            copyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String subtitle = entry.username != null && !entry.username.isEmpty()
            ? "Tap to verify & copy password for " + entry.username
            : "Tap to verify & copy password (hidden)";

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_encrypto)
            .setColor(0xFF6366F1)
            .setContentTitle("Encrypto • " + (entry.title.isEmpty() ? siteTitle : entry.title))
            .setContentText(subtitle)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setSilent(true)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(copyPendingIntent)
            .addAction(0, "Copy Password", copyPendingIntent);

        if (hasPasswordField) {
            Intent updateIntent = new Intent(context, MainActivity.class);
            updateIntent.setFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP
            );
            updateIntent.putExtra(EXTRA_ACTION, ACTION_QUICK_SAVE);
            updateIntent.putExtra(EXTRA_ITEM_ID, entry.id);
            updateIntent.putExtra(EXTRA_TITLE, entry.title.isEmpty() ? siteTitle : entry.title);
            updateIntent.putExtra(EXTRA_URL, !entry.url.isEmpty() ? entry.url : siteUrl);
            updateIntent.putExtra(
                EXTRA_USERNAME,
                detectedUsername != null && !detectedUsername.isEmpty() ? detectedUsername : entry.username
            );
            updateIntent.putExtra(EXTRA_RETURN_AFTER, false);

            PendingIntent updatePendingIntent = PendingIntent.getActivity(
                context,
                102,
                updateIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            builder.addAction(0, "Update", updatePendingIntent);
        }

        builder.addAction(0, "Dismiss", buildDismissPendingIntent(context, contextKey));

        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // Permission revoked concurrently
        }
    }

    public static void showSaveNotification(
        Context context,
        String siteTitle,
        String siteUrl,
        String detectedUsername,
        String visiblePassword,
        String contextKey
    ) {
        if (!canPostNotifications(context)) return;
        ensureChannel(context);

        Intent saveIntent = new Intent(context, MainActivity.class);
        saveIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        saveIntent.putExtra(EXTRA_ACTION, ACTION_QUICK_SAVE);
        saveIntent.putExtra(EXTRA_TITLE, siteTitle);
        saveIntent.putExtra(EXTRA_URL, siteUrl);
        saveIntent.putExtra(EXTRA_USERNAME, detectedUsername != null ? detectedUsername : "");
        if (visiblePassword != null && !visiblePassword.isEmpty()) {
            saveIntent.putExtra(EXTRA_PASSWORD, visiblePassword);
        }
        saveIntent.putExtra(EXTRA_RETURN_AFTER, false);

        PendingIntent savePendingIntent = PendingIntent.getActivity(
            context,
            201,
            saveIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent generateIntent = new Intent(context, MainActivity.class);
        generateIntent.setFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP
        );
        generateIntent.putExtra(EXTRA_ACTION, ACTION_QUICK_GENERATE_SAVE);
        generateIntent.putExtra(EXTRA_TITLE, siteTitle);
        generateIntent.putExtra(EXTRA_URL, siteUrl);
        generateIntent.putExtra(EXTRA_USERNAME, detectedUsername != null ? detectedUsername : "");
        generateIntent.putExtra(EXTRA_RETURN_AFTER, true);

        PendingIntent generatePendingIntent = PendingIntent.getActivity(
            context,
            202,
            generateIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String subtitle = detectedUsername != null && !detectedUsername.isEmpty()
            ? siteTitle + " (" + detectedUsername + ")"
            : "Detected login on " + siteTitle;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_encrypto)
            .setColor(0xFF10B981)
            .setContentTitle("Save password to Encrypto?")
            .setContentText(subtitle)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setSilent(true)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(savePendingIntent)
            .addAction(0, "Save", savePendingIntent)
            .addAction(0, "Generate & Save", generatePendingIntent)
            .addAction(0, "Dismiss", buildDismissPendingIntent(context, contextKey));

        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // Permission revoked concurrently
        }
    }

    public static void cancelNotification(Context context) {
        NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID);
    }

    private static PendingIntent buildDismissPendingIntent(Context context, String contextKey) {
        Intent dismissIntent = new Intent(context, EncryptoNotificationReceiver.class);
        dismissIntent.setAction(ACTION_DISMISS);
        dismissIntent.putExtra(EXTRA_CONTEXT_KEY, contextKey != null ? contextKey : "");
        return PendingIntent.getBroadcast(
            context,
            301,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }
}
