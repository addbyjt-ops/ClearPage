#!/usr/bin/env node
// Converts Adblock Plus-style filter lists (EasyList, EasyPrivacy, custom.txt)
// into Safari declarativeNetRequest rulesets + cosmetic (element hiding) data.
//
// Usage: node scripts/build-filters.mjs            (uses filters/*.txt already on disk)
//        node scripts/build-filters.mjs --download (fetches fresh EasyList/EasyPrivacy first)

import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILTERS = join(ROOT, 'filters');
const EXT = join(ROOT, 'extension');
const RULES_DIR = join(EXT, 'rules');

const LISTS = {
  'easylist.txt': 'https://easylist.to/easylist/easylist.txt',
  'easyprivacy.txt': 'https://easylist.to/easylist/easyprivacy.txt',
};
const RULES_PER_FILE = 30000;   // keep each ruleset comfortably small for Safari
const MAX_TOTAL_RULES = 150000; // Safari's guaranteed static-rule budget

const TYPE_MAP = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', object: 'object',
  xmlhttprequest: 'xmlhttprequest', subdocument: 'sub_frame', media: 'media',
  font: 'font', websocket: 'websocket', ping: 'ping', other: 'other',
  document: 'main_frame',
};
// Everything except main_frame (the page you navigate to).
const SUBRESOURCE_TYPES = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
// Options we cannot express in declarativeNetRequest -> skip the whole filter.
const UNSUPPORTED = new Set([
  'popup', 'csp', 'rewrite', 'redirect', 'redirect-rule', 'removeparam', 'header',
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

  for (const raw of opts) {
    const neg = raw.startsWith('~');
    const [nameRaw, value] = raw.replace(/^~/, '').split('=');
    const name = nameRaw.toLowerCase();
    if (UNSUPPORTED.has(name)) { stats.unsupported++; return null; }
    if (name === 'third-party' || name === '3p') condition.domainType = neg ? 'firstParty' : 'thirdParty';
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
    } else { stats.unsupported++; return null; }
  }

  // Cosmetic-only exception: handled by the content script, not by DNR.
  if (generichide) return { generichide: true, pattern, condition };

  pattern = pattern.replace(/^\*+/, '').replace(/\*+$/, '');
  if (pattern === '' || pattern === '|' || pattern === '||') {
    if (!condition.initiatorDomains) { stats.unsupported++; return null; }
    pattern = '';
  }
  if (!isAscii(pattern)) { stats.unsupported++; return null; }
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
  return { action: { type: allow ? 'allow' : 'block' }, priority: allow ? 2 : 1, condition };
}

function domainFromPattern(p) {
  const m = /^\|\|([a-z0-9.-]+)\^?$/i.exec(p || '');
  return m ? m[1].toLowerCase() : null;
}

async function main() {
  if (process.argv.includes('--download')) await download();

  const files = ['easylist.txt', 'easyprivacy.txt', 'custom.txt'].filter((f) => existsSync(join(FILTERS, f)));
  const stats = { regex: 0, unsupported: 0, procedural: 0 };
  const rules = [];
  const seen = new Set();
  const genericHide = new Set();
  const genericExceptions = {}; // selector -> [domains where generic rule must NOT apply]
  const specificHide = {};      // domain -> [selectors]
  const specificUnhide = {};    // domain -> [selectors]
  const generichideSites = new Set();

  for (const file of files) {
    for (let line of readFileSync(join(FILTERS, file), 'utf8').split(/\r?\n/)) {
      line = line.trim();
      if (!line || line.startsWith('!') || line.startsWith('[')) continue;

      const cos = /^([^#]*)(#@?#|#\?#|#\$#|#@\?#|#@\$#)(.+)$/.exec(line);
      if (cos) {
        const [, domainsRaw, sep, selector] = cos;
        if (sep !== '##' && sep !== '#@#') { stats.procedural++; continue; }
        if (selector.startsWith('+js(') || selector.includes(':-abp-') || selector.includes(':style(')) { stats.procedural++; continue; }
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

  // Keep manifest rule_resources in sync.
  const manifestPath = join(EXT, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.declarative_net_request = { rule_resources: resources };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  console.log(`network rules: ${kept.length} (of ${rules.length}) in ${resources.length} rulesets`);
  console.log(`cosmetic: ${genericAlways.length} generic, ${Object.keys(genericConditional).length} generic-with-exceptions, ${Object.keys(specificHide).length} site-specific domains`);
  console.log(`skipped: ${stats.regex} regex, ${stats.unsupported} unsupported, ${stats.procedural} procedural`);
}

main().catch((e) => { console.error(e); process.exit(1); });
