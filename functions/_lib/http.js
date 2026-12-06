// Shared JSON response helpers for the Pages Functions.

export function json(body, { status = 200, maxAge = 0 } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge > 0 ? `public, max-age=${maxAge}, s-maxage=${maxAge}` : 'no-store',
      ...(body?.retryAfter ? { 'retry-after': String(body.retryAfter) } : {}),
    },
  });
}

/** Serve from the edge cache when possible, otherwise run `build` and cache it. */
export async function cachedJson(request, maxAge, build) {
  const cache = globalThis.caches?.default;
  let cacheKey = null;
  if (cache) {
    cacheKey = new Request(request.url, { method: 'GET' });
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch {
      /* cache is a bonus, never a requirement */
    }
  }

  let built;
  try {
    built = await build();
  } catch (err) {
    // An upstream 429/timeout must still produce JSON on Pages, not a raw 500.
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
      ? err.status
      : 502;
    return json({
      ok: false,
      error: err?.message || 'The upstream service is unavailable right now.',
      status,
      ...(err?.retryAfter ? { retryAfter: err.retryAfter } : {}),
    }, { status });
  }
  const { body, status = 200, maxAge: builtMaxAge } = built;
  const age = builtMaxAge === undefined ? maxAge : builtMaxAge;
  const response = json(body, { status, maxAge: status === 200 ? age : 0 });

  if (cache && cacheKey && status === 200 && age > 0) {
    try {
      await cache.put(cacheKey, response.clone());
    } catch {
      /* ignore cache write failures */
    }
  }
  return response;
}
