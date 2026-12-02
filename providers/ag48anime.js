// AG48 Anime (https://www.ag48anime.fun) - Hindi / multi-audio anime & cartoons. Morrow provider, 2026-12.
//
// The site is a Blogger blog. Every show/movie post embeds its TMDB id
// (<div id="ag48Cast" data-id=".." data-type="tv|movie">) and a JS table of
// per-episode host ids ("s1e1":{GD:"..",ML:"..",...}) or, for movies, a
// `const videoDataN = {...}` object. We use the two hosts that give real media:
//   GD -> Google Drive direct download (full .mkv, usually Hindi-first multi audio)
//   ML -> vidmoly embed -> HLS master (+ VTT subtitles)
// The other keys (AS/WA/AB = AnimeSalt/Abyss mirrors, megaplay, rumble ...) are
// either covered by existing providers or are embed-only, so they are ignored.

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

const AG48_BASE = "https://www.ag48anime.fun";
const AG48_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const AG48_TMDB_KEY = (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) || "439c478a771f35c05022f9feabcca01c";
const AG48_TIMEOUT = 10000;

function ag48Fetch(url, options, timeoutMs) {
  const ms = timeoutMs || AG48_TIMEOUT;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout " + url)), ms + 500); });
  const opts = Object.assign({ timeoutMs: ms }, options || {});
  opts.headers = Object.assign({ "User-Agent": AG48_UA }, (options && options.headers) || {});
  return Promise.race([fetch(url, opts), timeout]).finally(() => clearTimeout(timer));
}

async function ag48Json(url) {
  try {
    const res = await ag48Fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) { return null; }
}

function ag48Norm(s) {
  return String(s || "").toLowerCase()
    .replace(/\((?:dub|sub|fandub|hindi|multi ?audio)\)/g, " ")
    .replace(/&amp;/g, "&").replace(/[^a-z0-9]+/g, " ").trim();
}

function ag48Quality(text) {
  const t = String(text || "");
  if (/2160p|\b4k\b/i.test(t)) return "2160p";
  if (/1080p/i.test(t)) return "1080p";
  if (/720p/i.test(t)) return "720p";
  if (/480p/i.test(t)) return "480p";
  if (/360p/i.test(t)) return "360p";
  return "";
}

// Parse a JS object literal of simple string values: {GD:"x","480p":"y",season:1}
function ag48ParseObject(body) {
  const out = {};
  const re = /(?:^|[,{\s])\s*(?:"([^"]+)"|([A-Za-z0-9_]+))\s*:\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(body)) !== null) out[m[1] || m[2]] = m[3];
  return out;
}

async function ag48TmdbTitles(tmdbId, isMovie) {
  const titles = [];
  const ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
  const j = await ag48Json("https://api.themoviedb.org/3/" + (isMovie ? "movie/" : "tv/") + tmdbId + "?api_key=" + AG48_TMDB_KEY);
  const add = t => { if (t && /[a-z]/i.test(t) && !/[^\x00-ɏ]/.test(t) && titles.indexOf(t) < 0) titles.push(t); };
  if (j) [j.name, j.title].forEach(add);
  add(ctx.animeTitle);
  let aliases = [];
  try { aliases = JSON.parse(ctx.animeTitleAliases || "[]"); } catch (e) {}
  if (Array.isArray(aliases)) aliases.slice(0, 4).forEach(add);
  if (j) [j.original_name, j.original_title].forEach(add);
  return titles;
}

async function ag48Search(query) {
  const url = AG48_BASE + "/feeds/posts/default?alt=json&max-results=25&q=" + encodeURIComponent(query);
  const j = await ag48Json(url);
  return (j && j.feed && j.feed.entry) || [];
}

// Find posts for this TMDB id; posts without the id are accepted only on an exact title match.
async function ag48FindPosts(tmdbId, isMovie, titles) {
  const queries = [];
  titles.forEach(t => {
    const root = t.split(/\s*[:–]\s*/)[0].trim();
    [t, root].forEach(q => { if (q.length >= 3 && queries.indexOf(q) < 0) queries.push(q); });
  });
  const lists = await Promise.all(queries.slice(0, 4).map(ag48Search));
  const wanted = titles.map(ag48Norm);
  const seen = {};
  const posts = [];
  lists.flat().forEach(entry => {
    const id = entry && entry.id && entry.id.$t;
    if (!id || seen[id]) return;
    seen[id] = true;
    const content = (entry.content && entry.content.$t) || "";
    const title = (entry.title && entry.title.$t) || "";
    const cast = content.match(/data-id="(\d+)"[^>]*data-type="(tv|movie)"/);
    if (cast) {
      if (cast[1] !== String(tmdbId) || (cast[2] === "movie") !== isMovie) return;
    } else if (wanted.indexOf(ag48Norm(title)) < 0) {
      return;
    }
    const link = (entry.link || []).find(l => l.rel === "alternate");
    posts.push({ title, content, url: link ? link.href : AG48_BASE, categories: (entry.category || []).map(c => c.term) });
  });
  return posts;
}

function ag48PostLanguage(post) {
  const t = post.title;
  if (/\(\s*dub\s*\)/i.test(t)) return "en";
  if (/\(\s*sub\s*\)/i.test(t)) return "ja";
  return "hi"; // the main (non-DUB/SUB) posts carry the Hindi / multi-audio uploads
}

function ag48Entry(post, isMovie, season, episode) {
  if (isMovie) {
    const m = post.content.match(/const\s+videoData\d*\s*=\s*\{([\s\S]*?)\}/);
    return m ? ag48ParseObject(m[1]) : null;
  }
  const re = new RegExp('"s' + season + 'e' + episode + '"\\s*:\\s*\\{([^}]*)\\}');
  const m = post.content.match(re);
  return m ? ag48ParseObject(m[1]) : null;
}

