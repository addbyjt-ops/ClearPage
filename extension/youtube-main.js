// Runs inside YouTube's own page (MAIN world) before YouTube's scripts.
// Strips ad instructions out of the player data so the player never schedules
// pre-roll / mid-roll ads. Same idea as uBlock Origin's "json-prune" for YouTube.
(() => {
  if (window.__clearpageYT) return;
  window.__clearpageYT = true;
  document.documentElement.dataset.clearpageYt = '1'; // tells youtube-loader.js it worked

  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams', 'adBreakParams'];

  const prune = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 6) return obj;
    for (const k of AD_KEYS) if (k in obj) delete obj[k];
    // Player data can be nested (e.g. { playerResponse: {...} } or arrays of responses).
    if (Array.isArray(obj)) obj.forEach((v) => prune(v, depth + 1));
    else for (const k of ['playerResponse', 'response', 'data']) if (obj[k]) prune(obj[k], depth + 1);
    return obj;
  };

  // 1) Initial page load: YouTube assigns window.ytInitialPlayerResponse.
  let initial;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      get: () => initial,
      set: (v) => { initial = prune(v); },
    });
  } catch {}

  // 2) JSON parsed by YouTube's scripts.
  const origParse = JSON.parse;
  JSON.parse = function (...args) {
    const out = origParse.apply(this, args);
    try {
      if (out && typeof out === 'object' && (out.adPlacements || out.playerAds || out.adSlots || out.playerResponse)) prune(out);
    } catch {}
    return out;
  };

  // 3) Player / next responses fetched while navigating between videos.
  const origJson = Response.prototype.json;
  Response.prototype.json = async function (...args) {
    const out = await origJson.apply(this, args);
    try {
      if (/\/youtubei\/v1\/(player|next|browse|reel)/.test(this.url)) prune(out);
    } catch {}
    return out;
  };

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      if (/\/youtubei\/v1\/player/.test(url)) {
        const text = await res.clone().text();
        if (/"(adPlacements|playerAds|adSlots)"/.test(text)) {
          const body = JSON.stringify(prune(origParse(text)));
          return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
        }
      }
    } catch {}
    return res;
  };
})();
