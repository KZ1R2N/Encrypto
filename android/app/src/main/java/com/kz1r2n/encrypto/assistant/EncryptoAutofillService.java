package com.kz1r2n.encrypto.assistant;

import android.app.PendingIntent;
import android.app.assist.AssistStructure;
import android.content.Intent;
import android.os.Build;
import android.os.CancellationSignal;
import android.service.autofill.AutofillService;
import android.service.autofill.Dataset;
import android.service.autofill.FillCallback;
import android.service.autofill.FillContext;
import android.service.autofill.FillRequest;
import android.service.autofill.FillResponse;
import android.service.autofill.SaveCallback;
import android.service.autofill.SaveInfo;
import android.service.autofill.SaveRequest;
import android.view.autofill.AutofillId;
import android.view.autofill.AutofillValue;
import android.widget.RemoteViews;
import androidx.annotation.NonNull;
import androidx.annotation.RequiresApi;
import com.kz1r2n.encrypto.MainActivity;
import com.kz1r2n.encrypto.R;
import java.util.ArrayList;
import java.util.List;

/**
 * Official Android AutofillService (Play Protect & Banking-App Safe — no AccessibilityService).
 *
 * - Reads real website domains, app names, usernames, and masked passwords via Android's official
 *   Autofill Framework.
 * - Never stores plaintext passwords locally: every autofill suggestion requires unlocking Encrypto
 *   via Fingerprint / PIN before decrypting and returning credentials.
 * - On form submit / password change, Android prompts "Save to Encrypto?" and delivers the real
 *   captured credentials directly to Encrypto's Save / Update modal for AES-256-GCM encryption.
 */
@RequiresApi(api = Build.VERSION_CODES.O)
public class EncryptoAutofillService extends AutofillService {

    public static final String ACTION_AUTOFILL_SELECT = "autofill_select";
    public static final String EXTRA_AUTOFILL_USERNAME_ID = "encrypto_autofill_username_id";
    public static final String EXTRA_AUTOFILL_PASSWORD_ID = "encrypto_autofill_password_id";

    @Override
    public void onFillRequest(
        @NonNull FillRequest request,
        @NonNull CancellationSignal cancellationSignal,
        @NonNull FillCallback callback
    ) {
        List<FillContext> contexts = request.getFillContexts();
        if (contexts == null || contexts.isEmpty()) {
            callback.onSuccess(null);
            return;
        }

        AssistStructure structure = contexts.get(contexts.size() - 1).getStructure();
        AutofillStructureParser.ParsedForm form = AutofillStructureParser.parse(this, structure);

        // Ignore Encrypto itself and screens without login/password fields
        if (getPackageName().equals(form.packageName) || !form.hasPasswordFields()) {
            callback.onSuccess(null);
            return;
        }

        FillResponse.Builder responseBuilder = new FillResponse.Builder();

        List<EncryptoIndexStore.IndexEntry> matches = EncryptoIndexStore.findAllMatches(
            this,
            form.webDomain,
            form.webDomain.isEmpty() ? form.appLabel : "",
            form.webDomain.isEmpty() ? form.packageName : ""
        );

        int reqCode = 5000;
        for (EncryptoIndexStore.IndexEntry entry : matches) {
            Dataset dataset = buildAuthDataset(
                entry.title.isEmpty() ? form.title : entry.title,
                entry.username.isEmpty() ? "Tap to unlock & fill" : entry.username,
                entry.id,
                form,
                reqCode++
            );
            if (dataset != null) {
                responseBuilder.addDataset(dataset);
            }
        }

        // Always include a "Search Encrypto Vault" option so user can pick any entry manually
        Dataset searchDataset = buildAuthDataset(
            "Encrypto Vault",
            matches.isEmpty() ? "Tap to search & fill " + form.title : "Choose another password…",
            "",
            form,
            reqCode
        );
        if (searchDataset != null) {
            responseBuilder.addDataset(searchDataset);
        }

        // Attach SaveInfo so Android natively prompts "Save to Encrypto?" on login & password changes
        SaveInfo saveInfo = buildSaveInfo(form);
        if (saveInfo != null) {
            responseBuilder.setSaveInfo(saveInfo);
        }

        callback.onSuccess(responseBuilder.build());
    }

