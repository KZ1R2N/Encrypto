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
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Lightweight AccessibilityService that runs alongside Google Password Manager (does NOT replace
 * Android's AutofillService). Detects websites, native apps, and Google Account / Gmail / WebView
 * password entry or password change screens, posting notification panel prompts to copy, save, or
 * update passwords.
 */
public class EncryptoAccessibilityService extends AccessibilityService {

    private static final long DEBOUNCE_MS = 320L;
    private static final long STICKY_SAVE_WINDOW_MS = 90_000L; // Keep Save/Update prompt visible for 90s after password entry
    private static final long PASSWORD_EVENT_WINDOW_MS = 12_000L;
    private static final int MAX_DEPTH = 42;
    private static final int MAX_NODES = 700;

    private static final Pattern EMAIL_PATTERN = Pattern.compile(
        "[a-zA-Z0-9._%+\\-]+@[a-zA-Z0-9.\\-]+\\.[a-zA-Z]{2,}"
    );

    private static final Map<String, String> BROWSER_URL_BAR_IDS = new HashMap<>();
    // Note: Do NOT ignore com.google.android.gms or com.android.settings — Gmail / Google Account
    // password change screens run inside com.google.android.gms or embedded Settings WebViews!
    private static final Set<String> IGNORED_PACKAGES = new HashSet<>(
        Arrays.asList(
            "com.kz1r2n.encrypto",
            "com.android.systemui",
            "com.google.android.inputmethod.latin",
            "com.samsung.android.honeyboard",
            "com.touchtype.swiftkey",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller"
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
    private String lastBrowserPackage = "";
    private String lastKnownBrowserDomain = "";
    private long lastPasswordEventAtMs = 0L;
    private String lastPasswordEventPackage = "";
    private boolean lastPasswordEventWasChange = false;
    private String lastVisiblePasswordFromEvent = "";
    private long stickySaveUntilMs = 0L;

    private static final class ScanResult {
        int passwordFieldCount = 0;
        boolean hasPasswordChangeCue = false;
        boolean mentionsGoogleAccount = false;
        String detectedUsername = "";
        String detectedEmailInPage = "";
        String visiblePassword = "";
        String embeddedUrlDomain = "";
        int visitedNodes = 0;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        int type = event.getEventType();
        if (
            type != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            type != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED &&
            type != AccessibilityEvent.TYPE_VIEW_FOCUSED &&
            type != AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED &&
            type != AccessibilityEvent.TYPE_VIEW_CLICKED
        ) {
            return;
        }

        CharSequence pkgSeq = event.getPackageName();
        String pkg = pkgSeq != null ? pkgSeq.toString() : "";
        if (IGNORED_PACKAGES.contains(pkg)) {
            if ("com.kz1r2n.encrypto".equals(pkg)) {
                // User opened Encrypto — clear sticky save timer
                stickySaveUntilMs = 0L;
            }
            return;
        }

        // Direct event-level password detection (works instantly even inside deep Chrome/Gmail WebViews!)
        boolean eventIsPassword = event.isPassword();
        AccessibilityNodeInfo source = null;
        try {
            source = event.getSource();
            if (source != null) {
                if (isPasswordNode(source)) {
                    eventIsPassword = true;
                }
                String meta = getAllNodeMeta(source);
                if (isPasswordChangeCueText(meta)) {
                    lastPasswordEventWasChange = true;
                }
                if (eventIsPassword) {
                    String candidatePwd = readRealNodeText(source);
                    if (!candidatePwd.isEmpty() && !isMaskedBullets(candidatePwd) && isVisiblePasswordInputType(source)) {
                        lastVisiblePasswordFromEvent = candidatePwd;
                    }
                }
            }
        } catch (Exception ignored) {
            // Safe fallback
        } finally {
            if (source != null) {
                source.recycle();
            }
        }

        if (eventIsPassword) {
            lastPasswordEventAtMs = System.currentTimeMillis();
            lastPasswordEventPackage = pkg;
            if (type == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED) {
                // Check event text too if password field is currently unmasked
                if (event.getText() != null && !event.getText().isEmpty()) {
                    String txt = event.getText().get(0).toString().trim();
                    if (!txt.isEmpty() && !isMaskedBullets(txt) && txt.length() >= 4) {
                        // Only capture if source was visible-password; otherwise leave empty
                    }
                }
            }
        }

        handler.removeCallbacks(inspectRunnable);
        handler.postDelayed(inspectRunnable, eventIsPassword ? 150L : DEBOUNCE_MS);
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

        AccessibilityNodeInfo root = findBestApplicationRoot();
        if (root == null) return;

        try {
            CharSequence pkgSeq = root.getPackageName();
            if (pkgSeq == null) return;
            String packageName = pkgSeq.toString();

            if (IGNORED_PACKAGES.contains(packageName) || isLauncherPackage(packageName)) {
                clearNonStickyNotification();
                return;
            }

            boolean isBrowser = BROWSER_URL_BAR_IDS.containsKey(packageName);
            String detectedDomain = "";
            String detectedUrl = "";

            if (isBrowser) {
                String rawUrl = extractBrowserUrl(root, BROWSER_URL_BAR_IDS.get(packageName));
                detectedDomain = EncryptoIndexStore.normalizeDomain(rawUrl);
                if (!detectedDomain.isEmpty()) {
                    lastBrowserPackage = packageName;
                    lastKnownBrowserDomain = detectedDomain;
                } else if (packageName.equals(lastBrowserPackage) && !lastKnownBrowserDomain.isEmpty()) {
                    // Chrome hides the URL bar while scrolling — preserve last known tab domain!
                    detectedDomain = lastKnownBrowserDomain;
                }
            } else {
                lastBrowserPackage = "";
                lastKnownBrowserDomain = "";
            }

            ScanResult scan = new ScanResult();
            scanWindowFields(root, 0, scan);

            // Also honor direct event-level password detection from the last 12 seconds
            boolean recentPasswordEvent =
                (System.currentTimeMillis() - lastPasswordEventAtMs) < PASSWORD_EVENT_WINDOW_MS &&
                packageName.equals(lastPasswordEventPackage);
            boolean hasPasswordField = scan.passwordFieldCount > 0 || recentPasswordEvent;
            boolean isPasswordChange =
                scan.passwordFieldCount >= 2 ||
                scan.hasPasswordChangeCue ||
                (recentPasswordEvent && lastPasswordEventWasChange);

            // Fallback domain from embedded WebView / URL text (e.g., myaccount.google.com)
            if (detectedDomain.isEmpty() && !scan.embeddedUrlDomain.isEmpty()) {
                detectedDomain = scan.embeddedUrlDomain;
            }

            // Detect Google Account / Gmail password management running in Play Services, Settings, or Gmail
            boolean isGoogleAccountContext =
                "com.google.android.gms".equals(packageName) ||
                "com.google.android.gm".equals(packageName) ||
                scan.mentionsGoogleAccount ||
                detectedDomain.endsWith("google.com");

            // Ignore generic Android Settings screens unless a password/Google account flow is actually active
            if ("com.android.settings".equals(packageName) && !hasPasswordField && !scan.mentionsGoogleAccount) {
                clearNonStickyNotification();
                return;
            }
            if ("com.google.android.gms".equals(packageName) && !hasPasswordField) {
                clearNonStickyNotification();
                return;
            }

            String appLabel = getAppLabel(packageName);
            String siteTitle;
            if (isGoogleAccountContext && (detectedDomain.isEmpty() || detectedDomain.contains("google.com"))) {
                siteTitle = "Google / Gmail";
                if (detectedDomain.isEmpty()) {
                    detectedDomain = "accounts.google.com";
                }
            } else if (!detectedDomain.isEmpty()) {
                siteTitle = formatDomainAsTitle(detectedDomain);
            } else {
                siteTitle = appLabel;
            }

            if (!detectedDomain.isEmpty()) {
                detectedUrl = "https://" + detectedDomain;
            }

            // If in a browser with no domain AND no password field, do not disturb
            if (isBrowser && detectedDomain.isEmpty() && !hasPasswordField) {
                clearNonStickyNotification();
                return;
            }

            String bestUsername = !scan.detectedUsername.isEmpty()
                ? scan.detectedUsername
                : scan.detectedEmailInPage;
            String bestVisiblePassword = !scan.visiblePassword.isEmpty()
                ? scan.visiblePassword
                : (recentPasswordEvent ? lastVisiblePasswordFromEvent : "");

            String contextKey = !detectedDomain.isEmpty() ? "web:" + detectedDomain : "app:" + packageName;

            if (EncryptoIndexStore.isDismissed(this, contextKey)) {
                clearNonStickyNotification();
                return;
            }

            EncryptoIndexStore.IndexEntry matched = EncryptoIndexStore.findBestMatch(
                this,
                detectedDomain,
                isBrowser ? "" : (isGoogleAccountContext ? "Gmail" : appLabel),
                isBrowser ? "" : packageName
            );

            // Case 1: Password Change screen detected (e.g., changing Gmail / Google / site password!)
            if (hasPasswordField && isPasswordChange) {
                stickySaveUntilMs = System.currentTimeMillis() + STICKY_SAVE_WINDOW_MS;
                if (matched != null) {
                    String sig = "update:" + matched.id + ":" + bestUsername;
                    if (!sig.equals(lastNotificationSignature)) {
                        lastNotificationSignature = sig;
                        EncryptoNotificationHelper.showUpdatePasswordNotification(
                            this,
                            matched,
                            siteTitle,
                            detectedUrl,
                            bestUsername,
                            bestVisiblePassword,
                            contextKey
                        );
                    }
                } else {
                    String sig = "save_change:" + contextKey + ":" + bestUsername;
                    if (!sig.equals(lastNotificationSignature)) {
                        lastNotificationSignature = sig;
                        EncryptoNotificationHelper.showSaveNotification(
                            this,
                            siteTitle,
                            detectedUrl,
                            bestUsername,
                            bestVisiblePassword,
                            true,
                            contextKey
                        );
                    }
                }
                return;
            }

            // Case 2: Matched saved vault entry (entering a saved site/app)
            if (matched != null) {
                // If user is typing a password on a matched site, still offer both Copy & Update!
                if (hasPasswordField) {
                    stickySaveUntilMs = System.currentTimeMillis() + STICKY_SAVE_WINDOW_MS;
                }
                String sig = "copy:" + matched.id + ":" + hasPasswordField + ":" + bestUsername;
                if (!sig.equals(lastNotificationSignature)) {
                    lastNotificationSignature = sig;
                    EncryptoNotificationHelper.showCopyNotification(
                        this,
                        matched,
                        siteTitle,
                        detectedUrl,
                        bestUsername,
                        hasPasswordField,
                        contextKey
                    );
                }
                return;
            }

            // Case 3: Unsaved site/app with a password field -> Ask to Save!
            if (hasPasswordField && !siteTitle.isEmpty()) {
                stickySaveUntilMs = System.currentTimeMillis() + STICKY_SAVE_WINDOW_MS;
                String sig = "save:" + contextKey + ":" + bestUsername + ":" + (!bestVisiblePassword.isEmpty());
                if (!sig.equals(lastNotificationSignature)) {
                    lastNotificationSignature = sig;
                    EncryptoNotificationHelper.showSaveNotification(
                        this,
                        siteTitle,
                        detectedUrl,
                        bestUsername,
                        bestVisiblePassword,
                        false,
                        contextKey
                    );
                }
                return;
            }

            clearNonStickyNotification();
        } finally {
            root.recycle();
        }
    }

    private AccessibilityNodeInfo findBestApplicationRoot() {
        AccessibilityNodeInfo active = getRootInActiveWindow();
        if (active != null && active.getPackageName() != null) {
            String pkg = active.getPackageName().toString();
            if (!IGNORED_PACKAGES.contains(pkg)) {
                return active;
            }
            active.recycle();
        }

        List<AccessibilityWindowInfo> windows = getWindows();
        if (windows != null) {
            for (AccessibilityWindowInfo win : windows) {
                if (win == null || win.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                AccessibilityNodeInfo root = win.getRoot();
                if (root == null) continue;
                CharSequence pkg = root.getPackageName();
                if (pkg != null && !IGNORED_PACKAGES.contains(pkg.toString())) {
                    return root;
                }
                root.recycle();
            }
        }
        return null;
    }

    private void clearNonStickyNotification() {
        if (System.currentTimeMillis() < stickySaveUntilMs) {
            // Keep Save/Update notification visible after form submission/redirect!
            return;
        }
        if (!lastNotificationSignature.isEmpty()) {
            lastNotificationSignature = "";
            lastPasswordEventWasChange = false;
            lastVisiblePasswordFromEvent = "";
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

        String meta = getAllNodeMeta(node);
        if (!meta.isEmpty()) {
            if (!scan.hasPasswordChangeCue && isPasswordChangeCueText(meta)) {
                scan.hasPasswordChangeCue = true;
            }
            if (
                !scan.mentionsGoogleAccount &&
                (meta.contains("google account") ||
                    meta.contains("myaccount.google.com") ||
                    meta.contains("accounts.google.com") ||
                    meta.contains("gmail"))
            ) {
                scan.mentionsGoogleAccount = true;
            }
            if (scan.embeddedUrlDomain.isEmpty()) {
                if (meta.contains("myaccount.google.com")) {
                    scan.embeddedUrlDomain = "myaccount.google.com";
                } else if (meta.contains("accounts.google.com")) {
                    scan.embeddedUrlDomain = "accounts.google.com";
                }
            }
            if (scan.detectedEmailInPage.isEmpty() && meta.contains("@")) {
                Matcher matcher = EMAIL_PATTERN.matcher(meta);
                if (matcher.find()) {
                    scan.detectedEmailInPage = matcher.group();
                }
            }
        }

        if (node.isEditable() || node.isPassword()) {
            if (isPasswordNode(node)) {
                scan.passwordFieldCount += 1;
                String candidatePwd = readRealNodeText(node);
                if (!candidatePwd.isEmpty() && !isMaskedBullets(candidatePwd) && isVisiblePasswordInputType(node)) {
                    scan.visiblePassword = candidatePwd;
                }
            } else if (node.isEditable() && scan.detectedUsername.isEmpty() && looksLikeUsernameField(node)) {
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

    private boolean isPasswordChangeCueText(String lowerText) {
        return (
            lowerText.contains("new password") ||
            lowerText.contains("confirm password") ||
            lowerText.contains("confirm new password") ||
            lowerText.contains("change password") ||
            lowerText.contains("update password") ||
            lowerText.contains("reset password") ||
            lowerText.contains("create a strong password") ||
            lowerText.contains("re-enter password")
        );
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
        if (node.isEditable()) {
            String hint = getHintOrDesc(node);
            if (
                hint.contains("password") ||
                hint.contains("passcode") ||
                hint.contains("new password") ||
                hint.contains("confirm password")
            ) {
                return true;
            }
        }
        return false;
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

    private String getAllNodeMeta(AccessibilityNodeInfo node) {
        StringBuilder sb = new StringBuilder();
        if (node.getText() != null) {
            sb.append(node.getText().toString().toLowerCase(Locale.US)).append(' ');
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.getHintText() != null) {
            sb.append(node.getHintText().toString().toLowerCase(Locale.US)).append(' ');
        }
        if (node.getContentDescription() != null) {
            sb.append(node.getContentDescription().toString().toLowerCase(Locale.US));
        }
        return sb.toString().trim();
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
