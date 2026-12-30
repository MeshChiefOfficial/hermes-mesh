package __PACKAGE_NAME__;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Message;
import android.provider.Settings;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.window.OnBackInvokedDispatcher;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {
    public static final String PREFS = "hermes_mesh_app";
    public static final String KEY_NOTIFY_MODE = "notify_mode"; // instant | battery | manual
    public static final String KEY_BIOMETRIC = "biometric_lock";
    public static final String KEY_QUEUE = "offline_queue";
    public static final String KEY_HOST = "host_origin";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int MIC_PERM_REQ = 1002;

    private WebView web;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermissionRequest;
    private String hostOrigin = "";
    private String startUrl = "";
    private boolean unlocked = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        loadConfig();
        requestNeededPermissions();

        boolean isDark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(isDark ? Color.parseColor("#0f1419") : Color.parseColor("#f6f7fb"));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                v.setPadding(
                    insets.getSystemWindowInsetLeft(),
                    insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),
                    insets.getSystemWindowInsetBottom()
                );
            }
            return insets;
        });

        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        root.requestApplyInsets();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ctrl = getWindow().getInsetsController();
            if (ctrl != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ctrl.setSystemBarsAppearance(isDark ? 0 : mask, mask);
            }
        }
        setupWebView();

        if (prefs().getBoolean(KEY_BIOMETRIC, false) && !unlocked) {
            promptBiometric();
        } else {
            unlocked = true;
            bootPage(getIntent());
        }
        applyNotificationMode(prefs().getString(KEY_NOTIFY_MODE, "battery"));
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                this::handleBackAction
            );
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private void loadConfig() {
        try (InputStream is = getAssets().open("mesh_config.json")) {
            byte[] buf = is.readAllBytes();
            JSONObject cfg = new JSONObject(new String(buf, StandardCharsets.UTF_8));
            hostOrigin = cfg.optString("origin", "").replaceAll("/+$", "");
            startUrl = cfg.optString("start_url", hostOrigin + "/hermes-mesh/app");
            prefs().edit().putString(KEY_HOST, hostOrigin).apply();
        } catch (Exception e) {
            Toast.makeText(this, "Missing mesh_config.json", Toast.LENGTH_LONG).show();
        }
    }

    private void requestNeededPermissions() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS, Manifest.permission.RECORD_AUDIO}, 101);
        } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 101);
        }
    }

    private void setupWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportMultipleWindows(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        web.addJavascriptInterface(new NativeBridge(), "HermesNative");
        web.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url != null && !url.trim().isEmpty()) {
                openInBrowser(Uri.parse(url.trim()));
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String href = uri.toString();
                if (href.startsWith("intent://")) {
                    try {
                        Intent intent = Intent.parseUri(href, Intent.URI_INTENT_SCHEME);
                        startActivity(intent);
                        return true;
                    } catch (Exception ignored) {
                        return false;
                    }
                }
                if (!hostOrigin.isEmpty() && href.startsWith(hostOrigin)) {
                    if (href.contains("/api/mesh18/app-builder/download")) {
                        return openInBrowser(uri);
                    }
                    return false;
                }
                return openInMeshChiefOrBrowser(uri);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request == null || !request.isForMainFrame()) return;
                String failedUrl = request.getUrl() != null ? request.getUrl().toString() : startUrl;
                String desc = (error != null && error.getDescription() != null) ? error.getDescription().toString() : "Network unavailable";
                String hint = desc.contains("NAME_NOT_RESOLVED")
                    ? "Tailscale MagicDNS is waking up or paused. Toggle Tailscale or open via MeshChief Relay below."
                    : "Your server isn't reachable directly right now (" + desc + "). Retrying automatically…";
                String safeTarget = JSONObject.quote(failedUrl);
                String html = "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
                    + "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;"
                    + "background:#111118;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif}"
                    + ".card{width:100%;max-width:360px;background:#1d1c28;border:1px solid rgba(148,163,184,.22);border-radius:18px;padding:22px;box-sizing:border-box}"
                    + "h2{margin:0 0 8px;font-size:18px}p{margin:0 0 16px;font-size:13.5px;line-height:1.5;color:#94a3b8}"
                    + ".btns{display:flex;flex-direction:column;gap:10px}button{border:0;border-radius:12px;padding:12px 14px;font-size:14px;font-weight:600;cursor:pointer}"
                    + ".pri{background:#8b5cf6;color:#fff}.sec{background:#29273a;color:#e2e8f0;border:1px solid rgba(148,163,184,.24)}"
                    + ".cd{margin-top:14px;font-size:12px;color:#94a3b8;text-align:center}</style></head><body><div class='card'>"
                    + "<h2>Reconnecting to Hermes Mesh</h2><p>" + hint.replace("<", "&lt;") + "</p>"
                    + "<div class='btns'><button class='pri' onclick='retryNow()'>Retry now</button>"
                    + "<button class='sec' onclick='openRelay()'>Open in MeshChief (via Relay)</button></div>"
                    + "<div class='cd' id='cd'>Auto-retrying in 5s…</div></div><script>"
                    + "const TARGET=" + safeTarget + ";let n=5;"
                    + "function retryNow(){location.replace(TARGET);}"
                    + "function openRelay(){if(window.HermesNative&&HermesNative.openInMeshChief){HermesNative.openInMeshChief(TARGET);}else{location.replace(TARGET);}}"
                    + "setInterval(()=>{n--;const el=document.getElementById('cd');if(n<=0){retryNow();}else if(el){el.textContent='Auto-retrying in '+n+'s…';}},1000);"
                    + "</script></body></html>";
                view.loadDataWithBaseURL("https://offline.hermes-mesh.local/", html, "text/html", "UTF-8", null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
                flushOfflineQueueToJs();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                WebView.HitTestResult hit = view.getHitTestResult();
                String extra = hit != null ? hit.getExtra() : null;
                if (extra != null && (extra.startsWith("http://") || extra.startsWith("https://"))) {
                    openInMeshChiefOrBrowser(Uri.parse(extra));
                    return false;
                }
                WebView tmp = new WebView(MainActivity.this);
                tmp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        Uri u = req.getUrl();
                        if (!hostOrigin.isEmpty() && u.toString().startsWith(hostOrigin)) {
                            web.loadUrl(u.toString());
                        } else {
                            openInMeshChiefOrBrowser(u);
                        }
                        v.destroy();
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(tmp);
                resultMsg.sendToTarget();
                return true;
            }
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    String[] resources = request.getResources();
                    boolean needsMic = false;
                    if (resources != null) {
                        for (String r : resources) {
                            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                                needsMic = true;
                                break;
                            }
                        }
                    }
                    if (needsMic && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        if (pendingWebPermissionRequest != null) {
                            try { pendingWebPermissionRequest.deny(); } catch (Exception ignored) {}
                        }
                        pendingWebPermissionRequest = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC_PERM_REQ);
                        return;
                    }
                    request.grant(resources);
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = cb;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER_REQ);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });
    }

    private void bootPage(Intent intent) {
        String target = startUrl;
        if (intent != null && intent.hasExtra("open_hash")) {
            target = hostOrigin + "/hermes-mesh/app" + intent.getStringExtra("open_hash");
        }
        web.loadUrl(target);
        handleShareIntent(intent);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.hasExtra("open_hash")) {
            web.loadUrl(hostOrigin + "/hermes-mesh/app" + intent.getStringExtra("open_hash"));
        }
        handleShareIntent(intent);
    }

    private void handleShareIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (text == null || text.trim().isEmpty()) return;
        String safeTitle = JSONObject.quote(subject == null ? "" : subject);
        String safeBody = JSONObject.quote(text);
        web.postDelayed(() -> web.evaluateJavascript(
            "if (typeof deskReceivePage === 'function') { deskReceivePage(" + safeBody + ", " + safeTitle + ", ''); }",
            null
        ), 1200);
    }

    private void promptBiometric() {
        if (Build.VERSION.SDK_INT < 29) { unlocked = true; bootPage(getIntent()); return; }
        BiometricPrompt bp = new BiometricPrompt.Builder(this)
            .setTitle(getString(R.string.app_name))
            .setSubtitle("Unlock your Hermes Mesh bots")
            .setDeviceCredentialAllowed(true)
            .build();
        bp.authenticate(new CancellationSignal(), getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                unlocked = true;
                bootPage(getIntent());
            }

            @Override
            public void onAuthenticationError(int code, CharSequence errString) {
                finish();
            }
        });
    }

    public void applyNotificationMode(String mode) {
        prefs().edit().putString(KEY_NOTIFY_MODE, mode).apply();
        JobScheduler js = (JobScheduler) getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if ("instant".equals(mode)) {
            if (js != null) js.cancel(MeshPollJobService.JOB_ID);
            Intent svc = new Intent(this, MeshSyncService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc);
            else startService(svc);
        } else if ("battery".equals(mode)) {
            stopService(new Intent(this, MeshSyncService.class));
            if (js != null) {
                JobInfo job = new JobInfo.Builder(MeshPollJobService.JOB_ID, new ComponentName(this, MeshPollJobService.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(15 * 60 * 1000L)
                    .setPersisted(true)
                    .build();
                js.schedule(job);
            }
        } else {
            stopService(new Intent(this, MeshSyncService.class));
            if (js != null) js.cancel(MeshPollJobService.JOB_ID);
        }
    }

    private void showNativeSettings() {
        String curMode = prefs().getString(KEY_NOTIFY_MODE, "battery");
        boolean bio = prefs().getBoolean(KEY_BIOMETRIC, false);
        String[] labels = new String[]{
            ("instant".equals(curMode) ? "● " : "○ ") + "Instant (Always-On foreground service)",
            ("battery".equals(curMode) ? "● " : "○ ") + "Battery Saver (Periodic background check)",
            ("manual".equals(curMode) ? "● " : "○ ") + "Manual / Quiet (No background alerts)",
            (bio ? "☑ " : "☐ ") + "Biometric / PIN App Lock",
            "🎤 Microphone & App Permissions (Android Settings)"
        };
        new AlertDialog.Builder(this)
            .setTitle("Phone App Settings")
            .setItems(labels, (d, which) -> {
                if (which == 0) applyNotificationMode("instant");
                else if (which == 1) applyNotificationMode("battery");
                else if (which == 2) applyNotificationMode("manual");
                else if (which == 3) prefs().edit().putBoolean(KEY_BIOMETRIC, !bio).apply();
                else if (which == 4) {
                    openAndroidAppSettings();
                    return;
                }
                Toast.makeText(this, "Saved phone app settings", Toast.LENGTH_SHORT).show();
            })
            .setNegativeButton("Close", null)
            .show();
    }

    private void openAndroidAppSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception ignored) {}
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == MIC_PERM_REQ && pendingWebPermissionRequest != null) {
            PermissionRequest req = pendingWebPermissionRequest;
            pendingWebPermissionRequest = null;
            boolean granted = grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                req.grant(req.getResources());
            } else {
                req.deny();
                Toast.makeText(this, "Microphone permission is off — enable it in App Settings", Toast.LENGTH_LONG).show();
                if (!shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
                    openAndroidAppSettings();
                }
            }
        }
    }

    private void flushOfflineQueueToJs() {
        String raw = prefs().getString(KEY_QUEUE, "[]");
        if ("[]".equals(raw)) return;
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('hermes-offline-queue', { detail: " + raw + " }));", null);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(res, data);
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
        super.onActivityResult(req, res, data);
    }

    private boolean openInBrowser(Uri uri) {
        if (uri == null) return false;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean openInMeshChiefOrBrowser(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(java.util.Locale.US);
        // Only send meshchief:// deep links and https:// websites to MeshChief.
        // Non-HTTPS links (http://, mailto:, tel:, etc.) go directly to Android's default handler.
        if (!"https".equals(scheme) && !"meshchief".equals(scheme)) {
            return openInBrowser(uri);
        }
        String[] meshChiefPkgs = new String[]{
            "com.meshchief.android",
            "dev.orbit.companion",
            "dev.orbit.companion.uxpreview"
        };
        PackageManager pm = getPackageManager();
        for (String pkg : meshChiefPkgs) {
            try {
                Intent mc = new Intent(Intent.ACTION_VIEW, uri);
                mc.setPackage(pkg);
                mc.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (mc.resolveActivity(pm) != null) {
                    startActivity(mc);
                    return true;
                }
            } catch (Exception ignored) {}
        }
        return openInBrowser(uri);
    }

    private void handleBackAction() {
        if (web == null) {
            confirmExitApp();
            return;
        }
        web.evaluateJavascript(
            "(function(){ try { return typeof window.__hermesHandleBack === 'function' ? window.__hermesHandleBack() : 'home'; } catch(e){ return 'home'; } })()",
            val -> {
                if (val != null && val.contains("handled")) {
                    return;
                }
                if (web.canGoBack()) {
                    web.goBack();
                } else {
                    confirmExitApp();
                }
            }
        );
    }

    private void confirmExitApp() {
        new AlertDialog.Builder(this)
            .setTitle("Close " + getString(R.string.app_name) + "?")
            .setMessage("Are you sure you want to close the app?")
            .setNegativeButton("Stay", null)
            .setPositiveButton("Close", (d, w) -> finish())
            .show();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBackAction();
    }

    final class NativeBridge {
        @JavascriptInterface
        public void openSettings() {
            runOnUiThread(MainActivity.this::showNativeSettings);
        }

        @JavascriptInterface
        public void openInMeshChief(String url) {
            if (url == null || url.trim().isEmpty()) return;
            runOnUiThread(() -> openInMeshChiefOrBrowser(Uri.parse(url.trim())));
        }

        @JavascriptInterface
        public void openExternal(String url) {
            if (url == null || url.trim().isEmpty()) return;
            runOnUiThread(() -> openInBrowser(Uri.parse(url.trim())));
        }

        @JavascriptInterface
        public String getNotifyMode() {
            return prefs().getString(KEY_NOTIFY_MODE, "battery");
        }

        @JavascriptInterface
        public void setNotifyMode(String mode) {
            runOnUiThread(() -> applyNotificationMode(mode));
        }

        @JavascriptInterface
        public void queueOfflineMessage(String botId, String text) {
            try {
                JSONArray arr = new JSONArray(prefs().getString(KEY_QUEUE, "[]"));
                JSONObject item = new JSONObject();
                item.put("botId", botId);
                item.put("text", text);
                item.put("at", System.currentTimeMillis());
                arr.put(item);
                prefs().edit().putString(KEY_QUEUE, arr.toString()).apply();
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void clearOfflineQueue() {
            prefs().edit().putString(KEY_QUEUE, "[]").apply();
        }
    }
}