    @Override
    public void onSaveRequest(@NonNull SaveRequest request, @NonNull SaveCallback callback) {
        List<FillContext> contexts = request.getFillContexts();
        if (contexts == null || contexts.isEmpty()) {
            callback.onSuccess();
            return;
        }

        AssistStructure structure = contexts.get(contexts.size() - 1).getStructure();
        AutofillStructureParser.ParsedForm form = AutofillStructureParser.parse(this, structure);

        String capturedPassword = form.bestPasswordValue();
        if (capturedPassword.isEmpty()) {
            callback.onSuccess();
            return;
        }

        EncryptoIndexStore.IndexEntry existing = EncryptoIndexStore.findBestMatch(
            this,
            form.webDomain,
            form.webDomain.isEmpty() ? form.appLabel : "",
            form.webDomain.isEmpty() ? form.packageName : ""
        );

        Intent saveIntent = new Intent(this, MainActivity.class);
        saveIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        saveIntent.putExtra(EncryptoNotificationHelper.EXTRA_ACTION, EncryptoNotificationHelper.ACTION_QUICK_SAVE);
        if (existing != null) {
            saveIntent.putExtra(EncryptoNotificationHelper.EXTRA_ITEM_ID, existing.id);
        }
        saveIntent.putExtra(EncryptoNotificationHelper.EXTRA_TITLE, form.title);
        saveIntent.putExtra(EncryptoNotificationHelper.EXTRA_URL, form.url);
        saveIntent.putExtra(
            EncryptoNotificationHelper.EXTRA_USERNAME,
            !form.usernameValue.isEmpty() ? form.usernameValue : (existing != null ? existing.username : "")
        );
        saveIntent.putExtra(EncryptoNotificationHelper.EXTRA_PASSWORD, capturedPassword);
        saveIntent.putExtra(EncryptoNotificationHelper.EXTRA_RETURN_AFTER, false);

        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            6101,
            saveIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // Android 9+ officially launches Encrypto's Save/Update screen directly from SaveCallback
            callback.onSuccess(pendingIntent.getIntentSender());
        } else {
            callback.onSuccess();
            EncryptoNotificationHelper.showSaveNotification(
                this,
                form.title,
                form.url,
                form.usernameValue,
                capturedPassword,
                form.newPasswordId != null,
                "autofill:" + form.title
            );
        }
    }

    private Dataset buildAuthDataset(
        String title,
        String subtitle,
        String itemId,
        AutofillStructureParser.ParsedForm form,
        int requestCode
    ) {
        RemoteViews presentation = new RemoteViews(getPackageName(), R.layout.item_autofill_suggestion);
        presentation.setTextViewText(R.id.autofill_title, title);
        presentation.setTextViewText(R.id.autofill_subtitle, subtitle);

        Intent authIntent = new Intent(this, MainActivity.class);
        authIntent.putExtra(EncryptoNotificationHelper.EXTRA_ACTION, ACTION_AUTOFILL_SELECT);
        authIntent.putExtra(EncryptoNotificationHelper.EXTRA_ITEM_ID, itemId);
        authIntent.putExtra(EncryptoNotificationHelper.EXTRA_TITLE, form.title);
        authIntent.putExtra(EncryptoNotificationHelper.EXTRA_URL, form.url);
        if (form.usernameId != null) {
            authIntent.putExtra(EXTRA_AUTOFILL_USERNAME_ID, form.usernameId);
        }
        AutofillId targetPasswordId = form.newPasswordId != null ? form.newPasswordId : form.passwordId;
        if (targetPasswordId != null) {
            authIntent.putExtra(EXTRA_AUTOFILL_PASSWORD_ID, targetPasswordId);
        }

        int flags = PendingIntent.FLAG_CANCEL_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags |= PendingIntent.FLAG_MUTABLE;
        }
        PendingIntent authPendingIntent = PendingIntent.getActivity(this, requestCode, authIntent, flags);

        Dataset.Builder datasetBuilder = new Dataset.Builder(presentation);
        datasetBuilder.setAuthentication(authPendingIntent.getIntentSender());

        boolean attached = false;
        if (form.usernameId != null) {
            datasetBuilder.setValue(form.usernameId, AutofillValue.forText(""));
            attached = true;
        }
        if (targetPasswordId != null) {
            datasetBuilder.setValue(targetPasswordId, AutofillValue.forText(""));
            attached = true;
        }
        return attached ? datasetBuilder.build() : null;
    }

    private SaveInfo buildSaveInfo(AutofillStructureParser.ParsedForm form) {
        AutofillId requiredPasswordId = form.newPasswordId != null ? form.newPasswordId : form.passwordId;
        if (requiredPasswordId == null) return null;

        int saveType = SaveInfo.SAVE_DATA_TYPE_PASSWORD;
        List<AutofillId> optionalIds = new ArrayList<>();
        if (form.usernameId != null) {
            saveType |= SaveInfo.SAVE_DATA_TYPE_USERNAME;
            optionalIds.add(form.usernameId);
        }
        for (AutofillId pid : form.allPasswordIds) {
            if (!pid.equals(requiredPasswordId)) {
                optionalIds.add(pid);
            }
        }

        SaveInfo.Builder builder = new SaveInfo.Builder(saveType, new AutofillId[] { requiredPasswordId });
        if (!optionalIds.isEmpty()) {
            builder.setOptionalIds(optionalIds.toArray(new AutofillId[0]));
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE);
        }
        return builder.build();
    }
}
