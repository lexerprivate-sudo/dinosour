package com.dinosour.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentCallbacks2;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import androidx.core.content.ContextCompat;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import androidx.media3.ui.PlayerView;
import com.google.common.util.concurrent.ListenableFuture;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * A fully standalone dinosour client: the site is bundled in assets and the
 * YouTube API is proxied in Java, so no server or deployment is required.
 */
@UnstableApi
public class MainActivity extends Activity {
  /* A stable made-up origin keeps localStorage and same-origin requests working. */
  private static final String ORIGIN = "https://dinosour.local";
  private static final String HOST = "dinosour.local";

  private static final String PREFS = "dinosour";
  private static final String UPDATE_REPO = "lexerprivate-sudo/dinosour";
  private static final String UPDATE_API =
      "https://api.github.com/repos/" + UPDATE_REPO + "/releases/latest";
  private static final long UPDATE_INTERVAL = 15 * 60 * 1000L;
  private static final String KEY_LAST_UPDATE = "last_update_check";
  private static final String KEY_PENDING_VERSION = "pending_version";
  private static final String KEY_SKIPPED_VERSION = "skipped_version";

  private final AtomicBoolean updateCheckInProgress = new AtomicBoolean(false);

  private WebView web;
  private PlayerView playerView;
  private MediaController mediaController;
  private ListenableFuture<MediaController> mediaControllerFuture;
  private FrameLayout root;
  private ProgressBar pageProgress;
  private View offline;
  private TextView offlineMsg;
  private Button retryBtn;

  private boolean mainError = false;
  private View customView;
  private WebChromeClient.CustomViewCallback customViewCallback;
  private File pendingUpdate;
  private boolean installRequested;
  private boolean checkedThisLaunch;

  /** The live activity, so the playback service can push commands into the page. */
  private static WeakReference<MainActivity> instance = new WeakReference<>(null);
  private boolean resumed;
  private boolean notifPrompted;
  private long lastMemEvent;
  private String currentVideoId;

  private final ExecutorService io = Executors.newSingleThreadExecutor();
  private final Handler ui = new Handler(Looper.getMainLooper());

  @SuppressLint("SetJavaScriptEnabled")
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    instance = new WeakReference<>(this);
    getWindow().setStatusBarColor(Color.parseColor("#0F0F0F"));
    getWindow().setNavigationBarColor(Color.parseColor("#0F0F0F"));
    setContentView(R.layout.activity_main);

    root = findViewById(R.id.root);
    web = findViewById(R.id.web);
    pageProgress = findViewById(R.id.pageProgress);
    offline = findViewById(R.id.offline);
    offlineMsg = findViewById(R.id.offlineMsg);
    retryBtn = findViewById(R.id.retryBtn);
    // The native player is created lazily on the first playVideo call. Nothing
    // media3-related is touched at launch: if anything in the media stack is
    // unavailable on a device, it must never take down the main WebView UI.

    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setDatabaseEnabled(true);
    settings.setMediaPlaybackRequiresUserGesture(false);
    settings.setLoadWithOverviewMode(false);
    settings.setUseWideViewPort(true);
    settings.setSupportZoom(false);
    settings.setBuiltInZoomControls(false);
    settings.setDisplayZoomControls(false);
    settings.setJavaScriptCanOpenWindowsAutomatically(false);
    settings.setAllowFileAccess(false);
    settings.setAllowContentAccess(false);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    settings.setUserAgentString(settings.getUserAgentString() + " dinosourApp/2.0");

    CookieManager cookies = CookieManager.getInstance();
    cookies.setAcceptCookie(true);
    cookies.setAcceptThirdPartyCookies(web, true);

    web.setBackgroundColor(Color.parseColor("#0F0F0F"));
    web.setOverScrollMode(View.OVER_SCROLL_NEVER);
    WebView.setWebContentsDebuggingEnabled(
            (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0);
    web.addJavascriptInterface(new Bridge(), "Dinosour");

    web.setWebViewClient(new WebViewClient() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return intercept(request.getUrl());
      }

      @Override
      @SuppressWarnings("deprecation")
      public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
        return intercept(Uri.parse(url));
      }

