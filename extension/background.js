// Keeps the "paused sites" list in sync with a dynamic allow rule,
// so pausing a site in the popup stops network blocking there too.

const PAUSE_RULE_ID = 1;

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

chrome.runtime.onInstalled.addListener(syncPauseRule);
chrome.runtime.onStartup?.addListener(syncPauseRule);
chrome.storage.onChanged.addListener((changes) => {
  if (changes.pausedSites) syncPauseRule();
});
