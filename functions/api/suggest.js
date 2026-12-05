import { suggestYouTube } from '../_lib/youtube.js';
import { cachedJson } from '../_lib/http.js';

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
  if (!q) return cachedJson(request, 0, async () => ({ body: { suggestions: [] } }));

  // Keep the fetch inside build() so a cache hit does not call Google at all.
  // A transient/failed upstream must not poison the cache for an hour.
  return cachedJson(request, 3600, async () => {
    let suggestions;
    try {
      suggestions = await suggestYouTube(q);
    } catch (err) {
      // Upstream rate limits must stay visible, not become an empty success.
      if (err?.status) throw err;
      suggestions = [];
    }
    return {
      body: { suggestions },
      maxAge: suggestions.length ? 3600 : 0,
    };
  });
}
