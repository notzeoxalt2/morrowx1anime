/** JustAnime's own catalog, episode and server API. No substitute providers. */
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

const JA_API = 'https://core.justanime.to/api';
const JA_HEADERS = {Origin:'https://www.justanime.to', Referer:'https://www.justanime.to/'};
function jaNorm(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
async function jaFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([fetch(url, options), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('JustAnime request timed out')), ms || 5000);
    })]);
  } finally { clearTimeout(timer); }
}
// Per-session cache: show detail and episode pages are reused by later episodes.
const JA_CACHE = {};
function jaCached(key, make) {
  const hit = JA_CACHE[key];
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.value;
  const value = Promise.resolve().then(make);
  JA_CACHE[key] = {at: Date.now(), value};
  value.catch(() => { delete JA_CACHE[key]; });
  return value;
}
async function jaJson(path) {
  const response = await jaFetch(JA_API + path, {headers:JA_HEADERS});
  if (!response.ok) throw new Error('JustAnime API HTTP ' + response.status);
  const value = await response.json();
  if (!value) throw new Error('JustAnime invalid API response');
  return value;
}
async function getStreams(id, mediaType='tv', season=1, episode=1) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    const ep = Number(context.animeEpisode || episode || 1);
    if (!Number.isInteger(ep) || ep < 1) return [];
    let animeId = Number(context.anilistId) || (/^anilist:\d+$/.test(String(id)) ? Number(String(id).split(':')[1]) : 0);
    let title = String(context.animeTitle || '').trim();
    let year = 0;
    if (!animeId) {
      if (Number(season) > 1) return [];
      if (!title && !/^\d+$|^tt\d+$/.test(String(id))) title = String(id);
      if (!title && /^\d+$/.test(String(id)) && typeof TMDB_API_KEY !== 'undefined' && TMDB_API_KEY) {
        const response = await jaFetch('https://api.themoviedb.org/3/' + (mediaType==='movie'?'movie':'tv')
          + '/' + encodeURIComponent(id) + '?api_key=' + encodeURIComponent(TMDB_API_KEY));
        if (!response.ok) return [];
        const metadata = await response.json();
        title = metadata?.name || metadata?.title || '';
        year = Number(String(metadata?.first_air_date || metadata?.release_date || '').slice(0,4)) || 0;
      }
      if (!title) return [];
      const results = (await jaJson('/search/suggestions?query=' + encodeURIComponent(title))).data || [];
      const matches = results.filter(item => Object.values(item.title || {}).some(value => jaNorm(value) === jaNorm(title))
        && (mediaType === 'movie' ? item.type === 'MOVIE' : item.type !== 'MOVIE')
        && (!year || Number(item.year) === year));
      if (matches.length !== 1) return [];
      animeId = Number(matches[0].id);
    }
    // Speed: the four lookups only need the AniList id, so they run together (all are still checked).
    const page = Math.floor((ep - 1) / 100) + 1;
    const [detailJson, episodes, watch, availability] = await Promise.all([
      jaCached('detail:' + animeId, () => jaJson('/anime/' + animeId)),
      jaCached('eps:' + animeId + ':' + page, () => jaJson('/anime/' + animeId + '/episodes?page=' + page)),
      jaJson('/watch/' + animeId + '/episode/' + ep),
      jaJson('/watch/' + animeId + '/episode/' + ep + '/servers')
    ]);
    const detail = detailJson.data;
    if (!detail || Number(detail.id) !== animeId) return [];
    if (mediaType === 'movie' && detail.format !== 'MOVIE') return [];
    if (mediaType !== 'movie' && detail.format === 'MOVIE') return [];
    title = detail.title?.english || detail.title?.romaji || title;
    if ((episodes.id != null && Number(episodes.id) !== animeId) || !(episodes.episodes || []).some(item => Number(item.number) === ep)) return [];
    if (Number(watch.anilistId) !== animeId || Number(watch.episode) !== ep || Number(watch.anime?.id) !== animeId) return [];
    if (Number(availability.anilistId) !== animeId || Number(availability.episode) !== ep) return [];
    const results = await Promise.all(Object.entries(availability.servers || {}).map(async ([server, available]) => {
      if (!available.sub && !available.dub && !available.hindi) return [];
      try {
        const data = await jaJson('/watch/' + animeId + '/episode/' + ep + '/' + encodeURIComponent(server));
        const streams = await Promise.all(['sub','dub','hindi'].map(async audio => {
          if (!available[audio] || !data[audio]) return [];
          const track = data[audio];
          return (await Promise.all((track.sources || []).map(async source => {
            if (!/^https?:\/\//i.test(source.url || '')) return null;
            const headers = Object.assign({}, JA_HEADERS, track.headers || {}, source.headers || {});
            const hls = source.isM3U8 === true || /\.m3u8(?:\?|$)/i.test(source.url);
            try {
              // Dead mirrors (e.g. a HEAD that never answers) are dropped after 3 s, not 6 s.
              const response = await jaFetch(source.url, {method:hls?'GET':'HEAD',headers}, 3000);
              if (!response.ok) return null;
              if (hls ? !(await response.text()).trimStart().startsWith('#EXTM3U')
                : !/^video\//i.test(response.headers.get('content-type') || '')) return null;
              return {provider:'JustAnime',name:server + ' [' + audio.toUpperCase() + '] · ' + (source.quality || 'Auto'),
                title:title + ' · Episode ' + ep, url:source.url, type:hls?'m3u8':'mp4',quality:source.quality || 'Auto',
                language:audio==='sub'?'ja':audio==='hindi'?'hi':'en',headers,
                subtitles:(track.subtitles || track.tracks || []).filter(s => s.kind !== 'thumbnails' && /^https?:\/\//i.test(s.file || s.url || ''))
                  .map(s => ({url:s.file || s.url,name:s.label || s.lang || 'Subtitle',language:s.lang || s.label || 'und',headers}))};
            } catch (_) { return null; }
          }))).filter(Boolean);
        }));
        return streams.flat();
      } catch (_) { return []; }
    }));
    // Adaptive (master, "auto") playlists first so the player can pick the bitrate, then by resolution.
    const rank = s => /^auto$/i.test(s.quality) ? 9999 : (parseInt(s.quality,10)||0);
    return results.flat().sort((a,b) => (a.language==='ja'?0:1)-(b.language==='ja'?0:1)
      || rank(b)-rank(a) || a.name.localeCompare(b.name));
  } catch (error) { console.error('[JustAnime] ' + error.message); return []; }
}
module.exports = {getStreams};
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
