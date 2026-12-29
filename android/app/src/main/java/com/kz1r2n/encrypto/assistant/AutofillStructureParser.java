package com.kz1r2n.encrypto.assistant;

import android.app.assist.AssistStructure;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.text.InputType;
import android.util.Pair;
import android.view.View;
import android.view.autofill.AutofillId;
import android.view.autofill.AutofillValue;
import androidx.annotation.RequiresApi;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Parses Android AssistStructure trees for both native Android apps and browser web forms
 * (Chrome, Brave, Firefox, Edge, etc.) to extract app name, website domain/URL, username/password
 * AutofillIds, and actual submitted credentials during onSaveRequest.
 */
@RequiresApi(api = Build.VERSION_CODES.O)
public final class AutofillStructureParser {

    public static final class ParsedForm {
        public String packageName = "";
        public String appLabel = "";
        public String webDomain = "";
        public String url = "";
        public String title = "";

        public AutofillId usernameId;
        public AutofillId passwordId;
        public AutofillId newPasswordId;
        public final List<AutofillId> allPasswordIds = new ArrayList<>();

        public String usernameValue = "";
        public String passwordValue = "";
        public String newPasswordValue = "";

        public boolean hasAuthFields() {
            return passwordId != null || newPasswordId != null || usernameId != null;
        }

        public boolean hasPasswordFields() {
            return passwordId != null || newPasswordId != null;
        }

        public String bestPasswordValue() {
            if (newPasswordValue != null && !newPasswordValue.isEmpty()) {
                return newPasswordValue;
            }
            return passwordValue != null ? passwordValue : "";
        }
    }

    private AutofillStructureParser() {}

    public static ParsedForm parse(Context context, AssistStructure structure) {
        ParsedForm form = new ParsedForm();
        if (structure == null) return form;

        if (structure.getActivityComponent() != null) {
            form.packageName = structure.getActivityComponent().getPackageName();
        }
        form.appLabel = resolveAppLabel(context, form.packageName);

        int windowCount = structure.getWindowNodeCount();
        for (int i = 0; i < windowCount; i++) {
            AssistStructure.WindowNode windowNode = structure.getWindowNodeAt(i);
            if (windowNode == null) continue;
            traverseNode(windowNode.getRootViewNode(), form);
        }

        if (!form.webDomain.isEmpty()) {
            form.webDomain = EncryptoIndexStore.normalizeDomain(form.webDomain);
        }

        if (!form.webDomain.isEmpty()) {
            form.url = "https://" + form.webDomain;
            form.title = formatDomainAsTitle(form.webDomain);
        } else if (!form.appLabel.isEmpty()) {
            form.title = form.appLabel;
        } else {
            form.title = form.packageName;
        }

        return form;
    }

    private static void traverseNode(AssistStructure.ViewNode node, ParsedForm form) {
        if (node == null) return;

        // Capture web domain reported natively by Chrome / browsers / WebViews
        String webDomain = node.getWebDomain();
        if (webDomain != null && !webDomain.trim().isEmpty() && form.webDomain.isEmpty()) {
            form.webDomain = webDomain.trim();
        }

        AutofillId autofillId = node.getAutofillId();
        if (autofillId != null && isEditableField(node)) {
            String kind = classifyField(node);
            String value = extractNodeValue(node);

            if ("new_password".equals(kind)) {
                form.allPasswordIds.add(autofillId);
                if (form.newPasswordId == null) {
                    form.newPasswordId = autofillId;
                }
                if (form.passwordId == null) {
                    form.passwordId = autofillId;
                }
                if (!value.isEmpty() && form.newPasswordValue.isEmpty()) {
                    form.newPasswordValue = value;
                }
            } else if ("password".equals(kind)) {
                form.allPasswordIds.add(autofillId);
                if (form.passwordId == null) {
                    form.passwordId = autofillId;
                }
                if (!value.isEmpty()) {
                    // On password-change forms with multiple password fields, prefer the last non-empty value
                    // if a second password field is present (often "New password" / "Confirm password")
                    if (form.passwordValue.isEmpty()) {
                        form.passwordValue = value;
                    } else if (form.allPasswordIds.size() >= 2) {
                        form.newPasswordValue = value;
                    }
                }
            } else if ("username".equals(kind)) {
                if (form.usernameId == null) {
                    form.usernameId = autofillId;
                }
                if (!value.isEmpty() && form.usernameValue.isEmpty()) {
                    form.usernameValue = value;
                }
            }
        }

        int childCount = node.getChildCount();
        for (int i = 0; i < childCount; i++) {
            traverseNode(node.getChildAt(i), form);
        }
    }

    private static boolean isEditableField(AssistStructure.ViewNode node) {
        if (node.getAutofillType() == View.AUTOFILL_TYPE_TEXT) return true;
        if (node.getInputType() != InputType.TYPE_NULL) return true;
        String className = node.getClassName() != null ? node.getClassName() : "";
        if (className.contains("EditText")) return true;
        if (node.getHtmlInfo() != null && "input".equalsIgnoreCase(node.getHtmlInfo().getTag())) {
            return true;
        }
        return false;
    }

