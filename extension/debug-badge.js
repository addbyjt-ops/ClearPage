// Small on-page status badge for troubleshooting. Off unless DEBUG is true
// or storage has { debug: true }.
(() => {
  const DEBUG = false;
  if (window !== window.top) return;

  const show = () => {
    const root = document.documentElement;
    const box = document.createElement('div');
    box.id = 'clearpage-debug';
    box.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;background:#0b3d2a;color:#fff;' +
      'font:11px/1.35 ui-monospace,Menlo,monospace;padding:5px 8px;border-radius:6px;opacity:.92;pointer-events:none;white-space:pre';
    let bg = null;
    const ask = () => {
      try { chrome.runtime.sendMessage({ type: 'clearpage-bg-status' }, (r) => { bg = r || bg; }); } catch {}
    };
    ask();
    setInterval(ask, 3000);

    const render = () => {
      const d = root.dataset;
      const lines = [
        `ClearPage ${bg?.version ?? '?'} | rules ${bg ? `${bg.enabled}/${bg.declared}` : 'no reply'} | hide ${d.clearpageHidden ?? 'off'}`,
      ];
      lines.push(`guard ${d.clearpageGuard ?? 'NO'} | strict ${d.clearpageStrict ?? 0} | stopped ${d.clearpagePopups || 0} | register: ${bg?.guardRegistration ?? '?'}`);
      if (/(^|\.)youtube\.com$/.test(location.hostname)) {
        lines.push(`yt page-script: ${d.clearpageYt === '1' ? `yes (${d.clearpageVia || '?'})` : 'NO'} | register: ${bg?.ytRegistration ?? '?'}`);
        lines.push(`pruned ${d.clearpagePruned || 0} | ad now ${d.clearpageAd ?? '?'} | skips ${d.clearpageSkips || 0} | restarts ${d.clearpageReloads || 0}`);
      }
      box.textContent = lines.join('\n');
      if (!box.isConnected && document.body) document.body.appendChild(box);
    };
    setInterval(render, 500);
  };

  if (DEBUG) return show();
  try { chrome.storage.local.get('debug', ({ debug }) => { if (debug) show(); }); } catch {}
})();
