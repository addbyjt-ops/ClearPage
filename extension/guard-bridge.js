// Links the in-page guard (page-guard.js) with the extension: tells it whether
// this site is strict or paused, makes sure it is present, and passes its
// reports to the background worker.
(() => {
  const root = () => document.documentElement;
  const send = (msg) => { try { chrome.runtime.sendMessage(msg)?.catch?.(() => {}); } catch {} };
  let strict = false;
  let lastPing = 0;

  const configure = (cfg) => {
    if (!cfg || !root()) return;
    if (cfg.paused) { root().dataset.clearpageOff = '1'; return; }
    if (cfg.strict) { strict = true; root().dataset.clearpageStrict = '1'; }
    // The first page after Safari starts can load before the guard is registered.
    if (!root().dataset.clearpageGuard) send({ type: 'clearpage-ensure', what: 'guard' });
  };
  try {
    chrome.runtime.sendMessage({ type: 'clearpage-guard-config' }).then(configure, () => {});
  } catch {}

  document.addEventListener('clearpage-guard', (e) => {
    let info;
    try { info = JSON.parse(e.detail); } catch { return; }
    if (!info || (info.kind !== 'block' && info.kind !== 'allow')) return;
    send({ type: 'clearpage-guard-event', kind: info.kind, reason: String(info.reason || ''), url: String(info.url || '') });
  });

  // On strict sites the background worker closes ad tabs that open right after a
  // click, so it needs to know when a click happened here.
  addEventListener('pointerdown', (e) => {
    if (!strict || !e.isTrusted || Date.now() - lastPing < 400) return;
    lastPing = Date.now();
    send({ type: 'clearpage-gesture' });
  }, true);

  // The site was just caught hijacking a click: go strict in every frame, now.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'clearpage-strict-now' && root() && root().dataset.clearpageOff !== '1') {
      strict = true;
      root().dataset.clearpageStrict = '1';
    }
  });

  if (window === window.top) {
    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg?.type === 'clearpage-guard-status') {
        reply({ guard: root()?.dataset.clearpageGuard || '', strict, popups: Number(root()?.dataset.clearpagePopups || 0) });
      }
    });
  }
})();
