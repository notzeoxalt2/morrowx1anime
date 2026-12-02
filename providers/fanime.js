// FAnime (https://fanime.tv) - Morrow anime provider, 2026-12.
// Catalogue rows have no AniList/MAL ids, so the AniList entry (titles, year, episode count) is looked up
// and matched against /api/instantsearch?content=anime rows by title + year (+ episode count when the
// site title is only a shortened form). The watch page inlines every episode's servers; the
// "vidstream" embed (fanime.tv/embed/...) server-renders {hlsUrl, tracks} that point at the xyxcdn.top
// HLS proxy (requires fanime Referer/Origin). The "kiwi" server is only a Kwik download page and is skipped.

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

const FA_SITE = 'https://fanime.tv';
const FA_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FA_MEDIA_HEADERS = { Referer: FA_SITE + '/', Origin: FA_SITE, 'User-Agent': FA_UA };

function faNorm(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\((?:tv|uncensored)\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/^the\s+/, '').trim();
}
function faTokens(s) { return faNorm(s).split(' ').filter(w => w && !['the', 'a', 'no', 'of', 'season', 'arc', 'hen'].includes(w)); }

async function faGet(url, extra, timeoutMs) {
  return fetch(url, { headers: Object.assign({ 'User-Agent': FA_UA, Referer: FA_SITE + '/' }, extra || {}), timeoutMs: timeoutMs || 4000 });
}

async function faAniList(context) {
  const id = Number(context.anilistId) || 0;
  const mal = Number(context.animeEpisodeMalId || context.animeMalId) || 0;
  if (!id && !mal) return null;
  const query = id
    ? 'query($i:Int){Media(id:$i,type:ANIME){id title{romaji english} synonyms seasonYear episodes format}}'
    : 'query($m:Int){Media(idMal:$m,type:ANIME){id title{romaji english} synonyms seasonYear episodes format}}';
  const r = await fetch('https://graphql.anilist.co', {
    method: 'POST', timeoutMs: 10000,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: id ? { i: id } : { m: mal } })
  });
  if (!r.ok) return null;
  return ((await r.json()).data || {}).Media || null;
}

// Speed (2026-12): search answers and watch pages are cached per session (later episodes reuse them).
const FA_CACHE = {};
function faCached(key, make) {
  const hit = FA_CACHE[key];
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.value;
  const value = Promise.resolve().then(make);
  FA_CACHE[key] = { at: Date.now(), value };
  value.then(v => { if (!v || (Array.isArray(v) && !v.length)) delete FA_CACHE[key]; }, () => { delete FA_CACHE[key]; });
  return value;
}
function faSearch(q) { return faCached('search:' + q, () => faSearchNow(q)); }
async function faSearchNow(q) {
  try {
    const r = await faGet(FA_SITE + '/api/instantsearch?content=anime&q=' + encodeURIComponent(q), { Accept: 'application/json' });
    if (!r.ok) return [];
    return (await r.json()).items || [];
  } catch (_) { return []; }
}

// Score a catalogue row against the AniList entry; 0 = reject.
function faScore(row, media, names) {
  const year = Number(row.release_year) || 0;
  // Winter cours often start in late December, so the site's year may be one lower than AniList's.
  const yearGap = media.seasonYear && year ? Math.abs(year - media.seasonYear) : 0;
  if (yearGap > 1) return 0;
  const isMovie = String(media.format || '').toUpperCase() === 'MOVIE';
  if (!isMovie && Number(row.total_episodes) === 0 && Number(row.sub_episodes) <= 1) return 0;
  const title = faNorm(row.title);
  if (names.some(n => faNorm(n) === title)) return year && !yearGap ? 4 : 3;
  // Shortened site titles ("Demon Slayer: Entertainment District Arc") must agree on year and episode count.
  const rowTokens = faTokens(row.title);
  const eps = Number(row.total_episodes) || Number(row.sub_episodes) || 0;
  if (rowTokens.length >= 2 && year && media.episodes && eps === media.episodes &&
      names.some(n => { const t = new Set(faTokens(n)); return rowTokens.every(w => t.has(w)); })) return 1;
  return 0;
}

