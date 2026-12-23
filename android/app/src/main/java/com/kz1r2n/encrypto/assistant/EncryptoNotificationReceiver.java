package com.kz1r2n.encrypto.assistant;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Handles tapping "Dismiss" on an Encrypto notification silently without launching the app.
 */
public class EncryptoNotificationReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        if (EncryptoNotificationHelper.ACTION_DISMISS.equals(intent.getAction())) {
            String contextKey = intent.getStringExtra(EncryptoNotificationHelper.EXTRA_CONTEXT_KEY);
            if (contextKey != null && !contextKey.isEmpty()) {
                EncryptoIndexStore.dismissContext(context, contextKey);
            }
            EncryptoNotificationHelper.cancelNotification(context);
        }
    }
}
