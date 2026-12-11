#!/usr/bin/env node
// Converts Adblock Plus / uBlock Origin-style filter lists into Safari
// declarativeNetRequest rulesets, cosmetic (element hiding) data, pop-up data
// and per-site page scripts.
//
// Usage: node scripts/build-filters.mjs            (uses filters/*.txt already on disk)
//        node scripts/build-filters.mjs --download (fetches fresh lists first)

import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILTERS = join(ROOT, 'filters');
const EXT = join(ROOT, 'extension');
const RULES_DIR = join(EXT, 'rules');

const UBO = 'https://ublockorigin.github.io/uAssetsCDN/filters';
// Order matters twice: earlier lists win when the rule budget runs out.
const LISTS = {
  'easylist.txt': 'https://easylist.to/easylist/easylist.txt',
  'ubo-filters.txt': `${UBO}/filters.min.txt`,
  'ubo-badware.txt': `${UBO}/badware.min.txt`,
  'ubo-quick-fixes.txt': `${UBO}/quick-fixes.min.txt`,
  'ubo-unbreak.txt': `${UBO}/unbreak.min.txt`,
  'ubo-privacy.txt': `${UBO}/privacy.min.txt`,
  'peterlowe.txt': 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=1&mimetype=plaintext',
  'easyprivacy.txt': 'https://easylist.to/easylist/easyprivacy.txt',
};
// uBlock Origin lists carry "!#if" sections; this is the environment we claim to be.
const ENV = { ext_ublock: true, env_mv3: true, env_safari: false, ext_ubol: false, env_mobile: false,
  env_firefox: false, env_chromium: false, cap_html_filtering: false, cap_ipaddress: false,
  cap_user_stylesheet: true, ext_devbuild: false, adguard: false, false: false, true: true };
const RULES_PER_FILE = 30000;   // keep each ruleset comfortably small for Safari
const MAX_TOTAL_RULES = 150000; // Safari's guaranteed static-rule budget

const TYPE_MAP = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', object: 'object',
  xmlhttprequest: 'xmlhttprequest', subdocument: 'sub_frame', media: 'media',
  font: 'font', websocket: 'websocket', ping: 'ping', other: 'other',
  document: 'main_frame',
  // uBlock Origin short names
  doc: 'main_frame', frame: 'sub_frame', xhr: 'xmlhttprequest', css: 'stylesheet',
};
// Everything except main_frame (the page you navigate to).
const SUBRESOURCE_TYPES = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
// Options we cannot express in declarativeNetRequest -> skip the whole filter.
const UNSUPPORTED = new Set([
  'csp', 'rewrite', 'redirect-rule', 'removeparam', 'header', 'method', 'ipaddress',
  'urlskip', 'uritransform', 'strict1p', 'strict3p', 'inline-script', 'inline-font', 'reason',
  'genericblock', 'elemhide', 'ehide', 'replace', 'webrtc', 'sitekey', 'badfilter',
  'permissions', 'urltransform', 'jsonprune', 'cname', 'specifichide', 'shide',
]);