function faLang(label) {
  const l = String(label || '').toLowerCase();
  const map = { english: 'en', arabic: 'ar', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru', spanish: 'es', japanese: 'ja', indonesian: 'id', hindi: 'hi' };
  for (const k of Object.keys(map)) if (l.startsWith(k)) return map[k];
  return 'und';
}

async function faResolveEmbed(embedUrl, watchUrl) {
  const r = await faGet(embedUrl, { Referer: watchUrl, 'Sec-Fetch-Dest': 'iframe', Accept: 'text/html' }, 4000);
  if (!r.ok) return null;
  const html = await r.text();
  const m = html.match(/"hlsUrl":"([^"]+)"/);
  if (!m) return null;
  const hlsUrl = JSON.parse('"' + m[1] + '"');
  const t = html.match(/"tracks":(\[[^\]]*\])/);
  let tracks = [];
  try { tracks = t ? JSON.parse(t[1]) : []; } catch (_) { tracks = []; }
  return {
    url: hlsUrl,
    subtitles: tracks.filter(x => x && x.file && /^https?:\/\//.test(x.file) && (x.kind || 'subtitles') !== 'thumbnails')
      .map(x => ({ url: x.file, name: x.label || 'Subtitle', language: x.srclang || faLang(x.label), headers: FA_MEDIA_HEADERS }))
  };
}

// Drop dead links: the master and its first variant playlist must load.
async function faAlive(url) {
  try {
    const r = await fetch(url, { headers: FA_MEDIA_HEADERS, timeoutMs: 3000 });
    if (!r.ok) return false;
    const text = await r.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return false;
    const variant = text.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
    if (!variant) return /#EXTINF/.test(text);
    const v = await fetch(new URL(variant, url).href, { headers: FA_MEDIA_HEADERS, timeoutMs: 3000 });
    return v.ok && (await v.text()).includes('#EXTINF');
  } catch (_) { return false; }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    // The entry title is searched while AniList answers (the same query is reused from the cache).
    if (context.animeTitle) faSearch(context.animeTitle);
    const media = await faAniList(context);
    if (!media) return [];
    const number = Number(context.animeEpisode || episode || 1);
    if (!Number.isInteger(number) || number < 1) return [];

    const names = [media.title && media.title.english, media.title && media.title.romaji].concat(media.synonyms || [], [context.animeTitle]).filter(Boolean);
    const queries = [...new Set([media.title && media.title.english, media.title && media.title.romaji, context.animeTitle].filter(Boolean))].slice(0, 3);
    // Site search is literal; arc titles often only match their franchise prefix ("Demon Slayer").
    const english = String((media.title && media.title.english) || context.animeTitle || '');
    const prefix = english.includes(':') ? english.split(':')[0].trim() : '';
    if (prefix && prefix.length >= 4) queries.push(prefix);
    const rows = new Map();
    for (const list of await Promise.all(queries.map(faSearch))) for (const row of list) rows.set(String(row.id), row);
    const scored = [...rows.values()].map(row => ({ row, score: faScore(row, media, names) })).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return [];
    const show = scored[0].row;

    const watchUrl = FA_SITE + '/watch/' + show.id + '/' + show.slug;
    const html = await faCached('watch:' + watchUrl, async () => {
      const page = await faGet(watchUrl, { Accept: 'text/html' }, 4500);
      return page.ok ? page.text() : '';
    });
    if (!html) return [];
    const m = html.match(/const episodesData=(\[[\s\S]*?\]);/);
    if (!m) return [];
    const episodes = JSON.parse(m[1]);
    const ep = episodes.find(e => Number(e.number) === number);
    if (!ep) return [];

    const embeds = [];
    for (const server of ep.servers || []) {
      if (server.server !== 'vidstream') continue;
      for (const s of server.streams || []) if (s.stream_type === 'embed' && /^https:\/\/fanime\.tv\/embed\//.test(s.url)) embeds.push({ url: s.url, audio: s.subtype === 'dub' ? 'dub' : 'sub', quality: s.quality });
    }
    const resolved = await Promise.all(embeds.map(async e => {
      try {
        const src = await faResolveEmbed(e.url, watchUrl);
        if (!src || !(await faAlive(src.url))) return null;
        return {
          name: 'FAnime | Vidstream [' + (e.audio === 'dub' ? 'DUB' : 'SUB') + ']',
          title: show.title.replace(/&amp;/g, '&') + ' • E' + number + ' • ' + (e.audio === 'dub' ? 'DUB' : 'SUB'),
          url: src.url,
          quality: e.quality || 'Auto',
          type: 'm3u8',
          language: e.audio === 'dub' ? 'en' : 'ja',
          headers: FA_MEDIA_HEADERS,
          subtitles: src.subtitles
        };
      } catch (_) { return null; }
    }));
    return resolved.filter(Boolean);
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
