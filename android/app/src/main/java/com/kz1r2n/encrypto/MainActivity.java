package com.kz1r2n.encrypto;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.WindowManager;
import android.view.autofill.AutofillId;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginHandle;
import com.kz1r2n.encrypto.assistant.EncryptoAssistantPlugin;
import com.kz1r2n.encrypto.assistant.EncryptoAutofillService;
import com.kz1r2n.encrypto.assistant.EncryptoIndexStore;
import com.kz1r2n.encrypto.assistant.EncryptoNotificationHelper;
import ee.forgr.capacitor.social.login.GoogleProvider;
import ee.forgr.capacitor.social.login.ModifiedMainActivityForSocialLoginPlugin;
import ee.forgr.capacitor.social.login.SocialLoginPlugin;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity implements ModifiedMainActivityForSocialLoginPlugin {

    private static final Pattern URL_PATTERN = Pattern.compile("https?://[^\\s]+", Pattern.CASE_INSENSITIVE);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(EncryptoAssistantPlugin.class);
        super.onCreate(savedInstanceState);
        // Prevent screenshots & hide vault contents in Android Recents app switcher
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        );
        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;

        // 1. Handle Share -> Encrypto (from Chrome or any browser/app)
        if (Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())) {
            String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
            String sharedSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            String url = extractFirstUrl(sharedText);
            String domain = EncryptoIndexStore.normalizeDomain(url);
            String title = sharedSubject != null && !sharedSubject.trim().isEmpty()
                ? sharedSubject.trim()
                : formatDomainTitle(domain);

            JSObject payload = new JSObject();
            payload.put("action", "quick_share");
            payload.put("title", title);
            payload.put("url", url);
            payload.put("domain", domain);
            payload.put("returnAfter", true);

            intent.setAction(Intent.ACTION_MAIN);
            EncryptoAssistantPlugin.dispatchAction(payload);
            return;
        }

        // 2. Handle Autofill, Quick Settings Tile, or Save/Update actions
        String action = intent.getStringExtra(EncryptoNotificationHelper.EXTRA_ACTION);
        if (action == null || action.isEmpty()) return;

        if (EncryptoAutofillService.ACTION_AUTOFILL_SELECT.equals(action) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AutofillId usernameId = getParcelableExtraCompat(
                intent,
                EncryptoAutofillService.EXTRA_AUTOFILL_USERNAME_ID,
                AutofillId.class
            );
            AutofillId passwordId = getParcelableExtraCompat(
                intent,
                EncryptoAutofillService.EXTRA_AUTOFILL_PASSWORD_ID,
                AutofillId.class
            );
            EncryptoAssistantPlugin.setActiveAutofillTarget(usernameId, passwordId);
        } else {
            EncryptoAssistantPlugin.clearActiveAutofillTarget();
        }

        JSObject payload = new JSObject();
        payload.put("action", action);
        payload.put("itemId", intent.getStringExtra(EncryptoNotificationHelper.EXTRA_ITEM_ID));
        payload.put("title", intent.getStringExtra(EncryptoNotificationHelper.EXTRA_TITLE));
        payload.put("url", intent.getStringExtra(EncryptoNotificationHelper.EXTRA_URL));
        payload.put("username", intent.getStringExtra(EncryptoNotificationHelper.EXTRA_USERNAME));
        payload.put("password", intent.getStringExtra(EncryptoNotificationHelper.EXTRA_PASSWORD));
        payload.put(
            "returnAfter",
            intent.getBooleanExtra(EncryptoNotificationHelper.EXTRA_RETURN_AFTER, false)
        );

        intent.removeExtra(EncryptoNotificationHelper.EXTRA_ACTION);
        EncryptoNotificationHelper.cancelNotification(this);
        EncryptoAssistantPlugin.dispatchAction(payload);
    }

    @SuppressWarnings("deprecation")
    private <T> T getParcelableExtraCompat(Intent intent, String key, Class<T> clazz) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(key, clazz);
        }
        Object raw = intent.getParcelableExtra(key);
        return clazz.isInstance(raw) ? clazz.cast(raw) : null;
    }

    private String extractFirstUrl(String text) {
        if (text == null) return "";
        Matcher m = URL_PATTERN.matcher(text);
        if (m.find()) {
            return m.group().trim();
        }
        String trimmed = text.trim();
        String domain = EncryptoIndexStore.normalizeDomain(trimmed);
        return domain.isEmpty() ? "" : "https://" + domain;
    }

    private String formatDomainTitle(String domain) {
        String core = EncryptoIndexStore.extractCoreBrand(domain);
        if (core.isEmpty()) return "Website Login";
        return core.substring(0, 1).toUpperCase(Locale.US) + core.substring(1);
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        if (
            requestCode >= GoogleProvider.REQUEST_AUTHORIZE_GOOGLE_MIN &&
            requestCode < GoogleProvider.REQUEST_AUTHORIZE_GOOGLE_MAX
        ) {
            PluginHandle pluginHandle = getBridge().getPlugin("SocialLogin");
            if (pluginHandle == null) {
                Log.i("Encrypto", "SocialLogin plugin handle not found");
                return;
            }
            Plugin plugin = pluginHandle.getInstance();
            if (!(plugin instanceof SocialLoginPlugin)) {
                Log.i("Encrypto", "SocialLogin plugin instance mismatch");
                return;
            }
            ((SocialLoginPlugin) plugin).handleGoogleLoginIntent(requestCode, data);
        }
    }

    @Override
    public void IHaveModifiedTheMainActivityForTheUseWithSocialLoginPlugin() {}
}
