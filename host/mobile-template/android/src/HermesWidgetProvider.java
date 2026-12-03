package __PACKAGE_NAME__;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

public class HermesWidgetProvider extends AppWidgetProvider {
    public static void updateAll(Context ctx, String statusLine) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, HermesWidgetProvider.class));
        for (int id : ids) updateOne(ctx, mgr, id, statusLine);
    }

    private static void updateOne(Context ctx, AppWidgetManager mgr, int id, String statusLine) {
        RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_hermes);
        views.setTextViewText(R.id.widget_title, ctx.getString(R.string.app_name));
        views.setTextViewText(R.id.widget_status, statusLine);
        Intent launch = new Intent(ctx, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(ctx, 30, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_root, pi);
        mgr.updateAppWidget(id, views);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            updateOne(context, appWidgetManager, id, "Tap to open bots & crons");
        }
    }
}
