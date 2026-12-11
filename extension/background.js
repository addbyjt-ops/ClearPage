// Background worker:
//  - keeps the "paused sites" list in sync with a dynamic allow rule
//  - registers the page-level (MAIN world) scripts: YouTube, and the pop-up guard
//  - closes ad tabs that sites open, and keeps the list of strict sites
//  - answers status questions from the popup and the debug badge

const PAUSE_RULE_ID = 1;
const YT_SCRIPT_ID = 'clearpage-youtube-main';
const GUARD_SCRIPT_ID = 'clearpage-page-guard';
let ytRegistration = 'not attempted';
let guardRegistration = 'not attempted';

// Known ad pop-up addresses, generated from the filter lists.
try { importScripts('popup-data.js'); } catch {}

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

// Some Safari extension calls never settle their promise, so never wait on one forever.
const settle = (promise, ms = 1500) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(undefined), ms))]);

const YT_SCRIPT = {
  id: YT_SCRIPT_ID,
  js: ['youtube-main.js'],
  matches: ['*://*.youtube.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
};
// The in-page guard: site scripts + pop-up guard, on every site and in every frame.
const GUARD_SCRIPT = {
  id: GUARD_SCRIPT_ID,
  js: ['scriptlet-data.js', 'page-guard.js'],
  matches: ['*://*/*'],
  allFrames: true,
  runAt: 'document_start',
  world: 'MAIN',
};

async function register(script) {
  const present = async () => ((await settle(chrome.scripting.getRegisteredContentScripts({ ids: [script.id] }))) || []).length > 0;
  try {
    // Persistent: Safari re-applies it at launch, before the worker has started.
    await chrome.scripting.registerContentScripts([{ ...script, persistAcrossSessions: true }]);
    return 'ok (persistent)';
  } catch {
    // Safari can fail to save the registration yet still apply it for this session.
    if (await present()) return 'ok (this session)';
    await chrome.scripting.registerContentScripts([{ ...script, persistAcrossSessions: false }]);
    return 'ok (this session)';
  }
}

async function syncYouTubeScript() {
  try {
    const { pausedSites = [] } = (await settle(chrome.storage.local.get('pausedSites'))) || {};
    const paused = pausedSites.includes('youtube.com');
    const existing = (await settle(chrome.scripting.getRegisteredContentScripts({ ids: [YT_SCRIPT_ID] }))) || [];
    if (paused) {
      if (existing.length) await settle(chrome.scripting.unregisterContentScripts({ ids: [YT_SCRIPT_ID] }));
      ytRegistration = 'paused';
      return;
    }
    if (existing.length) { ytRegistration = 'ok (already registered)'; return; }
    ytRegistration = await register(YT_SCRIPT);
  } catch (e) {
    ytRegistration = `failed: ${e?.message || e}`;
  }
}

async function syncGuardScript() {
  try {
    const { pausedSites = [] } = (await settle(chrome.storage.local.get('pausedSites'))) || {};
    const excludeMatches = pausedSites.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);
    const script = excludeMatches.length ? { ...GUARD_SCRIPT, excludeMatches } : GUARD_SCRIPT;
    const [existing] = (await settle(chrome.scripting.getRegisteredContentScripts({ ids: [GUARD_SCRIPT_ID] }))) || [];
    if (existing) {
      const same = JSON.stringify(existing.excludeMatches || []) === JSON.stringify(excludeMatches)
        && JSON.stringify(existing.js) === JSON.stringify(GUARD_SCRIPT.js);
      if (same) { guardRegistration = 'ok (already registered)'; return; }
      await settle(chrome.scripting.unregisterContentScripts({ ids: [GUARD_SCRIPT_ID] }));
    }
    guardRegistration = await register(script);
  } catch (e) {
    guardRegistration = `failed: ${e?.message || e}`;
  }
}

const syncAll = () => Promise.all([syncPauseRule(), syncYouTubeScript(), syncGuardScript()]);

