// Runs inside YouTube's own page (MAIN world) before YouTube's scripts.
// Strips ad instructions out of the player data so the player never schedules
// pre-roll / mid-roll ads. Same idea as uBlock Origin's "json-prune" for YouTube.
// Registered from background.js (scripting.registerContentScripts, world MAIN);
// youtube-loader.js is a fallback injector.
(() => {
  if (window.__clearpageYT) return;
  window.__clearpageYT = true;
  const root = document.documentElement;
  root.dataset.clearpageYt = '1'; // tells the isolated-world scripts it is running

  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams', 'adBreakParams'];
  let pruned = 0;

  const prune = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 6) return obj;
    if (Array.isArray(obj)) { obj.forEach((v) => prune(v, depth + 1)); return obj; }
    for (const k of AD_KEYS) {
      if (k in obj) { delete obj[k]; pruned++; root.dataset.clearpagePruned = String(pruned); }
    }
    // Player data can be nested (e.g. { playerResponse: {...} }).
    for (const k of ['playerResponse', 'response', 'data']) if (obj[k]) prune(obj[k], depth + 1);
    return obj;
  };
  const hasAds = (text) => /"(adPlacements|playerAds|adSlots)"/.test(text);

  // 1) Initial page load: YouTube assigns window.ytInitialPlayerResponse.
  let initial = window.ytInitialPlayerResponse ? prune(window.ytInitialPlayerResponse) : undefined;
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

  // 3) Player responses fetched while navigating between videos.
  const PLAYER_URL = /\/youtubei\/v1\/(player|get_watch)|\/playlist\?list=|\/watch\?[tv]=/;

  const origJson = Response.prototype.json;
  Response.prototype.json = async function (...args) {
    const out = await origJson.apply(this, args);
    try { if (PLAYER_URL.test(this.url)) prune(out); } catch {}
    return out;
  };

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      if (PLAYER_URL.test(url) && (res.headers.get('content-type') || '').includes('json')) {
        const text = await res.clone().text();
        if (hasAds(text)) {
          const body = JSON.stringify(prune(origParse(text)));
          const clean = new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
          for (const k of ['url', 'type', 'redirected']) {
            try { Object.defineProperty(clean, k, { value: res[k] }); } catch {}
          }
          return clean;
        }
      }
    } catch {}
    return res;
  };

  // 4) Same for XMLHttpRequest.
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      if (PLAYER_URL.test(String(url))) {
        this.addEventListener('readystatechange', () => {
          if (this.readyState !== 4) return;
          try {
            const type = this.responseType;
            if (type === '' || type === 'text') {
              const text = this.responseText;
              if (!hasAds(text)) return;
              const body = JSON.stringify(prune(origParse(text)));
              Object.defineProperty(this, 'responseText', { value: body });
              Object.defineProperty(this, 'response', { value: body });
            } else if (type === 'json') {
              prune(this.response);
            }
          } catch {}
        });
      }
    } catch {}
    return origOpen.call(this, method, url, ...rest);
  };

  // 5) Last resort for ads that still play (e.g. stitched into the stream or not
  // seekable): restart the real video through the player's own API. The new
  // player request goes through the pruning above, so it comes back ad-free.
  let lastContentTime = 0;
  let adSince = 0;
  let reloads = 0;
  let lastVideoId = '';
  setInterval(() => {
    const player = document.getElementById('movie_player');
    if (!player || root.dataset.clearpagePaused === '1') return;
    const adShowing = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
    let videoId = '';
    try { videoId = player.getVideoData?.().video_id || ''; } catch {}
    if (videoId && videoId !== lastVideoId && !adShowing) { lastVideoId = videoId; lastContentTime = 0; reloads = 0; }

    if (!adShowing) {
      adSince = 0;
      try { lastContentTime = player.getCurrentTime?.() || lastContentTime; } catch {}
      return;
    }
    if (!adSince) adSince = Date.now();
    // Give the quick skip (youtube-skip.js) 1.5 s first.
    if (Date.now() - adSince < 1500 || reloads >= 3) return;
    const id = new URLSearchParams(location.search).get('v') || lastVideoId;
    if (!id || typeof player.loadVideoById !== 'function') return;
    reloads++;
    adSince = 0;
    root.dataset.clearpageReloads = String(reloads);
    try { player.loadVideoById({ videoId: id, startSeconds: Math.floor(lastContentTime) }); } catch {}
  }, 500);
})();
