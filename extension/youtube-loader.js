// Safari can't declare MAIN-world content scripts, so this isolated-world
// script injects youtube-main.js into YouTube's own page as early as possible.
(() => {
  const root = document.documentElement;
  if (!root || root.dataset.clearpageYt) return;

  const injected = () => root.dataset.clearpageYt === '1';

  // Fallback: inline copy carrying the page's CSP nonce (taken from YouTube's first script).
  const injectInline = async () => {
    if (injected()) return;
    const code = await (await fetch(chrome.runtime.getURL('youtube-main.js'))).text();
    const withNonce = (nonce) => {
      if (injected()) return;
      const s = document.createElement('script');
      if (nonce) s.nonce = nonce;
      s.textContent = code;
      (document.head || root).prepend(s);
      s.remove();
    };
    const existing = document.querySelector('script[nonce]');
    if (existing) return withNonce(existing.nonce || existing.getAttribute('nonce'));
    const mo = new MutationObserver(() => {
      const sc = document.querySelector('script[nonce]');
      if (sc) { mo.disconnect(); withNonce(sc.nonce || sc.getAttribute('nonce')); }
    });
    mo.observe(root, { childList: true, subtree: true });
  };

  const inject = () => {
    // Preferred: load the bundled file directly.
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('youtube-main.js');
    s.async = false;
    s.onload = () => { s.remove(); if (!injected()) injectInline(); };
    s.onerror = () => { s.remove(); injectInline(); };
    (document.head || root).prepend(s);
  };

  // Skip when the user paused ClearPage on YouTube.
  try {
    chrome.storage.local.get('pausedSites', ({ pausedSites = [] }) => {
      if (!pausedSites.some((d) => location.hostname === d || location.hostname.endsWith('.' + d))) inject();
    });
  } catch {
    inject();
  }
})();
