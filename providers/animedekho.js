/**
 * AnimeDekho (https://animedekho.tv) — Hindi-dub anime, series and movies.
 * Morrow provider, 2026-12.
 *
 * Flow (the site's own WordPress REST API, /wp-json/dgt/v1/):
 *   suggest?q=<title>                      → catalog entries (series/movie); pinned by the
 *                                            TMDB link on the entry page, else exact title+year
 *   episodes?series=<id>&season=<n>        → TMDB-numbered episodes
 *   POST watch {post_id, episode_id}       → server list (episode_id 0 for movies)
 *
 * When the site switches on its ad-shortener gate, /watch answers {"gated":true}; the provider
 * then returns nothing. It never touches the gate, dgt_verify, /skip/, shorteners or tv-mode.
 *
 * Servers resolved to direct media:
 *   HydraX / NeoCDN      → Abyss player → native /sora/ MP4 (AES-CTR decode, same as animesalt.js)
 *   Vidstream            → MyStream (ravok/as-cdn) multi-audio HLS, Hindi default
 *   Vidstream-2          → /play/get2.php file list (workers.dev MKV)
 *   Vidstream-3          → blakiteapi → rumble.cloud MP4
 *   SRuby / HubCopy      → StreamRuby multi-audio HLS (HubCopy also mirrors Vidmoly)
 *   Vidmoly              → Vidmoly HLS
 *   VidSrc (GDFlix)      → R2 / MGT / pixeldrain direct files
 *   OPlayer (HubCloud)   → FSL / 10Gbps (googleusercontent) / pixeldrain direct files
 * Every final URL is checked with a ranged request (or playlist fetch); dead links are dropped.
 */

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

const AD_NAME = 'AnimeDekho';
const AD_BASE = 'https://animedekho.tv';
const AD_API = AD_BASE + '/wp-json/dgt/v1/';
const AD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AD_TMDB_KEY = '439c478a771f35c05022f9feabcca01c';
const AD_LANG = { hin: 'hi', hi: 'hi', hindi: 'hi', tam: 'ta', ta: 'ta', tamil: 'ta', tel: 'te', te: 'te', telugu: 'te', eng: 'en', en: 'en', english: 'en', jpn: 'ja', ja: 'ja', japanese: 'ja', ben: 'bn', bn: 'bn', bengali: 'bn', mal: 'ml', ml: 'ml', malayalam: 'ml', kan: 'kn', kn: 'kn', kannada: 'kn', kor: 'ko', ko: 'ko', korean: 'ko', mar: 'mr', mr: 'mr', marathi: 'mr' };
const AD_LANG_LABEL = { hi: 'Hindi', ta: 'Tamil', te: 'Telugu', en: 'English', ja: 'Japanese', bn: 'Bengali', ml: 'Malayalam', kn: 'Kannada', ko: 'Korean', mr: 'Marathi' };

// ---------------------------------------------------------------- helpers

