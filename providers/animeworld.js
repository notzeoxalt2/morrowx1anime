// AnimeWorld 1.0.0 (2026-12) — animeworld.ac (Italian: SUB ITA and ITA dub; listed in
// BeeTV as animeworld.so). Each series page links its AniList/MAL entry, so matching is
// pinned to MORROW_MEDIA_CONTEXT's anilistId (or MAL id). The site's episode API returns
// the direct MP4 ("grabber") from its own AnimeWorld server, which is range-checked.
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

const AW_NAME = 'AnimeWorld';
const AW_ROOT = 'https://www.animeworld.ac';
const AW_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function awFetch(url, options, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: timeoutMs || 4000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs || 4000); })
    ]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
function awHeaders(ref, extra) { return Object.assign({ 'User-Agent': AW_UA, Accept: 'text/html,application/json,*/*;q=0.8', 'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8', Referer: ref || AW_ROOT + '/' }, extra || {}); }
async function awText(url, ref) { const r = await awFetch(url, { headers: awHeaders(ref) }, 4000); if (!r.ok) throw new Error('HTTP ' + r.status); return { url: r.url || url, html: await r.text() }; }
function awSearchTerms(titles) {
  const out = [];
  for (const t of titles) {
    const s = String(t || '').trim(); if (!s) continue;
    out.push(s);
    // "Jujutsu Kaisen 2nd Season" / "Season 2" -> "Jujutsu Kaisen 2" and the bare series name.
    const m = s.match(/^(.*?)(?:\s*[:\-]\s*|\s+)(?:season\s*(\d+)|(\d+)(?:st|nd|rd|th)\s+season|part\s*\d+)\b/i);
    if (m) { if (m[2] || m[3]) out.push(m[1] + ' ' + (m[2] || m[3])); out.push(m[1]); }
  }
  return out.filter((v, i, a) => a.indexOf(v) === i).slice(0, 4);
}

const AW_CACHE = {};
// Candidate series pages from a few searches (run together, merged in search order), kept only when
// their AniList/MAL link is this entry (SUB and ITA dub are separate pages).
async function awFindPages(titles, anilist, mal) {
  const slugs = [];
  const results = await Promise.all(awSearchTerms(titles).map(term =>
    awText(AW_ROOT + '/search?keyword=' + encodeURIComponent(term)).then(r => r.html, () => '')));
  for (const html of results) {
    // Top results of each search only; later searches are narrower/wider variants.
    let taken = 0;
    for (const m of html.matchAll(/href="(\/play\/[^"\/]+)"/g)) { if (taken >= 6) break; if (slugs.indexOf(m[1]) < 0) { slugs.push(m[1]); taken++; } }
  }
  return (await Promise.all(slugs.slice(0, 20).map(async slug => {
    try {
      const p = await awText(AW_ROOT + slug);
      const a = Number((p.html.match(/anilist\.co\/anime\/(\d+)/) || [])[1] || 0);
      const m = Number((p.html.match(/myanimelist\.net\/anime\/(\d+)/) || [])[1] || 0);
      if (anilist ? a !== anilist && !(!a && mal && m === mal) : m !== mal) return null;
      return Object.assign(p, { slug });
    } catch (_) { return null; }
  }))).filter(Boolean);
}

async function getStreams(id, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const anilist = Number(ctx.anilistId) || 0, mal = Number(ctx.animeMalId || ctx.malId) || 0;
    if (!anilist && !mal) return [];
    const number = mediaType === 'movie' ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(number) || number < 1) return [];
    const titles = [ctx.animeTitle].concat(Array.isArray(ctx.animeTitleAliases) ? ctx.animeTitleAliases : []).filter(Boolean);
    if (!titles.length) return [];
    // The matching series pages (with their episode lists) are cached per AniList/MAL id, so later
    // episodes skip the searches and page checks.
    const cacheKey = anilist + ':' + mal;
    const hit = AW_CACHE[cacheKey];
    const pages = hit && Date.now() - hit.at < 30 * 60 * 1000 ? hit.pages : await awFindPages(titles, anilist, mal);
    if (pages.length) AW_CACHE[cacheKey] = hit && hit.pages === pages ? hit : { at: Date.now(), pages };
    const out = [];
    await Promise.all(pages.map(async page => {
      try {
        let epId = null;
        for (const m of page.html.matchAll(/<a\b[^>]*data-episode-num="([^"]+)"[^>]*>/g)) {
          const num = (m[0].match(/data-num="([^"]+)"/) || [])[1] || m[1];
          if (Number(num) === number || (mediaType === 'movie' && !epId)) { epId = (m[0].match(/data-id="([^"]+)"/) || [])[1]; if (epId) break; }
        }
        if (!epId) return;
        const r = await awFetch(AW_ROOT + '/api/episode/info?id=' + encodeURIComponent(epId) + '&alt=0', { headers: awHeaders(page.url, { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' }) }, 3500);
        if (!r.ok) return;
        const j = await r.json();
        const url = j && j.grabber;
        if (!/^https?:\/\/.+\.mp4(?:[?#]|$)/i.test(String(url || ''))) return;
        // Episode number is in the file name (..._Ep_03_SUB_ITA.mp4); reject mismatches.
        const fileEp = Number((url.match(/_Ep_(\d+)/i) || [])[1] || 0);
        if (mediaType !== 'movie' && fileEp && fileEp !== number) return;
        const headers = { 'User-Agent': AW_UA, Referer: AW_ROOT + '/' };
        const probe = await awFetch(url, { headers: Object.assign({ Range: 'bytes=0-15' }, headers) }, 3000);
        if (!(probe.status === 206 || probe.status === 200) || !/video|octet-stream/i.test(probe.headers.get('content-type') || '')) return;
        const dub = /-ita\./i.test(page.slug) || /_ITA\.mp4/i.test(url) && !/SUB_ITA/i.test(url);
        const title = ((page.html.match(/<h1[^>]*>([^<]+)<\/h1>/) || [])[1] || ctx.animeTitle || '').trim().replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
        out.push({
          name: AW_NAME + ' · ' + (dub ? 'ITA (Dub)' : 'SUB ITA'),
          title: title + (mediaType === 'movie' ? '' : ' · Ep ' + number) + '\n' + decodeURIComponent(url.split('/').pop()),
          url, type: 'mp4', quality: /1080/.test(url) ? '1080p' : 'Auto', language: dub ? 'it' : 'ja', provider: AW_NAME, headers, subtitles: []
        });
      } catch (_) {}
    }));
    return out.sort((a, b) => (a.language === 'ja' ? 0 : 1) - (b.language === 'ja' ? 0 : 1));
  } catch (_) { return []; }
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
