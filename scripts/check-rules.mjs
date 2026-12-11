#!/usr/bin/env node
// Safety check: fails if any generated rule could block the page itself (main_frame)
// of ordinary websites, or if a block rule has no URL pattern and no site limit.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'rules');
const SITES = [
  'https://www.google.com/', 'https://www.apple.com/', 'https://www.youtube.com/watch?v=abc',
  'https://en.wikipedia.org/wiki/Main_Page', 'https://github.com/', 'https://www.bbc.com/news',
  'https://www.amazon.com/', 'https://www.reddit.com/', 'https://www.icloud.com/',
  'https://news.ycombinator.com/', 'https://www.nytimes.com/', 'https://mail.google.com/mail/u/0/',
  'https://www.facebook.com/', 'https://x.com/home', 'https://www.instagram.com/', 'https://www.linkedin.com/feed/',
  'https://www.netflix.com/browse', 'https://www.paypal.com/signin', 'https://www.microsoft.com/', 'https://web.whatsapp.com/',
  'https://www.bing.com/search?q=a', 'https://www.yahoo.com/', 'https://www.ebay.com/', 'https://www.twitch.tv/',
  'https://www.tiktok.com/', 'https://open.spotify.com/', 'https://accounts.google.com/signin', 'https://appleid.apple.com/',
  'https://www.aliexpress.com/', 'https://www.booking.com/', 'https://discord.com/app', 'https://t.me/s/x',
  'https://docs.google.com/document/d/1', 'https://drive.google.com/drive/my-drive', 'https://chatgpt.com/', 'https://claude.ai/',
  'https://www.flipkart.com/', 'https://www.amazon.in/', 'https://ipllogistics.info/admin', 'https://app.netlify.com/',
  'https://supabase.com/dashboard', 'https://stackoverflow.com/questions', 'https://www.dropbox.com/home', 'https://zoom.us/j/1',
];

const toRegex = (f) => {
  let pre = '';
  if (f.startsWith('||')) { pre = '^[a-z]+://(?:[^/]*\\.)?'; f = f.slice(2); }
  else if (f.startsWith('|')) { pre = '^'; f = f.slice(1); }
  let end = '';
  if (f.endsWith('|')) { end = '$'; f = f.slice(0, -1); }
  const body = [...f].map((c) => (c === '*' ? '.*' : c === '^' ? '(?:[^a-zA-Z0-9_.%-]|$)'
    : c.replace(/[.+?${}()|[\]\\/]/g, '\\$&'))).join('');
  return new RegExp(pre + body + end, 'i');
};

const problems = [];
let total = 0;
for (const file of readdirSync(RULES_DIR)) {
  for (const r of JSON.parse(readFileSync(join(RULES_DIR, file), 'utf8'))) {
    total++;
    const c = r.condition;
    if (r.action.type !== 'block') continue;
    if (!c.resourceTypes) problems.push(`${file}#${r.id}: no resourceTypes`);
    if (!c.urlFilter && !c.initiatorDomains && !c.requestDomains) problems.push(`${file}#${r.id}: matches every URL`);
    if (!c.resourceTypes?.includes('main_frame')) continue;
    for (const url of SITES) {
      const host = new URL(url).hostname;
      if (c.initiatorDomains && !c.initiatorDomains.some((d) => host === d || host.endsWith('.' + d))) continue;
      if (c.requestDomains && !c.requestDomains.some((d) => host === d || host.endsWith('.' + d))) continue;
      if (c.urlFilter && !toRegex(c.urlFilter).test(url)) continue;
      problems.push(`${file}#${r.id}: blocks page ${url} (${c.urlFilter})`);
    }
  }
}

if (problems.length) {
  console.error(`FAIL: ${problems.length} unsafe rules\n` + problems.slice(0, 20).join('\n'));
  process.exit(1);
}
console.log(`OK: ${total} rules checked, none block ordinary pages`);
