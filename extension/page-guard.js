// Runs inside the page itself (MAIN world), before the site's own scripts.
//
//  1. Site scripts: the "site##+js(...)" filters from uBlock Origin's lists
//     (stop pop-up openers, anti-adblock checks, ad loaders) for the current site.
//  2. Pop-up guard: stops clicks being hijacked to open ad tabs or to send the
//     tab somewhere else. Mild by default, strict on sites marked as strict.
//
// Written for ClearPage; the script names and arguments follow uBlock Origin's
// documented behaviour so its filter lists can be used unchanged.
(() => {
  'use strict';
  const data = self.__clearpageScriptlets;
  try { delete self.__clearpageScriptlets; } catch {}
  if (self.__clearpageGuard) return;
  try { Object.defineProperty(self, '__clearpageGuard', { value: true }); } catch { return; }

  const win = self;
  const doc = document;
  const root = () => doc.documentElement;
  const mark = (k, v) => { try { if (root()) root().dataset[k] = v; } catch {} };
  const host = location.hostname.toLowerCase();
  const noop = function () {};

  // ---- small helpers ----------------------------------------------------------
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // '' matches everything, '/x/i' is a regex, anything else is plain text.
  const toRe = (s) => {
    if (s == null || s === '' || s === '*') return /^/;
    const m = /^\/(.+)\/([gimsuy]*)$/.exec(s);
    if (m) { try { return new RegExp(m[1], m[2].replace('g', '')); } catch { return /(?!)/; } }
    return new RegExp(escapeRe(s));
  };
  // "!text" means "everything except text".
  const matcher = (s) => {
    const not = typeof s === 'string' && s.startsWith('!');
    const re = toRe(not ? s.slice(1) : s);
    return (v) => re.test(v) !== not;
  };
  const fnText = (f) => { try { return typeof f === 'function' ? Function.prototype.toString.call(f) : String(f); } catch { return ''; } };
  // Wrap a function so it still looks native to the page.
  const wrap = (owner, prop, handler) => {
    try {
      const orig = owner[prop];
      if (typeof orig !== 'function') return;
      owner[prop] = new Proxy(orig, { apply: (t, self_, args) => handler(t, self_, args) });
    } catch {}
  };
  const token = 'cp' + Math.random().toString(36).slice(2);
  const abort = () => { throw new ReferenceError(token); };
  win.addEventListener('error', (e) => {
    if (String(e?.message || '').includes(token)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // Follow "a.b.c" from window; calls found(owner, lastProp) once the owner exists,
  // waiting for parts of the chain that the page has not created yet.
  const onChain = (chain, found) => {
    const walk = (owner, parts) => {
      const prop = parts[0];
      if (parts.length === 1) { found(owner, prop); return; }
      let value;
      try { value = owner[prop]; } catch { return; }
      if (value !== null && (typeof value === 'object' || typeof value === 'function')) { walk(value, parts.slice(1)); return; }
      const desc = Object.getOwnPropertyDescriptor(owner, prop);
      if (desc && !desc.configurable) return;
      try {
        Object.defineProperty(owner, prop, {
          configurable: true, enumerable: true,
          get: () => value,
          set: (v) => {
            value = v;
            if (v !== null && (typeof v === 'object' || typeof v === 'function')) { try { walk(v, parts.slice(1)); } catch {} }
          },
        });
      } catch {}
    };
    try { walk(win, chain.split('.')); } catch {}
  };

  // ---- site scripts -----------------------------------------------------------
  const S = {};

  S.set = (chain, raw) => {
    if (!chain) return;
    let value;
    if (raw === 'undefined') value = undefined;
    else if (raw === 'false') value = false;
    else if (raw === 'true') value = true;
    else if (raw === 'null') value = null;
    else if (raw === "''" || raw === '' || raw === 'emptyStr') value = '';
    else if (raw === '[]' || raw === 'emptyArr') value = [];
    else if (raw === '{}' || raw === 'emptyObj') value = {};
    else if (raw === 'noopFunc') value = noop;
    else if (raw === 'trueFunc') value = () => true;
    else if (raw === 'falseFunc') value = () => false;
    else if (raw === 'throwFunc') value = () => { throw new Error(); };
    else if (raw === 'noopPromiseResolve') value = () => Promise.resolve();
    else if (raw === 'noopPromiseReject') value = () => Promise.reject();
    else if (raw === 'yes' || raw === 'no') value = raw;
    else if (/^-?\d+$/.test(raw) && Math.abs(Number(raw)) <= 0x7fff) value = Number(raw);
    else return;
    onChain(chain, (owner, prop) => {
      let current;
      try { current = owner[prop]; } catch {}
      // Do not change the kind of a value the page already relies on.
      if (value !== undefined && value !== null && current !== undefined && current !== null && typeof current !== typeof value) return;
      const desc = Object.getOwnPropertyDescriptor(owner, prop);
      if (desc && !desc.configurable) return;
      try {
        Object.defineProperty(owner, prop, { configurable: true, enumerable: true, get: () => value, set: noop });
      } catch {}
    });
  };

  S.aopr = (chain) => {
    if (!chain) return;
    onChain(chain, (owner, prop) => {
      const desc = Object.getOwnPropertyDescriptor(owner, prop);
      if (desc && !desc.configurable) return;
      try { Object.defineProperty(owner, prop, { configurable: true, get: abort, set: noop }); } catch {}
    });
  };

  S.aopw = (chain) => {
    if (!chain) return;
    onChain(chain, (owner, prop) => {
      const desc = Object.getOwnPropertyDescriptor(owner, prop);
      if (desc && !desc.configurable) return;
      let value;
      try { value = owner[prop]; } catch {}
      try { Object.defineProperty(owner, prop, { configurable: true, get: () => value, set: abort }); } catch {}
    });
  };

  // Guard a property: every read or write runs check(), which may abort the caller.
  const guardProp = (chain, check) => {
    const parts = chain.split('.');
    let owner = win;
    for (const p of parts.slice(0, -1)) {
      try { owner = owner[p]; } catch { return; }
      if (owner === null || (typeof owner !== 'object' && typeof owner !== 'function')) return;
    }
    const prop = parts.at(-1);
    let desc;
    for (let o = owner; o && !desc; o = Object.getPrototypeOf(o)) desc = Object.getOwnPropertyDescriptor(o, prop);
    const own = Object.getOwnPropertyDescriptor(owner, prop);
    if (own && !own.configurable) return;
    let value = desc && 'value' in desc ? desc.value : undefined;
    try {
      Object.defineProperty(owner, prop, {
        configurable: true,
        get() { check(); return desc?.get ? desc.get.call(this) : value; },
        set(v) { check(); if (desc?.set) desc.set.call(this, v); else value = v; },
      });
    } catch {}
  };

  S.acs = (chain, needle, context) => {
    if (!chain) return;
    const reNeedle = toRe(needle);
    const reContext = toRe(context);
    const me = doc.currentScript;
    guardProp(chain, () => {
      const s = doc.currentScript;
      if (!(s instanceof HTMLScriptElement) || s === me) return;
      if (context && !reContext.test(s.src)) return;
      if (reNeedle.test(s.textContent || '')) abort();
    });
  };

  S.aost = (chain, needle) => {
    if (!chain) return;
    const re = toRe(needle);
    guardProp(chain, () => {
      const stack = String(new Error().stack || '');
      if (re.test(stack)) abort();
    });
  };

  S.nowoif = (pattern, _delay, decoy) => {
    const test = matcher(pattern || '');
    wrap(win, 'open', (target, self_, args) => {
      if (!test(args.map(String).join(' '))) return Reflect.apply(target, self_, args);
      report('block', 'list', args[0]);
      return decoy ? fakeWindow() : null;
    });
  };

  S.rmnt = (nodeName, needle, ...extra) => {
    if (!nodeName) return;
    const name = nodeName.toLowerCase();
    const re = toRe(needle);
    const stay = extra.includes('stay');
    const clean = (node) => {
      if (node.nodeName.toLowerCase() !== name) return;
      if (node === doc.currentScript) return;
      const text = node.textContent;
      if (text && re.test(text)) node.textContent = '';
    };
    const observer = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) clean(n);
    });
    observer.observe(doc, { childList: true, subtree: true });
    if (name !== '#text') for (const n of doc.querySelectorAll(name)) clean(n);
    if (!stay) win.addEventListener('load', () => observer.disconnect(), { once: true });
  };

  const noTimerIf = (fn) => (needle, delay) => {
    if (needle === undefined && delay === undefined) return;
    const testFn = matcher(needle || '');
    const not = typeof delay === 'string' && delay.startsWith('!');
    const want = delay === undefined || delay === '' ? null : Number(not ? delay.slice(1) : delay);
    wrap(win, fn, (target, self_, args) => {
      const ms = Number(args[1]) || 0;
      const delayOk = want === null || Number.isNaN(want) || (ms === want) !== not;
      if (delayOk && testFn(fnText(args[0]))) args[0] = noop;
      return Reflect.apply(target, self_, args);
    });
  };
  S.nostif = noTimerIf('setTimeout');
  S.nosiif = noTimerIf('setInterval');

  const boostTimer = (fn) => (needle, delay, boost) => {
    const re = toRe(needle);
    const want = delay === '*' ? null : Number(delay) || 1000;
    let factor = Number(boost);
    if (!Number.isFinite(factor) || factor <= 0) factor = 0.05;
    factor = Math.min(Math.max(factor, 0.001), 50);
    wrap(win, fn, (target, self_, args) => {
      if ((want === null || Number(args[1]) === want) && re.test(fnText(args[0]))) args[1] = Number(args[1]) * factor;
      return Reflect.apply(target, self_, args);
    });
  };
  S.nanosib = boostTimer('setInterval');
  S.nanostb = boostTimer('setTimeout');

  S.aeld = (type, pattern) => {
    if (type === undefined && pattern === undefined) return;
    const testType = matcher(type || '');
    const testFn = matcher(pattern || '');
    wrap(EventTarget.prototype, 'addEventListener', (target, self_, args) => {
      let text = '';
      try { text = typeof args[1] === 'function' ? fnText(args[1]) : fnText(args[1]?.handleEvent); } catch {}
      if (testType(String(args[0])) && testFn(text)) return undefined;
      return Reflect.apply(target, self_, args);
    });
  };

  // "url:x method:POST" or just "x" (the URL).
  const requestMatcher = (spec) => {
    const tests = [];
    for (const part of String(spec).split(/\s+/).filter(Boolean)) {
      const m = /^([a-zA-Z]+):(.+)$/.exec(part);
      const known = m && ['url', 'method', 'mode', 'credentials', 'cache', 'redirect', 'referrer', 'body'].includes(m[1]);
      tests.push(known ? [m[1], matcher(m[2])] : ['url', matcher(part)]);
    }
    return (props) => tests.every(([k, t]) => t(String(props[k] ?? '')));
  };

  S.nofetch = (spec, body) => {
    if (!spec) return;
    const test = requestMatcher(spec);
    const text = body === 'emptyObj' ? '{}' : body === 'emptyArr' ? '[]' : '';
    wrap(win, 'fetch', (target, self_, args) => {
      let props = {};
      try {
        const [input, init] = args;
        props = input instanceof Request
          ? { url: input.url, method: input.method, mode: input.mode, credentials: input.credentials }
          : { url: String(input), method: 'GET' };
        Object.assign(props, init || {});
      } catch {}
      if (!test(props)) return Reflect.apply(target, self_, args);
      const res = new Response(text, { status: 200, statusText: 'OK' });
      try { Object.defineProperty(res, 'url', { value: props.url }); } catch {}
      return Promise.resolve(res);
    });
  };

  S.noxhr = (spec) => {
    if (!spec) return;
    const test = requestMatcher(spec);
    const blocked = new WeakSet();
    wrap(XMLHttpRequest.prototype, 'open', (target, self_, args) => {
      try {
        const url = new URL(String(args[1]), location.href).href;
        if (test({ url, method: String(args[0]) })) blocked.add(self_); else blocked.delete(self_);
      } catch {}
      return Reflect.apply(target, self_, args);
    });
    wrap(XMLHttpRequest.prototype, 'send', (target, self_, args) => {
      if (!blocked.has(self_)) return Reflect.apply(target, self_, args);
      const fake = { readyState: 4, status: 200, statusText: 'OK', response: '', responseText: '', responseURL: '' };
      for (const [k, v] of Object.entries(fake)) {
        try { Object.defineProperty(self_, k, { configurable: true, get: () => v }); } catch {}
      }
      setTimeout(() => {
        for (const type of ['readystatechange', 'load', 'loadend']) {
          try { self_.dispatchEvent(new Event(type)); } catch {}
        }
      }, 1);
      return undefined;
    });
  };

  S.noevalif = (needle) => {
    const re = toRe(needle);
    wrap(win, 'eval', (target, self_, args) => (re.test(String(args[0])) ? undefined : Reflect.apply(target, self_, args)));
  };
  S.noeval = () => { wrap(win, 'eval', () => undefined); };

  const domCleaner = (act) => (names, selector, behavior = '') => {
    if (!names) return;
    const list = names.split(/\s*\|\s*/).filter(Boolean);
    const sel = selector || list.map((n) => act.selector(n)).join(',');
    const run = () => {
      try { for (const el of doc.querySelectorAll(sel)) for (const n of list) act.remove(el, n); } catch {}
    };
    const watch = () => {
      if (!/\bstay\b/.test(behavior) && !/\basap\b/.test(behavior)) return;
      try {
        new MutationObserver(run).observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: act.attrs(list) });
      } catch {}
    };
    if (/\basap\b/.test(behavior)) run();
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', run, { once: true }); else run();
    if (!/\bcomplete\b/.test(behavior)) win.addEventListener('load', run, { once: true });
    watch();
  };
  S.ra = domCleaner({ selector: (n) => `[${CSS.escape(n)}]`, remove: (el, n) => el.removeAttribute(n), attrs: (l) => l });
  S.rc = domCleaner({ selector: (n) => `.${CSS.escape(n)}`, remove: (el, n) => el.classList.remove(n), attrs: () => ['class'] });

  S.nowebrtc = () => {
    const Fake = function () {};
    Fake.prototype = { close: noop, createDataChannel: noop, createOffer: noop, setRemoteDescription: noop,
      addEventListener: noop, removeEventListener: noop, toString: () => '[object RTCPeerConnection]' };
    for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
      if (name in win) { try { win[name] = Fake; } catch {} }
    }
  };

  S.jsonprune = (prunePaths, needlePaths) => {
    if (!prunePaths) return;
    const split = (s) => String(s || '').split(/\s+/).filter(Boolean).map((p) => p.split('.'));
    const prune = split(prunePaths);
    const needles = split(needlePaths);
    // Visits every value a path points at; "*", "[]" and "{}" stand for "any key".
    const visit = (obj, path, hit) => {
      if (obj === null || typeof obj !== 'object') return false;
      const [key, ...rest] = path;
      const keys = key === '*' || key === '[]' || key === '{}' ? Object.keys(obj) : (Object.hasOwn(obj, key) ? [key] : []);
      let any = false;
      for (const k of keys) {
        if (rest.length === 0) { any = true; hit?.(obj, k); } else if (visit(obj[k], rest, hit)) any = true;
      }
      return any;
    };
    const clean = (obj) => {
      try {
        if (needles.length && !needles.every((p) => visit(obj, p))) return obj;
        for (const p of prune) visit(obj, p, (o, k) => { delete o[k]; });
      } catch {}
      return obj;
    };
    wrap(JSON, 'parse', (target, self_, args) => clean(Reflect.apply(target, self_, args)));
    wrap(Response.prototype, 'json', (target, self_, args) => Reflect.apply(target, self_, args).then(clean));
  };

  // ---- pop-up guard -----------------------------------------------------------
  const TWO_PART = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'nic']);
  const siteOf = (h) => {
    h = String(h || '').toLowerCase();
    if (/^[\d.]+$/.test(h) || h.includes(':')) return h;
    const p = h.split('.');
    if (p.length <= 2) return h;
    const n = p.at(-1).length === 2 && TWO_PART.has(p.at(-2)) ? 3 : 2;
    return p.slice(-n).join('.');
  };
  const mySite = siteOf(host);
  let topSite = mySite;
  try {
    const anc = location.ancestorOrigins;
    if (anc && anc.length) topSite = siteOf(new URL(anc[anc.length - 1]).hostname);
  } catch {}
  // Sign-in, payment and sharing windows that sites legitimately open.
  const TRUSTED = new Set(['google.com', 'apple.com', 'icloud.com', 'facebook.com', 'microsoft.com',
    'microsoftonline.com', 'live.com', 'github.com', 'paypal.com', 'x.com', 'twitter.com', 'linkedin.com',
    'amazon.com', 'stripe.com', 'discord.com', 'twitch.tv', 'telegram.org', 't.me', 'whatsapp.com',
    'reddit.com', 'instagram.com', 'youtube.com', 'pinterest.com', 'razorpay.com']);

  const strict = () => root()?.dataset.clearpageStrict === '1';
  const off = () => root()?.dataset.clearpageOff === '1';
  let blockedCount = 0;
  function report(kind, reason, url) {
    try {
      if (kind === 'block') { blockedCount++; if (win === win.top) mark('clearpagePopups', String(blockedCount)); }
      doc.dispatchEvent(new CustomEvent('clearpage-guard', { detail: JSON.stringify({ kind, reason, url: String(url || '').slice(0, 200) }) }));
    } catch {}
  }

  // What a blocked window.open hands back: looks like a window, does nothing.
  function fakeWindow() {
    const target = function () {};
    const proxy = new Proxy(target, {
      get(_t, key) {
        if (key === 'closed') return false;
        if (key === 'then') return undefined;
        if (key === 'length') return 0;
        if (key === Symbol.toPrimitive) return () => '';
        if (key === 'toString') return () => '[object Window]';
        return proxy;
      },
      set: () => true,
      apply: () => proxy,
      construct: () => proxy,
      has: () => true,
    });
    return proxy;
  }

  const CONTROL = 'a[href],button,input,select,textarea,label,summary,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[onclick]';
  // Did the person click something that is plainly a button or link?
  const deliberate = (el) => {
    if (!(el instanceof Element)) return false;
    if (el === doc.documentElement || el === doc.body) return false;
    if (el.closest(CONTROL)) return true;
    try { return getComputedStyle(el).cursor === 'pointer'; } catch { return false; }
  };
  const crossSite = (url) => {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const s = siteOf(url.hostname);
    return s !== mySite && s !== topSite && !TRUSTED.has(s);
  };

  // Decide whether a script may open this address. Returns a reason to block, or ''.
  const judgeOpen = (raw) => {
    if (off()) return '';
    let url;
    try { url = new URL(raw === undefined || raw === null || raw === '' ? 'about:blank' : String(raw), location.href); } catch { return ''; }
    const web = url.protocol === 'http:' || url.protocol === 'https:';
    if (web && !crossSite(url)) return '';
    if (strict()) return 'strict';
    if (!web) return '';
    const ev = win.event;
    if (!ev || !ev.isTrusted) return '';
    return deliberate(ev.target) ? '' : 'hijack';
  };

  wrap(win, 'open', (target, self_, args) => {
    const reason = judgeOpen(args[0]);
    if (!reason) return Reflect.apply(target, self_, args);
    report('block', reason, args[0]);
    return fakeWindow();
  });

  const hiddenLink = (a) => {
    if (!a.isConnected) return true;
    const r = a.getBoundingClientRect();
    return r.width < 2 || r.height < 2;
  };
  // A link stretched over the page or made invisible so that any click lands on it.
  const overlayLink = (a, limit) => {
    try {
      const r = a.getBoundingClientRect();
      const share = (r.width * r.height) / Math.max(1, innerWidth * innerHeight);
      if (share >= limit) return true;
      for (let el = a, i = 0; el && i < 4; el = el.parentElement, i++) {
        if (Number(getComputedStyle(el).opacity) < 0.1) return true;
      }
    } catch {}
    return false;
  };

  wrap(HTMLAnchorElement.prototype, 'click', (target, self_, args) => {
    try {
      if (self_ instanceof HTMLAnchorElement && self_.href && hiddenLink(self_)) {
        const reason = judgeOpen(self_.href);
        if (reason) { report('block', reason, self_.href); return undefined; }
      }
    } catch {}
    return Reflect.apply(target, self_, args);
  });

  let lastGesture = 0;      // last real click, tap or key press
  let allowNavUntil = 0;    // a real link was clicked: let that navigation through
  let pressedLink = null;   // [link, where it pointed when the press started]
  const linkOf = (e) => {
    for (const n of e.composedPath ? e.composedPath() : []) if (n instanceof HTMLAnchorElement && n.href) return n;
    return null;
  };
  win.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted) return;
    lastGesture = Date.now();
    const a = linkOf(e);
    pressedLink = a ? [a, a.href] : null;
  }, true);
  win.addEventListener('keydown', (e) => { if (e.isTrusted) lastGesture = Date.now(); }, true);

  const onLinkClick = (e) => {
    if (off()) return;
    const a = linkOf(e);
    if (!a) return;
    let url;
    try { url = new URL(a.href); } catch { return; }
    if (!crossSite(url)) { if (e.isTrusted) allowNavUntil = Date.now() + 1500; return; }
    let reason = '';
    if (!e.isTrusted) reason = strict() || hiddenLink(a) ? (strict() ? 'strict' : 'hijack') : '';
    else if (overlayLink(a, strict() ? 0.35 : 0.6)) reason = 'hijack';
    // The address was swapped between pressing and releasing the mouse button.
    else if (strict() && pressedLink && pressedLink[0] === a && pressedLink[1] !== a.href) reason = 'strict';
    if (reason) {
      e.preventDefault();
      e.stopImmediatePropagation();
      report('block', reason, a.href);
    } else if (e.isTrusted) {
      allowNavUntil = Date.now() + 1500;
      report('allow', '', a.href);
    }
  };
  win.addEventListener('click', onLinkClick, true);
  win.addEventListener('auxclick', onLinkClick, true);
  win.addEventListener('contextmenu', (e) => { if (e.isTrusted && linkOf(e)) report('allow', 'menu', ''); }, true);

  // Strict sites: a click must not send this tab to another site unless a real link was clicked.
  try {
    if (win === win.top && win.navigation) {
      win.navigation.addEventListener('navigate', (e) => {
        if (!strict() || off() || e.userInitiated || !e.cancelable || e.hashChange || e.downloadRequest != null) return;
        if (e.navigationType !== 'push' && e.navigationType !== 'replace') return;
        const now = Date.now();
        if (now < allowNavUntil || now - lastGesture > 1500) return;
        let url;
        try { url = new URL(e.destination.url); } catch { return; }
        if (!crossSite(url)) return;
        e.preventDefault();
        report('block', 'redirect', url.href);
      });
    }
  } catch {}

  // ---- run the site's scripts -------------------------------------------------
  const applied = [];
  try {
    if (data && host) {
      const names = [];
      const labels = host.split('.');
      for (let i = 0; i < labels.length - 1; i++) {
        names.push(labels.slice(i).join('.'));
        // "name.*" entries match the name under any ending (.com, .to, .co.uk ...)
        for (let cut = 1; cut <= 2 && labels.length - cut > i; cut++) names.push(labels.slice(i, labels.length - cut).join('.') + '.*');
      }
      const ids = (text) => {
        const out = new Set();
        for (const n of new Set(names)) {
          const at = text.indexOf(`\n${n}\t`);
          if (at < 0) continue;
          const start = at + n.length + 2;
          for (const id of text.slice(start, text.indexOf('\n', start)).split(',')) if (id) out.add(Number(id));
        }
        return out;
      };
      const on = ids(data.on);
      if (on.size) {
        const offIds = ids(data.off);
        const table = JSON.parse(data.table);
        for (const id of on) {
          if (offIds.has(id)) continue;
          const [name, ...args] = table[id] || [];
          if (!S[name]) continue;
          try { S[name](...args); applied.push(name); } catch {}
        }
      }
    }
  } catch {}

  mark('clearpageGuard', applied.length ? `1 ${applied.length}` : '1');
})();