      @Override
      public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        // A WebView renderer crash does not throw on the Java thread and would
        // otherwise leave no report in Settings.
        CrashLogger.recordEvent(
            MainActivity.this,
            "WebView renderer gone, crashed=" + (detail != null && detail.didCrash())
                + ", url=" + (view == null ? "?" : view.getUrl()));
        if (web != null) web.reload();
        return true;
      }

      @Override
      public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
        mainError = false;
        pageProgress.setVisibility(View.VISIBLE);
      }

      @Override
      public void onPageFinished(WebView view, String url) {
        pageProgress.setVisibility(View.GONE);
        if (mainError) showOffline();
        else hideOffline();
      }

      @Override
      public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) mainError = true;
      }

      @Override
      public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (request.isForMainFrame() && response != null && response.getStatusCode() >= 500) {
          mainError = true;
        }
      }

      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        // Subframes (the YouTube embed) must load in place.
        if (!request.isForMainFrame()) return false;
        return handleUrl(request.getUrl());
      }

      @Override
      @SuppressWarnings("deprecation")
      public boolean shouldOverrideUrlLoading(WebView view, String url) {
        return handleUrl(Uri.parse(url));
      }
    });

    web.setWebChromeClient(new WebChromeClient() {
      @Override
      public void onProgressChanged(WebView view, int progress) {
        pageProgress.setProgress(progress);
        pageProgress.setVisibility(progress < 100 ? View.VISIBLE : View.GONE);
      }

      @Override
      public void onShowCustomView(View view, CustomViewCallback callback) {
        if (customView != null) {
          callback.onCustomViewHidden();
          return;
        }
        customView = view;
        customViewCallback = callback;
        root.addView(view, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        view.setKeepScreenOn(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        hideSystemUi();
      }

      @Override
      public void onHideCustomView() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        showSystemUi();
        if (customViewCallback != null) {
          customViewCallback.onCustomViewHidden();
          customViewCallback = null;
        }
      }
    });

    retryBtn.setOnClickListener(v -> {
      mainError = false;
      hideOffline();
      web.reload();
    });

    web.loadUrl(ORIGIN + "/");
  }

  /* --------------------------------------------------- bundled site + API */

  private WebResourceResponse intercept(Uri uri) {
    if (uri == null) return null;
    String host = uri.getHost();
    if (host == null || !host.equalsIgnoreCase(HOST)) return null;

    String path = uri.getPath() == null || uri.getPath().isEmpty() ? "/" : uri.getPath();
    try {
      if (path.startsWith("/api/")) return apiResponse(path, uri.getEncodedQuery());
      return assetResponse(path);
    } catch (Exception error) {
      return textResponse("Something went wrong.", 500);
    }
  }

  private WebResourceResponse apiResponse(String path, String query) {
    String json;
    int status = 200;
    try {
      if (path.equals("/api/search")) {
        json = YouTubeApi.search(param(query, "q"), param(query, "continuation"));
      } else if (path.equals("/api/suggest")) {
        json = YouTubeApi.suggest(param(query, "q"));
      } else if (path.equals("/api/video")) {
        json = YouTubeApi.video(param(query, "id"));
      } else {
        json = "{\"error\":\"Not found\"}";
        status = 404;
      }
    } catch (Exception error) {
      json = "{\"error\":\"" + escape(error.getMessage()) + "\"}";
      status = 502;
    }
    return jsonResponse(json, status);
  }

  private WebResourceResponse assetResponse(String path) {
    String name = path.startsWith("/") ? path.substring(1) : path;
    name = Uri.decode(name);
    if (name.isEmpty() || name.contains("..")) name = "index.html";

    try {
      InputStream in;
      String mime;
      if (name.contains(".")) {
        in = getAssets().open("site/" + name);
        mime = mimeFor(name);
      } else {
        // Client-side route such as /watch/yt/abc: serve the app shell.
        in = getAssets().open("site/index.html");
        mime = "text/html";
      }
      return response(mime, in, 200);
    } catch (IOException missing) {
      try {
        return response("text/html", getAssets().open("site/index.html"), 200);
      } catch (IOException fatal) {
        return textResponse("The app files are missing. Reinstall dinosour.", 404);
      }
    }
  }

  private WebResourceResponse response(String mime, InputStream in, int status) {
    Map<String, String> headers = new HashMap<>();
    headers.put("Cache-Control", "no-cache");
    headers.put("Content-Type", mime + "; charset=utf-8");
    return new WebResourceResponse(mime, "UTF-8", status, "OK", headers, in);
  }

  private WebResourceResponse jsonResponse(String json, int status) {
    Map<String, String> headers = new HashMap<>();
    headers.put("Cache-Control", "no-store");
    headers.put("Content-Type", "application/json; charset=utf-8");
    return new WebResourceResponse(
        "application/json",
        "UTF-8",
        status,
        status == 200 ? "OK" : "Error",
        headers,
        new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)));
  }

  private WebResourceResponse textResponse(String message, int status) {
    Map<String, String> headers = new HashMap<>();
    headers.put("Cache-Control", "no-store");
    return new WebResourceResponse(
        "text/plain",
        "UTF-8",
        status,
        status == 200 ? "OK" : "Error",
        headers,
        new ByteArrayInputStream(message.getBytes(StandardCharsets.UTF_8)));
  }

  private static String param(String query, String key) {
    if (query == null || query.isEmpty()) return "";
    String value = Uri.parse(ORIGIN + "/?" + query).getQueryParameter(key);
    return value == null ? "" : value;
  }

  private static String mimeFor(String name) {
    String lower = name.toLowerCase();
    if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
    if (lower.endsWith(".css")) return "text/css";
    if (lower.endsWith(".json")) return "application/json";
    if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
    if (lower.endsWith(".svg")) return "image/svg+xml";
    if (lower.endsWith(".png")) return "image/png";
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
    if (lower.endsWith(".ico")) return "image/x-icon";
    if (lower.endsWith(".woff2")) return "font/woff2";
    if (lower.endsWith(".woff")) return "font/woff";
    if (lower.endsWith(".txt")) return "text/plain";
    return "application/octet-stream";
  }

  private static String escape(String value) {
    if (value == null) return "Unknown error";
    return value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ");
  }

  /* ------------------------------------------------------------- offline */

  private void showOffline() {
    offlineMsg.setText(R.string.offline_body);
    offline.setVisibility(View.VISIBLE);
    pageProgress.setVisibility(View.GONE);
  }

  private void hideOffline() {
    offline.setVisibility(View.GONE);
  }

  private boolean handleUrl(Uri uri) {
    if (uri == null) return true;
    String scheme = uri.getScheme() == null ? "" : uri.getScheme();
    if (!scheme.equals("http") && !scheme.equals("https")) return true;

    String host = uri.getHost() == null ? "" : uri.getHost();
    String path = uri.getPath() == null ? "" : uri.getPath();

    if (host.equalsIgnoreCase(HOST)) return false;
    // Dot-bounded match: endsWith("youtube.com") also accepted attacker hosts
    // like "notyoutube.com", which would give them the JS bridge.
    String lower = host.toLowerCase(java.util.Locale.ROOT);
    if ((lower.equals("youtube.com") || lower.endsWith(".youtube.com")
          || lower.equals("youtube-nocookie.com") || lower.endsWith(".youtube-nocookie.com"))
        && path.startsWith("/embed/")) return false;
    try {
      startActivity(new Intent(Intent.ACTION_VIEW, uri));
    } catch (Exception ignored) {
      /* no browser installed */
    }
    return true;
  }

  /* ------------------------------------------------------------- updates */

  private void checkForUpdate() {
    checkForUpdate(false, false);
  }

  /**
   * Looks at the latest GitHub release, downloads the APK in the background,
   * and prompts to install. Runs automatically and from Settings.
   *
   * @param force  ignore the throttle (Settings' "Check for updates")
   * @param notify report progress to the page and show result dialogs
   */
  private void checkForUpdate(final boolean force, final boolean notify) {
    final SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    long last = prefs.getLong(KEY_LAST_UPDATE, 0);
    if (!force && System.currentTimeMillis() - last < UPDATE_INTERVAL) return;
    // Don't let an offline/rate-limited check burn the throttle window.
    if (!updateCheckInProgress.compareAndSet(false, true)) return;
    if (notify) emitUpdate("checking", "Checking for updates…");

    io.execute(() -> {
      try {
        JSONObject release = getJson(UPDATE_API);
        final String tag = release.optString("tag_name", "").replaceFirst("^[vV]", "");
        // Any successful GitHub response consumes the throttle window.
        prefs.edit().putLong(KEY_LAST_UPDATE, System.currentTimeMillis()).apply();
        if (tag.isEmpty() || !isNewer(tag, currentVersion())) {
          if (notify) {
            emitUpdate("uptodate", "dinosour " + currentVersion() + " is up to date.");
            ui.post(this::showUpToDate);
          }
          return;
        }

        String apkUrl = "";
        JSONArray assets = release.optJSONArray("assets");
        if (assets != null) {
          for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.getJSONObject(i);
            if (asset.optString("name", "").endsWith(".apk")) {
              apkUrl = asset.optString("browser_download_url", "");
              break;
            }
          }
        }
        if (apkUrl.isEmpty()) {
          if (notify) emitUpdate("error", "The update has no APK attached.");
          return;
        }
        // The check succeeded — only now consume the throttle window.
        prefs.edit().putLong(KEY_LAST_UPDATE, System.currentTimeMillis()).apply();

        final String url = apkUrl;
        final File file = UpdateProvider.apkFile(this);
        final String cached = prefs.getString(KEY_PENDING_VERSION, "");
        if (!file.exists() || !file.isFile() || !tag.equals(cached)) {
          if (notify) emitUpdate("downloading", "Downloading dinosour " + tag + "…");
          if (!download(url, file, tag)) {
            if (notify) emitUpdate("error", "Couldn't download the update. Try again.");
            return;
          }
        }

        pendingUpdate = file;
        prefs.edit().putString(KEY_PENDING_VERSION, tag).apply();
        emitUpdate("ready", "dinosour " + tag + " is ready to install.");

        boolean skipped = tag.equals(prefs.getString(KEY_SKIPPED_VERSION, ""));
        if (notify) {
          prefs.edit().remove(KEY_SKIPPED_VERSION).apply();
          ui.post(() -> promptUpdate(tag));
        } else if (!skipped) {
          ui.post(() -> promptUpdate(tag));
        }
      } catch (Exception error) {
        if (notify) {
          emitUpdate("error", "Couldn't check for updates. Check your connection.");
          ui.post(this::showUpdateError);
        }
        // Otherwise offline or rate limited; try again later.
      } finally {
        updateCheckInProgress.set(false);
      }
    });
  }

  private boolean download(String url, File file, String version) {
    HttpURLConnection conn = null;
    try {
      if (file.exists() && !file.delete()) return false;
      conn = (HttpURLConnection) new URL(url).openConnection();
      conn.setInstanceFollowRedirects(true);
      conn.setConnectTimeout(10000);
      conn.setReadTimeout(30000);
      conn.setRequestProperty("User-Agent", "dinosour-app");
      conn.setRequestProperty("Accept", "application/octet-stream");

      int total = conn.getContentLength();
      long read = 0;
      int lastPercent = -1;
      try (InputStream in = conn.getInputStream();
           FileOutputStream out = new FileOutputStream(file)) {
        byte[] buffer = new byte[16384];
        int n;
        while ((n = in.read(buffer)) != -1) {
          out.write(buffer, 0, n);
          read += n;
          if (total > 0) {
            int percent = (int) (read * 100 / total);
            if (percent >= lastPercent + 10) {
              lastPercent = percent;
              emitUpdate("downloading", "Downloading dinosour " + version + "… " + percent + "%");
            }
          }
        }
      }
      // A truncated download or HTML/ZIP-less error page must not be marked
      // ready for installation — and must not leave a stale APK on disk.
      boolean valid = total <= 0 || read == total;
      if (valid) {
        byte[] magic = new byte[2];
        try (java.io.FileInputStream check = new java.io.FileInputStream(file)) {
          if (check.read(magic) != 2 || magic[0] != 'P' || magic[1] != 'K') valid = false;
        }
      }
      if (!valid) {
        if (file.exists()) file.delete();
        return false;
      }
      return true;
    } catch (Exception error) {
      if (file.exists()) file.delete();
      return false;
    } finally {
      if (conn != null) conn.disconnect();
    }
  }

  private void showUpToDate() {
    if (isFinishing()) return;
    new AlertDialog.Builder(this)
        .setTitle(R.string.update_current_title)
        .setMessage(getString(R.string.update_current_body, currentVersion()))
        .setPositiveButton(android.R.string.ok, null)
        .show();
  }

  private void showUpdateError() {
    if (isFinishing()) return;
    new AlertDialog.Builder(this)
        .setTitle(R.string.update_error_title)
        .setMessage(R.string.update_error_body)
        .setPositiveButton(android.R.string.ok, null)
        .show();
  }

  private void promptUpdate(final String version) {
    if (isFinishing()) return;
    new AlertDialog.Builder(this)
        .setTitle(R.string.update_title)
        .setMessage(getString(R.string.update_body, version))
        .setPositiveButton(R.string.update_now, (dialog, which) -> {
          installRequested = true;
          installUpdate();
        })
        .setNegativeButton(R.string.update_later, (dialog, which) -> {
          installRequested = false;
          getSharedPreferences(PREFS, MODE_PRIVATE)
              .edit()
              .putString(KEY_SKIPPED_VERSION, version)
              .apply();
        })
        .show();
  }

  /** Sends update progress to the Settings page, if it is open. */
  private void emitUpdate(final String state, final String message) {
    ui.post(() -> {
      if (web == null) return;
      String js = "window.__dinosourNative&&window.__dinosourNative.update("
          + JSONObject.quote(state) + "," + JSONObject.quote(message) + ")";
      web.evaluateJavascript(js, null);
    });
  }

  private boolean canInstallUpdates() {
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.O
        || getPackageManager().canRequestPackageInstalls();
  }

  private void installUpdate() {
    if (pendingApk() == null) {
      // Ask the update server once; this also sets pendingUpdate.
      checkForUpdate(true, true);
      return;
    }
    if (!canInstallUpdates()) {
      new AlertDialog.Builder(this)
          .setTitle(R.string.update_install_title)
          .setMessage(R.string.update_install_body)
          .setPositiveButton(R.string.open_settings, (dialog, which) -> {
            try {
              startActivity(new Intent(
                  Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                  Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) {
              /* settings unavailable */
            }
          })
          .setNegativeButton(android.R.string.cancel, (dialog, which) -> installRequested = false)
          .show();
      return;
    }

    Uri apk = Uri.parse("content://" + UpdateProvider.AUTHORITY + "/" + UpdateProvider.FILE_NAME);
    Intent intent = new Intent(Intent.ACTION_VIEW);
    intent.setDataAndType(apk, "application/vnd.android.package-archive");
    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
    pendingUpdate = null;
    installRequested = false;
    emitUpdate("installing", "Opening the installer…");
    try {
      startActivity(intent);
    } catch (Exception error) {
      Toast.makeText(this, R.string.update_failed, Toast.LENGTH_LONG).show();
    }
  }

  /** The downloaded APK, restored from disk after a restart as well. */
  private File pendingApk() {
    if (pendingUpdate != null && pendingUpdate.exists()) return pendingUpdate;
    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    if (prefs.getString(KEY_PENDING_VERSION, "").isEmpty()) return null;
    File file = UpdateProvider.apkFile(this);
    if (!file.exists() || !file.isFile()) return null;
    pendingUpdate = file;
    return file;
  }

  /** Small API exposed to the bundled site as window.Dinosour. */
  public class Bridge {
    /** The bridge is injected into every frame; only the bundled origin may
        call privileged methods (a YouTube embed is cross-origin). */
    private boolean trustedCaller() {
      String url = web == null ? "" : String.valueOf(web.getUrl());
      try {
        android.net.Uri uri = android.net.Uri.parse(url);
        String host = uri.getHost();
        String scheme = uri.getScheme();
        return HOST.equalsIgnoreCase(host) && ("http".equals(scheme) || "https".equals(scheme));
      } catch (Throwable ignored) {
        return false;
      }
    }

    @JavascriptInterface
    public String appVersion() {
      return trustedCaller() ? currentVersion() : "";
    }

    @JavascriptInterface
    public String readyVersion() {
      if (!trustedCaller()) return "";
      SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
      String pending = prefs.getString(KEY_PENDING_VERSION, "");
      if (pending.isEmpty() || !isNewer(pending, currentVersion())) return "";
      File file = UpdateProvider.apkFile(MainActivity.this);
      return file.exists() && file.isFile() ? pending : "";
    }

    @JavascriptInterface
    public void checkNow() {
      if (!trustedCaller()) return;
      ui.post(() -> checkForUpdate(true, true));
    }

    @JavascriptInterface
    public void installNow() {
      if (!trustedCaller()) return;
      ui.post(() -> {
        if (pendingApk() == null) {
          checkForUpdate(true, true);
        } else {
          installRequested = true;
          installUpdate();
        }
      });
    }

    /** Background audio: playback started or stopped in the page. */
    @JavascriptInterface
    public void mediaState(final boolean playing, final String title, final String channel) {
      if (!trustedCaller()) return;
      ui.post(() -> startMedia(playing, title, channel));
    }

    /** Background audio: tear the session down (video closed or page left). */
    @JavascriptInterface
    public void mediaStop() {
      if (!trustedCaller()) return;
      ui.post(() -> {
        stopMediaService();
        if (!resumed && web != null) web.onPause();
      });
    }

    /** Settings → Clear cache. Leaves localStorage (history, likes, playlists) alone. */
    @JavascriptInterface
    public void clearCache() {
      if (!trustedCaller()) return;
      ui.post(() -> {
        if (web == null) return;
        web.clearCache(true);
        web.clearFormData();
      });
    }

    /** Settings → Diagnostics: last uncaught exception, if any. */
    @JavascriptInterface
    public String crashLog() {
      if (!trustedCaller()) return "";
      return CrashLogger.readLast(MainActivity.this);
    }

    /** Settings → Diagnostics: clear the stored crash report. */
    @JavascriptInterface
    public void clearCrashLog() {
      if (!trustedCaller()) return;
      CrashLogger.clear(MainActivity.this);
    }

    /** Background playback: whether the app is exempt from battery optimization. */
    @JavascriptInterface
    public boolean isIgnoringBatteryOptimizations() {
      if (!trustedCaller()) return false;
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
      PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
      return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    /** Background playback: ask the user to exempt the app from battery optimization. */
    @JavascriptInterface
    public void requestIgnoreBatteryOptimizations() {
      if (!trustedCaller()) return;
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
      ui.post(() -> {
        try {
          Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
          intent.setData(Uri.parse("package:" + getPackageName()));
          startActivity(intent);
        } catch (Exception e) {
          try {
            Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            startActivity(fallback);
          } catch (Exception ignored) {
          }
        }
      });
    }

    /** Native player: start playback of a YouTube video through the ExoPlayer service. */
    @JavascriptInterface
    public void playVideo(final String id) {
      if (id == null || !id.matches("[\\w-]{11}")) return;
      if (!trustedCaller()) return;
      ui.post(() -> {
        try {
          currentVideoId = id;
          connectPlayer();
          Intent intent = new Intent(MainActivity.this, PlayerService.class);
          intent.putExtra(PlayerService.EXTRA_VIDEO_URL, "https://www.youtube.com/watch?v=" + id);
          // Android 8+ requires foreground starts for media playback services.
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(MainActivity.this, intent);
          } else {
            startService(intent);
          }
          PlayerView surface = ensurePlayerView();
          if (surface != null) surface.setVisibility(View.VISIBLE);
        } catch (Throwable error) {
          // The video page stays usable (the WebView embed path) if the native
          // player cannot be started on this device.
          if (playerView != null) playerView.setVisibility(View.GONE);
        }
      });
    }

    /** Native player: stop playback and hide the surface. */
    @JavascriptInterface
    public void stopPlayer() {
      if (!trustedCaller()) return;
      ui.post(() -> {
        try {
          if (playerView != null) playerView.setVisibility(View.GONE);
          stopService(new Intent(MainActivity.this, PlayerService.class));
        } catch (Throwable ignored) {
        }
        currentVideoId = null;
      });
    }

    /** Native player: lock-screen / notification pause. */
    @JavascriptInterface
    public void pauseVideo() {
      if (!trustedCaller()) return;
        ui.post(() -> {
            try {
                Intent intent = new Intent(MainActivity.this, PlayerService.class);
                intent.setAction(PlayerService.ACTION_PAUSE);
                startPlayerServiceIntent(intent);
            } catch (Throwable ignored) {
            }
        });
    }

    /** Native player: lock-screen / notification resume. */
    @JavascriptInterface
    public void resumeVideo() {
      if (!trustedCaller()) return;
        ui.post(() -> {
            try {
                Intent intent = new Intent(MainActivity.this, PlayerService.class);
                intent.setAction(PlayerService.ACTION_RESUME);
                startPlayerServiceIntent(intent);
            } catch (Throwable ignored) {
            }
        });
    }

    /** Native player: open the standalone player in picture-in-picture mode. */
    @JavascriptInterface
    public void pipVideo() {
      if (!trustedCaller()) return;
      // A transient extraction failure clears currentVideoId; opening PiP then
      // would show an empty player that immediately no-ops.
      if (currentVideoId == null || currentVideoId.isEmpty()) return;
      ui.post(() -> {
        try {
          Intent intent = new Intent(MainActivity.this, PlayerActivity.class);
          intent.putExtra(PlayerActivity.EXTRA_VIDEO_ID, currentVideoId);
          startActivity(intent);
        } catch (Throwable ignored) {
        }
      });
    }
  }

  /** Android 8+ requires foreground starts for media playback services. */
  private void startPlayerServiceIntent(Intent intent) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      ContextCompat.startForegroundService(this, intent);
    } else {
      startService(intent);
    }
  }

  /** Creates the media3 surface only when playback is actually requested. */
  private PlayerView ensurePlayerView() {
    if (playerView != null) return playerView;
    if (root == null) return null;
    try {
      playerView = new PlayerView(this);
      playerView.setVisibility(View.GONE);
      root.addView(playerView, new FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    } catch (Throwable error) {
      playerView = null;
    }
    return playerView;
  }

  /**
   * Connects to the native player service. Never called from onCreate — all
   * media3 work is deferred until the user actually starts a video, and any
   * failure is contained here instead of crashing the app.
   */
  private void connectPlayer() {
    if (mediaControllerFuture != null) return;
    try {
      SessionToken token = new SessionToken(this, new ComponentName(this, PlayerService.class));
      mediaControllerFuture = new MediaController.Builder(this, token).buildAsync();
      mediaControllerFuture.addListener(() -> {
        try {
          mediaController = mediaControllerFuture.get();
          PlayerView surface = ensurePlayerView();
          if (surface != null) surface.setPlayer(mediaController);
        } catch (Throwable ignored) {
        }
      }, ui::post);
    } catch (Throwable error) {
      mediaControllerFuture = null;
      mediaController = null;
    }
  }

  private void startMedia(boolean playing, String title, String channel) {
    if (playing) ensureNotificationPermission();

    Intent intent = new Intent(this, PlaybackService.class);
    intent.setAction(PlaybackService.ACTION_UPDATE);
    intent.putExtra(PlaybackService.EXTRA_PLAYING, playing);
    if (title != null) intent.putExtra(PlaybackService.EXTRA_TITLE, title);
    if (channel != null) intent.putExtra(PlaybackService.EXTRA_CHANNEL, channel);

    try {
      if (playing) {
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
        else startService(intent);
      } else if (PlaybackService.RUNNING) {
        startService(intent);
      }
    } catch (Exception ignored) {
      // Foreground start can be refused while the app is in the background.
    }
  }

  private void stopMediaService() {
    // Always dispatch an idempotent stop: RUNNING is a lifecycle flag that can
    // be false while the service is still starting, which previously dropped
    // the stop and left audio + notification alive. stopService() needs no
    // running-service precondition and works from the background on API 26+.
    Intent intent = new Intent(this, PlaybackService.class);
    intent.setAction(PlaybackService.ACTION_STOP);
    try {
      stopService(intent);
    } catch (Exception ignored) {
      // Nothing to stop.
    }
  }

  private void ensureNotificationPermission() {
    if (Build.VERSION.SDK_INT < 33 || notifPrompted) return;
    if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
      return;
    }
    notifPrompted = true;
    requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 809);
  }

  /** Called by the playback service on the main thread. */
  static void sendMediaCommand(final String action) {
    final MainActivity activity = instance.get();
    if (activity == null) return;
    activity.runOnUiThread(() -> {
      if (activity.isFinishing() || activity.isDestroyed() || activity.web == null) return;
      activity.web.evaluateJavascript(
          "window.__dinosourMediaCommand&&window.__dinosourMediaCommand("
              + JSONObject.quote(action) + ")",
          null);
    });
  }

  /** Native extraction failed — let the page fall back to the YouTube embed.
      Only clear the tracked video id when it is the one that actually failed, so
      a late failure for an old video cannot blank a newer one's PiP state. */
  static void notifyNativeFailure(final String failedVideoId) {
    final MainActivity activity = instance.get();
    if (activity == null) return;
    activity.ui.post(() -> {
      // Extraction failed: the embed takes over, so PiP must not reopen a
      // stale native video id.
      if (failedVideoId == null || failedVideoId.equals(activity.currentVideoId)) {
        activity.currentVideoId = null;
      }
      if (activity.playerView != null) activity.playerView.setVisibility(View.GONE);
      if (activity.web == null) return;
      activity.web.evaluateJavascript(
          "window.__dinosourNativeFailed&&window.__dinosourNativeFailed()", null);
    });
  }

  /** Tells the page whether the app is foregrounded, so hidden embeds can be
      kept alive only while the user actually expects audio to continue. */
  private void sendAppVisibility(final boolean visible) {
    final WebView view = web;
    if (view == null) return;
    ui.post(() -> {
      try {
        view.evaluateJavascript(
            "window.__dinosourAppVisible&&window.__dinosourAppVisible(" + visible + ")",
            null);
      } catch (Throwable ignored) {
        /* WebView was destroyed between scheduling and running this call. */
      }
    });
  }

  private JSONObject getJson(String url) throws Exception {
    HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
    conn.setConnectTimeout(8000);
    conn.setReadTimeout(8000);
    conn.setRequestProperty("User-Agent", "dinosour-app");
    conn.setRequestProperty("Accept", "application/vnd.github+json");
    int code = conn.getResponseCode();
    InputStream in = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
    if (in == null) {
      conn.disconnect();
      throw new Exception("HTTP " + code);
    }
    try (InputStream stream = in) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buffer = new byte[8192];
      int n;
      while ((n = stream.read(buffer)) != -1) out.write(buffer, 0, n);
      String body = out.toString("UTF-8");
      if (code < 200 || code >= 300) {
        // GitHub 403 rate-limit JSON must not be parsed as a successful check.
        throw new Exception("HTTP " + code + ": " + body.substring(0, Math.min(body.length(), 200)));
      }
      return new JSONObject(body);
    } finally {
      conn.disconnect();
    }
  }

  private String currentVersion() {
    try {
      return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
    } catch (PackageManager.NameNotFoundException error) {
      return "0";
    }
  }

  private static boolean isNewer(String remote, String local) {
    String[] a = remote.split("[.-]");
    String[] b = local.split("[.-]");
    for (int i = 0; i < Math.max(a.length, b.length); i++) {
      int x = i < a.length ? number(a[i]) : 0;
      int y = i < b.length ? number(b[i]) : 0;
      if (x != y) return x > y;
    }
    return false;
  }

  private static int number(String value) {
    try {
      StringBuilder digits = new StringBuilder();
      for (char c : String.valueOf(value).toCharArray()) {
        if (Character.isDigit(c)) digits.append(c);
      }
      return digits.length() == 0 ? 0 : Integer.parseInt(digits.toString());
    } catch (Exception error) {
      return 0;
    }
  }

  /* ------------------------------------------------------- window chrome */

  @SuppressWarnings("deprecation")
  private void hideSystemUi() {
    getWindow().getDecorView().setSystemUiVisibility(
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
  }

  @SuppressWarnings("deprecation")
  private void showSystemUi() {
    getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
  }

  @Override
  @SuppressWarnings("deprecation")
  public void onBackPressed() {
    if (customView != null) {
      WebChromeClient client = web.getWebChromeClient();
      if (client != null) client.onHideCustomView();
      return;
    }
    if (web.canGoBack()) {
      web.goBack();
    } else {
      super.onBackPressed();
    }
  }

  @Override
  protected void onPause() {
    resumed = false;
    sendAppVisibility(false);
    // While audio is playing in the background, keep the page (and the embed) alive:
    // do not pause the WebView, and keep its timers running so the keep-alive retry
    // and the media session stay active.
    if (web != null) {
      if (!PlaybackService.RUNNING) web.onPause();
      else web.resumeTimers();
    }
    super.onPause();
  }

  @Override
  protected void onResume() {
    super.onResume();
    resumed = true;
    sendAppVisibility(true);
    if (web != null) web.onResume();
    if (pendingUpdate != null && pendingUpdate.exists() && installRequested && canInstallUpdates()) {
      installUpdate();
    } else if (!checkedThisLaunch) {
      // Always look once when the app is opened, then throttle background resumes.
      checkedThisLaunch = true;
      // REA finding: forcing a GitHub API call on every launch can hit the
      // unauthenticated 60/hour rate limit. The normal 15-minute throttle is
      // plenty for a release that ships once every few days. Delay it until
      // after first paint so it does not compete with the WebView's startup.
      ui.postDelayed(() -> {
        if (resumed) checkForUpdate(false, false);
      }, 2000);
    } else {
      checkForUpdate();
    }
  }

  private void recordMemoryEvent(String what) {
    long now = System.currentTimeMillis();
    if (now - lastMemEvent < 60000) return;
    lastMemEvent = now;
    final Context app = getApplicationContext();
    io.execute(() -> CrashLogger.recordEvent(app, what));
  }

  @Override
  public void onLowMemory() {
    super.onLowMemory();
    recordMemoryEvent("System low memory");
  }

  @Override
  public void onTrimMemory(int level) {
    super.onTrimMemory(level);
    if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) {
      recordMemoryEvent("Trim memory level " + level);
    }
  }

  @Override
  protected void onDestroy() {
    instance = new WeakReference<>(null);
    stopMediaService();
    try {
      if (mediaControllerFuture != null) MediaController.releaseFuture(mediaControllerFuture);
      if (playerView != null) {
        playerView.setPlayer(null);
        playerView = null;
      }
    } catch (Throwable ignored) {
    }
    io.shutdownNow();
    if (web != null) {
      web.loadUrl("about:blank");
      web.destroy();
    }
    super.onDestroy();
  }
}
