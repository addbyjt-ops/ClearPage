// Background worker:
//  - keeps the "paused sites" list in sync with a dynamic allow rule
//  - registers the YouTube page-level (MAIN world) script
//  - answers status questions from the popup and the debug badge

const PAUSE_RULE_ID = 1;
const YT_SCRIPT_ID = 'clearpage-youtube-main';
let ytRegistration = 'not attempted';

async function syncPauseRule() {
  const { pausedSites = [] } = await chrome.storage.local.get('pausedSites');
  const addRules = pausedSites.length
    ? [{
        id: PAUSE_RULE_ID,
        priority: 100,
        action: { type: 'allowAllRequests' },
        condition: { requestDomains: pausedSites, resourceTypes: ['main_frame', 'sub_frame'] },
      }]
    : [];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [PAUSE_RULE_ID], addRules });
}

async function syncYouTubeScript() {
  try {
    const { pausedSites = [] } = await chrome.storage.local.get('pausedSites');
    const paused = pausedSites.includes('youtube.com');
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [YT_SCRIPT_ID] });
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [YT_SCRIPT_ID] });
    if (paused) { ytRegistration = 'paused'; return; }
    await chrome.scripting.registerContentScripts([{
      id: YT_SCRIPT_ID,
      js: ['youtube-main.js'],
      matches: ['*://*.youtube.com/*'],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: false, // Safari fails to store persistent MAIN-world scripts; re-registered on every start
    }]);
    ytRegistration = 'ok';
  } catch (e) {
    ytRegistration = `failed: ${e?.message || e}`;
  }
}

const syncAll = () => Promise.all([syncPauseRule(), syncYouTubeScript()]);

chrome.runtime.onInstalled.addListener(syncAll);
chrome.runtime.onStartup?.addListener(syncAll);
chrome.storage.onChanged.addListener((changes) => {
  if (changes.pausedSites) syncAll();
});
syncYouTubeScript();

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'clearpage-bg-status') return;
  (async () => {
    const declared = chrome.runtime.getManifest().declarative_net_request.rule_resources.length;
    let enabled = -1;
    try { enabled = (await chrome.declarativeNetRequest.getEnabledRulesets()).length; } catch {}
    reply({ version: chrome.runtime.getManifest().version, declared, enabled, ytRegistration });
  })();
  return true; // async reply
});
