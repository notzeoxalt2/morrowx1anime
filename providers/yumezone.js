// YumeZone (https://yumezone.live) - Morrow anime provider, 2026-12.
// YumeZone is a SvelteKit site keyed by AniList id. Its player calls two endpoints of the site's own API:
//   GET  /api/yume/watch/{anilistId}/episodes   -> server list (providers_map / provider_capabilities)
//   POST /api/yume/watch/sources                -> {anime_id, episode_number, language, provider,
//                                                   sig, ts, client_cipher_token}
// sig is SHA-256 over a reversed "id:ep:ts:<seeded salt>" + "_yume" string; the reply is {ct} =
// base64 bytes XOR (sig bytes) XOR (index*3 & 255), which decodes to JSON with hls_sources and
// subtitles. Every media URL is served by YumeZone's own /p/ HLS proxy (needs a browser User-Agent).
// Servers taken: Riko (1080p, many VTT subs), Rin, Nexus (anime.nexus encodes, 1080p/720p/360p),
// Rudra (multi-audio incl. Hindi/Tamil/Telugu), Goku, Dexter. "Karl" (FlixCloud) and "Koto" (MegaPlay)
// are skipped because Morrow already has providers for those backends (reanime/anihosts, hianime-site).
// No captcha / Turnstile / login involved.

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

const YZ_SITE = 'https://yumezone.live';
const YZ_API = YZ_SITE + '/api/yume';
const YZ_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const YZ_MEDIA_HEADERS = { 'User-Agent': YZ_UA, Referer: YZ_SITE + '/', Origin: YZ_SITE };
const YZ_SKIP = /^(karl|koto|megaplay)\b/i;
const YZ_SERVER_ORDER = ['Riko', 'Rudra', 'Rin', 'Nexus', 'Goku', 'Dexter'];

// ---------- request signing (mirrors the site's getWatchSources) ----------

function yzRng(seed) {
  let state = seed;
  return function () {
    let t = (state += 1831565813);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function yzSalt(ts) {
  const a = yzRng(20260620);
  const b = yzRng(98765432);
  let left = '';
  let right = '';
  for (let i = 0; i < 20; i++) {
    left += String.fromCharCode(33 + Math.floor(a() * 90));
    right += String.fromCharCode(33 + Math.floor(b() * 90));
  }
  const mix = ts ^ 8272540;
  let mixed = '';
  for (let i = 0; i < left.length; i++) mixed += String.fromCharCode(left.charCodeAt(i) ^ ((mix >> (i % 16)) & 7));
  return mixed + ':' + right;
}

function yzSign(animeId, episode, ts) {
  const CryptoJS = require('crypto-js');
  const raw = (animeId + ':' + episode + ':' + ts + ':' + yzSalt(ts)).split('').reverse().join('') + '_yume';
  return CryptoJS.SHA256(raw).toString(CryptoJS.enc.Hex);
}

function yzUtf8(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i++];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xe0) out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (c < 0xf0) out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    else {
      const cp = (((c & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function yzDecrypt(ct, sig) {
  const bin = atob(ct);
  const bytes = new Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ sig.charCodeAt(i % sig.length) ^ ((i * 3) % 256);
  return JSON.parse(yzUtf8(bytes));
}

// ---------- API ----------

async function yzEpisodes(anilistId) {
  const r = await fetch(YZ_API + '/watch/' + anilistId + '/episodes', {
    headers: { Accept: 'application/json', 'User-Agent': YZ_UA, Referer: YZ_SITE + '/watch/' + anilistId },
    timeoutMs: 12000
  });
  if (!r.ok) return null;
  const data = await r.json();
  return data && data.success !== false ? data : null;
}

async function yzSources(anilistId, episode, language, provider) {
  try {
    const ts = Math.floor(Date.now() / 1000);
    const sig = yzSign(anilistId, episode, ts);
    const body = {
      anime_id: String(anilistId), episode_number: episode, language, provider,
      sig, ts, client_cipher_token: btoa(sig.split('').reverse().join(''))
    };
    const r = await fetch(YZ_API + '/watch/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': YZ_UA, Origin: YZ_SITE, Referer: YZ_SITE + '/watch/' + anilistId + '/' + episode },
      body: JSON.stringify(body),
      timeoutMs: 12000
    });
    if (!r.ok) return null;
    let data = await r.json();
    const ct = data && (data.ct || data.encrypted);
    if (ct) data = yzDecrypt(ct, sig);
    return data && !data.error ? data : null;
  } catch (_) { return null; }
}

// ---------- AniList entry ----------

async function yzAniList(query, variables) {
  try {
    const r = await fetch('https://graphql.anilist.co', {
      method: 'POST', timeoutMs: 10000,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables })
    });
    if (!r.ok) return null;
    return ((await r.json()).data || {}).Media || null;
  } catch (_) { return null; }
}

async function yzAnilistId(context) {
  if (Number(context.anilistId) > 0) return Number(context.anilistId);
  const mal = Number(context.animeEpisodeMalId || context.animeMalId);
  if (mal > 0) {
    const m = await yzAniList('query($m:Int){Media(idMal:$m,type:ANIME){id}}', { m: mal });
    if (m) return m.id;
  }
  const title = context.animeTitle || (context.animeTitleAliases || [])[0];
  if (title) {
    const m = await yzAniList('query($s:String){Media(search:$s,type:ANIME){id}}', { s: String(title) });
    if (m) return m.id;
  }
  return 0;
}

// ---------- helpers ----------

function yzAbs(path) {
  const p = String(path || '').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  return YZ_SITE + (p.startsWith('/') ? '' : '/') + p;
}

const YZ_LANGS = { english: 'en', arabic: 'ar', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru', spanish: 'es', japanese: 'ja', indonesian: 'id', thai: 'th', vietnamese: 'vi', chinese: 'zh', korean: 'ko', malay: 'ms', polish: 'pl', turkish: 'tr', hindi: 'hi' };

function yzSubLang(s) {
  const code = String(s.lang || '').toLowerCase();
  if (/^[a-z]{2}$/.test(code)) return code;
  const l = String(s.label || s.language || '').toLowerCase();
  for (const k of Object.keys(YZ_LANGS)) if (l.startsWith(k)) return YZ_LANGS[k];
  return 'und';
}

function yzSubtitles(list) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (!s) continue;
    const label = String(s.label || s.language || s.lang || 'Subtitle');
    if (/thumbnail/i.test(String(s.kind || '') + label)) continue;
    // Machine "dubtitles" only mirror the English dub script; leave them out.
    if (/dubtitle|\(ai\)/i.test(label)) continue;
    const raw = [s.file, s.url, s.src].find(u => u && /\/p\//.test(u)) || s.file || s.url;
    const url = yzAbs(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, name: label, language: yzSubLang(s), format: String(s.format || (/\.ass\b/i.test(url) ? 'ass' : 'vtt')).toLowerCase(), headers: YZ_MEDIA_HEADERS });
  }
  return out;
}