// Google Drive direct download; a 2-byte ranged GET proves the file still serves video.
async function ag48Drive(fileId) {
  const url = "https://drive.usercontent.google.com/download?id=" + encodeURIComponent(fileId) + "&export=download&confirm=t";
  try {
    const res = await ag48Fetch(url, { headers: { Range: "bytes=0-1" } }, 8000);
    if (!(res.status === 200 || res.status === 206)) return null;
    const ct = String(res.headers.get("content-type") || "").toLowerCase();
    if (/text\/|html|json/.test(ct)) return null; // quota / virus-scan / removed page
    const cd = String(res.headers.get("content-disposition") || "");
    const nameMatch = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="([^"]+)"/i);
    let fileName = "";
    if (nameMatch) { try { fileName = decodeURIComponent(nameMatch[1]); } catch (e) { fileName = nameMatch[1]; } }
    const range = String(res.headers.get("content-range") || "").match(/\/(\d+)$/);
    const bytes = range ? Number(range[1]) : 0;
    if (bytes && bytes < 30 * 1024 * 1024) return null; // previews / samples
    return { url, fileName, bytes };
  } catch (e) {
    return null;
  }
}

async function ag48Vidmoly(id) {
  const embed = "https://vidmoly.org/embed-" + encodeURIComponent(id) + ".html";
  try {
    const res = await ag48Fetch(embed, { headers: { Referer: AG48_BASE + "/" } });
    if (!res.ok) return null;
    const html = await res.text();
    const src = html.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*['"]([^'"]+\.m3u8[^'"]*)['"]/);
    if (!src) return null;
    const master = src[1];
    const headers = { Referer: "https://vidmoly.org/", Origin: "https://vidmoly.org", "User-Agent": AG48_UA };
    const check = await ag48Fetch(master, { headers }, 8000);
    if (!check.ok) return null;
    const body = await check.text();
    if (body.trim().indexOf("#EXTM3U") !== 0) return null;
    let best = "";
    const res2 = body.match(/RESOLUTION=\d+x(\d+)/g) || [];
    res2.forEach(r => { const h = Number(r.split("x")[1]); if (!best || h > Number(best)) best = String(h); });
    const subtitles = [];
    const trackRe = /\{\s*file\s*:\s*['"]([^'"]+\.(?:vtt|srt)[^'"]*)['"]\s*,\s*label\s*:\s*['"]([^'"]*)['"]/g;
    let t;
    while ((t = trackRe.exec(html)) !== null) {
      const label = t[2] || "Subtitles";
      const lang = /english/i.test(label) ? "en" : /hindi/i.test(label) ? "hi" : "und";
      subtitles.push({ url: new URL(t[1], embed).toString(), language: lang, name: label });
    }
    const titleMatch = html.match(/<title>([^<]*)<\/title>/i);
    return { url: master, headers, quality: best ? best + "p" : "", subtitles, fileName: titleMatch ? titleMatch[1].trim() : "" };
  } catch (e) {
    return null;
  }
}

function ag48Size(bytes) {
  if (!bytes) return "";
  return bytes >= 1073741824 ? (bytes / 1073741824).toFixed(2) + " GB" : Math.round(bytes / 1048576) + " MB";
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const raw = String(tmdbId || "").replace(/^tmdb:/i, "");
    if (!/^\d+$/.test(raw)) return [];
    // Morrow sends anime films as mediaType "anime" without season/episode.
    const isMovie = mediaType === "movie" || (mediaType === "anime" && season == null && episode == null);
    const s = Math.max(1, parseInt(season, 10) || 1);
    const e = Math.max(1, parseInt(episode, 10) || 1);
    const titles = await ag48TmdbTitles(raw, isMovie);
    if (!titles.length) return [];
    const posts = await ag48FindPosts(raw, isMovie, titles);
    const jobs = [];
    posts.forEach(post => {
      const entry = ag48Entry(post, isMovie, s, e);
      if (!entry) return;
      const language = ag48PostLanguage(post);
      const audio = language === "hi" ? "Hindi" : language === "en" ? "English Dub" : "Japanese";
      const label = isMovie ? post.title : post.title + " S" + s + " E" + e;
      if (entry.GD) {
        jobs.push(ag48Drive(entry.GD).then(r => r && {
          name: "AG48 Anime | G-Drive " + (ag48Quality(r.fileName) ? ag48Quality(r.fileName) + " " : "") + "[" + audio + "]",
          title: (r.fileName || label) + (r.bytes ? "\n" + ag48Size(r.bytes) : ""),
          url: r.url,
          quality: ag48Quality(r.fileName) || "HD",
          language,
          type: "url",
          headers: { "User-Agent": AG48_UA }
        }));
      }
      if (entry.ML) {
        jobs.push(ag48Vidmoly(entry.ML).then(r => r && {
          name: "AG48 Anime | Vidmoly " + (r.quality || "") + " [" + audio + "]",
          title: r.fileName || label,
          url: r.url,
          quality: r.quality || ag48Quality(r.fileName) || "720p",
          language,
          type: "hls",
          headers: r.headers,
          subtitles: r.subtitles
        }));
      }
    });
    // File names are independent evidence: drop an upload whose SxxEyy names another episode.
    const fileMatches = st => {
      if (isMovie) return true;
      const m = String(st.title || "").match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
      return !m || (Number(m[1]) === s && Number(m[2]) === e);
    };
    const streams = (await Promise.all(jobs.map(j => j.catch(() => null)))).filter(st => st && fileMatches(st));
    const seen = {};
    return streams.filter(st => (seen[st.url] ? false : (seen[st.url] = true)));
  } catch (err) {
    console.error("[AG48] " + (err && err.message || err));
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
