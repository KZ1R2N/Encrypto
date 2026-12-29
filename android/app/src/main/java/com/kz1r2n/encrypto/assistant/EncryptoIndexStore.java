package com.kz1r2n.encrypto.assistant;

import android.content.Context;
import android.content.SharedPreferences;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Stores ONLY non-secret vault metadata (id, title, username, url, domain) locally so the
 * Notification Assistant can detect matching sites/apps without ever storing plaintext passwords.
 */
public final class EncryptoIndexStore {

    private static final String PREFS_NAME = "encrypto_assistant_store";
    private static final String KEY_INDEX_JSON = "vault_index_v1";
    private static final String KEY_DISMISS_PREFIX = "dismiss_until_";
    private static final long DISMISS_COOLDOWN_MS = 5 * 60 * 1000L; // 5 minutes

    public static final class IndexEntry {
        public final String id;
        public final String title;
        public final String username;
        public final String url;
        public final String domain;

        public IndexEntry(String id, String title, String username, String url, String domain) {
            this.id = id;
            this.title = title;
            this.username = username;
            this.url = url;
            this.domain = domain;
        }
    }

    private EncryptoIndexStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveIndex(Context context, JSONArray entries) {
        JSONArray sanitized = new JSONArray();
        if (entries != null) {
            for (int i = 0; i < entries.length(); i++) {
                JSONObject item = entries.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "").trim();
                if (id.isEmpty()) continue;

                String title = item.optString("title", "").trim();
                String username = item.optString("username", "").trim();
                String url = item.optString("url", "").trim();
                String domain = normalizeDomain(item.optString("domain", ""));
                if (domain.isEmpty()) {
                    domain = normalizeDomain(url);
                }

                JSONObject clean = new JSONObject();
                try {
                    clean.put("id", id);
                    clean.put("title", title);
                    clean.put("username", username);
                    clean.put("url", url);
                    clean.put("domain", domain);
                    sanitized.put(clean);
                } catch (JSONException ignored) {
                    // Skip malformed item
                }
            }
        }
        prefs(context).edit().putString(KEY_INDEX_JSON, sanitized.toString()).apply();
    }

    public static void clearIndex(Context context) {
        prefs(context).edit().remove(KEY_INDEX_JSON).apply();
    }

    public static List<IndexEntry> loadIndex(Context context) {
        List<IndexEntry> result = new ArrayList<>();
        String raw = prefs(context).getString(KEY_INDEX_JSON, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String id = obj.optString("id", "");
                if (id.isEmpty()) continue;
                result.add(
                    new IndexEntry(
                        id,
                        obj.optString("title", ""),
                        obj.optString("username", ""),
                        obj.optString("url", ""),
                        obj.optString("domain", "")
                    )
                );
            }
        } catch (JSONException ignored) {
            // Return empty index
        }
        return result;
    }

    public static void dismissContext(Context context, String contextKey) {
        if (contextKey == null || contextKey.isEmpty()) return;
        long until = System.currentTimeMillis() + DISMISS_COOLDOWN_MS;
        prefs(context).edit().putLong(KEY_DISMISS_PREFIX + contextKey, until).apply();
    }

    public static boolean isDismissed(Context context, String contextKey) {
        if (contextKey == null || contextKey.isEmpty()) return false;
        long until = prefs(context).getLong(KEY_DISMISS_PREFIX + contextKey, 0L);
        return System.currentTimeMillis() < until;
    }

    /**
     * Normalize a URL or raw host string into a lowercase root-friendly hostname (without www.).
     */
    public static String normalizeDomain(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().toLowerCase(Locale.US);
        if (cleaned.isEmpty() || cleaned.contains(" ")) return "";

        // Ignore internal browser schemes
        if (
            cleaned.startsWith("chrome://") ||
            cleaned.startsWith("about:") ||
            cleaned.startsWith("file://") ||
            cleaned.startsWith("javascript:")
        ) {
            return "";
        }

        try {
            String candidate = cleaned.contains("://") ? cleaned : "https://" + cleaned;
            URI uri = URI.create(candidate);
            String host = uri.getHost();
            if (host == null || !host.contains(".")) {
                return "";
            }
            host = host.toLowerCase(Locale.US);
            if (host.startsWith("www.")) {
                host = host.substring(4);
            }
            return host;
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * Extract base registrable label (e.g., "github" from "accounts.github.com").
     */
    public static String extractCoreBrand(String domain) {
        if (domain == null || domain.isEmpty()) return "";
        String[] parts = domain.split("\\.");
        if (parts.length < 2) return domain;
        // Handle common two-part public suffixes like .co.uk, .com.bd, .com.au
        if (parts.length >= 3 && parts[parts.length - 1].length() == 2 && parts[parts.length - 2].length() <= 3) {
            return parts[parts.length - 3];
        }
        return parts[parts.length - 2];
    }

    /**
     * Match a foreground website domain or Android app against the local metadata index and return
     * all qualifying entries sorted by relevance (highest first).
     */
    public static List<IndexEntry> findAllMatches(
        Context context,
        String detectedDomain,
        String appLabel,
        String packageName
    ) {
        List<IndexEntry> entries = loadIndex(context);
        List<IndexEntry> matched = new ArrayList<>();
        List<Integer> scores = new ArrayList<>();
        if (entries.isEmpty()) return matched;

        String normDomain = normalizeDomain(detectedDomain);
        String targetCore = extractCoreBrand(normDomain);
        String normApp = appLabel != null ? appLabel.trim().toLowerCase(Locale.US) : "";
        String normPkg = packageName != null ? packageName.trim().toLowerCase(Locale.US) : "";

        for (IndexEntry entry : entries) {
            int score = scoreEntry(entry, normDomain, targetCore, normApp, normPkg);
            if (score >= 70) {
                int insertAt = 0;
                while (insertAt < scores.size() && scores.get(insertAt) >= score) {
                    insertAt++;
                }
                scores.add(insertAt, score);
                matched.add(insertAt, entry);
            }
        }
        return matched;
    }

    /**
     * Match a foreground website domain or Android app against the local metadata index.
     */
    public static IndexEntry findBestMatch(
        Context context,
        String detectedDomain,
        String appLabel,
        String packageName
    ) {
        List<IndexEntry> all = findAllMatches(context, detectedDomain, appLabel, packageName);
        return all.isEmpty() ? null : all.get(0);
    }

    private static int scoreEntry(
        IndexEntry entry,
        String normDomain,
        String targetCore,
        String normApp,
        String normPkg
    ) {
        int score = 0;
        String entryDomain = normalizeDomain(entry.domain.isEmpty() ? entry.url : entry.domain);
        String entryCore = extractCoreBrand(entryDomain);
        String entryTitle = entry.title.trim().toLowerCase(Locale.US);

        if (!normDomain.isEmpty()) {
            if (!entryDomain.isEmpty()) {
                if (normDomain.equals(entryDomain)) {
                    score = 100;
                } else if (normDomain.endsWith("." + entryDomain) || entryDomain.endsWith("." + normDomain)) {
                    score = 90;
                } else if (!targetCore.isEmpty() && targetCore.length() >= 3 && targetCore.equals(entryCore)) {
                    score = 80;
                }
            }
            if (score == 0 && !targetCore.isEmpty() && targetCore.length() >= 3 && !entryTitle.isEmpty()) {
                if (entryTitle.equals(targetCore) || entryTitle.contains(targetCore)) {
                    score = 70;
                }
            }
        } else {
            if (!normApp.isEmpty() && normApp.length() >= 3) {
                if (entryTitle.equals(normApp)) {
                    score = 95;
                } else if (!entryCore.isEmpty() && entryCore.equals(normApp.replaceAll("\\s+", ""))) {
                    score = 88;
                } else if (entryTitle.contains(normApp) || (entryTitle.length() >= 3 && normApp.contains(entryTitle))) {
                    score = 75;
                }
            }
            if (score == 0 && !normPkg.isEmpty() && !entryCore.isEmpty() && entryCore.length() >= 3) {
                String[] pkgTokens = normPkg.split("\\.");
                for (String token : pkgTokens) {
                    if (token.equals(entryCore)) {
                        score = 82;
                        break;
                    }
                }
            }
        }
        return score;
    }
}
