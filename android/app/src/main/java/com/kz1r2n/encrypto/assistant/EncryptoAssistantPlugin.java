package com.kz1r2n.encrypto.assistant;

import android.Manifest;
import android.app.Activity;
import android.app.StatusBarManager;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.provider.Settings;
import android.service.autofill.Dataset;
import android.view.autofill.AutofillId;
import android.view.autofill.AutofillManager;
import android.view.autofill.AutofillValue;
import android.widget.RemoteViews;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.kz1r2n.encrypto.R;

/**
 * Play Protect–safe Capacitor native bridge for:
 * - Official Android AutofillService (fill + auto-save/update real passwords & site URLs)
 * - Quick Settings Tile ("Encrypto") + Android 13+ 1-tap Add Tile prompt
 * - Sensitive clipboard copying (EXTRA_IS_SENSITIVE)
 * - Dynamic Nothing-inspired Dark / Light launcher icon switching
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
    private static volatile AutofillId activeAutofillUsernameId;
    private static volatile AutofillId activeAutofillPasswordId;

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

    public static void setActiveAutofillTarget(AutofillId usernameId, AutofillId passwordId) {
        activeAutofillUsernameId = usernameId;
        activeAutofillPasswordId = passwordId;
    }

    public static void clearActiveAutofillTarget() {
        activeAutofillUsernameId = null;
        activeAutofillPasswordId = null;
    }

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
        clearActiveAutofillTarget();
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context ctx = getContext();
        boolean autofillSupported = false;
        boolean autofillEnabled = false;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AutofillManager afm = ctx.getSystemService(AutofillManager.class);
            if (afm != null) {
                autofillSupported = afm.isAutofillSupported();
                autofillEnabled = afm.hasEnabledAutofillServices();
            }
        }

        JSObject ret = new JSObject();
        ret.put("autofillSupported", autofillSupported);
        ret.put("autofillEnabled", autofillEnabled);
        ret.put("notificationsEnabled", EncryptoNotificationHelper.canPostNotifications(ctx));
        ret.put("canRequestAddTile", Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU);
        ret.put("androidSdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void openAutofillSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getContext().startActivity(intent);
                call.resolve();
                return;
            } catch (Exception ignored) {
                // Fall back to general settings below
            }
        }
        Intent fallback = new Intent(Settings.ACTION_SETTINGS);
        fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(fallback);
        call.resolve();
    }

    @PluginMethod
    public void requestAddQuickTile(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            StatusBarManager sbm = getContext().getSystemService(StatusBarManager.class);
            if (sbm != null) {
                ComponentName tileComponent = new ComponentName(getContext(), EncryptoTileService.class);
                Icon icon = Icon.createWithResource(getContext(), R.drawable.ic_stat_encrypto);
                sbm.requestAddTileService(
                    tileComponent,
                    "Encrypto",
                    icon,
                    getContext().getMainExecutor(),
                    resultCode -> {
                        JSObject ret = new JSObject();
                        ret.put("resultCode", resultCode);
                        ret.put("added", resultCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED ||
                            resultCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED);
                        call.resolve(ret);
                    }
                );
                return;
            }
        }
        JSObject ret = new JSObject();
        ret.put("added", false);
        ret.put("manualRequired", true);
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
    public void completeAutofill(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getActivity() == null) {
            call.reject("Autofill is not active");
            return;
        }
        AutofillId usernameId = activeAutofillUsernameId;
        AutofillId passwordId = activeAutofillPasswordId;
        clearActiveAutofillTarget();

        if (usernameId == null && passwordId == null) {
            call.reject("No active autofill fields");
            return;
        }

        String username = call.getString("username", "");
        String password = call.getString("password", "");
        String title = call.getString("title", "Encrypto");

        RemoteViews presentation = new RemoteViews(getContext().getPackageName(), R.layout.item_autofill_suggestion);
        presentation.setTextViewText(R.id.autofill_title, title);
        presentation.setTextViewText(R.id.autofill_subtitle, username);

        Dataset.Builder builder = new Dataset.Builder(presentation);
        if (usernameId != null && username != null && !username.isEmpty()) {
            builder.setValue(usernameId, AutofillValue.forText(username));
        }
        if (passwordId != null && password != null && !password.isEmpty()) {
            builder.setValue(passwordId, AutofillValue.forText(password));
        }

        Intent replyIntent = new Intent();
        replyIntent.putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, builder.build());

        Activity activity = getActivity();
        activity.setResult(Activity.RESULT_OK, replyIntent);
        call.resolve();
        activity.finish();
    }

    @PluginMethod
    public void cancelAutofill(PluginCall call) {
        clearActiveAutofillTarget();
        if (getActivity() != null) {
            getActivity().setResult(Activity.RESULT_CANCELED);
            getActivity().finish();
        }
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
        PackageManager pm = ctx.getPackageManager();
        ComponentName lightAlias = new ComponentName(pkg, pkg + ".LauncherLight");
        int lightState = pm.getComponentEnabledSetting(lightAlias);
        boolean isLight = lightState == PackageManager.COMPONENT_ENABLED_STATE_ENABLED;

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
        PackageManager pm = ctx.getPackageManager();

        ComponentName darkAlias = new ComponentName(pkg, pkg + ".LauncherDark");
        ComponentName lightAlias = new ComponentName(pkg, pkg + ".LauncherLight");

        ComponentName toEnable = useLight ? lightAlias : darkAlias;
        ComponentName toDisable = useLight ? darkAlias : lightAlias;

        pm.setComponentEnabledSetting(
            toEnable,
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
            PackageManager.DONT_KILL_APP
        );
        pm.setComponentEnabledSetting(
            toDisable,
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP
        );

        JSObject ret = new JSObject();
        ret.put("theme", useLight ? "light" : "dark");
        call.resolve(ret);
    }
}
