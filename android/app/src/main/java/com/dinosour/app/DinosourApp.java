package com.dinosour.app;

import android.app.Application;

/**
 * Installs the crash logger before any Activity, Service or ContentProvider is
 * created, so even very early startup failures are captured.
 */
public class DinosourApp extends Application {
  @Override
  public void onCreate() {
    super.onCreate();
    CrashLogger.install(this);
    try {
      // ExoPlayer extraction needs an initialized NewPipeExtractor downloader;
      // otherwise StreamInfo.getInfo() throws and every video falls back to the
      // WebView embed, losing real background playback.
      org.schabi.newpipe.extractor.NewPipe.init(
          new DinosourDownloader(),
          org.schabi.newpipe.extractor.localization.Localization.DEFAULT);
    } catch (Throwable ignored) {
      // Keep the app usable if the extractor stack is unavailable.
    }
  }
}
