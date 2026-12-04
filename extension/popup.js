const $ = (id) => document.getElementById(id);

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
