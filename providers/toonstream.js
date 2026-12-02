// ToonStream (toonstream.us, formerly toonstream.vip) - Hindi / multi-audio dubbed anime & cartoons. Morrow provider, 2026-12.
// Catalog: toonstream.us/search/all?q= (JSON, TMDB titles) -> /series/{slug}/season/{n} -> /episode/{slug}-{s}x{e}/.
// toonstream.us gates episode pages behind an ad "access" page; the same pages are served openly on
// tooniboy.xyz (the gate's own "continue" target), which is where the server list is read from.
// Episode coordinates are TMDB season/episode (same as the site's NxM routes).
// Servers resolved to direct media: StreamRuby (rubystm), FilesForever (-> StreamHG / Byse / EarnVids),
// VidMoly, Blakite (rumble CDN MP4/HLS), Ravok/MyStream, UPNS (cloudy.upns.one -> real host).
// Not resolvable to media without a browser: Abyss (custom encrypted byte transport), strmup.to
// (ad-click/cookie gate), turbonewvid (host down) - those servers are skipped.
// --- Morrow: fast requests (shared snippet, keep identical across providers) ---
// TMDB and AniList lookups made through fetch() in this file go through this wrapper:
// - answers are cached per request for 30 min (later episodes and other titles of the show reuse them);
// - TMDB: 4 s cap, and a parallel attempt on api.tmdb.org after 1.5 s (api.themoviedb.org can stall 10 s+);
// - AniList: 3.5 s cap and one retry (started after 1.5 s if the first has not answered).
// Every other request keeps its options, but its own timeoutMs (the runtime only applies its fixed
// ~5.5 s limit) and an abort signal are enforced here: a request past its timeoutMs answers like a
// runtime timeout (status 0), an aborted one rejects.
var fetch = (function (base) {
  if (typeof base !== "function" || base.__morrowMeta) return base;
  var cache = {};
  var TTL = 30 * 60 * 1000;
  function capped(make, ms) {
    var timer;
    return Promise.race([
      Promise.resolve().then(make),
      new Promise(function (_, reject) { timer = setTimeout(function () { reject(new Error("metadata request timeout")); }, ms); })
    ]).then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
  }
  // Start each attempt at its delay (or as soon as the previous one failed); first final answer wins.
  function firstAnswer(attempts) {
    return new Promise(function (resolve, reject) {
      var done = false, started = 0, failed = 0, lastError = null, timers = [];
      function start(i) {
        if (done || attempts[i].started) return;
        attempts[i].started = true;
        started++;
        attempts[i].run().then(function (answer) {
          if (done) return;
          if (answer.final || failed + 1 === attempts.length) { done = true; timers.forEach(clearTimeout); resolve(answer); return; }
          lastError = answer; failed++; next();
        }, function (e) {
          if (done) return;
          lastError = e; failed++;
          if (failed === attempts.length) { done = true; timers.forEach(clearTimeout); if (lastError && lastError.status != null) resolve(lastError); else reject(e); return; }
          next();
        });
      }
      function next() { for (var i = 0; i < attempts.length; i++) if (!attempts[i].started) { start(i); return; } }
      attempts.forEach(function (a, i) { timers.push(setTimeout(function () { start(i); }, a.delay)); });
    });
  }
  function snapshot(r, rateLimitFinal) {
    return r.text().then(function (body) {
      var type = (r.headers && r.headers.get && r.headers.get("content-type")) || "application/json";
      // 2xx and definite client answers (404 etc.) are final; stalls (0), 5xx (and 429 for TMDB) let the other attempt win.
      return { status: r.status, body: body, type: type, url: r.url, final: r.status >= 200 && r.status < 500 && (r.status !== 429 || !!rateLimitFinal) };
    });
  }
  function respond(s) {
    return {
      ok: s.status >= 200 && s.status < 300, status: s.status, statusText: "", url: s.url, redirected: false,
      headers: { get: function (name) { return /^content-type$/i.test(name) ? s.type : null; }, has: function (name) { return /^content-type$/i.test(name); } },
      text: function () { return Promise.resolve(s.body); },
      json: function () { return Promise.resolve().then(function () { return JSON.parse(s.body); }); },
      clone: function () { return respond(s); }
    };
  }
  function bounded(input, options) {
    var ms = options && Number(options.timeoutMs);
    var signal = options && options.signal;
    var canAbort = signal && typeof signal.addEventListener === "function";
    if (!(ms > 0 && ms < 5500) && !canAbort) return base(input, options);
    return new Promise(function (resolve, reject) {
      var done = false, timer;
      function end(fn, v) { if (done) return; done = true; if (timer) clearTimeout(timer); fn(v); }
      if (ms > 0 && ms < 5500) timer = setTimeout(function () { end(resolve, respond({ status: 0, body: "", type: "", url: String(input && input.url || input) })); }, ms);
      if (canAbort) {
        if (signal.aborted) { end(reject, new Error("The operation was aborted")); return; }
        signal.addEventListener("abort", function () { end(reject, new Error("The operation was aborted")); });
      }
      base(input, options).then(function (r) { end(resolve, r); }, function (e) { end(reject, e); });
    });
  }
  function wrapped(input, options) {
    var url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
    var tmdb = /^https:\/\/api\.(?:themoviedb|tmdb)\.org\/3\//i.test(url);
    var anilist = /^https:\/\/graphql\.anilist\.co\/?(?:[?#]|$)/i.test(url);
    if (!tmdb && !anilist) return bounded(input, options);
    var opts = {};
    for (var k in options || {}) if (k !== "signal") opts[k] = options[k];
    opts.timeoutMs = 4000;
    var body = typeof opts.body === "string" ? opts.body : "";
    var key = String(opts.method || "GET").toUpperCase() + " " + url.replace(/^https:\/\/api\.tmdb\.org\//i, "https://api.themoviedb.org/") + " " + body;
    var hit = cache[key];
    if (hit && Date.now() - hit.at < TTL) return hit.value.then(respond);
    var attempts;
    if (tmdb) {
      var main = url.replace(/^https:\/\/api\.tmdb\.org\//i, "https://api.themoviedb.org/");
      var alt = main.replace(/^https:\/\/api\.themoviedb\.org\//i, "https://api.tmdb.org/");
      attempts = [
        { delay: 0, run: function () { return capped(function () { return base(main, opts); }, 4000).then(snapshot); } },
        { delay: 1500, run: function () { return capped(function () { return base(alt, opts); }, 4000).then(snapshot); } }
      ];
    } else {
      // A 429 from AniList (30 requests/min) is final: retrying would only spend more of the limit.
      // AniList sometimes takes 8 s to answer one request while a repeat answers in 0.4 s: the retry starts at 1.5 s.
      var once = function () { return capped(function () { return base(url, opts); }, 3500).then(function (r) { return snapshot(r, true); }); };
      attempts = [{ delay: 0, run: once }, { delay: 1500, run: once }];
    }
    var value = firstAnswer(attempts);
    cache[key] = { at: Date.now(), value: value };
    value.then(function (s) { if (!(s.status >= 200 && s.status < 300)) delete cache[key]; }, function () { delete cache[key]; });
    return value.then(respond);
  }
  wrapped.__morrowMeta = true;
  return wrapped;
})(globalThis.fetch);
// --- end Morrow: fast requests ---

const TS_SITE = 'https://toonstream.us';
const TS_OPEN = 'https://tooniboy.xyz';
const TS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TS_LANG = { english: 'en', eng: 'en', hindi: 'hi', hin: 'hi', tamil: 'ta', telugu: 'te', japanese: 'ja', jpn: 'ja', malayalam: 'ml', kannada: 'kn', bengali: 'bn', marathi: 'mr', spanish: 'es', portuguese: 'pt' };

async function tsFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 4000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 4000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
// Speed (2026-12): per-session cache (catalog rows, season pages) and hedged page requests.
const TS_CACHE = {};
function tsCached(key, make) {
  const hit = TS_CACHE[key];
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.value;
  const value = Promise.resolve().then(make);
  TS_CACHE[key] = { at: Date.now(), value };
  value.then(v => { if (v == null || (Array.isArray(v) && !v.length)) delete TS_CACHE[key]; }, () => { delete TS_CACHE[key]; });
  return value;
}
// GET a page; a second connection starts after 1 s if the first has not answered (the site's
// first connection sometimes hangs for 6 s+). Resolves with {ok, url, text} of the first answer.
function tsPage(url, headers) {
  return new Promise(resolve => {
    let left = 2, done = false, timer;
    const finish = v => { if (done) return; if ((v && v.ok) || --left === 0) { done = true; clearTimeout(timer); resolve(v || { ok: false }); } };
    const run = () => tsFetch(url, { headers }, 3500).then(async r => ({ ok: r.ok, url: r.url || url, text: r.ok ? await r.text() : '' })).then(finish, () => finish(null));
    run();
    timer = setTimeout(run, 1000);
  });
}
function tsHeaders(referer, extra) {
  const h = { 'User-Agent': TS_UA };
  if (referer) { h.Referer = referer; try { h.Origin = new URL(referer).origin; } catch (_) {} }
  return Object.assign(h, extra || {});
}
function tsText(s) { return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(); }
function tsNorm(s) { return tsText(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
function tsAbs(u, base) { try { const x = new URL(String(u).replace(/\\\//g, '/'), base); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (_) { return null; } }
function tsLit(s) { return s.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|([\\'"/nrt]))/gi, (_, x, u, c) => x || u ? String.fromCharCode(parseInt(x || u, 16)) : ({ n: '\n', r: '\r', t: '\t' }[c] || c)); }
// Dean Edwards p.a.c.k.e.r unpacker (StreamHG, VidMoly, Ravok, EarnVids...).
function tsUnpack(html) {
  return html.replace(/}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g, (_, p, radix, count, words) => {
    const table = tsLit(words).split('|'), r = Number(radix);
    if (r < 2 || r > 62 || Number(count) > 20000) return '';
    const num = s => { let n = 0; for (const c of s) { const v = c >= 'a' && c <= 'z' ? c.charCodeAt(0) - 87 : c >= 'A' && c <= 'Z' ? c.charCodeAt(0) - 29 : Number(c); if (!Number.isFinite(v) || v >= r) return -1; n = n * r + v; } return n; };
    return tsLit(p).replace(/\b[0-9a-zA-Z]+\b/g, t => { const n = num(t); return n >= 0 && table[n] ? table[n] : t; });
  });
}

// Upload titles like "[Toonhub4u] Jujutsu Kaisen S02E03 [BDRip 720p]" must name the requested episode.
function tsTitleOk(title, target) {
  if (!title || !target.tv) return true;
  const m = String(title).match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i) || String(title).match(/\(S(\d{1,2})-E(\d{1,4})\)/i);
  if (!m) return true;
  return Number(m[1]) === target.season && Number(m[2]) === target.episode;
}

async function tsMediaOk(url, headers) {
  try {
    if (/\.mp4(?:[?#]|$)/i.test(url)) {
      const r = await tsFetch(url, { headers: Object.assign({ Range: 'bytes=0-1' }, headers) }, 3000);
      if (!(r.status === 200 || r.status === 206) || !/^video\/|octet-stream/i.test(r.headers.get('content-type') || '')) return null;
      return { url, type: 'mp4', quality: 'Auto' };
    }
    const r = await tsFetch(url, { headers }, 3000);
    if (!r.ok) return null;
    const body = (await r.text()).trim();
    if (!body.startsWith('#EXTM3U')) return null;
    const base = r.url || url;
    const heights = [...body.matchAll(/RESOLUTION=\d+x(\d+)/g)].map(m => Number(m[1]));
    const first = (body.split(/\r?\n/).find(l => l && !l.startsWith('#')) || '').trim();
    if (/#EXT-X-STREAM-INF/.test(body) && first) {
      const v = await tsFetch(new URL(first, base).href, { headers }, 3000);
      if (!v.ok || !(await v.text()).trim().startsWith('#EXTM3U')) return null;
    }
    return { url, type: 'm3u8', quality: heights.length ? Math.max(...heights) + 'p' : 'Auto' };
  } catch (_) { return null; }
}

// Caption tracks from a JW Player style config (file/label/kind).
function tsTracks(content, base, headers) {
  const subs = [];
  for (const m of content.matchAll(/\{[^{}]*?file\s*["']?\s*:\s*["']([^"']+)["'][^{}]*?\}/g)) {
    const block = m[0];
    if (/kind\s*["']?\s*:\s*["']thumbnails/i.test(block)) continue;
    if (!/kind\s*["']?\s*:\s*["'](?:captions|subtitles)/i.test(block) && !/\.(?:vtt|srt)(?:[?#]|$)/i.test(m[1])) continue;
    const url = tsAbs(tsLit(m[1]), base); if (!url || /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(url)) continue;
    const label = tsLit((block.match(/label\s*["']?\s*:\s*["']([^"']+)/) || [])[1] || 'Subtitles');
    if (!subs.some(s => s.url === url)) subs.push({ url, name: label, language: TS_LANG[label.toLowerCase().split(/[\s(]/)[0]] || 'und', headers });
  }
  return subs;
}

async function tsGeneric(html, actual, target, label) {
  const content = tsUnpack(html);
  const title = tsText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (!tsTitleOk(title, target)) return [];
  const headers = tsHeaders(actual);
  const urls = [];
  // StreamHG style: var links={"hls4":"/stream/..","hls3":"..","hls2":".."}
  const links = content.match(/links\s*=\s*(\{[^}]+\})/);
  if (links) { try { const o = JSON.parse(links[1]); for (const k of ['hls2', 'hls4', 'hls3']) if (o[k]) urls.push(tsAbs(o[k], actual)); } catch (_) {} }
  for (const m of content.matchAll(/(?:file|src|hls|source)\s*["']?\s*[:=]\s*["']((?:\\.|[^"'\\])+\.(?:m3u8|mp4|txt)(?:\?(?:\\.|[^"'\\])*)?)["']/gi)) urls.push(tsAbs(tsLit(m[1]), actual));
  const unique = [...new Set(urls.filter(u => u && /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(u)))];
  const subtitles = tsTracks(content, actual, headers);
  const out = [];
  // Check candidate renditions in parallel; keep the first working one in page order.
  const checked = await Promise.all(unique.slice(0, 4).map(u => tsMediaOk(u, headers)));
  const media = checked.find(Boolean);
  if (media) out.push(Object.assign(media, { label, headers, subtitles }));
  return out;
}

async function tsStreamRuby(html, actual, target, label) {
  const code = (actual.match(/\/e\/([A-Za-z0-9]{12})/) || [])[1];
  if (!code || !/action="\/dl"/.test(html)) return null;
  const r = await tsFetch(new URL('/dl', actual).href, {
    method: 'POST',
    headers: tsHeaders(actual, { 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: 'op=embed&file_code=' + code + '&auto=1&referer=' + encodeURIComponent(TS_OPEN + '/')
  });
  if (!r.ok) return [];
  return tsGeneric(await r.text(), actual, target, label);
}

async function tsFilesForever(html, actual, target, label, depth) {
  const sid = (html.match(/const\s+sid\s*=\s*["']([^"']+)/) || [])[1];
  if (!sid) return null;
  const r = await tsFetch(new URL('/embedhelper2.php', actual).href, {
    method: 'POST',
    headers: tsHeaders(actual, { 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: 'sid=' + encodeURIComponent(sid) + '&UserFavSite=&currentDomain=' + encodeURIComponent(JSON.stringify([new URL(TS_OPEN).hostname, new URL(actual).hostname]))
  });
  if (!r.ok) return [];
  const j = await r.json();
  if (j.domain_blocked || !j.sources || !j.mresult) return [];
  let ids; try { ids = JSON.parse(atob(j.mresult)); } catch (_) { return []; }
  const jobs = [];
  for (const key of Object.keys(j.sources)) {
    const src = j.sources[key];
    if (!ids[key] || !src || !src.siteUrl) continue;
    const url = tsAbs(src.siteUrl + ids[key] + (src.embed_suffix || ''), actual);
    if (url) jobs.push(tsResolve(url, target, label + ' · ' + (src.friendlyName || key).replace(/^\w/, c => c.toUpperCase()), actual, depth + 1));
  }
  return (await Promise.all(jobs)).flat();
}

async function tsByse(actual, target, label, depth) {
  const u = new URL(actual);
  const code = (u.pathname.match(/^\/e\/([^/]+)$/) || [])[1];
  if (!/byse/i.test(u.hostname) || !code) return null;
  const r = await tsFetch(new URL('/api/videos/' + code + '/embed/details', actual).href, { headers: tsHeaders(actual) });
  if (!r.ok) return [];
  const j = await r.json();
  if (j.title && !tsTitleOk(j.title, target)) return [];
  const next = tsAbs(j.embed_frame_url, actual);
  return next ? tsResolve(next, target, label, actual, depth + 1) : [];
}

async function tsMyStream(html, actual, target, label) {
  const content = tsUnpack(html);
  const m = content.match(/(?:VPlayer|FirePlayer)\(\s*["']([a-z0-9]+)["']\s*,\s*(\{[\s\S]*?\})\s*,\s*(?:true|false)/i);
  if (!m) return null;
  let config = {}; try { config = JSON.parse(m[2]); } catch (_) {}
  if (config.title && !tsTitleOk(config.title, target)) return [];
  const r = await tsFetch(new URL('/player/index.php?data=' + encodeURIComponent(m[1]) + '&do=getVideo', actual).href, {
    method: 'POST',
    headers: tsHeaders(actual, { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }),
    body: 'hash=' + encodeURIComponent(m[1]) + '&r=' + encodeURIComponent(TS_OPEN + '/')
  });
  if (!r.ok) return [];
  const data = await r.json();
  const url = tsAbs(data.securedLink || data.videoSource, actual);
  if (!url) return [];
  const headers = tsHeaders(actual);
  const media = await tsMediaOk(url, headers);
  if (!media) return [];
  // Subtitle tracks are checked in parallel (2 s each); a track that is not back in time is left out.
  const subtitles = (await Promise.all((config.tracks || []).map(async t => {
    if (!/captions|subtitles/i.test(t.kind || '') || !t.file) return null;
    const su = tsAbs(t.file, actual); if (!su) return null;
    try { const s = await tsFetch(su, { headers }, 2000); if (s.ok && (await s.text()).trimStart().startsWith('WEBVTT')) return { url: su, name: t.label || 'Subtitles', language: TS_LANG[String(t.label || t.language || '').toLowerCase()] || 'und', format: 'vtt', headers }; } catch (_) {}
    return null;
  }))).filter(Boolean);
  return [Object.assign(media, { label, headers, subtitles })];
}

async function tsBlakite(html, actual, target, label) {
  const cfgText = (html.match(/window\.CFG\s*=\s*(\{[\s\S]*?\});/) || [])[1];
  if (!cfgText) return null;
  let cfg; try { cfg = JSON.parse(cfgText); } catch (_) { return []; }
  if (cfg.err || !cfg.dataId) return [];
  if (target.tv && cfg.uid && cfg.uid !== target.season + '-' + target.episode) return [];
  const CODE = { 240: 'oaa', 360: 'baa', 480: 'caa', 720: 'gaa', 1080: 'haa' }, ORDER = [240, 360, 480, 720, 1080];
  const B = 'https://hugh.cdn.rumble.cloud/video/' + cfg.dataId + '.';
  const isHls = String(cfg.format || '').toUpperCase() === 'M3U8';
  const list = [];
  if (isHls && cfg.ranges) {
    for (const line of String(cfg.ranges).split(/\r?\n/)) {
      const m = line.match(/(\d+-\d+)\s*\(\s*(\d+)\s*p\s*\)/i);
      if (m && CODE[m[2]]) list.push({ h: Number(m[2]), url: B + CODE[m[2]] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl&r_range=' + m[1] });
    }
  }
  if (!list.length) for (const h of ORDER.slice(0, Math.min(cfg.qid || ORDER.length, ORDER.length))) list.push({ h, url: isHls ? B + CODE[h] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl' : B + CODE[h] + '.mp4' });
  const headers = { 'User-Agent': TS_UA };
  // Keep the best two working renditions (each quality is a separate file on the CDN).
  const checked = await Promise.all(list.sort((a, b) => b.h - a.h).slice(0, 3).map(async it => {
    const media = isHls ? await tsMediaOk(it.url, headers) : await tsMediaOk(it.url, headers);
    return media ? Object.assign(media, { quality: it.h + 'p', type: isHls ? 'm3u8' : 'mp4', label: label + ' ' + it.h + 'p', headers, subtitles: [] }) : null;
  }));
  return checked.filter(Boolean).slice(0, 2);
}

async function tsUpns(actual, target, label, depth) {
  const u = new URL(actual);
  if (!/upns\./i.test(u.hostname)) return null;
  const id = u.hash.replace(/^#/, '');
  if (!id) return [];
  const r = await tsFetch(u.origin + '/api/public/resolve?file1=' + encodeURIComponent(id), { headers: tsHeaders(actual) });
  if (!r.ok) return [];
  const j = await r.json();
  const next = j && j.ok !== false && tsAbs(j.url, actual);
  return next ? tsResolve(next, target, label, actual, depth + 1) : [];
}

async function tsResolve(url, target, label, referer, depth) {
  if (depth > 3) return [];
  try {
    const host = new URL(url).hostname;
    if (/abyss|strmup\.|turbonewvid/i.test(host)) return [];
    const upns = await tsUpns(url, target, label, depth); if (upns) return upns;
    const byse = await tsByse(url, target, label, depth); if (byse) return byse;
    if (/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(url)) { const m = await tsMediaOk(url, tsHeaders(referer)); return m ? [Object.assign(m, { label, headers: tsHeaders(referer), subtitles: [] })] : []; }
    const r = await tsFetch(url, { headers: tsHeaders(referer || TS_OPEN + '/') });
    if (!r.ok) return [];
    const actual = r.url || url;
    if (/abyss|strmup\.|junimedclk/i.test(new URL(actual).hostname)) return [];
    const html = await r.text();
    const handlers = [
      () => tsStreamRuby(html, actual, target, label),
      () => tsFilesForever(html, actual, target, label, depth),
      () => tsBlakite(html, actual, target, label),
      () => tsMyStream(html, actual, target, label)
    ];
    for (const h of handlers) { const out = await h(); if (out) return out; }
    const byse2 = await tsByse(actual, target, label, depth); if (byse2) return byse2;
    return tsGeneric(html, actual, target, label);
  } catch (_) { return []; }
}

function tsServerName(url) {
  const h = new URL(url).hostname;
  if (/rubystm|streamruby|nuvorel/i.test(h)) return 'StreamRuby';
  if (/filesforever/i.test(h)) return 'FilesForever';
  if (/vidmoly/i.test(h)) return 'VidMoly';
  if (/blakite/i.test(h)) return 'Blakite';
  if (/ravok|as-cdn/i.test(h)) return 'MyStream';
  if (/upns/i.test(h)) return 'UPNS';
  return h.replace(/^www\./, '').split('.')[0].replace(/^\w/, c => c.toUpperCase());
}

async function tsTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const isMovie = mediaType === 'movie' || (season == null && episode == null && !ctx.animeSeason);
  const titles = [];
  const key = globalThis.TMDB_API_KEY || '439c478a771f35c05022f9feabcca01c';
  const id = String(tmdbId || '').replace(/^tmdb:/, '');
  if (/^\d+$/.test(id)) {
    try {
      const r = await tsFetch('https://api.themoviedb.org/3/' + (isMovie ? 'movie' : 'tv') + '/' + id + '?api_key=' + key, { headers: { Accept: 'application/json' } }, 4500);
      if (r.ok) { const j = await r.json(); for (const t of [j.name, j.title, j.original_name, j.original_title]) if (t) titles.push(t); }
    } catch (_) {}
  }
  if (ctx.animeTitle) titles.push(String(ctx.animeTitle));
  if (!titles.length) return null;
  return {
    tv: !isMovie,
    titles: [...new Set(titles)],
    season: isMovie ? 0 : Number(ctx.animeSeason || season || 1),
    episode: isMovie ? 0 : Number(ctx.animeSeasonEpisode || episode || 1)
  };
}

function tsCatalog(target) {
  return tsCached('catalog:' + target.tv + ':' + target.titles.join('|'), () => tsCatalogNow(target));
}
async function tsCatalogNow(target) {
  const wanted = new Set(target.titles.map(tsNorm));
  const rows = [];
  const answers = target.titles.slice(0, 3).map(q => tsPage(TS_SITE + '/search/all?q=' + encodeURIComponent(q), tsHeaders(TS_SITE + '/', { Accept: 'application/json' })));
  for (const pending of answers) {
    try {
      const r = await pending;
      if (!r.ok) continue;
      const j = JSON.parse(r.text);
      for (const row of j.data || []) {
        if (!row || !row.url || rows.some(x => x.url === row.url)) continue;
        if ((row.type === 'movie') !== !target.tv) continue;
        // "Jujutsu Kaisen (Sony Yay Dub)" is a second dub of the same show: strip the trailing tag.
        const name = String(row.title || '').replace(/\s*\((?:[^)]*\bdub\b[^)]*|camrip|hindi[^)]*)\)\s*$/i, '');
        if (wanted.has(tsNorm(name))) rows.push({ url: row.url, title: row.title });
      }
      if (rows.length) break;
    } catch (_) {}
  }
  return rows;
}

async function tsEpisodeUrl(row, target) {
  if (!target.tv) return TS_OPEN + row.url.replace(/\/?$/, '/');
  const seasonUrl = TS_SITE + row.url.replace(/\/$/, '') + '/season/' + target.season;
  const r = await tsCached('season:' + seasonUrl, () => tsPage(seasonUrl, tsHeaders(TS_SITE + row.url)).then(p => p.ok ? p : null));
  if (!r || !r.ok) return null;
  const html = r.text;
  for (const m of html.matchAll(/href="(\/episode\/[a-z0-9-]+-(\d+)x(\d+)\/?)"/gi)) {
    if (Number(m[2]) === target.season && Number(m[3]) === target.episode) return TS_OPEN + m[1];
  }
  return null;
}

async function tsShow(row, target, deadlineAt) {
  const epUrl = await tsEpisodeUrl(row, target);
  if (!epUrl) return [];
  const r = await tsPage(epUrl, tsHeaders(TS_OPEN + '/'));
  if (!r.ok || !/tooniboy|toonstream/.test(new URL(r.url || epUrl).hostname)) return [];
  const html = r.text;
  const pageTitle = tsText((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (target.tv) { const m = pageTitle.match(/(\d+)x(\d+)/); if (!m || Number(m[1]) !== target.season || Number(m[2]) !== target.episode) return []; }
  const audio = tsText((html.match(/class="btn rtg active">([\s\S]*?)<\/span>/) || [])[1] || '') || 'Multi Audio';
  const embeds = [];
  // Only the player tabs (#options-N); the page also has YouTube/ad iframes elsewhere.
  for (const m of html.matchAll(/id="options-\d+"[^>]*>\s*<iframe\b[^>]*?\b(?:data-src|src)\s*=\s*"([^"]+)"/gi)) {
    const url = tsAbs(m[1], epUrl);
    if (url && !/a-ads|googletag|doubleclick/i.test(url) && !embeds.includes(url)) embeds.push(url);
  }
  const counts = {};
  // All servers resolve in parallel; at the provider's soft deadline the ones that answered are
  // returned (with none ready yet, wait up to 3 s more), so one stalled host cannot hold the list.
  const resolved = embeds.map(() => []);
  const all = Promise.all(embeds.map((url, i) => {
    const name = tsServerName(url); counts[name] = (counts[name] || 0) + 1;
    const label = name + (counts[name] > 1 ? ' ' + counts[name] : '');
    return tsResolve(url, target, label, epUrl, 0).catch(() => []).then(list => { resolved[i] = list; });
  }));
  const wait = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
  await Promise.race([all, wait((deadlineAt || Date.now() + 4000) - Date.now())]);
  if (!resolved.some(l => l.length)) await Promise.race([all, wait(3000)]);
  const showTitle = pageTitle.replace(/\s*-\s*Tooniboy.*$/i, '') || row.title;
  const lang = /hindi|multi/i.test(audio) ? 'hi' : 'und';
  const out = [];
  for (const s of resolved.flat()) {
    if (out.some(x => x.url === s.url)) continue;
    out.push({
      name: 'ToonStream | ' + s.label + ' [' + audio + ']',
      title: showTitle + (row.title !== showTitle && /dub/i.test(row.title) ? ' · ' + row.title : '') + (s.subtitles && s.subtitles.length ? ' · ' + s.subtitles.map(x => x.name).join(', ') + ' subs' : ''),
      url: s.url, type: s.type, quality: s.quality, language: lang, headers: s.headers, subtitles: s.subtitles || [], provider: 'ToonStream'
    });
  }
  return out;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const started = Date.now();
    const target = await tsTarget(tmdbId, mediaType, season, episode);
    if (!target || (target.tv && (!(target.season >= 0) || !(target.episode >= 1)))) return [];
    const rows = await tsCatalog(target);
    if (!rows.length) return [];
    const deadlineAt = started + 4500;
    return (await Promise.all(rows.slice(0, 2).map(row => tsShow(row, target, deadlineAt).catch(() => [])))).flat();
  } catch (_) { return []; }
}

globalThis.getStreams = getStreams;
module.exports = { getStreams };

// --- Morrow: Hindi audio label (shared snippet, keep identical across providers) ---
// Puts "(Hindi)" at the front of every stream whose name/title/language says it carries
// Hindi audio, so viewers can spot Hindi links without trying each one.
(function () {
  var HINDI_RE = /\bhindi\b|\bhin\b|\[\s*hi\s*\]|\(\s*hi\s*\)|🇮🇳|हिन्दी|हिंदी/i;
  function isHindi(stream) {
    if (!stream || typeof stream !== "object") return false;
    var lang = String(stream.language || "").toLowerCase();
    if (lang === "hi" || lang === "hin" || lang.indexOf("hindi") !== -1) return true;
    return HINDI_RE.test(String(stream.name || "") + " " + String(stream.title || "") + " " + String(stream.description || ""));
  }
  function tag(list) {
    if (!Array.isArray(list)) return list;
    list.forEach(function (stream) {
      if (!isHindi(stream)) return;
      var name = String(stream.name || "");
      if (/^[​‌‍﻿]*\(Hindi\)/.test(name)) return;
      // Keep any leading zero-width sort tag in front.
      stream.name = name.replace(/^([​‌‍﻿]*)/, "$1(Hindi) ");
      if (!stream.language) stream.language = "hi";
    });
    return list;
  }
  function wrap(fn) {
    if (typeof fn !== "function" || fn.__morrowHindi) return fn;
    var wrapped = function () {
      return Promise.resolve(fn.apply(this, arguments)).then(tag);
    };
    wrapped.__morrowHindi = true;
    return wrapped;
  }
  if (typeof module !== "undefined" && module.exports && typeof module.exports.getStreams === "function") {
    module.exports.getStreams = wrap(module.exports.getStreams);
  }
  var g = typeof globalThis !== "undefined" ? globalThis : typeof global !== "undefined" ? global : null;
  if (g && typeof g.getStreams === "function") g.getStreams = wrap(g.getStreams);
})();

// --- Morrow: quality labels (shared snippet, keep identical across providers) ---
// Gives every stream a real quality label and puts the best first:
// - HLS streams without a resolution label ("Auto", blank, "HD", or an odd one such as "800p") get the highest RESOLUTION of their
//   master playlist (classified by width and height), read with the stream's own headers within 0.8 s;
// - for one server, 480p/360p entries are dropped when that server also has 720p or better;
// - streams are sorted highest quality first (equal quality keeps the provider's order).
(function () {
  function tier(w, h) {
    w = Number(w) || 0; h = Number(h) || 0;
    if (w >= 3000 || h >= 1800) return 2160;
    if (w >= 1800 || h >= 1000) return 1080;
    if (w >= 1200 || h >= 700) return 720;
    if (w >= 800 || h >= 460) return 480;
    if (w >= 560 || h >= 340) return 360;
    return w || h ? 240 : 0;
  }
  function labelValue(q) {
    var s = String(q || "").toLowerCase();
    if (/2160|\b4k\b|uhd/.test(s)) return 2160;
    var m = s.match(/(\d{3,4})\s*p/);
    return m ? Number(m[1]) : 0;
  }
  function isHls(st) { return /m3u8|hls/i.test(String(st.type || "")) || /\.m3u8(?:[?#]|$)/i.test(String(st.url || "")); }
  function decodeXor(body, headers) {
    var key = headers && (headers["X-Morrow-Playlist-Xor"] || headers["x-morrow-playlist-xor"]);
    if (!key || /^\s*#EXTM3U/.test(body)) return body;
    try {
      var k = atob(key), raw = atob(String(body).trim()), out = "";
      for (var i = 0; i < raw.length; i++) out += String.fromCharCode(raw.charCodeAt(i) ^ k.charCodeAt(i % k.length));
      return out;
    } catch (_) { return body; }
  }
  function best(st, ms) {
    var timer;
    var cap = new Promise(function (resolve) { timer = setTimeout(function () { resolve(0); }, ms); });
    var headers = {};
    for (var k in st.headers || {}) if (!/^x-morrow-/i.test(k)) headers[k] = st.headers[k];
    var read = Promise.resolve().then(function () { return fetch(st.url, { headers: headers, timeoutMs: ms }); })
      .then(function (r) { return r && r.ok ? r.text() : ""; })
      .then(function (body) {
        body = decodeXor(body, st.headers);
        var top = 0, re = /#EXT-X-STREAM-INF:[^\n]*?RESOLUTION=(\d+)x(\d+)/gi, m;
        while ((m = re.exec(body))) top = Math.max(top, tier(m[1], m[2]));
        return top;
      }).catch(function () { return 0; });
    return Promise.race([read, cap]).then(function (v) { clearTimeout(timer); return v; });
  }
  function serverKey(st) {
    return String(st.name || "").toLowerCase().replace(/\b(?:\d{3,4}p|4k|uhd|fhd|hd|sd|auto)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim() + "|" + String(st.language || "");
  }
  function improve(list, started) {
    if (!Array.isArray(list) || !list.length) return list;
    var ms = Math.max(300, Math.min(800, 4800 - (Date.now() - started)));
    var probes = [];
    list.forEach(function (st) {
      if (!st || typeof st !== "object" || !st.url) return;
      var have = labelValue(st.quality), standard = [240, 360, 480, 720, 1080, 1440, 2160].indexOf(have) !== -1;
      // Probe unlabelled/low HLS, and odd labels such as "800p" (a 1920x800 picture is 1080p).
      if ((have >= 720 && standard) || !isHls(st) || probes.length >= 8) return;
      probes.push(best(st, ms).then(function (top) {
        if (!top || top === have || (standard && top < have)) return;
        var label = top + "p", old = String(st.quality || "");
        st.quality = label;
        var name = String(st.name || "");
        if (old && name.indexOf(old) !== -1) st.name = name.replace(old, label);
        else if (/\bauto\b/i.test(name)) st.name = name.replace(/\bauto\b/i, label);
        else st.name = name + " · " + label;
      }));
    });
    return Promise.all(probes).then(function () {
      var bestPerServer = {};
      list.forEach(function (st) { if (st && st.url) { var k = serverKey(st); bestPerServer[k] = Math.max(bestPerServer[k] || 0, labelValue(st.quality)); } });
      var kept = list.filter(function (st) {
        if (!st || !st.url) return true;
        var v = labelValue(st.quality);
        return !(v && v <= 480 && bestPerServer[serverKey(st)] >= 720);
      });
      return kept.map(function (st, i) { return { st: st, i: i, v: labelValue(st && st.quality) }; })
        .sort(function (a, b) { return b.v - a.v || a.i - b.i; })
        .map(function (x) { return x.st; });
    });
  }
  function wrap(fn) {
    if (typeof fn !== "function" || fn.__morrowQuality) return fn;
    var wrapped = function () {
      var started = Date.now();
      return Promise.resolve(fn.apply(this, arguments)).then(function (list) {
        return Promise.resolve(improve(list, started)).catch(function () { return list; });
      });
    };
    wrapped.__morrowQuality = true;
    if (fn.__morrowHindi) wrapped.__morrowHindi = true;
    return wrapped;
  }
  if (typeof module !== "undefined" && module.exports && typeof module.exports.getStreams === "function") {
    module.exports.getStreams = wrap(module.exports.getStreams);
  }
  var g = typeof globalThis !== "undefined" ? globalThis : typeof global !== "undefined" ? global : null;
  if (g && typeof g.getStreams === "function") g.getStreams = wrap(g.getStreams);
})();
// --- end Morrow: quality labels ---
