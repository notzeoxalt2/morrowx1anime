// AnimeParadise (animeparadise.moe) - anime (Japanese audio, multi-language subtitles). Morrow provider, 2026-12.
// Backend: api.animeparadise.moe (search / episode list, rows carry AniList cover URLs -> AniList id),
// the Next.js server action "getEpisode" on www.animeparadise.moe (returns streamLink + subtitles),
// and stream.animeparadise.moe/m3u8?url=<streamLink> (own HLS proxy; segments come from /ts?url=...).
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

const AP_SITE = 'https://www.animeparadise.moe';
const AP_API = 'https://api.animeparadise.moe';
const AP_STREAM = 'https://stream.animeparadise.moe';
const AP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// Server-action id of "getEpisode" (Dec 2026 build). Re-discovered from the page chunks when it changes.
const AP_ACTION_ID = '7ff012b7fa8a1ebeb37f9cd6757e285e3e0f73b90b';
const AP_SUB_LANG = { english: 'en', spanish: 'es', portuguese: 'pt', italian: 'it', french: 'fr', german: 'de', arabic: 'ar', russian: 'ru', indonesian: 'id', thai: 'th', vietnamese: 'vi', japanese: 'ja', hindi: 'hi' };

const AP_CACHE = {};
let AP_ACTION_LIVE = AP_ACTION_ID;
async function apFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 4000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 4000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function apJson(url) {
  const res = await apFetch(url, { headers: { 'User-Agent': AP_UA, Accept: 'application/json', Origin: AP_SITE, Referer: AP_SITE + '/' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
function apNorm(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
function apAniListIdOf(row) {
  const img = row && row.posterImage ? (row.posterImage.large || row.posterImage.medium || row.posterImage.small || '') : '';
  const m = String(img).match(/anilistcdn\/media\/anime\/cover\/[a-z]+\/(?:bx|b)?(\d+)-/);
  return m ? Number(m[1]) : 0;
}

async function apAniList(ctx) {
  const id = Number(ctx.anilistId) || 0;
  const mal = Number(ctx.animeEpisodeMalId || ctx.animeMalId) || 0;
  if (!id && !mal) return null;
  const query = 'query($id:Int,$mal:Int){Media(id:$id,idMal:$mal,type:ANIME){id format episodes startDate{year} title{romaji english}}}';
  const res = await apFetch('https://graphql.anilist.co', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: id ? { id } : { mal } })
  }, 8000);
  if (!res.ok) return null;
  return ((await res.json()).data || {}).Media || null;
}

async function apSearch(q) {
  try { const j = await apJson(AP_API + '/search?q=' + encodeURIComponent(q)); return Array.isArray(j.data) ? j.data : []; } catch (_) { return []; }
}

// Parse a React Server Components payload ("<id>:<json>" lines) and return the getEpisode result.
function apParseAction(text) {
  for (const line of String(text).split('\n')) {
    const m = line.match(/^[0-9a-f]+:(\{"episode".*)$/);
    if (!m) continue;
    try { const v = JSON.parse(m[1]); if (v && v.episode) return v; } catch (_) {}
  }
  return null;
}

async function apCallAction(actionId, uid, origin) {
  const url = AP_SITE + '/watch/' + encodeURIComponent(uid) + '?origin=' + encodeURIComponent(origin);
  const res = await apFetch(url, {
    method: 'POST',
    headers: { 'User-Agent': AP_UA, 'Next-Action': actionId, 'Content-Type': 'text/plain;charset=UTF-8', Accept: 'text/x-component', Origin: AP_SITE, Referer: url },
    body: JSON.stringify([uid, origin])
  }, 4500);
  if (!res.ok) return null;
  return apParseAction(await res.text());
}

async function apDiscoverAction(uid, origin) {
  const page = await apFetch(AP_SITE + '/watch/' + encodeURIComponent(uid) + '?origin=' + encodeURIComponent(origin), { headers: { 'User-Agent': AP_UA } });
  if (!page.ok) return null;
  const chunks = [...new Set([...(await page.text()).matchAll(/\/_next\/static\/chunks\/[A-Za-z0-9_.-]+\.js/g)].map(m => m[0]))];
  const found = await Promise.all(chunks.map(async path => {
    try {
      const r = await apFetch(AP_SITE + path, { headers: { 'User-Agent': AP_UA } }, 3500);
      const js = r.ok ? await r.text() : '';
      const m = js.match(/createServerReference\)\("([0-9a-f]{40,})",[^)]*?"getEpisode"\)/);
      return m ? m[1] : null;
    } catch (_) { return null; }
  }));
  return found.find(Boolean) || null;
}

async function apHlsOk(url, headers) {
  const res = await apFetch(url, { headers }, 3500);
  if (!res.ok) return null;
  const body = (await res.text()).trim();
  if (!body.startsWith('#EXTM3U')) return null;
  const heights = [...body.matchAll(/#EXT-X-STREAM-INF:[^\n]*RESOLUTION=\d+x(\d+)/g)].map(m => Number(m[1]));
  const variant = (body.split(/\r?\n/).find(l => l && !l.startsWith('#')) || '').trim();
  if (variant) {
    const v = await apFetch(new URL(variant, url).href, { headers }, 3000);
    if (!v.ok || !(await v.text()).trim().startsWith('#EXTM3U')) return null;
  }
  return { maxHeight: heights.length ? Math.max(...heights) : 0 };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const ctxTitle = ctx.animeTitle ? String(ctx.animeTitle) : '';
    // AniList entry (needed for romaji search title, and for the id when the context only has a MAL id).
    const [media, ctxRows] = await Promise.all([apAniList(ctx).catch(() => null), ctxTitle ? apSearch(ctxTitle) : Promise.resolve([])]);
    const anilistId = Number(ctx.anilistId) || (media && media.id) || 0;
    if (!anilistId) return [];
    const isMovie = mediaType === 'movie' || !!(media && /MOVIE/.test(media.format || ''));
    const ep = isMovie ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(ep) || ep < 1) return [];

    // Speed: the matched show and its episode list are cached per AniList id; a re-discovered
    // server-action id is remembered for the session.
    const cachedShow = AP_CACHE['show:' + anilistId];
    let show = cachedShow && Date.now() - cachedShow.at < 30 * 60 * 1000 ? cachedShow.value : ctxRows.find(r => apAniListIdOf(r) === anilistId);
    if (!show && media) {
      const queries = [...new Set([media.title.romaji, media.title.english].filter(q => q && apNorm(q) !== apNorm(ctxTitle)))];
      for (const rows of await Promise.all(queries.map(apSearch))) { show = rows.find(r => apAniListIdOf(r) === anilistId); if (show) break; }
    }
    if (!show) return [];
    AP_CACHE['show:' + anilistId] = { at: Date.now(), value: show };

    const listKey = 'eps:' + show._id;
    const cachedList = AP_CACHE[listKey];
    const list = cachedList && Date.now() - cachedList.at < 30 * 60 * 1000 ? cachedList.value : await apJson(AP_API + '/anime/' + encodeURIComponent(show._id) + '/episode');
    AP_CACHE[listKey] = { at: cachedList && cachedList.value === list ? cachedList.at : Date.now(), value: list };
    const entry = (list.data || []).find(e => Number(e.number) === ep && e.uid);
    if (!entry) return [];

    let data = await apCallAction(AP_ACTION_LIVE, entry.uid, show._id).catch(() => null);
    if (!data) {
      const fresh = await apDiscoverAction(entry.uid, show._id).catch(() => null);
      if (fresh && fresh !== AP_ACTION_LIVE) { data = await apCallAction(fresh, entry.uid, show._id).catch(() => null); if (data) AP_ACTION_LIVE = fresh; }
    }
    const epData = data && data.episode;
    if (!epData || !epData.streamLink || epData.uid !== entry.uid || Number(epData.number) !== ep) return [];

    const headers = { 'User-Agent': AP_UA, Referer: AP_SITE + '/', Origin: AP_SITE };
    const url = AP_STREAM + '/m3u8?url=' + epData.streamLink;
    const hls = await apHlsOk(url, headers);
    if (!hls) return [];
    // Full-URL WebVTT tracks play everywhere; bare ids are ASS files on a third-party drive and are skipped.
    const subtitles = (epData.subData || [])
      .filter(s => s && /^https?:\/\//.test(s.src || ''))
      .map(s => ({ url: s.src, name: s.label || 'Subtitles', language: AP_SUB_LANG[String(s.label || '').toLowerCase().split(/[\s(]/)[0]] || 'und', format: s.type || 'vtt', headers }));
    const showTitle = (show.alternativeTitle && (show.alternativeTitle.english || show.alternativeTitle.romaji)) || show.title;
    return [{
      name: 'AnimeParadise [SUB]',
      title: showTitle + ' · E' + ep + (epData.title ? ' · ' + epData.title : '') + (subtitles.length ? ' · Subs: ' + subtitles.map(s => s.name).join(', ') : ''),
      url,
      type: 'm3u8',
      quality: hls.maxHeight ? hls.maxHeight + 'p' : 'Auto',
      language: 'ja',
      headers,
      subtitles,
      provider: 'AnimeParadise'
    }];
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
