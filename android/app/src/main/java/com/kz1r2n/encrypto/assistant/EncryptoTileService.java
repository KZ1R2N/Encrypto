package com.kz1r2n.encrypto.assistant;

import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;
import androidx.annotation.RequiresApi;
import com.kz1r2n.encrypto.MainActivity;

/**
 * Play Protect–safe Android Quick Settings Tile ("Encrypto") for instant 1-tap vault access
 * from the notification panel in any app or browser.
 */
@RequiresApi(api = Build.VERSION_CODES.N)
public class EncryptoTileService extends TileService {

    public static final String ACTION_QUICK_TILE = "quick_tile";

    @Override
    public void onStartListening() {
        super.onStartListening();
        Tile tile = getQsTile();
        if (tile == null) return;
        tile.setState(Tile.STATE_INACTIVE);
        tile.setLabel("Encrypto");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            tile.setSubtitle("Copy / Save");
        }
        tile.updateTile();
    }

    @Override
    public void onClick() {
        super.onClick();

        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra(EncryptoNotificationHelper.EXTRA_ACTION, ACTION_QUICK_TILE);
        intent.putExtra(EncryptoNotificationHelper.EXTRA_RETURN_AFTER, true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            PendingIntent pendingIntent = PendingIntent.getActivity(
                this,
                7001,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            startActivityAndCollapse(pendingIntent);
        } else {
            @SuppressWarnings("deprecation")
            Runnable launch = () -> startActivityAndCollapse(intent);
            launch.run();
        }
    }
}
