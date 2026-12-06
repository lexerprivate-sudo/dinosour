package com.dinosour.app;

import org.schabi.newpipe.extractor.downloader.Downloader;
import org.schabi.newpipe.extractor.downloader.Request;
import org.schabi.newpipe.extractor.downloader.Response;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

/**
 * Minimal NewPipeExtractor downloader backed by HttpURLConnection. Without an
 * initialized downloader, StreamInfo.getInfo() throws and native playback always
 * falls back to the WebView embed.
 */
final class DinosourDownloader extends Downloader {
  @Override
  public Response execute(Request request) throws IOException {
    HttpURLConnection conn = (HttpURLConnection) new URL(request.url()).openConnection();
    conn.setRequestMethod(request.httpMethod());
    conn.setConnectTimeout(15000);
    conn.setReadTimeout(20000);
    conn.setInstanceFollowRedirects(true);
    conn.setRequestProperty("User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
    Map<String, List<String>> headers = request.headers();
    if (headers != null) {
      for (Map.Entry<String, List<String>> header : headers.entrySet()) {
        if (header.getKey() == null || header.getValue() == null) continue;
        for (String value : header.getValue()) {
          conn.addRequestProperty(header.getKey(), value);
        }
      }
    }
    byte[] data = request.dataToSend();
    if (data != null && data.length > 0) {
      conn.setDoOutput(true);
      try (OutputStream out = conn.getOutputStream()) {
        out.write(data);
      }
    }
    int code = conn.getResponseCode();
    InputStream in = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
    StringBuilder body = new StringBuilder();
    if (in != null) {
      try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
        String line;
        while ((line = reader.readLine()) != null) body.append(line).append('\n');
      }
    }
    return new Response(code, conn.getResponseMessage(), conn.getHeaderFields(),
        body.toString(), conn.getURL().toString());
  }
}
