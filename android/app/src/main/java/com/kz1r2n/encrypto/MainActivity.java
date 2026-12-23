package com.kz1r2n.encrypto;

import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginHandle;
import com.kz1r2n.encrypto.assistant.EncryptoAssistantPlugin;
import com.kz1r2n.encrypto.assistant.EncryptoNotificationHelper;
import ee.forgr.capacitor.social.login.GoogleProvider;
import ee.forgr.capacitor.social.login.ModifiedMainActivityForSocialLoginPlugin;
import ee.forgr.capacitor.social.login.SocialLoginPlugin;

public class MainActivity extends BridgeActivity implements ModifiedMainActivityForSocialLoginPlugin {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(EncryptoAssistantPlugin.class);
        super.onCreate(savedInstanceState);
        // Prevent screenshots & hide vault contents in Android Recents app switcher
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        );
        handleAssistantIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAssistantIntent(intent);
    }

    private void handleAssistantIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra(EncryptoNotificationHelper.EXTRA_ACTION);
        if (action == null || action.isEmpty()) return;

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

        // Clear extras so configuration changes do not replay the same action
        intent.removeExtra(EncryptoNotificationHelper.EXTRA_ACTION);
        EncryptoNotificationHelper.cancelNotification(this);
        EncryptoAssistantPlugin.dispatchAction(payload);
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