chrome.runtime.onInstalled.addListener(syncAll);
chrome.runtime.onStartup?.addListener(syncAll);
chrome.storage.onChanged.addListener((changes) => {
  if (changes.pausedSites) syncAll();
  if (changes.strictSites || changes.strictAuto || changes.strictOff) strictCache = null;
});
syncYouTubeScript();
syncGuardScript();

// ---- Pop-up and click-hijack protection ----------------------------------------
// Three layers:
//  - page-guard.js stops scripts opening ad windows from inside the page;
//  - new tabs whose address is on the ad pop-up list are closed here;
//  - on strict sites, any new tab to another site that opens right after a click
//    is closed unless a real link was clicked.

const POPUPS = globalThis.__CLEARPAGE_POPUPS__ || { hosts: [], rules: [], allow: [] };
const POPUP_HOSTS = new Set(POPUPS.hosts);
const TWO_PART = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'nic']);
const TRUSTED_SITES = new Set(['google.com', 'apple.com', 'icloud.com', 'facebook.com', 'microsoft.com',
  'microsoftonline.com', 'live.com', 'github.com', 'paypal.com', 'x.com', 'twitter.com', 'linkedin.com',
  'amazon.com', 'stripe.com', 'discord.com', 'twitch.tv', 'telegram.org', 't.me', 'whatsapp.com',
  'reddit.com', 'instagram.com', 'youtube.com', 'pinterest.com', 'razorpay.com']);

const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const isWeb = (url) => /^https?:/i.test(url || '');
const siteOf = (h) => {
  if (/^[\d.]+$/.test(h) || h.includes(':')) return h;
  const p = h.split('.');
  if (p.length <= 2) return h;
  return p.slice(p.at(-1).length === 2 && TWO_PART.has(p.at(-2)) ? -3 : -2).join('.');
};
const parentsOf = (h) => {
  const out = [];
  for (; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) out.push(h);
  return out;
};
const onDomains = (h, domains) => parentsOf(h).some((d) => domains.includes(d));

// Adblock pattern -> RegExp ("||" = any subdomain, "^" = separator, "*" = anything)
const reCache = new Map();
const patternRe = (f) => {
  if (reCache.has(f)) return reCache.get(f);
  const src = f;
  let pre = '';
  if (f.startsWith('||')) { pre = '^[a-z]+://(?:[^/]*\\.)?'; f = f.slice(2); } else if (f.startsWith('|')) { pre = '^'; f = f.slice(1); }
  let end = '';
  if (f.endsWith('|')) { end = '$'; f = f.slice(0, -1); }
  const body = [...f].map((c) => (c === '*' ? '.*' : c === '^' ? '(?:[^a-zA-Z0-9_.%-]|$)' : c.replace(/[.+?${}()|[\]\\/]/g, '\\$&'))).join('');
  let re;
  try { re = new RegExp(pre + body + end, 'i'); } catch { re = /(?!)/; }
  reCache.set(src, re);
  return re;
};
const ruleHits = ([pattern, include, exclude], url, fromHost) => {
  if (include && !(fromHost && onDomains(fromHost, include))) return false;
  if (exclude && fromHost && onDomains(fromHost, exclude)) return false;
  return patternRe(pattern).test(url);
};
function isAdPopup(url, fromHost) {
  if (POPUPS.allow.some((r) => ruleHits(r, url, fromHost))) return false;
  if (parentsOf(hostOf(url)).some((d) => POPUP_HOSTS.has(d))) return true;
  return POPUPS.rules.some((r) => ruleHits(r, url, fromHost));
}

