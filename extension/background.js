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

// ---- Toolbar icon animation -------------------------------------------------
// The character glances around and blinks when a page finishes loading, when you
// switch tabs, and about once a minute. It plays in short bursts so the
// background worker can go back to sleep in between.

const FRAME = (name) => ({
  32: `icons/frames/${name}-32.png`,
  48: `icons/frames/${name}-48.png`,
  96: `icons/frames/${name}-96.png`,
});
// [frame, how long to hold it in ms]
const LOOK_AROUND = [
  ['look-left', 450], ['center', 160], ['look-right-soft', 140], ['look-right', 450],
  ['look-right-soft', 140], ['center', 300], ['closed', 160], ['center', 0],
];
const BLINK = [['closed', 170], ['center', 150], ['closed', 170], ['center', 0]];

// Safari never settles the promise from action.setIcon, so awaiting it froze the
// animation on its first frame. Fire the change and move on.
function setFrame(name) {
  try {
    const p = chrome.action.setIcon({ path: FRAME(name) });
    p?.catch?.(() => {});
  } catch {}
}

let animating = false;
let lastPlayed = 0;

async function play(sequence, minGapMs = 1500) {
  if (animating || Date.now() - lastPlayed < minGapMs) return;
  animating = true;
  try {
    for (const [name, hold] of sequence) {
      setFrame(name);
      if (hold) await new Promise((r) => setTimeout(r, hold));
    }
  } catch {
    setFrame('center');
  } finally {
    animating = false;
    lastPlayed = Date.now();
  }
}

chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.status === 'complete' && tab.active) play(LOOK_AROUND);
});
chrome.tabs.onActivated.addListener(() => play(BLINK));
chrome.runtime.onInstalled.addListener(() => play(LOOK_AROUND, 0));
chrome.runtime.onStartup?.addListener(() => play(LOOK_AROUND, 0));

try {
  chrome.alarms.create('clearpage-blink', { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'clearpage-blink') play(BLINK, 0); });
} catch {}