async function download() {
  for (const [file, url] of Object.entries(LISTS)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed ${url}: ${res.status}`);
    writeFileSync(join(FILTERS, file), await res.text());
    console.log(`downloaded ${file}`);
  }
}

const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);
const cleanDomain = (d) => d.trim().toLowerCase().replace(/^\*\./, '');
const validDomain = (d) => /^[a-z0-9.-]+$/.test(d) && d.includes('.') && !d.startsWith('.');

function parseNetwork(line, stats) {
  let allow = false;
  if (line.startsWith('@@')) { allow = true; line = line.slice(2); }

  let pattern = line;
  let opts = [];
  const dollar = line.lastIndexOf('$');
  if (dollar > -1 && !/^\/.*\/$/.test(line)) {
    pattern = line.slice(0, dollar);
    opts = line.slice(dollar + 1).split(',').map((o) => o.trim()).filter(Boolean);
  }
  if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) { stats.regex++; return null; }

  const condition = {};
  const types = [];
  const excludedTypes = [];
  let generichide = false;
  let docAllow = false;
  let popup = false;
  let important = false;

  for (const raw of opts) {
    const neg = raw.startsWith('~');
    const [nameRaw, value] = raw.replace(/^~/, '').split('=');
    const name = nameRaw.toLowerCase();
    if (UNSUPPORTED.has(name)) { stats.unsupported++; return null; }
    if (name === 'popup' || name === 'popunder') { if (neg) { stats.unsupported++; return null; } popup = true; }
    else if (name === 'important') important = true;
    // "redirect=noop.js" and friends mean "block, and hand the page a dummy": blocking is the part we can do.
    else if (name === 'redirect' || name === 'empty' || name === 'mp4') { if (allow) { stats.unsupported++; return null; } }
    else if (name === 'to' || name === 'denyallow') {
      for (const d of (value || '').split('|')) {
        const n = d.startsWith('~') || name === 'denyallow';
        const dom = cleanDomain(d.replace(/^~/, ''));
        if (!validDomain(dom)) continue;
        (n ? (condition.excludedRequestDomains ||= []) : (condition.requestDomains ||= [])).push(dom);
      }
      if (!condition.requestDomains && !condition.excludedRequestDomains) { stats.unsupported++; return null; }
    }
    else if (name === 'third-party' || name === '3p') condition.domainType = neg ? 'firstParty' : 'thirdParty';
    else if (name === 'first-party' || name === '1p') condition.domainType = neg ? 'thirdParty' : 'firstParty';
    else if (name === 'match-case') condition.isUrlFilterCaseSensitive = true;
    else if (name === 'generichide' || name === 'ghide') generichide = true;
    else if (name === 'domain' || name === 'from') {
      for (const d of (value || '').split('|')) {
        const n = d.startsWith('~');
        const dom = cleanDomain(d.replace(/^~/, ''));
        if (!validDomain(dom)) continue;
        (n ? (condition.excludedInitiatorDomains ||= []) : (condition.initiatorDomains ||= [])).push(dom);
      }
      if (!condition.initiatorDomains && !condition.excludedInitiatorDomains) { stats.unsupported++; return null; }
    } else if (TYPE_MAP[name]) {
      if (name === 'document' && allow) docAllow = true;
      (neg ? excludedTypes : types).push(TYPE_MAP[name]);
    } else if (name === 'all') {
      types.push(...Object.values(TYPE_MAP));
      if (!allow) popup = true;
    } else { stats.unsupported++; return null; }
  }

  // Cosmetic-only exception: handled by the content script, not by DNR.
  if (generichide) return { generichide: true, pattern, condition };

  pattern = pattern.replace(/^\*+/, '').replace(/\*+$/, '');
  if (pattern === '' || pattern === '|' || pattern === '||') {
    if (!condition.initiatorDomains && !condition.requestDomains) { stats.unsupported++; return null; }
    pattern = '';
  }
  if (!isAscii(pattern)) { stats.unsupported++; return null; }
  // Pop-up filters ("$popup") are matched by the background worker against newly opened tabs.
  let popupRule = null;
  if (popup && pattern) {
    popupRule = { allow, pattern, include: condition.initiatorDomains, exclude: condition.excludedInitiatorDomains };
    if (!types.length) return { popupRule };
  }
  // A "|" inside a pattern (not an anchor) can be read as regex "or" and match every URL.
  if (pattern.replace(/^\|\|?/, '').replace(/\|$/, '').includes('|')) { stats.unsupported++; return null; }
  if (pattern) condition.urlFilter = pattern;

  // Always spell out resource types. Never let a rule touch the page itself (main_frame)
  // unless the filter says $document — Safari may not apply Chrome's default.
  const excluded = new Set(excludedTypes);
  const base = types.length ? types : SUBRESOURCE_TYPES;
  condition.resourceTypes = [...new Set(base)].filter((t) => !excluded.has(t));
  if (!condition.resourceTypes.length) { stats.unsupported++; return null; }

  if (docAllow) {
    condition.resourceTypes = ['main_frame', 'sub_frame'];
    delete condition.excludedResourceTypes;
    return { action: { type: 'allowAllRequests' }, priority: 3, condition };
  }
  return { action: { type: allow ? 'allow' : 'block' }, priority: allow ? 2 : important ? 4 : 1, condition, popupRule };
}

// "!#if" sections of uBlock Origin lists: keep only the lines meant for our environment.
function evalIf(expr) {
  const js = expr.replace(/[a-z_][a-z0-9_]*/gi, (t) => String(Boolean(ENV[t])));
  if (!/^[\s!&|()a-z]+$/.test(js)) return false;
  try { return Boolean(Function(`return (${js})`)()); } catch { return false; }
}

// ---- Page scripts ("scriptlets") ---------------------------------------------
// uBlock Origin's "site##+js(name, args)" filters. Only the ones page-guard.js implements are kept.
const SCRIPTLETS = {
  'set': 'set', 'set-constant': 'set', 'aopr': 'aopr', 'abort-on-property-read': 'aopr',
  'aopw': 'aopw', 'abort-on-property-write': 'aopw', 'acs': 'acs', 'acis': 'acs',
  'abort-current-script': 'acs', 'abort-current-inline-script': 'acs',
  'nowoif': 'nowoif', 'no-window-open-if': 'nowoif', 'window.open-defuser': 'nowoif',
  'rmnt': 'rmnt', 'remove-node-text': 'rmnt', 'nostif': 'nostif', 'no-settimeout-if': 'nostif',
  'prevent-settimeout': 'nostif', 'nosiif': 'nosiif', 'no-setinterval-if': 'nosiif',
  'prevent-setinterval': 'nosiif', 'aeld': 'aeld', 'addeventlistener-defuser': 'aeld',
  'prevent-addeventlistener': 'aeld', 'no-fetch-if': 'nofetch', 'prevent-fetch': 'nofetch',
  'no-xhr-if': 'noxhr', 'prevent-xhr': 'noxhr', 'aost': 'aost', 'abort-on-stack-trace': 'aost',
  'nano-sib': 'nanosib', 'nano-setinterval-booster': 'nanosib', 'nano-stb': 'nanostb',
  'nano-settimeout-booster': 'nanostb', 'noeval-if': 'noevalif', 'prevent-eval-if': 'noevalif',
  'noeval': 'noeval', 'ra': 'ra', 'remove-attr': 'ra', 'rc': 'rc', 'remove-class': 'rc',
  'nowebrtc': 'nowebrtc', 'json-prune': 'jsonprune',
};

function parseScriptlet(body) {
  // body is "name, arg1, arg2" — commas inside quotes or escaped with "\" do not split.
  const out = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && i + 1 < body.length) { if (body[i + 1] !== ',') cur += c; cur += body[++i]; continue; }
    if (quote) { if (c === quote) quote = ''; cur += c; continue; }
    if ((c === '"' || c === "'" || c === '`') && cur.trim() === '') { quote = c; cur += c; continue; }
    if (c === ',') { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  const args = out.map((a) => {
    a = a.trim();
    if (a.length >= 2 && /^["'`]/.test(a) && a.at(-1) === a[0]) a = a.slice(1, -1);
    return a;
  });
  const name = SCRIPTLETS[args[0].toLowerCase().replace(/\.js$/, '')];
  if (!name) return null;
  args[0] = name;
  while (args.length > 1 && args.at(-1) === '') args.pop();
  return args;
}

// Selector extensions a browser's own CSS engine does not understand.
const PROCEDURAL = /:-abp-|:style\(|:has-text\(|:contains\(|:upward\(|:remove\(|:remove-attr\(|:remove-class\(|:matches-css|:matches-path\(|:matches-attr\(|:matches-prop\(|:matches-media\(|:min-text-length\(|:watch-attr\(|:xpath\(|:others\(|:if\(|:if-not\(|:nth-ancestor\(|:shadow\(/;

function domainFromPattern(p) {
  const m = /^\|\|([a-z0-9.-]+)\^?$/i.exec(p || '');
  return m ? m[1].toLowerCase() : null;
}

async function main() {
  if (process.argv.includes('--download')) await download();

  const files = [...Object.keys(LISTS), 'custom.txt'].filter((f) => existsSync(join(FILTERS, f)));
  const scriptlets = {};       // domain (or "name.*") -> [[name, ...args]]
  const scriptletOff = {};     // domain -> ["name,args" keys switched off there]
  const popupHosts = new Set();
  const popupRules = [];       // [pattern, includeDomains|0, excludeDomains|0]
  const popupAllow = [];
  let scriptletCount = 0;
  const stats = { regex: 0, unsupported: 0, procedural: 0 };
  const rules = [];
  const seen = new Set();
  const genericHide = new Set();
  const genericExceptions = {}; // selector -> [domains where generic rule must NOT apply]
  const specificHide = {};      // domain -> [selectors]
  const specificUnhide = {};    // domain -> [selectors]
  const generichideSites = new Set();

  for (const file of files) {
    const ifStack = [];
    for (let line of readFileSync(join(FILTERS, file), 'utf8').split(/\r?\n/)) {
      line = line.trim();
      if (line.startsWith('!#if ')) { ifStack.push(evalIf(line.slice(5))); continue; }
      if (line.startsWith('!#else')) { if (ifStack.length) ifStack.push(!ifStack.pop()); continue; }
      if (line.startsWith('!#endif')) { ifStack.pop(); continue; }
      if (ifStack.includes(false)) continue;
      if (!line || line.startsWith('!') || line.startsWith('[')) continue;

      const js = /^([^#]*)#(@?)#\+js\((.*)\)$/.exec(line);
      if (js) {
        const args = parseScriptlet(js[3]);
        const domains = js[1].split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
        if (!args || !domains.some((d) => !d.startsWith('~'))) { stats.procedural++; continue; }
        const key = args.join(',');
        for (const d of domains) {
          const off = js[2] === '@' || d.startsWith('~');
          const dom = d.replace(/^~/, '');
          if (!/^[a-z0-9.-]+(\.\*)?$/.test(dom)) continue;
          if (off) (scriptletOff[dom] ||= []).push(key);
          else { (scriptlets[dom] ||= []).push(args); scriptletCount++; }
        }
        continue;
      }

      const cos = /^([^#]*)(#@?#|#\?#|#\$#|#@\?#|#@\$#)(.+)$/.exec(line);
      if (cos) {
        const [, domainsRaw, sep, selector] = cos;
        if (sep !== '##' && sep !== '#@#') { stats.procedural++; continue; }
        if (selector.startsWith('+js(') || selector.startsWith('^') || PROCEDURAL.test(selector)) { stats.procedural++; continue; }
        const domains = domainsRaw.split(',').map((d) => d.trim()).filter(Boolean);
        const include = domains.filter((d) => !d.startsWith('~')).map(cleanDomain);
        const exclude = domains.filter((d) => d.startsWith('~')).map((d) => cleanDomain(d.slice(1)));
        if (sep === '##') {
          if (include.length === 0) {
            genericHide.add(selector);
            if (exclude.length) (genericExceptions[selector] ||= []).push(...exclude);
          } else {
            for (const d of include) (specificHide[d] ||= []).push(selector);
          }
        } else {
          for (const d of include) (specificUnhide[d] ||= []).push(selector);
          if (include.length === 0) genericHide.delete(selector);
        }
        continue;
      }

      const r = parseNetwork(line, stats);
      if (!r) continue;
      if (r.generichide) {
        const d = domainFromPattern(r.pattern);
        if (d) generichideSites.add(d);
        for (const x of r.condition.initiatorDomains || []) generichideSites.add(x);
        continue;
      }
      const pr = r.popupRule;
      delete r.popupRule;
      if (pr) {
        const host = domainFromPattern(pr.pattern);
        if (pr.allow) popupAllow.push([pr.pattern, pr.include || 0, pr.exclude || 0]);
        else if (host && !pr.include && !pr.exclude) {
          popupHosts.add(host);
          // A domain that exists only to be opened as an ad: stop the page itself loading too.
          const block = { action: { type: 'block' }, priority: 1, condition: { urlFilter: `||${host}^`, resourceTypes: ['main_frame'] } };
          const k = JSON.stringify(block);
          if (!seen.has(k)) { seen.add(k); rules.push(block); }
        } else popupRules.push([pr.pattern, pr.include || 0, pr.exclude || 0]);
      }
      if (!r.action) continue;
      const key = JSON.stringify(r);
      if (seen.has(key)) continue;
      seen.add(key);
      rules.push(r);
    }
  }

  // Exceptions first so they never get cut by the budget.
  rules.sort((a, b) => b.priority - a.priority);
  const kept = rules.slice(0, MAX_TOTAL_RULES);

  mkdirSync(RULES_DIR, { recursive: true });
  for (const f of readdirSync(RULES_DIR)) unlinkSync(join(RULES_DIR, f));
  const resources = [];
  for (let i = 0; i < kept.length; i += RULES_PER_FILE) {
    const chunk = kept.slice(i, i + RULES_PER_FILE).map((r, j) => ({ id: j + 1, ...r }));
    const id = `ruleset_${resources.length + 1}`;
    writeFileSync(join(RULES_DIR, `${id}.json`), JSON.stringify(chunk));
    resources.push({ id, enabled: true, path: `rules/${id}.json` });
  }

  // Generic selectors that some site excludes go to the runtime list; the rest are always-on CSS.
  const genericAlways = [...genericHide].filter((s) => !genericExceptions[s]);
  const genericConditional = Object.fromEntries(
    Object.entries(genericExceptions).filter(([s]) => genericHide.has(s)).map(([s, d]) => [s, [...new Set(d)]]),
  );
  const cosmetic = {
    genericSelectors: genericAlways,
    genericConditional,
    specificHide,
    specificUnhide,
    generichideSites: [...generichideSites],
  };
  writeFileSync(join(EXT, 'cosmetic-data.js'),
    `// Generated by scripts/build-filters.mjs — do not edit by hand.\nglobalThis.__CLEARPAGE_COSMETIC__ = ${JSON.stringify(cosmetic)};\n`);

  writeFileSync(join(EXT, 'popup-data.js'),
    `// Generated by scripts/build-filters.mjs — do not edit by hand.\nglobalThis.__CLEARPAGE_POPUPS__ = ${JSON.stringify({ hosts: [...popupHosts], rules: popupRules, allow: popupAllow })};\n`);
  // Runs in the page itself on every site, so keep it compact: one line per site pointing
  // into a shared table of scripts, and nothing is parsed unless the site has an entry.
  const table = [];
  const index = new Map();
  const idOf = (args) => {
    const k = JSON.stringify(args);
    if (!index.has(k)) { index.set(k, table.length); table.push(args); }
    return index.get(k);
  };
  const lines = (map, toIds) => '\n' + Object.keys(map).map((d) => `${d}\t${[...new Set(toIds(map[d]))].join(',')}`).join('\n') + '\n';
  const on = lines(scriptlets, (list) => list.map(idOf));
  const byKey = new Map(table.map((args, id) => [args.join(','), id]));
  const off = lines(scriptletOff, (keys) => keys.map((k) => byKey.get(k)).filter((n) => n !== undefined));
  writeFileSync(join(EXT, 'scriptlet-data.js'),
    `// Generated by scripts/build-filters.mjs — do not edit by hand.\nself.__clearpageScriptlets = ${JSON.stringify({ on, off, table: JSON.stringify(table) })};\n`);

  // Keep manifest rule_resources in sync.
  const manifestPath = join(EXT, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.declarative_net_request = { rule_resources: resources };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  console.log(`network rules: ${kept.length} (of ${rules.length}) in ${resources.length} rulesets`);
  console.log(`cosmetic: ${genericAlways.length} generic, ${Object.keys(genericConditional).length} generic-with-exceptions, ${Object.keys(specificHide).length} site-specific domains`);
  console.log(`pop-up rules: ${popupHosts.size} ad domains, ${popupRules.length} patterns; page scripts: ${scriptletCount} on ${Object.keys(scriptlets).length} sites`);
  console.log(`skipped: ${stats.regex} regex, ${stats.unsupported} unsupported, ${stats.procedural} procedural`);
}

main().catch((e) => { console.error(e); process.exit(1); });