// Strict sites: chosen in the popup (strictSites), learned when a site is caught
// hijacking clicks (strictAuto), or switched off by hand (strictOff wins).
let strictCache = null;
async function strictLists() {
  if (!strictCache) {
    const got = (await settle(chrome.storage.local.get(['strictSites', 'strictAuto', 'strictOff']))) || {};
    strictCache = { on: got.strictSites || [], auto: got.strictAuto || [], off: got.strictOff || [] };
  }
  return strictCache;
}
async function isStrict(host) {
  if (!host) return false;
  const { on, auto, off } = await strictLists();
  const site = siteOf(host);
  if (off.includes(site)) return false;
  return on.includes(site) || auto.includes(site);
}
async function learnStrict(host, tabId) {
  const site = siteOf(host || '');
  if (!site || TRUSTED_SITES.has(site)) return;
  const lists = await strictLists();
  if (lists.off.includes(site)) return;
  // Switch the open page to strict straight away, without waiting for a reload.
  if (tabId != null) { try { chrome.tabs.sendMessage(tabId, { type: 'clearpage-strict-now' })?.catch?.(() => {}); } catch {} }
  if (lists.auto.includes(site)) return;
  lists.auto = [...lists.auto, site].slice(-2000);
  try { await chrome.storage.local.set({ strictAuto: lists.auto }); } catch {}
}

const tabState = new Map();   // tabId -> { gesture, allowUntil, blocked }
const newTabs = new Map();    // tabId -> { created, opener, openerHost, lastGesture, allowed }
const activeTab = new Map();  // windowId -> [current, previous]
const stateOf = (id) => {
  if (!tabState.has(id)) tabState.set(id, { gesture: 0, allowUntil: 0, blocked: 0 });
  return tabState.get(id);
};

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  const [current] = activeTab.get(windowId) || [];
  if (current !== tabId) activeTab.set(windowId, [tabId, current]);
});
chrome.tabs.onRemoved.addListener((id) => { tabState.delete(id); newTabs.delete(id); });

let lastReport = { tab: null, at: 0 };  // the tab a click or guard report last came from

chrome.tabs.onCreated.addListener(async (tab) => {
  const [current, previous] = activeTab.get(tab.windowId) || [];
  let opener = tab.openerTabId ?? (current === tab.id ? previous : current);
  // The worker may have just woken up and not know which tab was in front.
  if (opener == null && Date.now() - lastReport.at < 3000) opener = lastReport.tab;
  if (opener === tab.id) opener = null;
  const from = opener == null ? { gesture: 0, allowUntil: 0 } : stateOf(opener);
  const entry = { created: Date.now(), opener, openerHost: '', lastGesture: from.gesture, allowed: from.allowUntil > Date.now() };
  newTabs.set(tab.id, entry);
  setTimeout(() => newTabs.delete(tab.id), 6000);
  if (opener != null) {
    try { entry.openerHost = hostOf((await settle(chrome.tabs.get(opener)))?.url || ''); } catch {}
  }
  if (tab.url || tab.pendingUrl) judgeNewTab(tab.id, tab.url || tab.pendingUrl);
});

async function judgeNewTab(tabId, url) {
  const entry = newTabs.get(tabId);
  if (!entry || !isWeb(url) || entry.closing) return;
  const { pausedSites = [] } = (await settle(chrome.storage.local.get('pausedSites'))) || {};
  if (entry.openerHost && onDomains(entry.openerHost, pausedSites)) return;
  let close = isAdPopup(url, entry.openerHost);
  if (close) learnStrict(entry.openerHost, entry.opener);
  else if (entry.openerHost && !entry.allowed && await isStrict(entry.openerHost)) {
    const target = siteOf(hostOf(url));
    const afterClick = entry.created - entry.lastGesture < 2500;
    close = afterClick && target !== siteOf(entry.openerHost) && !TRUSTED_SITES.has(target);
  }
  if (!close) return;
  entry.closing = true;
  try { chrome.tabs.remove(tabId)?.catch?.(() => {}); } catch {}
  if (entry.opener == null) return;
  stateOf(entry.opener).blocked++;
  try { chrome.tabs.update(entry.opener, { active: true })?.catch?.(() => {}); } catch {}
}

