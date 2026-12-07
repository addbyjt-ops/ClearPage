const $ = (id) => document.getElementById(id);

// Status check: shows whether Safari loaded the rules and gave website access.
(async () => {
  const lines = [`Version: ${chrome.runtime.getManifest().version}`];
  const declared = chrome.runtime.getManifest().declarative_net_request.rule_resources.map((r) => r.id);
  try {
    const enabled = await chrome.declarativeNetRequest.getEnabledRulesets();
    lines.push(`Rule sets on: ${enabled.length} of ${declared.length}`);
    const off = declared.filter((id) => !enabled.includes(id));
    if (off.length) lines.push(`  NOT loaded: ${off.join(', ')}`);
  } catch (e) { lines.push(`Rule sets: error ${e.message}`); }
  try {
    const n = await chrome.declarativeNetRequest.getAvailableStaticRuleCount();
    lines.push(`Spare rule capacity: ${n}`);
  } catch { /* not supported in this Safari */ }
  try {
    const all = await chrome.permissions.contains({ origins: ['<all_urls>'] });
    lines.push(`Access to all websites: ${all ? 'yes' : 'NO'}`);
  } catch (e) { lines.push(`Website access: error ${e.message}`); }
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'clearpage-status' });
    lines.push(`Hiding on this page: ${res?.hidden ?? 0} selectors active`);
  } catch { lines.push('Hiding on this page: NOT running'); }
  $('diag').textContent = lines.join('\n');
})();

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try { host = new URL(tab.url).hostname.replace(/^www\./, ''); } catch {}

  if (!host) {
    $('site').textContent = 'No website in this tab';
    return;
  }
  $('site').textContent = host;

  const render = (pausedSites) => {
    const paused = pausedSites.includes(host);
    $('status').textContent = paused ? 'Paused on this site' : 'Blocking ads and trackers';
    $('status').className = 'status' + (paused ? '' : ' on');
    $('toggle').textContent = paused ? 'Resume blocking here' : 'Pause on this site';
    $('toggle').hidden = false;
  };

  let { pausedSites = [] } = await chrome.storage.local.get('pausedSites');
  render(pausedSites);

  $('toggle').addEventListener('click', async () => {
    pausedSites = pausedSites.includes(host)
      ? pausedSites.filter((d) => d !== host)
      : [...pausedSites, host];
    await chrome.storage.local.set({ pausedSites });
    render(pausedSites);
    chrome.tabs.reload(tab.id);
  });
})();