const YZ_AUDIO_NAMES = { jpn: 'JP', ja: 'JP', eng: 'EN', en: 'EN', hin: 'Hindi', hi: 'Hindi', tam: 'Tamil', ta: 'Tamil', tel: 'Telugu', te: 'Telugu', spa: 'ES', por: 'PT', fre: 'FR', fra: 'FR', ger: 'DE', deu: 'DE', kor: 'KO', chi: 'ZH', zho: 'ZH' };

// Fetch the master playlist: drops dead links (the proxy 502s for broken upstreams) and reads
// the top resolution and the alternate audio languages it advertises.
async function yzInspect(url) {
  try {
    const r = await fetch(url, { headers: YZ_MEDIA_HEADERS, timeoutMs: 10000 });
    if (!r.ok) return null;
    const text = await r.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return null;
    let height = 0;
    for (const m of text.matchAll(/RESOLUTION=\d+x(\d+)/g)) height = Math.max(height, Number(m[1]));
    const audio = [];
    for (const m of text.matchAll(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g)) {
      const lang = (m[0].match(/LANGUAGE="([^"]+)"/) || [])[1];
      const name = YZ_AUDIO_NAMES[String(lang || '').toLowerCase()] || (lang ? lang.toUpperCase() : '');
      if (name && audio.indexOf(name) < 0) audio.push(name);
    }
    const isMedia = /#EXTINF/.test(text);
    if (isMedia) {
      // Single media playlist: make sure it is a full episode, not a preview.
      let secs = 0;
      for (const m of text.matchAll(/#EXTINF:([\d.]+)/g)) secs += Number(m[1]);
      if (secs > 0 && secs < 300) return null;
    }
    return { height, audio };
  } catch (_) { return null; }
}

function yzQuality(height, fallback) {
  if (height >= 2160) return '2160p';
  if (height >= 1080) return '1080p';
  if (height >= 720) return '720p';
  if (height >= 480) return '480p';
  if (height > 0) return height + 'p';
  const q = String(fallback || '');
  return /^\d{3,4}p$/i.test(q) ? q.toLowerCase() : 'Auto';
}

// ---------- main ----------

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    const anilistId = await yzAnilistId(context);
    if (!anilistId) return [];
    const number = Number(context.animeEpisode || episode || 1);
    if (!Number.isInteger(number) || number < 1) return [];

    const list = await yzEpisodes(anilistId);
    if (!list) return [];
    const map = list.providers_map || {};
    const caps = list.provider_capabilities || {};
    const hls = Array.isArray(list.hls_providers) ? list.hls_providers : Object.keys(map);

    // Which (server, language) pairs actually list this episode.
    const jobs = [];
    for (const server of hls) {
      if (YZ_SKIP.test(server)) continue;
      const entry = map[server];
      if (!entry) continue;
      const eps = entry.episodes || {};
      const has = lang => Array.isArray(eps[lang]) && eps[lang].some(e => Number(e && e.number) === number);
      const multi = /multi/i.test(String((caps[server] || {}).type || ''));
      if (has('sub')) jobs.push({ server, lang: 'sub', multi });
      if (has('dub') && !multi) jobs.push({ server, lang: 'dub', multi });
      if (multi && !has('sub') && has('dub')) jobs.push({ server, lang: 'dub', multi });
    }
    if (!jobs.length) return [];

    const replies = await Promise.all(jobs.map(j => yzSources(anilistId, number, j.lang, j.server)));
    const candidates = [];
    const seenUrl = new Set();
    jobs.forEach((job, i) => {
      const data = replies[i];
      if (!data) return;
      const subtitles = yzSubtitles(data.subtitles);
      const sources = (data.hls_sources || []).concat((data.hls_sources || []).length ? [] : (data.video_sources || []));
      for (const src of sources) {
        const url = yzAbs(src.file || src.url);
        if (!url || seenUrl.has(url)) continue;
        seenUrl.add(url);
        const subType = String(src.sub_type || (caps[job.server] || {}).type || '').toLowerCase();
        // Some servers return several upstream mirrors (e.g. Rin "SR" and "R-HD"): name them apart.
        const mirror = sources.length > 1 ? String(src.label || '').replace(/\((auto|dub|hardsub|softsub)\)/ig, '').trim() : '';
        candidates.push({ job, url, src, subtitles, mirror, hard: /hard|hsub/.test(subType) });
      }
    });

    const inspected = await Promise.all(candidates.map(c => yzInspect(c.url)));
    const label = context.animeTitle || list.anime_name || 'Episode';
    const streams = [];
    candidates.forEach((c, i) => {
      const info = inspected[i];
      if (!info) return;
      const isDub = c.job.lang === 'dub';
      const audioText = info.audio.length > 1 ? info.audio.join('/') : '';
      let tag;
      let language;
      if (c.job.multi || info.audio.length > 2) {
        tag = 'Multi-Audio' + (audioText ? ' ' + audioText : '');
        language = info.audio.indexOf('Hindi') >= 0 ? 'hi' : 'ja';
      } else if (isDub) {
        tag = 'DUB';
        language = 'en';
      } else {
        tag = c.hard ? 'SUB (hardsub)' : 'SUB';
        language = 'ja';
      }
      const subs = isDub && !c.job.multi ? c.subtitles.filter(s => !/sign|song/i.test(s.name)) : c.subtitles;
      streams.push({
        name: 'YumeZone | ' + c.job.server + (c.mirror && c.mirror !== c.job.server ? ' · ' + c.mirror : '') + ' [' + (c.job.multi ? 'MULTI' : isDub ? 'DUB' : 'SUB') + ']',
        title: label + ' • E' + number + ' • ' + tag + (c.hard || !subs.length ? '' : ' • soft subs'),
        url: c.url,
        quality: yzQuality(info.height, c.src.quality),
        type: 'm3u8',
        language,
        headers: YZ_MEDIA_HEADERS,
        subtitles: c.hard ? [] : subs,
        _rank: YZ_SERVER_ORDER.indexOf(c.job.server) < 0 ? 99 : YZ_SERVER_ORDER.indexOf(c.job.server),
        _dub: isDub ? 1 : 0
      });
    });
    streams.sort((a, b) => a._dub - b._dub || a._rank - b._rank);
    streams.forEach(s => { delete s._rank; delete s._dub; });
    return streams;
  } catch (_) {
    return [];
  }
}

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
