// Fallback only. background.js registers youtube-main.js as a MAIN-world script.
// If that didn't run on this page, try to inject it from here.
(() => {
  const root = document.documentElement;
  if (!root) return;
  const injected = () => root.dataset.clearpageYt === '1';

  const injectInline = async () => {
    if (injected()) return;
    const code = await (await fetch(chrome.runtime.getURL('youtube-main.js'))).text();
    const withNonce = (nonce) => {
      if (injected()) return;
      try {
        const s = document.createElement('script');
        if (nonce) s.nonce = nonce;
        s.textContent = code;
        (document.head || root).prepend(s);
        s.remove();
        if (injected()) root.dataset.clearpageVia = 'inline';
      } catch {}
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
    if (injected()) return;
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('youtube-main.js');
    s.async = false;
    s.onload = () => { s.remove(); if (injected()) root.dataset.clearpageVia ||= 'src'; else injectInline(); };
    s.onerror = () => { s.remove(); injectInline(); };
    (document.head || root).prepend(s);
  };

  // The registered script normally runs before this one. If it didn't (first page
  // after launch), ask the background worker to put it into this page, and also
  // try the direct injection.
  queueMicrotask(() => {
    if (injected()) { root.dataset.clearpageVia = 'registered'; return; }
    try { chrome.runtime.sendMessage({ type: 'clearpage-ensure-yt' }).catch?.(() => {}); } catch {}
    setTimeout(() => { if (injected()) root.dataset.clearpageVia ||= 'late'; }, 1500);
    inject();
  });
})();