function ensureScript(sender, files) {
  if (sender.tab?.id == null) return;
  try {
    const p = chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] },
      files,
      world: 'MAIN',
      injectImmediately: true,
    });
    p?.catch?.(() => {});
  } catch {}
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // A page loaded before a page-level script was registered (this happens on the
  // first page after Safari starts). Put the script into that page now.
  if (msg?.type === 'clearpage-ensure-yt') {
    ensureScript(sender, YT_SCRIPT.js);
    syncYouTubeScript();
    return;
  }
  if (msg?.type === 'clearpage-ensure') {
    ensureScript(sender, GUARD_SCRIPT.js);
    syncGuardScript();
    return;
  }
  if (sender.tab?.id != null && (msg?.type === 'clearpage-gesture' || msg?.type === 'clearpage-guard-event')) {
    lastReport = { tab: sender.tab.id, at: Date.now() };
  }
  if (msg?.type === 'clearpage-gesture') {
    if (sender.tab?.id != null) stateOf(sender.tab.id).gesture = Date.now();
    return;
  }
  if (msg?.type === 'clearpage-guard-event') {
    if (sender.tab?.id == null) return;
    const state = stateOf(sender.tab.id);
    if (msg.kind === 'allow') state.allowUntil = Date.now() + (msg.reason === 'menu' ? 15000 : 4000);
    else {
      state.blocked++;
      // Caught taking over a click: treat the whole site as strict from now on.
      if (msg.reason === 'hijack') learnStrict(hostOf(sender.tab.url || ''), sender.tab.id);
    }
    return;
  }
  if (msg?.type === 'clearpage-guard-config') {
    (async () => {
      const host = hostOf(sender.tab?.url || sender.url || '');
      const { pausedSites = [] } = (await settle(chrome.storage.local.get('pausedSites'))) || {};
      reply({ paused: onDomains(host, pausedSites), strict: await isStrict(host) });
    })();
    return true;
  }
  if (msg?.type === 'clearpage-strict-info') {
    (async () => {
      const site = siteOf(msg.host || '');
      const { on, auto, off } = await strictLists();
      reply({
        site,
        strict: await isStrict(site),
        learned: auto.includes(site) && !on.includes(site) && !off.includes(site),
        blocked: msg.tabId != null ? stateOf(msg.tabId).blocked : 0,
      });
    })();
    return true;
  }
  if (msg?.type === 'clearpage-strict-set') {
    (async () => {
      const site = siteOf(msg.host || '');
      const lists = await strictLists();
      const without = (list) => list.filter((d) => d !== site);
      const next = msg.on
        ? { strictSites: [...without(lists.on), site], strictOff: without(lists.off) }
        : { strictSites: without(lists.on), strictOff: [...without(lists.off), site] };
      await chrome.storage.local.set(next);
      strictCache = null;
      reply({ strict: Boolean(msg.on) });
    })();
    return true;
  }
  if (msg?.type !== 'clearpage-bg-status') return;
  (async () => {
    const declared = chrome.runtime.getManifest().declarative_net_request.rule_resources.length;
    const enabled = (await settle(chrome.declarativeNetRequest.getEnabledRulesets()))?.length ?? -1;
    reply({ version: chrome.runtime.getManifest().version, declared, enabled, ytRegistration, guardRegistration });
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

chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (newTabs.has(id) && (info.url || tab.url)) judgeNewTab(id, info.url || tab.url);
  if (info.status === 'complete' && tab.active) play(LOOK_AROUND);
});
chrome.tabs.onActivated.addListener(() => play(BLINK));
chrome.runtime.onInstalled.addListener(() => play(LOOK_AROUND, 0));
chrome.runtime.onStartup?.addListener(() => play(LOOK_AROUND, 0));

try {
  chrome.alarms.create('clearpage-blink', { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'clearpage-blink') play(BLINK, 0); });
} catch {}
