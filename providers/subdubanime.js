// SubDub Anime (https://www.subdubanime.site) - Hindi dubbed (official + fan dub) anime. Morrow provider, 2026-12.
//
// The Blogger front-end plays everything through the "Blakite" API, which is keyed by TMDB id:
//   https://blakiteapi.xyz/api/get.php?tmdbId=<id>&id=<season>-<episode>   (series)
//   https://blakiteapi.xyz/api/get.php?tmdbId=<id>                         (movies)
// -> {dataId, format: MP4|M3U8, qid, ranges, language: ORG|Fandub|English Dubbed|...}
// Media is served straight from Rumble's CDN:
//   MP4 : https://hugh.cdn.rumble.cloud/video/<dataId>.<code>.mp4
//   HLS : https://hugh.cdn.rumble.cloud/video/<dataId>.<code>.tar?r_file=chunklist.m3u8&...&r_range=<a-b>
// (code per height: 240 oaa, 360 baa, 480 caa, 720 gaa, 1080 haa). Not every rendition exists, so
// each candidate is checked and only working ones are returned.
// Alternate language versions of the same title use zero-padded ids ("0"+id = Hindi fan dub, ...).
// AG48 Anime's "BK" server uses the same API.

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

const BK_API = "https://blakiteapi.xyz/api/get.php";
const BK_CDN = "https://hugh.cdn.rumble.cloud/video/";
const BK_REFERER = "https://iframe985413457.blogspot.com/";
const BK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BK_CODES = { 240: "oaa", 360: "baa", 480: "caa", 720: "gaa", 1080: "haa" };
const BK_ORDER = [240, 360, 480, 720, 1080];
const BK_TIMEOUT = 9000;

function bkFetch(url, options, timeoutMs) {
  const ms = timeoutMs || BK_TIMEOUT;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout " + url)), ms + 500); });
  const opts = Object.assign({ timeoutMs: ms }, options || {});
  opts.headers = Object.assign({ "User-Agent": BK_UA, Referer: BK_REFERER }, (options && options.headers) || {});
  return Promise.race([fetch(url, opts), timeout]).finally(() => clearTimeout(timer));
}

async function bkGet(key, season, episode, isMovie) {
  const url = BK_API + "?tmdbId=" + encodeURIComponent(key) + (isMovie ? "" : "&id=" + season + "-" + episode);
  try {
    const res = await bkFetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const j = await res.json();
    return j && j.success && j.data && j.data.dataId ? j.data : null;
  } catch (e) {
    return null;
  }
}

function bkLanguage(data) {
  const text = String(data.language || "") + " " + String(data.animeTitle || "");
  if (/english\s*dub/i.test(text)) return { code: "en", label: "English Dub" };
  if (/english\s*sub/i.test(text)) return { code: "ja", label: "Japanese · English Sub" };
  if (/hindi\s*sub/i.test(text)) return { code: "ja", label: "Japanese · Hindi Sub" };
  if (/fan\s*dub|fandub/i.test(text)) return { code: "hi", label: "Hindi Fan Dub" };
  return { code: "hi", label: "Hindi" }; // "ORG" = official Hindi dub
}

function bkCandidates(data) {
  const id = data.dataId;
  const isHls = String(data.format || "").toUpperCase() === "M3U8";
  const out = [];
  if (isHls && data.ranges) {
    String(data.ranges).split(/\r?\n/).forEach(line => {
      const m = line.match(/(\d+-\d+)\s*\(\s*(\d+)\s*p\s*\)/i);
      if (!m || !BK_CODES[m[2]]) return;
      out.push({
        height: Number(m[2]),
        type: "hls",
        url: BK_CDN + id + "." + BK_CODES[m[2]] + ".tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl&r_range=" + m[1]
      });
    });
  }
  if (!out.length) {
    const n = Math.min(Number(data.qid) || BK_ORDER.length, BK_ORDER.length);
    for (let i = 0; i < n; i++) {
      const h = BK_ORDER[i];
      out.push({
        height: h,
        type: isHls ? "hls" : "mp4",
        url: isHls
          ? BK_CDN + id + "." + BK_CODES[h] + ".tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl"
          : BK_CDN + id + "." + BK_CODES[h] + ".mp4"
      });
    }
  }
  return out.sort((a, b) => b.height - a.height);
}

// HEAD for MP4 (never stream the file), playlist body for HLS.
async function bkWorks(c) {
  try {
    if (c.type === "mp4") {
      const res = await bkFetch(c.url, { method: "HEAD" }, 6000);
      const ct = String(res.headers.get("content-type") || "").toLowerCase();
      const len = Number(res.headers.get("content-length") || 0);
      return res.ok && /video|octet/.test(ct) && (!len || len > 20 * 1024 * 1024);
    }
    const res = await bkFetch(c.url, {}, 6000);
    if (!res.ok) return false;
    const body = await res.text();
    if (body.indexOf("#EXTM3U") < 0) return false;
    let total = 0;
    body.replace(/#EXTINF:([\d.]+)/g, (_, d) => { total += Number(d); return _; });
    return total === 0 || total > 300; // reject previews / trailers
  } catch (e) {
    return false;
  }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const raw = String(tmdbId || "").replace(/^tmdb:/i, "");
    if (!/^\d+$/.test(raw)) return [];
    const isMovie = mediaType === "movie" || (mediaType === "anime" && season == null && episode == null);
    const s = Math.max(1, parseInt(season, 10) || 1);
    const e = Math.max(1, parseInt(episode, 10) || 1);
    // Main entry plus zero-padded alternate-language entries.
    const keys = [raw, "0" + raw, "00" + raw, "000" + raw, "0000" + raw];
    const entries = (await Promise.all(keys.map(k => bkGet(k, s, e, isMovie)))).filter(Boolean);
    const seen = {};
    const jobs = [];
    entries.forEach(data => {
      if (seen[data.dataId]) return;
      seen[data.dataId] = true;
      // The API echoes what it served; never accept a different title/episode.
      if (String(data.tmdbId || "").replace(/^0+/, "") !== raw) return;
      if (!isMovie && (Number(data.seasonNumber) !== s || Number(data.episodeNumber) !== e)) return;
      if (isMovie && /series/i.test(String(data.type || ""))) return;
      const lang = bkLanguage(data);
      const show = String(data.animeTitle || "").trim();
      bkCandidates(data).forEach(c => jobs.push(bkWorks(c).then(ok => ok && {
        name: "SubDub Anime | Rumble " + c.height + "p [" + lang.label + "]",
        title: show + (isMovie ? "" : " · S" + s + " E" + e + (data.title ? " · " + data.title : "")),
        url: c.url,
        quality: c.height + "p",
        language: lang.code,
        type: c.type === "hls" ? "hls" : "url",
        headers: { "User-Agent": BK_UA, Referer: BK_REFERER }
      })));
    });
    return (await Promise.all(jobs)).filter(Boolean);
  } catch (err) {
    console.error("[SubDubAnime] " + (err && err.message || err));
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