async function adFetch(url, options) {
  const opts = Object.assign({ timeoutMs: 6000 }, options || {});
  opts.headers = Object.assign({ 'User-Agent': AD_UA }, opts.headers || {});
  let timer;
  try {
    return await Promise.race([
      fetch(url, opts),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout ' + url)), opts.timeoutMs + 1000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function adText(url, options) { const r = await adFetch(url, options); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return { text: await r.text(), url: r.url || url }; }
async function adJson(url, options) { const r = await adFetch(url, Object.assign({}, options, { headers: Object.assign({ Accept: 'application/json' }, (options || {}).headers || {}) })); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return r.json(); }

function adDecode(s) {
  return String(s || '').replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
function adNorm(s) { return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function adAbs(u, base) { try { const x = new URL(adDecode(u).replace(/\\\//g, '/'), base); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (_) { return null; } }
function adB64(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return atob(s); }
function adIframes(html, base) { const out = []; for (const m of String(html).matchAll(/<iframe\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) { const u = adAbs(m[1], base); if (u) out.push(u); } return out; }
function adTitleOf(html) { const m = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i); return m ? adDecode(m[1]).trim() : ''; }
function adLiteral(s) { return s.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|([\\'"/nrt]))/gi, (_, x, u, c) => x || u ? String.fromCharCode(parseInt(x || u, 16)) : ({ n: '\n', r: '\r', t: '\t' }[c] || c)); }
function adUnpack(html) {
  return String(html).replace(/}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g, (_, p, radix, count, words) => {
    const table = adLiteral(words).split('|'), r = Number(radix);
    if (r < 2 || r > 62 || Number(count) > 10000) return '';
    const num = s => { let n = 0; for (const c of s) { const v = c >= 'a' && c <= 'z' ? c.charCodeAt(0) - 87 : c >= 'A' && c <= 'Z' ? c.charCodeAt(0) - 29 : Number(c); if (!Number.isFinite(v) || v >= r) return -1; n = n * r + v; } return n; };
    return adLiteral(p).replace(/\b[0-9a-zA-Z]+\b/g, t => { const n = num(t); return n >= 0 && table[n] ? table[n] : t; });
  });
}

// A file/page title that names a different episode of the requested season is a wrong upload.
function adEpisodeMatches(title, target) {
  if (!target.tv || !title) return true;
  const t = String(title).replace(/\b(?:19|20)\d{2}\b/g, ' ').replace(/\b\d{3,4}p\b/gi, ' ');
  let season = null, ep = null, m;
  if ((m = t.match(/\bS(\d{1,2})\s*[-.]?\s*E(\d{1,4})\b/i))) { season = +m[1]; ep = +m[2]; }
  else if ((m = t.match(/\bseason\s*[-:]?\s*(\d{1,2})\b[\s\S]{0,12}?\b(?:episode|ep)\s*[-:]?\s*(\d{1,4})\b/i))) { season = +m[1]; ep = +m[2]; }
  else if ((m = t.match(/\b(?:episode|ep)\s*[-:.]?\s*(\d{1,4})\b/i))) { ep = +m[1]; }
  if (ep == null) return true;
  if (ep === target.episode) return true;
  // Different episode number: only acceptable as absolute numbering from another season label.
  return season != null && season !== target.season;
}

// Ranged probe; follows redirects by hand (some edges reject an Origin header or need the Referer kept).
async function adProbeFile(url, headers) {
  const h = Object.assign({}, headers || {}, { Range: 'bytes=0-1' });
  let current = url;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      current = url;
      let r = await adFetch(current, { headers: h, redirect: 'manual', timeoutMs: 4000 });
      for (let hop = 0; hop < 4 && r.status >= 300 && r.status < 400; hop++) {
        const next = r.headers.get('location'); if (!next) break;
        current = new URL(next, current).href;
        r = await adFetch(current, { headers: h, redirect: 'manual', timeoutMs: 4000 });
      }
      const type = (r.headers.get('content-type') || '').toLowerCase();
      if ((r.status === 206 || r.status === 200) && !/text\/html|application\/json/.test(type)) {
        const range = r.headers.get('content-range') || '';
        const size = Number((range.match(/\/(\d+)/) || [])[1] || r.headers.get('content-length') || 0);
        return { ok: true, size };
      }
      if (r.status === 404 || r.status === 403 || r.status === 410) return { ok: false };
    } catch (_) { }
  }
  return { ok: false };
}
// Fetch a playlist; follow the best variant and confirm a segment answers.
async function adProbeHls(url, headers, depth) {
  depth = depth || 0; if (depth > 2) return false;
  try {
    const r = await adFetch(url, { headers, timeoutMs: 4500 }); if (!r.ok) return false;
    const base = r.url || url, body = (await r.text()).trim();
    if (!body.startsWith('#EXTM3U')) return false;
    const lines = body.split(/\r?\n/).map(l => l.trim());
    const variants = [];
    for (let i = 0; i < lines.length; i++) if (lines[i].startsWith('#EXT-X-STREAM-INF')) { const u = lines.slice(i + 1).find(l => l && !l.startsWith('#')); const res = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]); if (u) variants.push({ u, a: res ? res[1] * res[2] : 0 }); }
    if (variants.length) { variants.sort((a, b) => b.a - a.a); for (const v of variants.slice(0, 2)) if (await adProbeHls(new URL(v.u, base).href, headers, depth + 1)) return true; return false; }
    const seg = lines.find(l => l && !l.startsWith('#')); if (!seg) return false;
    const s = await adFetch(new URL(seg, base).href, { headers: Object.assign({}, headers, { Range: 'bytes=0-1023' }), timeoutMs: 4000 });
    return (s.ok || s.status === 206) && !/text\/html|application\/json/i.test(s.headers.get('content-type') || '');
  } catch (_) { return false; }
}
function adAudioTracks(master) {
  const tracks = [];
  for (const m of String(master).matchAll(/^#EXT-X-MEDIA:(.*)$/gim)) {
    const attrs = m[1], read = k => { const f = attrs.match(new RegExp('(?:^|,)' + k + '="([^"]*)"', 'i')) || attrs.match(new RegExp('(?:^|,)' + k + '=([^,]*)', 'i')); return f ? f[1].trim() : ''; };
    if (read('TYPE').toUpperCase() !== 'AUDIO') continue;
    const code = AD_LANG[read('LANGUAGE').toLowerCase().split(/[-_]/)[0]] || AD_LANG[read('NAME').toLowerCase()] || 'und';
    if (!tracks.some(t => t.language === code)) tracks.push({ language: code, label: AD_LANG_LABEL[code] || read('NAME') || code, isDefault: /^yes$/i.test(read('DEFAULT')) });
  }
  return tracks;
}
// Name the best rendition by width so letterboxed encodes (1280x536) still read as 720p.
function adMasterQuality(body) {
  let w = 0, h = 0;
  for (const m of String(body).matchAll(/RESOLUTION=(\d+)x(\d+)/g)) if (+m[1] > w) { w = +m[1]; h = +m[2]; }
  if (!w) return 'Auto';
  return w >= 3200 ? '2160p' : w >= 1800 ? '1080p' : w >= 1200 ? '720p' : w >= 800 ? '480p' : h + 'p';
}
function adHeightOf(label) { return parseInt(String(label || '').replace(/[^0-9]/g, ''), 10) || 0; }

// ---------------------------------------------------------------- Abyss / Hydrax (from animesalt.js)
// The player page embeds `const datas = "<base64 JSON>"`; its `media` field is AES-256-CTR encrypted
// (key = ASCII md5hex(user_id:slug:md5_id), counter = first 16 key bytes). Abyss's native mode plays
// https://<host>/sora/<size>/<token>, token = btoa(btoa(AES-CTR('/mp4/<md5_id>/<res_id>/<size>?v=<slug>')))
// keyed by md5 of the size *number*; the player's md5 hashes numbers as raw digit values. The MP4 needs
// the player Referer and must not carry an Origin header.
const ABYSS_REFERER = 'https://player.abyssplayer.com/';
function abyssCrypto() { try { return require('crypto-js'); } catch (_) { return globalThis.CryptoJS || null; } }
function abyssWordArray(C, bytes) { const words = []; for (let i = 0; i < bytes.length; i++) words[i >>> 2] |= bytes[i] << (24 - (i % 4) * 8); return C.lib.WordArray.create(words, bytes.length); }
function abyssWordBytes(wa) { const out = new Uint8Array(wa.sigBytes); for (let i = 0; i < wa.sigBytes; i++) out[i] = (wa.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 255; return out; }
function abyssMd5(C, value) {
  if (typeof value === 'number') return C.MD5(abyssWordArray(C, String(value).split('').map(Number))).toString();
  return C.MD5(String(value)).toString();
}
function abyssCtr(C, keySource, bytes) {
  const keyHex = abyssMd5(C, keySource), keyBytes = Array.from(keyHex, ch => ch.charCodeAt(0));
  const counter = keyBytes.slice(0, 16), blocks = Math.ceil(bytes.length / 16), stream = [];
  for (let b = 0; b < blocks; b++) { stream.push(...counter); for (let i = 15; i >= 0; i--) { counter[i] = (counter[i] + 1) & 255; if (counter[i]) break; } }
  const key = abyssWordArray(C, keyBytes);
  const keystream = abyssWordBytes(C.AES.encrypt(abyssWordArray(C, stream), key, { mode: C.mode.ECB, padding: C.pad.NoPadding }).ciphertext);
  const out = new Uint8Array(bytes.length); for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ keystream[i]; return out;
}
function abyssLatin1(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 8192))); return s; }
function abyssUtf8(bytes) { if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes); return decodeURIComponent(escape(abyssLatin1(bytes))); }
function abyssBtoa(s) { return btoa(s).replace(/=+$/, ''); }
function abyssPlayerData(html) {
  const C = abyssCrypto(); if (!C) return null;
  const match = String(html).match(/(?:const|let|var)\s+datas\s*=\s*["']([A-Za-z0-9+/=_-]+)["']/); if (!match) return null;
  const data = JSON.parse(adB64(match[1]));
  if (typeof data.media === 'string') {
    const raw = Uint8Array.from(data.media, ch => ch.charCodeAt(0) & 255);
    data.media = JSON.parse(abyssUtf8(abyssCtr(C, data.user_id + ':' + data.slug + ':' + data.md5_id, raw)));
  }
  return data;
}
function abyssSoraUrl(C, data, source, host) {
  const path = '/mp4/' + data.md5_id + '/' + source.res_id + '/' + source.size + '?v=' + data.slug;
  return 'https://' + host + '/sora/' + source.size + '/' + abyssBtoa(abyssBtoa(abyssLatin1(abyssCtr(C, source.size, Array.from(new TextEncoder().encode(path))))));
}
async function adAbyss(slug, ctx) {
  const page = 'https://abyssplayer.com/' + slug;
  const { text: html } = await adText(page, { headers: { Referer: AD_BASE + '/' } });
  const fileTitle = adTitleOf(html);
  if (!adEpisodeMatches(fileTitle, ctx.target)) return [];
  const C = abyssCrypto(), data = abyssPlayerData(html), mp4 = data && data.media && data.media.mp4;
  if (!C || !mp4 || !Array.isArray(mp4.sources) || !Array.isArray(mp4.domains) || !data.md5_id || !data.slug) return [];
  const usable = mp4.sources.filter(s => s && Number(s.size) > 0 && s.res_id != null && s.label);
  const av1Sizes = usable.filter(s => String(s.codec).toLowerCase() === 'av1').map(s => Number(s.size));
  const h264 = usable.filter(s => String(s.codec || 'h264').toLowerCase() === 'h264' && !av1Sizes.includes(Number(s.size))), pool = h264.length ? h264 : usable;
  const byLabel = {};
  for (const s of pool) { const prev = byLabel[s.label]; if (!prev || (!!s.status > !!prev.status) || (!!s.status === !!prev.status && Number(s.size) > Number(prev.size))) byLabel[s.label] = s; }
  const picks = Object.values(byLabel).filter(s => adHeightOf(s.label) >= 480).sort((a, b) => adHeightOf(b.label) - adHeightOf(a.label)).slice(0, 2);
  const headers = { Referer: ABYSS_REFERER, 'User-Agent': AD_UA };
  const out = await Promise.all(picks.map(async s => {
    const host = mp4.domains.find(d => String(d).includes(s.sub)) || mp4.domains[Number(s.size) % mp4.domains.length]; if (!host) return null;
    const url = abyssSoraUrl(C, data, { size: Number(s.size), res_id: s.res_id }, host);
    const probe = await adProbeFile(url, headers); if (!probe.ok) return null;
    return { url, type: 'mp4', quality: s.label, headers, fileTitle, size: probe.size || Number(s.size) };
  }));
  return out.filter(Boolean);
}

// ---------------------------------------------------------------- MyStream (Vidstream: ravok.buzz / as-cdn)
async function adMyStream(url, ctx) {
  const { text: html, url: actual } = await adText(url, { headers: { Referer: ctx.playerReferer || AD_BASE + '/' } });
  const content = adUnpack(html);
  const match = content.match(/(?:VPlayer|FirePlayer)\(\s*["']([a-z0-9]+)["']\s*,\s*(\{[\s\S]*?\})\s*,\s*(?:true|false)/i);
  if (!match) return [];
  let config = {}; try { config = JSON.parse(match[2]); } catch (_) { }
  if (config.title && !adEpisodeMatches(config.title, ctx.target)) return [];
  const origin = new URL(actual).origin;
  const api = await adJson(origin + '/player/index.php?data=' + encodeURIComponent(match[1]) + '&do=getVideo', {
    method: 'POST',
    headers: { Referer: actual, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
    body: 'hash=' + encodeURIComponent(match[1]) + '&r=' + encodeURIComponent(AD_BASE + '/')
  });
  const master = adAbs(api.securedLink || api.videoSource, actual); if (!master) return [];
  const headers = { Referer: actual, Origin: origin, 'User-Agent': AD_UA };
  const mr = await adFetch(master, { headers }); if (!mr.ok) return [];
  const body = (await mr.text()).trim(); if (!body.startsWith('#EXTM3U')) return [];
  if (!await adProbeHls(master, headers)) return [];
  const subtitles = [];
  await Promise.all((config.tracks || []).filter(t => t && t.kind === 'captions' && t.file).map(async t => {
    const su = adAbs(t.file, actual); if (!su) return;
    try { const sr = await adFetch(su, { headers, timeoutMs: 2000 }); const body = sr.ok ? await sr.text() : ''; if (/^\s*(?:WEBVTT|\d+\s*\r?\n\s*\d{1,2}:\d{2})/.test(body) && body.includes('-->')) subtitles.push({ url: su, label: t.label || 'Subtitles', lang: AD_LANG[String(t.language || t.label || '').toLowerCase()] || 'und', headers }); } catch (_) { }
  }));
  return [{ url: master, type: 'm3u8', quality: adMasterQuality(body), headers, subtitles, tracks: adAudioTracks(body), fileTitle: config.title || '' }];
}

// ---------------------------------------------------------------- StreamRuby (rubystm / nuvorel / streamruby)
async function adStreamRuby(url, ctx) {
  const first = await adText(url, { headers: { Referer: ctx.playerReferer || AD_BASE + '/' } });
  let html = first.text; const actual = first.url, origin = new URL(actual).origin;
  const code = new URL(actual).pathname.replace(/\.html?$/i, '').split('/').pop().split('-').pop();
  if (!/sources\s*:\s*\[/.test(html) && /name=["']op["'][^>]*value=["']embed/.test(html) && /^[A-Za-z0-9]{12}$/.test(code)) {
    const r = await adFetch(origin + '/dl', { method: 'POST', headers: { Referer: actual, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'op=embed&file_code=' + code + '&auto=1&referer=' + encodeURIComponent(AD_BASE + '/') });
    if (!r.ok) return []; html = await r.text();
  }
  html = adUnpack(html);
  const m = html.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i); if (!m) return [];
  const master = adAbs(m[1], actual); if (!master) return [];
  const headers = { Referer: origin + '/', Origin: origin, 'User-Agent': AD_UA };
  const mr = await adFetch(master, { headers }); if (!mr.ok) return [];
  const body = (await mr.text()).trim(); if (!body.startsWith('#EXTM3U')) return [];
  if (!await adProbeHls(master, headers)) return [];
  const duration = Number((html.match(/duration\s*:\s*["']?([\d.]+)/) || [])[1] || 0);
  return [{ url: master, type: 'm3u8', quality: adMasterQuality(body), headers, subtitles: [], tracks: adAudioTracks(body), duration }];
}

// ---------------------------------------------------------------- Vidmoly
async function adVidmoly(url, ctx) {
  const { text, url: actual } = await adText(url, { headers: { Referer: ctx.playerReferer || AD_BASE + '/' } });
  const fileTitle = adTitleOf(text);
  if (!adEpisodeMatches(fileTitle, ctx.target)) return [];
  const html = adUnpack(text);
  const m = html.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i); if (!m) return [];
  const master = adAbs(m[1], actual); if (!master) return [];
  const origin = new URL(actual).origin, headers = { Referer: origin + '/', Origin: origin, 'User-Agent': AD_UA };
  const mr = await adFetch(master, { headers }); if (!mr.ok) return [];
  const body = (await mr.text()).trim(); if (!body.startsWith('#EXTM3U')) return [];
  if (!await adProbeHls(master, headers)) return [];
  const subtitles = [];
  for (const s of html.matchAll(/file\s*:\s*["']([^"']+\.vtt[^"']*)["']\s*,\s*label\s*:\s*["']([^"']+)["']/gi)) { const su = adAbs(s[1], actual); if (su) subtitles.push({ url: su, label: s[2], lang: AD_LANG[s[2].toLowerCase()] || 'und' }); }
  return [{ url: master, type: 'm3u8', quality: adMasterQuality(body), headers, subtitles, tracks: adAudioTracks(body), fileTitle }];
}

// ---------------------------------------------------------------- HubCopy (mirror wrapper → StreamRuby / Vidmoly)
async function adHubCopy(url, ctx) {
  const { text, url: actual } = await adText(url, { headers: { Referer: AD_BASE + '/' } });
  const fileTitle = adTitleOf(text);
  if (!adEpisodeMatches(fileTitle, ctx.target)) return [];
  const m = text.match(/const\s+D\s*=\s*(\{[\s\S]*?\})\s*,\s*KEY/); if (!m) return [];
  let D; try { D = JSON.parse(m[1]); } catch (_) { return []; }
  const wanted = ['streamruby', 'vidmoly'].filter(h => (D.players || []).some(p => p.host === h));
  for (const host of wanted) {
    try {
      const r = await adFetch(new URL('/e/' + D.slug + '/v/' + encodeURIComponent(host) + '?t=' + encodeURIComponent(D.t), actual).href, { headers: { Referer: actual }, redirect: 'manual' });
      const loc = r.headers.get('location'); if (!loc) continue;
      const target = new URL(loc, actual).href;
      const res = host === 'streamruby' ? await adStreamRuby(target, ctx) : await adVidmoly(target, ctx);
      if (res.length) return res.map(s => Object.assign(s, { fileTitle: s.fileTitle || fileTitle, via: host === 'streamruby' ? 'StreamRuby' : 'Vidmoly' }));
    } catch (_) { }
  }
  return [];
}

// ---------------------------------------------------------------- Vidstream-2 (/play/… → get2.php file list)
async function adPlayGet2(url, ctx) {
  const { text, url: actual } = await adText(url, { headers: { Referer: ctx.pageUrl } });
  const frame = adIframes(text, actual).find(u => /\/play\/get2?\.php/.test(u)); if (!frame) return [];
  const { text: page } = await adText(frame, { headers: { Referer: actual } });
  const m = page.match(/const\s+CFG\s*=\s*(\{[\s\S]*?\})\s*;\s*\n/) || page.match(/const\s+CFG\s*=\s*(\{.*?\});/); if (!m) return [];
  let cfg; try { cfg = JSON.parse(m[1]); } catch (_) { return []; }
  if (!adEpisodeMatches(cfg.title, ctx.target)) return [];
  const list = (cfg.sources || []).filter(s => s && s.url).sort((a, b) => adHeightOf(b.q) - adHeightOf(a.q)).slice(0, 3);
  const out = await Promise.all(list.map(async s => {
    const p = await adProbeFile(s.url, {}); if (!p.ok) return null;
    return { url: s.url, type: 'mkv', quality: s.q, headers: {}, size: p.size, fileTitle: cfg.title };
  }));
  // The list sometimes repeats one file under two quality labels; keep the higher label only.
  const sizes = {};
  return out.filter(s => s && (!s.size || !sizes[s.size]) && (sizes[s.size] = 1));
}

// ---------------------------------------------------------------- Vidstream-3 (blakiteapi → rumble.cloud)
async function adBlakite(url, ctx) {
  const inner = new URL(url).searchParams.get('id') || url;
  const { text } = await adText(inner, { headers: { Referer: AD_BASE + '/' } });
  const m = text.match(/CFG\s*=\s*(\{[\s\S]*?\})\s*;/); if (!m) return [];
  let cfg; try { cfg = JSON.parse(m[1]); } catch (_) { return []; }
  if (cfg.err || !cfg.dataId || !adEpisodeMatches(cfg.title, ctx.target)) return [];
  const B = (text.match(/const\s+B\s*=\s*'([^']+)'/) || [])[1] || 'https://hugh.cdn.rumble.cloud/video/';
  const code = { 240: 'oaa', 360: 'baa', 480: 'caa', 720: 'gaa', 1080: 'haa' }, order = [240, 360, 480, 720, 1080];
  const isHls = String(cfg.format || '').toUpperCase() === 'M3U8';
  const items = [];
  if (isHls && cfg.ranges) {
    for (const line of String(cfg.ranges).split(/\r?\n/)) { const r = line.match(/(\d+-\d+)\s*\(\s*(\d+)\s*p\s*\)/i); if (r && code[+r[2]]) items.push({ h: +r[2], url: B + cfg.dataId + '.' + code[+r[2]] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl&r_range=' + r[1] }); }
  } else {
    const n = Math.min(cfg.qid || order.length, order.length);
    for (let i = 0; i < n; i++) items.push({ h: order[i], url: isHls ? B + cfg.dataId + '.' + code[order[i]] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl' : B + cfg.dataId + '.' + code[order[i]] + '.mp4' });
  }
  const picks = items.filter(i => i.h >= 480).sort((a, b) => b.h - a.h).slice(0, 2);
  const out = await Promise.all(picks.map(async i => {
    if (isHls) return await adProbeHls(i.url, {}) ? { url: i.url, type: 'm3u8', quality: i.h + 'p', headers: {}, fileTitle: cfg.title } : null;
    const p = await adProbeFile(i.url, {}); return p.ok ? { url: i.url, type: 'mp4', quality: i.h + 'p', headers: {}, size: p.size, fileTitle: cfg.title } : null;
  }));
  return out.filter(Boolean);
}

// ---------------------------------------------------------------- VidSrc (GDFlix) / OPlayer (HubCloud) link services
function adPixeldrain(u) { const m = String(u || '').match(/pixeldrain\.[a-z]+\/(?:u|api\/file)\/([A-Za-z0-9]+)/); return m ? 'https://pixeldrain.dev/api/file/' + m[1] : null; }
async function adLinkService(url, kind) {
  const data = await adJson(url + (url.includes('?') ? '&' : '?') + 'fetch=1', { headers: { Referer: url }, timeoutMs: 8000 });
  const cands = [];
  if (kind === 'gdflix') {
    const r = data.results || {};
    if (r.cloud_r2 && r.cloud_r2.url) cands.push({ url: r.cloud_r2.url, via: 'R2' });
    if (r.direct_mgt && r.direct_mgt.url) cands.push({ url: r.direct_mgt.url, via: 'MGT' });
    if (r.pixeldrain && adPixeldrain(r.pixeldrain.url)) cands.push({ url: adPixeldrain(r.pixeldrain.url), via: 'PixelDrain' });
    if (r.instant_dl && r.instant_dl.url) cands.push({ url: r.instant_dl.url, via: 'Instant (play soon)', fallback: true });
  } else {
    const l = data.links || {};
    if (l.fsl) cands.push({ url: l.fsl, via: 'FSL' });
    if (l.fsl_v2) cands.push({ url: l.fsl_v2, via: 'FSL-2' });
    if (l.server_10gbps_download) cands.push({ url: l.server_10gbps_download, via: '10Gbps (play soon)' });
    for (const b of l.buttons || []) { const p = adPixeldrain(b && b.url); if (p) cands.push({ url: p, via: 'PixelDrain' }); }
  }
  const seen = {}, list = cands.filter(c => /^https?:\/\//.test(c.url) && !seen[c.url] && (seen[c.url] = 1));
  const checked = await Promise.all(list.map(async c => { const p = await adProbeFile(c.url, {}); return p.ok ? Object.assign(c, { size: p.size }) : null; }));
  let ok = checked.filter(Boolean);
  if (ok.some(c => !c.fallback)) ok = ok.filter(c => !c.fallback);
  const fileTitle = (decodeURIComponent((list.find(c => c.via === 'MGT') || {}).url || '').split('/').pop() || '');
  return ok.map(c => ({ url: c.url, type: /\.mp4(?:$|\?)/i.test(c.url) ? 'mp4' : 'mkv', quality: '', headers: {}, size: c.size, via: c.via, fileTitle }));
}

// ---------------------------------------------------------------- per-server dispatch
async function adResolveHost(url, ctx) {
  const host = new URL(url).hostname.toLowerCase(), path = new URL(url).pathname;
  if (/(?:^|\.)(?:abyssplayer\.com|abyss\.to)$/.test(host) || host === 'short.icu') { const slug = path.split('/').filter(Boolean).pop(); return slug ? adAbyss(slug, ctx) : []; }
  if (/ravok\.|as-cdn/.test(host)) return adMyStream(url, ctx);
  if (/rubystm|streamruby|nuvorel/.test(host)) return adStreamRuby(url, ctx);
  if (/vidmoly/.test(host)) return adVidmoly(url, ctx);
  if (/hubcopy/.test(host)) return adHubCopy(url, ctx);
  if (/blakiteapi/.test(host)) return adBlakite(url, ctx);
  if (host.endsWith('animedekho.tv')) {
    if (/^\/aaa\/get\/play\.php/.test(path)) return adLinkService(url, 'gdflix');
    if (/^\/aaa\/ad\/goblin\/?$/.test(path)) return adLinkService(url, 'hubcloud');
  }
  return []; // other hosts (mirror pickers, encrypted players) are not resolved
}
async function adResolveSource(src, ctx) {
  const url = src.embed; if (!url) return [];
  const u = new URL(url), path = u.pathname;
  if (/^\/aaa\/myth\/(?:play2?|dl2?)\.php/.test(path)) { // NeoCDN: base64 of an Abyss / short.icu link
    let target = null; try { target = adB64(u.searchParams.get('id') || ''); } catch (_) { }
    return target && /^https?:\/\//.test(target) ? adResolveHost(target, ctx) : [];
  }
  if (/^\/aaa\/blakite\//.test(path)) return adBlakite(url, ctx);
  if (/^\/play\//.test(path)) return adPlayGet2(url, ctx);
  if (/^\/player\.php$/.test(path) || /^\/embed\//.test(path)) {
    const { text, url: actual } = await adText(url, { headers: { Referer: ctx.pageUrl } });
    const frame = adIframes(text, actual)[0]; if (!frame) return [];
    return adResolveHost(frame, Object.assign({}, ctx, { playerReferer: actual }));
  }
  return adResolveHost(url, ctx);
}

// ---------------------------------------------------------------- speed helpers
// Per-session cache (TMDB info, catalog entry, episode list), so later episodes skip the lookups.
const AD_CACHE = {};
const AD_TTL = 30 * 60 * 1000;
function adCached(key, make) {
  const hit = AD_CACHE[key];
  if (hit && Date.now() - hit.at < AD_TTL) return hit.value;
  const value = Promise.resolve().then(make);
  AD_CACHE[key] = { at: Date.now(), value };
  value.then(v => { if (v == null) delete AD_CACHE[key]; }, () => { delete AD_CACHE[key]; });
  return value;
}
// The site's WordPress API sometimes leaves one request hanging for 10 s+ while a repeat answers in
// 0.4 s: start another attempt at each delay, first success wins.
function adHedge(make, delays, capMs) {
  return new Promise((resolve, reject) => {
    let done = false, left = delays.length;
    const timers = [];
    const end = (ok, v) => { if (done) return; done = true; timers.forEach(clearTimeout); ok ? resolve(v) : reject(v); };
    delays.forEach(d => timers.push(setTimeout(() => {
      Promise.resolve().then(make).then(v => end(true, v), e => { if (--left === 0) end(false, e); });
    }, d)));
    timers.push(setTimeout(() => end(false, new Error('timeout')), capMs));
  });
}

// ---------------------------------------------------------------- catalog
async function adTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const key = globalThis.TMDB_API_KEY || AD_TMDB_KEY;
  let isMovie = mediaType === 'movie';
  const tmdb = kind => adCached('tmdb:' + kind + ':' + tmdbId, () => adJson('https://api.themoviedb.org/3/' + kind + '/' + tmdbId + '?api_key=' + key, { timeoutMs: 5000 }).catch(() => null));
  let info = await tmdb(isMovie ? 'movie' : 'tv');
  if (!info && mediaType === 'anime') { info = await tmdb('movie'); isMovie = !!info; }
  const titles = [];
  const add = t => { if (t && !titles.some(x => adNorm(x) === adNorm(t))) titles.push(String(t)); };
  if (info) { add(info.name || info.title); add(info.original_name || info.original_title); }
  let aliases = ctx.animeTitleAliases || [];
  if (typeof aliases === 'string') { try { aliases = JSON.parse(aliases); } catch (_) { aliases = []; } }
  if (mediaType === 'anime') { add(ctx.animeTitle); for (const a of Array.isArray(aliases) ? aliases : []) add(a); }
  if (!titles.length) return null;
  const date = info && (info.first_air_date || info.release_date) || '';
  const useAnime = mediaType === 'anime' && ctx.animeSeason != null;
  return {
    tmdbId: String(tmdbId), tv: !isMovie, titles, year: parseInt(date.slice(0, 4), 10) || null,
    season: isMovie ? 0 : Number(useAnime ? ctx.animeSeason : season) || 1,
    episode: isMovie ? 0 : Number(useAnime ? (ctx.animeSeasonEpisode || episode) : episode) || 1
  };
}
function adFindEntry(target) {
  // Cached per show (the entry page itself is only needed to pin the match).
  return adCached('entry:' + (target.tv ? 'tv:' : 'movie:') + target.tmdbId, () => adFindEntryNow(target).then(e => e ? Object.assign({}, e, { pageHtml: '' }) : null));
}
async function adFindEntryNow(target) {
  const type = target.tv ? 'series' : 'movie', pool = [];
  const queries = target.titles.slice(0, 3);
  const results = await Promise.all(queries.map(q => adHedge(() => adJson(AD_API + 'suggest?q=' + encodeURIComponent(q), { timeoutMs: 5500 }), [0, 1800, 3600], 6000).then(j => j.items || []).catch(() => [])));
  for (const list of results) for (const it of list) if (it && it.type === type && it.id && !pool.some(p => p.id === it.id)) pool.push(it);
  if (!pool.length) return null;
  // Pin by the TMDB link on the entry page.
  const tmdbRe = new RegExp('themoviedb\\.org/' + (target.tv ? 'tv' : 'movie') + '/' + target.tmdbId + '(?![0-9])');
  const pinned = await Promise.all(pool.slice(0, 6).map(async it => {
    try { const { text } = await adText(it.url, { headers: { Referer: AD_BASE + '/' } }); return { it, page: text, hasTmdb: /themoviedb\.org\/(?:tv|movie)\/\d+/.test(text), match: tmdbRe.test(text) }; } catch (_) { return { it, page: '', hasTmdb: false, match: false }; }
  }));
  const hit = pinned.find(p => p.match); if (hit) return Object.assign({ pageHtml: hit.page }, hit.it);
  // Fallback: exact title (+year when both sides have one), only for entries without a conflicting TMDB link.
  const norms = target.titles.map(adNorm);
  const exact = pinned.filter(p => !p.hasTmdb && norms.includes(adNorm(p.it.title)) && (!p.it.year || !target.year || Math.abs(p.it.year - target.year) <= 1));
  return exact.length === 1 ? Object.assign({ pageHtml: exact[0].page }, exact[0].it) : null;
}

// ---------------------------------------------------------------- main
async function getStreams(tmdbId, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const started = Date.now();
    let target = await adTarget(tmdbId, mediaType, season, episode); if (!target) return [];
    let entry = await adFindEntry(target);
    // "anime" ids can be TMDB movies; a tv lookup that finds nothing here gets one movie retry
    // (not for an episode request: the same number as a TMDB movie id is an unrelated film).
    const episodeRequest = (globalThis.MORROW_MEDIA_CONTEXT || {}).animeSeason != null && episode != null;
    if (!entry && mediaType === 'anime' && target.tv && !episodeRequest) {
      const movie = await adTarget(tmdbId, 'movie', 0, 0);
      if (movie) { const hit = await adFindEntry(movie); if (hit) { target = movie; entry = hit; } }
    }
    if (!entry) { console.log('[' + AD_NAME + '] no catalog match for ' + target.titles[0]); return []; }
    let episodeId = 0, pageUrl = entry.url, epName = '';
    if (target.tv) {
      const eps = await adCached('eps:' + entry.id + ':' + target.season, () => adHedge(() => adJson(AD_API + 'episodes?series=' + entry.id + '&season=' + target.season, { timeoutMs: 5500 }), [0, 2000], 6000));
      const ep = (eps.episodes || []).find(e => !e.special && Number(e.episode) === target.episode);
      if (!ep) { console.log('[' + AD_NAME + '] S' + target.season + 'E' + target.episode + ' not listed'); return []; }
      episodeId = ep.id; pageUrl = ep.url || pageUrl; epName = ep.name || '';
    }
    const wr = await adFetch(AD_API + 'watch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Referer: pageUrl, Origin: AD_BASE },
      body: JSON.stringify({ post_id: entry.id, episode_id: episodeId })
    });
    let watch = {}; try { watch = await wr.json(); } catch (_) { }
    // Ad-shortener gate: stop here. Never follow the gate, dgt_verify, /skip/ or tv-mode pairing.
    if (watch && watch.gated) { console.log('[' + AD_NAME + '] AnimeDekho is gated right now'); return []; }
    if (!wr.ok || !watch || !Array.isArray(watch.sources)) { console.log('[' + AD_NAME + '] watch failed (HTTP ' + wr.status + ')'); return []; }
    const ctx = { target, pageUrl };
    // Only servers the site itself shows; download-only rows reuse the same tokens as OPlayer/VidSrc.
    const seen = {}, sources = (watch.sources || []).filter(s => s && s.show_embed && s.embed && !seen[s.embed] && (seen[s.embed] = 1));
    sources.sort((a, b) => (a.rank_embed ?? 999) - (b.rank_embed ?? 999));
    // Resolve every server in parallel; past the soft deadline return what is verified so far
    // (a slow mirror would otherwise hold back the whole list).
    const done = sources.map(() => null);
    const all = Promise.all(sources.map((s, i) => adResolveSource(s, ctx).then(list => { done[i] = list.map(r => ({ r, s })); }).catch(() => { done[i] = []; })));
    const softMs = Math.max(1500, 5000 - (Date.now() - started));
    let softTimer;
    await Promise.race([all, new Promise(resolve => { softTimer = setTimeout(resolve, softMs); })]);
    clearTimeout(softTimer);
    // Nothing yet: give the slow ones a little longer instead of returning empty.
    if (!done.some(d => d && d.length)) await Promise.race([all, new Promise(resolve => setTimeout(resolve, 3000))]);
    const resolved = done.filter(Boolean);
    const label = target.tv ? target.titles[0] + ' · S' + target.season + ' E' + target.episode : target.titles[0] + (target.year ? ' (' + target.year + ')' : '');
    const out = [], urls = {};
    for (const { r, s } of resolved.flat()) {
      if (urls[r.url]) continue; urls[r.url] = 1;
      const server = String(s.server || 'Server').replace(/-(?:480|720|1080|2160)p$/i, '');
      const siteAudio = String(s.quality || ''); // the API puts the audio in "quality" and the resolution in "language"
      const tracks = r.tracks || [];
      // Abyss/rumble/HLS without audio groups carry one (Hindi) track; MKV files keep every dub.
      const multi = tracks.length > 1 || (r.type === 'mkv' && (/multi/i.test(siteAudio) || /multi[\s.-]*audio/i.test(r.fileTitle || '')));
      let audio = multi ? 'Hindi (multi-audio)' : 'Hindi';
      if (tracks.length > 1) audio = 'Hindi (multi-audio: ' + tracks.map(t => t.label).join(', ') + ')';
      if (tracks.length && !tracks.some(t => t.language === 'hi')) continue; // advertised Hindi but the stream has none
      // Prefer what the file itself reports, then the server's own suffix (OPlayer-720p), then the API field.
      const suffix = (String(s.server || '').match(/-(\d{3,4}p)$/i) || [])[1];
      const quality = r.quality && r.quality !== 'Auto' ? r.quality : suffix || (/^\d{3,4}p$/.test(s.language || '') ? s.language : 'Auto');
      const via = r.via ? ' via ' + r.via : '';
      const size = r.size ? ' · ' + (r.size / 1048576 >= 1024 ? (r.size / 1073741824).toFixed(2) + ' GB' : Math.round(r.size / 1048576) + ' MB') : '';
      out.push({
        name: AD_NAME + ' | ' + server + via + ' · ' + quality + ' [' + audio + ']',
        title: label + (epName && target.tv ? ' — ' + epName : '') + (r.fileTitle ? '\n' + r.fileTitle : '') + size,
        url: r.url,
        quality,
        type: r.type,
        language: 'hi',
        headers: r.headers && Object.keys(r.headers).length ? r.headers : undefined,
        subtitles: (r.subtitles || []).map(t => ({ url: t.url, lang: t.lang || 'und', label: t.label || 'Subtitles', headers: t.headers })),
        provider: 'animedekho'
      });
    }
    return out;
  } catch (error) {
    console.error('[' + AD_NAME + '] ' + (error && error.message || error));
    return [];
  }
}

module.exports = { getStreams };
globalThis.getStreams = getStreams;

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
