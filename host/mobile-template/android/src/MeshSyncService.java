package __PACKAGE_NAME__;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.webkit.CookieManager;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

public class MeshSyncService extends Service {
    public static final String CH_STATUS = "hermes_status";
    public static final String CH_ALERTS = "hermes_alerts";
    private volatile boolean running = false;
    private Thread worker;

    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        nm.createNotificationChannel(new NotificationChannel(CH_STATUS, "Background Connection", NotificationManager.IMPORTANCE_MIN));
        nm.createNotificationChannel(new NotificationChannel(CH_ALERTS, "Bot Alerts, Approvals & Crons", NotificationManager.IMPORTANCE_HIGH));
    }

    private static String lastAlertSig = "";
    private static long lastAlertAt = 0L;

    public static void pollOverviewAndNotify(Context ctx) {
        String host = ctx.getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE).getString(MainActivity.KEY_HOST, "");
        if (host.isEmpty()) return;
        try {
            URL u = new URL(host + "/api/mesh18/overview");
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            String cookie = CookieManager.getInstance().getCookie(host);
            if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", cookie);
            if (c.getResponseCode() != 200) return;
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(c.getInputStream()))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            JSONObject ov = new JSONObject(sb.toString());
            int approvals = ov.optInt("pending_approvals", 0);
            int failed = ov.optInt("cron_failed_count", 0);
            int working = ov.optJSONArray("working") != null ? ov.optJSONArray("working").length() : 0;
            HermesWidgetProvider.updateAll(ctx, working + " working · " + approvals + " approvals · " + failed + " failed");
            NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
            if (approvals > 0 || failed > 0) {
                String sig = approvals + ":" + failed;
                long now = System.currentTimeMillis();
                // Avoid buzzing every 45s for the exact same unchanged alert (remind at most once every 15 min)
                if (sig.equals(lastAlertSig) && (now - lastAlertAt) < 15 * 60 * 1000L) {
                    return;
                }
                lastAlertSig = sig;
                lastAlertAt = now;
                ensureChannels(ctx);
                Intent tap = new Intent(ctx, MainActivity.class);
                tap.putExtra("open_hash", approvals > 0 ? "#decisions" : "#crons");
                PendingIntent pi = PendingIntent.getActivity(ctx, 20, tap, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                String msg = (approvals > 0 ? approvals + " approval(s) waiting" : "")
                    + (approvals > 0 && failed > 0 ? " · " : "")
                    + (failed > 0 ? failed + " failed cron(s)" : "");
                Notification n = new Notification.Builder(ctx, CH_ALERTS)
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle(ctx.getString(R.string.app_name))
                    .setContentText(msg)
                    .setContentIntent(pi)
                    .setOnlyAlertOnce(true)
                    .setAutoCancel(true)
                    .build();
                if (nm != null) nm.notify(2002, n);
            } else {
                lastAlertSig = "";
                lastAlertAt = 0L;
                if (nm != null) nm.cancel(2002);
            }
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannels(this);
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 10, open, PendingIntent.FLAG_IMMUTABLE);
        Notification fg = new Notification.Builder(this, CH_STATUS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(getString(R.string.app_name))
            .setContentText("Connected to your Hermes host")
            .setContentIntent(pi)
            .setOngoing(true)
            .build();
        startForeground(1001, fg);
        if (!running) {
            running = true;
            worker = new Thread(() -> {
                while (running) {
                    pollOverviewAndNotify(MeshSyncService.this);
                    try { Thread.sleep(45000L); } catch (InterruptedException e) { break; }
                }
            }, "hermes-sync");
            worker.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