    private static String classifyField(AssistStructure.ViewNode node) {
        // 1. Check explicit Android autofillHints
        String[] hints = node.getAutofillHints();
        if (hints != null) {
            for (String h : hints) {
                if (h == null) continue;
                String lower = h.toLowerCase(Locale.US);
                if (lower.contains("newpassword") || lower.contains("new-password")) {
                    return "new_password";
                }
                if (lower.contains("password")) {
                    return "password";
                }
                if (
                    lower.contains("username") ||
                    lower.contains("email") ||
                    lower.equals(View.AUTOFILL_HINT_USERNAME) ||
                    lower.equals(View.AUTOFILL_HINT_EMAIL_ADDRESS)
                ) {
                    return "username";
                }
            }
        }

        // 2. Check HTML <input> attributes (Chrome / WebView)
        if (node.getHtmlInfo() != null && "input".equalsIgnoreCase(node.getHtmlInfo().getTag())) {
            String htmlType = "";
            String htmlAuto = "";
            String htmlName = "";
            List<Pair<String, String>> attrs = node.getHtmlInfo().getAttributes();
            if (attrs != null) {
                for (Pair<String, String> attr : attrs) {
                    if (attr.first == null || attr.second == null) continue;
                    String k = attr.first.toLowerCase(Locale.US);
                    String v = attr.second.toLowerCase(Locale.US);
                    if ("type".equals(k)) htmlType = v;
                    else if ("autocomplete".equals(k)) htmlAuto = v;
                    else if ("name".equals(k) || "id".equals(k) || "placeholder".equals(k)) htmlName += " " + v;
                }
            }

            if (htmlAuto.contains("new-password") || htmlName.contains("new_password") || htmlName.contains("new-password")) {
                return "new_password";
            }
            if ("password".equals(htmlType) || htmlAuto.contains("current-password")) {
                return "password";
            }
            if (
                "email".equals(htmlType) ||
                htmlAuto.contains("username") ||
                htmlAuto.contains("email") ||
                (("text".equals(htmlType) || htmlType.isEmpty()) && looksLikeUserText(htmlName))
            ) {
                return "username";
            }
        }

        // 3. Check Android InputType flags
        int inputType = node.getInputType();
        int clazz = inputType & InputType.TYPE_MASK_CLASS;
        int variation = inputType & InputType.TYPE_MASK_VARIATION;
        if (clazz == InputType.TYPE_CLASS_TEXT) {
            if (
                variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            ) {
                String meta = collectMetaText(node);
                return isNewPasswordText(meta) ? "new_password" : "password";
            }
            if (
                variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS
            ) {
                return "username";
            }
        }
        if (clazz == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD) {
            return "password";
        }

        // 4. Heuristic fallback on hint / idEntry / contentDescription
        String meta = collectMetaText(node);
        if (meta.contains("search") || meta.contains("url_bar") || meta.contains("omnibar")) {
            return "";
        }
        if (isNewPasswordText(meta)) {
            return "new_password";
        }
        if (meta.contains("password") || meta.contains("passcode")) {
            return "password";
        }
        if (looksLikeUserText(meta)) {
            return "username";
        }

        return "";
    }

    private static boolean isNewPasswordText(String meta) {
        return (
            meta.contains("new password") ||
            meta.contains("new_password") ||
            meta.contains("new-password") ||
            meta.contains("confirm password") ||
            meta.contains("confirm new password")
        );
    }

    private static boolean looksLikeUserText(String meta) {
        return (
            meta.contains("email") ||
            meta.contains("e-mail") ||
            meta.contains("username") ||
            meta.contains("user_name") ||
            meta.contains("userid") ||
            meta.contains("login") ||
            meta.contains("account") ||
            meta.contains("identifier") ||
            meta.contains("phone")
        );
    }

    private static String collectMetaText(AssistStructure.ViewNode node) {
        StringBuilder sb = new StringBuilder();
        if (node.getHint() != null) sb.append(node.getHint().toLowerCase(Locale.US)).append(' ');
        if (node.getIdEntry() != null) sb.append(node.getIdEntry().toLowerCase(Locale.US)).append(' ');
        if (node.getContentDescription() != null) {
            sb.append(node.getContentDescription().toString().toLowerCase(Locale.US)).append(' ');
        }
        return sb.toString().trim();
    }

    private static String extractNodeValue(AssistStructure.ViewNode node) {
        AutofillValue av = node.getAutofillValue();
        if (av != null && av.isText() && av.getTextValue() != null) {
            String val = av.getTextValue().toString().trim();
            if (!val.isEmpty()) return val;
        }
        if (node.getText() != null) {
            return node.getText().toString().trim();
        }
        return "";
    }

    private static String resolveAppLabel(Context context, String packageName) {
        if (packageName == null || packageName.isEmpty()) return "";
        try {
            PackageManager pm = context.getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(packageName, 0);
            CharSequence label = pm.getApplicationLabel(info);
            return label != null ? label.toString().trim() : packageName;
        } catch (Exception e) {
            return packageName;
        }
    }

    private static String formatDomainAsTitle(String domain) {
        String core = EncryptoIndexStore.extractCoreBrand(domain);
        if (core.isEmpty()) return domain;
        return core.substring(0, 1).toUpperCase(Locale.US) + core.substring(1);
    }
}
