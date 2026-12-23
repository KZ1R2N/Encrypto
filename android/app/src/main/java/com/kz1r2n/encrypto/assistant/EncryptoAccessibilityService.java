package com.kz1r2n.encrypto.assistant;

import android.accessibilityservice.AccessibilityService;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Lightweight AccessibilityService that runs alongside Google Password Manager (does NOT replace
 * Android's AutofillService). Detects foreground websites/apps and login screens so Encrypto can
 * post quiet notification panel prompts to copy a saved password or save/update credentials.
 */
public class EncryptoAccessibilityService extends AccessibilityService {

    private static final long DEBOUNCE_MS = 450L;
    private static final int MAX_DEPTH = 16;
    private static final int MAX_NODES = 180;

    private static final Map<String, String> BROWSER_URL_BAR_IDS = new HashMap<>();
    private static final Set<String> IGNORED_PACKAGES = new HashSet<>(
        Arrays.asList(
            "com.kz1r2n.encrypto",
            "com.android.systemui",
            "com.android.settings",
            "com.google.android.inputmethod.latin",
            "com.samsung.android.honeyboard",
            "com.touchtype.swiftkey",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "com.google.android.gms"
        )
    );

    static {
        BROWSER_URL_BAR_IDS.put("com.android.chrome", "com.android.chrome:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.chrome.beta", "com.chrome.beta:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.chrome.dev", "com.chrome.dev:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.chrome.canary", "com.chrome.canary:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.brave.browser", "com.brave.browser:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.microsoft.emmx", "com.microsoft.emmx:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.kiwibrowser.browser", "com.kiwibrowser.browser:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.vivaldi.browser", "com.vivaldi.browser:id/url_bar");
        BROWSER_URL_BAR_IDS.put("com.opera.browser", "com.opera.browser:id/url_field");
        BROWSER_URL_BAR_IDS.put("com.opera.mini.native", "com.opera.mini.native:id/url_field");
        BROWSER_URL_BAR_IDS.put("com.sec.android.app.sbrowser", "com.sec.android.app.sbrowser:id/location_bar_edit_text");
        BROWSER_URL_BAR_IDS.put("org.mozilla.firefox", "org.mozilla.firefox:id/mozac_browser_toolbar_url_view");
        BROWSER_URL_BAR_IDS.put("org.mozilla.fenix", "org.mozilla.fenix:id/mozac_browser_toolbar_url_view");
        BROWSER_URL_BAR_IDS.put("com.duckduckgo.mobile.android", "com.duckduckgo.mobile.android:id/omnibarTextInput");
        BROWSER_URL_BAR_IDS.put("mark.via.gp", "mark.via.gp:id/url_input");
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable inspectRunnable = this::inspectActiveWindow;
    private String lastNotificationSignature = "";

    private static final class ScanResult {
        boolean hasPasswordField = false;
        String detectedUsername = "";
        String visiblePassword = "";
        int visitedNodes = 0;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        int type = event.getEventType();
        if (
            type != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            type != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED &&
            type != AccessibilityEvent.TYPE_VIEW_FOCUSED
        ) {
            return;
        }

        CharSequence pkgSeq = event.getPackageName();
        if (pkgSeq != null && IGNORED_PACKAGES.contains(pkgSeq.toString())) {
            return;
        }

        handler.removeCallbacks(inspectRunnable);
        handler.postDelayed(inspectRunnable, DEBOUNCE_MS);
    }

    @Override
    public void onInterrupt() {
        handler.removeCallbacks(inspectRunnable);
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(inspectRunnable);
        EncryptoNotificationHelper.cancelNotification(this);
        super.onDestroy();
    }

    private void inspectActiveWindow() {
        if (!EncryptoNotificationHelper.canPostNotifications(this)) {
            return;
        }

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return;

        try {
            CharSequence pkgSeq = root.getPackageName();
            if (pkgSeq == null) return;
            String packageName = pkgSeq.toString();

            if (IGNORED_PACKAGES.contains(packageName) || isLauncherPackage(packageName)) {
                clearActiveNotification();
                return;
            }

            boolean isBrowser = BROWSER_URL_BAR_IDS.containsKey(packageName);
            String detectedDomain = "";
            String detectedUrl = "";

            if (isBrowser) {
                String rawUrl = extractBrowserUrl(root, BROWSER_URL_BAR_IDS.get(packageName));
                detectedDomain = EncryptoIndexStore.normalizeDomain(rawUrl);
                if (!detectedDomain.isEmpty()) {
                    detectedUrl = "https://" + detectedDomain;
                }
            }

            String appLabel = getAppLabel(packageName);
            String siteTitle = !detectedDomain.isEmpty() ? formatDomainAsTitle(detectedDomain) : appLabel;
            String contextKey = !detectedDomain.isEmpty() ? "web:" + detectedDomain : "app:" + packageName;

            if (EncryptoIndexStore.isDismissed(this, contextKey)) {
                clearActiveNotification();
                return;
            }

            ScanResult scan = new ScanResult();
            scanWindowFields(root, 0, scan);

            // If we're in a browser on a blank/new tab with no domain, stay silent
            if (isBrowser && detectedDomain.isEmpty()) {
                clearActiveNotification();
                return;
            }

            EncryptoIndexStore.IndexEntry matched = EncryptoIndexStore.findBestMatch(
                this,
                detectedDomain,
                isBrowser ? "" : appLabel,
                isBrowser ? "" : packageName
            );

            if (matched != null) {
                String sig = "copy:" + matched.id + ":" + scan.hasPasswordField + ":" + scan.detectedUsername;
                if (!sig.equals(lastNotificationSignature)) {
                    lastNotificationSignature = sig;
                    EncryptoNotificationHelper.showCopyNotification(
                        this,
                        matched,
                        siteTitle,
                        detectedUrl,
                        scan.detectedUsername,
                        scan.hasPasswordField,
                        contextKey
                    );
                }
                return;
            }

            if (scan.hasPasswordField && !siteTitle.isEmpty()) {
                String sig = "save:" + contextKey + ":" + scan.detectedUsername + ":" + (!scan.visiblePassword.isEmpty());
                if (!sig.equals(lastNotificationSignature)) {
                    lastNotificationSignature = sig;
                    EncryptoNotificationHelper.showSaveNotification(
                        this,
                        siteTitle,
                        detectedUrl,
                        scan.detectedUsername,
                        scan.visiblePassword,
                        contextKey
                    );
                }
                return;
            }

            clearActiveNotification();
        } finally {
            root.recycle();
        }
    }

    private void clearActiveNotification() {
        if (!lastNotificationSignature.isEmpty()) {
            lastNotificationSignature = "";
            EncryptoNotificationHelper.cancelNotification(this);
        }
    }

    private String extractBrowserUrl(AccessibilityNodeInfo root, String viewId) {
        if (viewId == null || viewId.isEmpty()) return "";
        List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByViewId(viewId);
        if (nodes == null || nodes.isEmpty()) return "";

        String found = "";
        for (AccessibilityNodeInfo node : nodes) {
            if (node == null) continue;
            if (found.isEmpty() && node.getText() != null) {
                found = node.getText().toString().trim();
            }
            node.recycle();
        }
        return found;
    }

    private void scanWindowFields(AccessibilityNodeInfo node, int depth, ScanResult scan) {
        if (node == null || depth > MAX_DEPTH || scan.visitedNodes >= MAX_NODES) return;
        scan.visitedNodes += 1;

        if (node.isEditable()) {
            boolean isPwd = isPasswordNode(node);
            if (isPwd) {
                scan.hasPasswordField = true;
                String candidatePwd = readRealNodeText(node);
                if (!candidatePwd.isEmpty() && !isMaskedBullets(candidatePwd) && isVisiblePasswordInputType(node)) {
                    scan.visiblePassword = candidatePwd;
                }
            } else if (scan.detectedUsername.isEmpty() && looksLikeUsernameField(node)) {
                String candidateUser = readRealNodeText(node);
                if (!candidateUser.isEmpty() && candidateUser.length() <= 120) {
                    scan.detectedUsername = candidateUser;
                }
            }
        }

        int childCount = node.getChildCount();
        for (int i = 0; i < childCount && scan.visitedNodes < MAX_NODES; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null) {
                scanWindowFields(child, depth + 1, scan);
                child.recycle();
            }
        }
    }

    private boolean isPasswordNode(AccessibilityNodeInfo node) {
        if (node.isPassword()) return true;
        int inputType = node.getInputType();
        int variation = inputType & InputType.TYPE_MASK_VARIATION;
        int clazz = inputType & InputType.TYPE_MASK_CLASS;
        if (clazz == InputType.TYPE_CLASS_TEXT) {
            if (
                variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            ) {
                return true;
            }
        }
        if (clazz == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD) {
            return true;
        }
        String hint = getHintOrDesc(node);
        return hint.contains("password") || hint.contains("passcode");
    }

    private boolean isVisiblePasswordInputType(AccessibilityNodeInfo node) {
        int inputType = node.getInputType();
        int variation = inputType & InputType.TYPE_MASK_VARIATION;
        return variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD;
    }

    private boolean looksLikeUsernameField(AccessibilityNodeInfo node) {
        String id = node.getViewIdResourceName() != null
            ? node.getViewIdResourceName().toLowerCase(Locale.US)
            : "";
        // Never treat browser address bar as username
        if (id.contains("url_bar") || id.contains("url_field") || id.contains("omnibar") || id.contains("search")) {
            return false;
        }
        int inputType = node.getInputType();
        int variation = inputType & InputType.TYPE_MASK_VARIATION;
        if (
            variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS
        ) {
            return true;
        }
        String meta = (id + " " + getHintOrDesc(node)).toLowerCase(Locale.US);
        return (
            meta.contains("email") ||
            meta.contains("user") ||
            meta.contains("login") ||
            meta.contains("account") ||
            meta.contains("phone") ||
            meta.contains("identifier")
        );
    }

    private String getHintOrDesc(AccessibilityNodeInfo node) {
        StringBuilder sb = new StringBuilder();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.getHintText() != null) {
            sb.append(node.getHintText().toString().toLowerCase(Locale.US)).append(' ');
        }
        if (node.getContentDescription() != null) {
            sb.append(node.getContentDescription().toString().toLowerCase(Locale.US));
        }
        return sb.toString();
    }

    private String readRealNodeText(AccessibilityNodeInfo node) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.isShowingHintText()) {
            return "";
        }
        CharSequence text = node.getText();
        if (text == null) return "";
        String value = text.toString().trim();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.getHintText() != null) {
            if (value.equals(node.getHintText().toString().trim())) {
                return "";
            }
        }
        return value;
    }

    private boolean isMaskedBullets(String text) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c != '•' && c != '*' && c != '●' && c != '·') {
                return false;
            }
        }
        return true;
    }

    private boolean isLauncherPackage(String packageName) {
        String lower = packageName.toLowerCase(Locale.US);
        return lower.contains("launcher") || lower.contains("trebuchet") || lower.contains("home");
    }

    private String getAppLabel(String packageName) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(packageName, 0);
            CharSequence label = pm.getApplicationLabel(info);
            return label != null ? label.toString().trim() : packageName;
        } catch (Exception e) {
            return packageName;
        }
    }

    private String formatDomainAsTitle(String domain) {
        String core = EncryptoIndexStore.extractCoreBrand(domain);
        if (core.isEmpty()) return domain;
        return core.substring(0, 1).toUpperCase(Locale.US) + core.substring(1);
    }
}
