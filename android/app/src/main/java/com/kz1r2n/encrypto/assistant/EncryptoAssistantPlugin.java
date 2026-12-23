package com.kz1r2n.encrypto.assistant;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.provider.Settings;
import android.text.TextUtils;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Capacitor native bridge for Encrypto's Notification Panel Assistant,
 * sensitive clipboard copying (EXTRA_IS_SENSITIVE), and Settings shortcuts.
 */
@CapacitorPlugin(
    name = "EncryptoAssistant",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class EncryptoAssistantPlugin extends Plugin {

    private static volatile EncryptoAssistantPlugin activeInstance;
    private static volatile JSObject pendingAction;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        EncryptoNotificationHelper.ensureChannel(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    /**
     * Called by MainActivity when launched or resumed via an Encrypto notification action.
     */
    public static void dispatchAction(JSObject action) {
        if (action == null) return;
        pendingAction = action;
        EncryptoAssistantPlugin plugin = activeInstance;
        if (plugin != null) {
            plugin.notifyListeners("assistantAction", action, true);
        }
    }

    @PluginMethod
    public void syncIndex(PluginCall call) {
        JSArray entries = call.getArray("entries", new JSArray());
        EncryptoIndexStore.saveIndex(getContext(), entries);
        call.resolve();
    }

    @PluginMethod
    public void clearIndex(PluginCall call) {
        EncryptoIndexStore.clearIndex(getContext());
        EncryptoNotificationHelper.cancelNotification(getContext());
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("accessibilityEnabled", isAccessibilityServiceEnabled(ctx));
        ret.put("notificationsEnabled", EncryptoNotificationHelper.canPostNotifications(ctx));
        ret.put("androidSdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject ret = new JSObject();
            ret.put("granted", EncryptoNotificationHelper.canPostNotifications(getContext()));
            call.resolve(ret);
            return;
        }

        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }

        requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", EncryptoNotificationHelper.canPostNotifications(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void openAccessibilitySettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void openAppDetailsSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        } else {
            intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void getPendingAction(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("action", pendingAction);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearPendingAction(PluginCall call) {
        pendingAction = null;
        call.resolve();
    }

    /**
     * Copies sensitive text (password) to the Android clipboard with EXTRA_IS_SENSITIVE
     * so Android 13+ hides the plaintext password in clipboard previews/overlays.
     */
    @PluginMethod
    public void copySensitive(PluginCall call) {
        String text = call.getString("text", "");
        ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard == null) {
            call.reject("Clipboard service unavailable");
            return;
        }

        ClipData clip = ClipData.newPlainText("Encrypto Password", text);
        PersistableBundle extras = new PersistableBundle();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
        } else {
            extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
        }
        clip.getDescription().setExtras(extras);
        clipboard.setPrimaryClip(clip);
        call.resolve();
    }

    @PluginMethod
    public void minimizeToPreviousApp(PluginCall call) {
        if (getActivity() != null) {
            getActivity().moveTaskToBack(true);
        }
        call.resolve();
    }

    @PluginMethod
    public void getIconTheme(PluginCall call) {
        Context ctx = getContext();
        String pkg = ctx.getPackageName();
        android.content.pm.PackageManager pm = ctx.getPackageManager();
        ComponentName lightAlias = new ComponentName(pkg, pkg + ".LauncherLight");
        int lightState = pm.getComponentEnabledSetting(lightAlias);
        boolean isLight = lightState == android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_ENABLED;

        JSObject ret = new JSObject();
        ret.put("theme", isLight ? "light" : "dark");
        call.resolve(ret);
    }

    @PluginMethod
    public void setIconTheme(PluginCall call) {
        String theme = call.getString("theme", "dark");
        boolean useLight = "light".equalsIgnoreCase(theme);

        Context ctx = getContext();
        String pkg = ctx.getPackageName();
        android.content.pm.PackageManager pm = ctx.getPackageManager();

        ComponentName darkAlias = new ComponentName(pkg, pkg + ".LauncherDark");
        ComponentName lightAlias = new ComponentName(pkg, pkg + ".LauncherLight");

        ComponentName toEnable = useLight ? lightAlias : darkAlias;
        ComponentName toDisable = useLight ? darkAlias : lightAlias;

        // Enable target alias first so Android launcher never loses the app entry
        pm.setComponentEnabledSetting(
            toEnable,
            android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
            android.content.pm.PackageManager.DONT_KILL_APP
        );
        pm.setComponentEnabledSetting(
            toDisable,
            android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            android.content.pm.PackageManager.DONT_KILL_APP
        );

        JSObject ret = new JSObject();
        ret.put("theme", useLight ? "light" : "dark");
        call.resolve(ret);
    }

    private boolean isAccessibilityServiceEnabled(Context context) {
        try {
            int enabled = Settings.Secure.getInt(context.getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, 0);
            if (enabled != 1) return false;

            String settingValue = Settings.Secure.getString(
                context.getContentResolver(),
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
            );
            if (TextUtils.isEmpty(settingValue)) return false;

            ComponentName expected = new ComponentName(context, EncryptoAccessibilityService.class);
            TextUtils.SimpleStringSplitter splitter = new TextUtils.SimpleStringSplitter(':');
            splitter.setString(settingValue);
            while (splitter.hasNext()) {
                ComponentName candidate = ComponentName.unflattenFromString(splitter.next());
                if (expected.equals(candidate)) {
                    return true;
                }
            }
        } catch (Exception ignored) {
            return false;
        }
        return false;
    }
}
