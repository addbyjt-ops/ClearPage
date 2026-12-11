// Element hiding: removes the empty boxes and banners that ads leave behind.
(() => {
  const data = globalThis.__CLEARPAGE_COSMETIC__;
  if (!data) return;
  const host = location.hostname.toLowerCase();
  let activeCount = 0;

  // Answer the popup's status check (top frame only).
  if (window === window.top) {
    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg?.type === 'clearpage-status') reply({ hidden: activeCount });
    });
  }

  // host itself plus each parent domain: a.b.example.com -> b.example.com -> example.com
  const parents = [];
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) parents.push(h);
  // "name.*" entries (uBlock Origin lists) match the name under any ending: .com, .to, .co.uk ...
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    for (let cut = 1; cut <= 2 && labels.length - cut > i; cut++) parents.push(labels.slice(i, labels.length - cut).join('.') + '.*');
  }
  const onSite = (domains) => domains.some((d) => parents.includes(d));

  const apply = () => {
    const unhide = new Set(parents.flatMap((d) => data.specificUnhide[d] || []));
    const selectors = [];

    if (!onSite(data.generichideSites)) {
      for (const s of data.genericSelectors) if (!unhide.has(s)) selectors.push(s);
      for (const [s, except] of Object.entries(data.genericConditional)) {
        if (!unhide.has(s) && !onSite(except)) selectors.push(s);
      }
    }
    for (const d of parents) for (const s of data.specificHide[d] || []) if (!unhide.has(s)) selectors.push(s);
    activeCount = selectors.length;
    if (window === window.top) document.documentElement.dataset.clearpageHidden = String(activeCount);
    if (!selectors.length) return;

    const style = document.createElement('style');
    style.id = 'clearpage-cosmetic';
    // One rule per selector: a selector Safari can't parse only drops itself, not the rest.
    style.textContent = selectors.map((s) => `${s}{display:none!important}`).join('\n');
    (document.head || document.documentElement).appendChild(style);
  };

  // Respect "Pause on this site" from the popup.
  try {
    chrome.storage.local.get('pausedSites', ({ pausedSites = [] }) => {
      if (!onSite(pausedSites)) apply();
    });
  } catch {
    apply();
  }
})();
