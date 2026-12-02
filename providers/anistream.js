/** Shared implementation for the public catalogs used by Anidap, Anistream and AnimeX.
 * Each built adapter uses that site's own stream API. Catalog identity and episode
 * listing must agree before requesting any media; embeds are never native sources.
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

const SITE = {"name":"Anistream","origin":"https://anistream.one","graphql":"https://graphql.animex.one/graphql","api":"https://api.anistream.one/rest/api"};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const catalogOrigin = 'https://anidap.lol';
function norm(s) { return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function context() { return typeof MORROW_MEDIA_CONTEXT === 'object' && MORROW_MEDIA_CONTEXT ? MORROW_MEDIA_CONTEXT : {}; }
async function request(url, options, ms) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller && setTimeout(() => controller.abort(), ms || 3000);
    try { return await fetch(url, { ...options, ...(controller ? { signal: controller.signal } : {}) }); }
    finally { if (timer) clearTimeout(timer); }
}
async function json(url, options) {
    const origin = url.startsWith(catalogOrigin + '/') ? catalogOrigin : SITE.origin;
    const r = await request(url, { ...options, headers: { Origin: origin, Referer: origin + '/', 'User-Agent': UA, Accept: 'application/json', ...(options && options.headers || {}) } });
    if (!r.ok) throw new Error('Source service HTTP ' + r.status);
    const payload = await r.json();
    if (payload === null) throw new Error('Invalid JSON from ' + new URL(url).hostname + new URL(url).pathname);
    return payload;
}
// Speed (2026-12): per-session cache of the catalog entry and its episode list (later episodes reuse them).
const CACHE = {};
function cached(key, make) {
    const hit = CACHE[key];
    if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.value;
    const value = Promise.resolve().then(make);
    CACHE[key] = { at: Date.now(), value };
    value.then(v => { if (v == null) delete CACHE[key]; }, () => { delete CACHE[key]; });
    return value;
}
function within(promise, ms, fallback) {
    let timer;
    return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })]).then(v => { clearTimeout(timer); return v; });
}
function detailTitles(d) { return [d.titleEnglish, d.titleRomaji, d.englishTitle, d.romajiTitle, d.title && d.title.english, d.title && d.title.romaji, ...Object.values(d.titles || {})].filter(Boolean); }
async function exactDetail(id, mediaType, season) {
    const ctx = context();
    let anilist = Number(ctx.anilistId) || Number((String(id).match(/^anilist:(\d+)$/) || [])[1]);
    const numericId = String(id).replace(/^tmdb:/, '');
    let tmdb = /^\d+$/.test(numericId) ? numericId : null;
    let title = ctx.animeTitle;
    if (!ctx.animeEpisode && mediaType !== 'movie' && Number(season) > 1) return null;
    if (!anilist) {
        let year = null;
        if (tmdb) {
            const key = globalThis.TMDB_API_KEY;
            if (!key) return null;
            const d = await json('https://api.themoviedb.org/3/' + (mediaType === 'movie' ? 'movie' : 'tv') + '/' + tmdb + '?api_key=' + encodeURIComponent(key));
            title = title || d.name || d.title;
            year = Number(String(d.first_air_date || d.release_date || '').slice(0, 4));
        } else if (!title && !/^(?:tt\d+|[a-z]+:\d+)$/.test(String(id))) title = String(id);
        if (!title) return null;
        const results = (await json(catalogOrigin + '/api/anime/search?q=' + encodeURIComponent(title))).results || [];
        let matches = results.filter(r => {
            const names = typeof r.title === 'object' ? Object.values(r.title || {}) : [r.title, r.name];
            const format = String(r.type || r.format || '').toUpperCase();
            return names.some(t => norm(t) === norm(title)) && (mediaType === 'movie' ? format === 'MOVIE' : format !== 'MOVIE');
        });
        if (matches.length > 1 && year) matches = matches.filter(r => Number(r.releaseDate) === year);
        if (matches.length !== 1) return null;
        anilist = Number(matches[0].id);
    }
    if (!Number.isInteger(anilist) || anilist <= 0) return null;
    let detail;
    if (SITE.graphql) {
        const payload = await json(SITE.graphql, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            query: 'query AnimeDetailBase($id: String, $anilistId: Int) { anime(id: $id, anilistId: $anilistId) { id anilistId malId tmdbId titleEnglish titleRomaji format episodeCount } }',
            variables: { anilistId: anilist }
        }) });
        detail = payload.data && payload.data.anime;
    } else detail = (await json(catalogOrigin + '/api/anime/' + anilist)).data;
    if (!detail || Number(detail.anilistId) !== anilist || !detail.id) return null;
    if (tmdb && !ctx.anilistId && String(detail.tmdbId) !== tmdb) return null;
    if (title && !ctx.anilistId && !detailTitles(detail).some(t => norm(t) === norm(title))) return null;
    const isMovie = String(detail.format || detail.type || '').toUpperCase() === 'MOVIE';
    if ((mediaType === 'movie') !== isMovie) return null;
    return detail;
}
function cleanUrl(s) { return String(s || '').replace(/^https?:\/{3,}/, m => m.startsWith('https:') ? 'https://' : 'http://'); }
async function validatedMediaType(url, headers) {
    try {
        const path = new URL(url).pathname;
        const directVideo = /\.(?:mp4|mkv|webm)$/i.test(path);
        const r = await request(url, { method: directVideo ? 'HEAD' : 'GET', headers }, 3000);
        if (!r.ok) return null;
        const mime = (r.headers.get('content-type') || '').toLowerCase();
        if (mime.startsWith('video/')) return /\.mkv$/i.test(path) ? 'mkv' : 'mp4';
        if (mime.includes('text/html')) return null;
        const text = (await r.text()).trimStart();
        if (text.startsWith('#EXTM3U')) return await morrowAccessibleHls(url, headers, text) ? 'm3u8' : null;
        if (/^(?:<\?xml[^>]*>\s*)?<MPD\b/i.test(text)) return 'mpd';
    } catch (_) {}
    return null;
}
function tracks(value) {
    if (typeof value === 'string') { try { return tracks(JSON.parse(value)); } catch (_) { return []; } }
    if (value && !Array.isArray(value)) return tracks(value.json || value.tracks);
    return Array.isArray(value) ? value : [];
}
async function getStreams(id, mediaType, season, episode) {
    try {
        const started = Date.now();
        const ctx0 = context();
        const d = await cached('detail:' + [id, mediaType || 'tv', season, ctx0.anilistId, ctx0.animeTitle].join('|'), () => exactDetail(id, mediaType || 'tv', season));
        const ep = Number(context().animeEpisode || (mediaType === 'movie' ? 1 : episode));
        if (!d || !Number.isInteger(ep) || ep <= 0) return [];
        const listed = await cached('episodes:' + d.id, () => json(SITE.api + '/episodes?id=' + encodeURIComponent(d.id)));
        const episodes = Array.isArray(listed) ? listed : listed.episodes || listed.data;
        if (!Array.isArray(episodes) || !episodes.some(e => Number(e.number || e.episode || e.episode_number) === ep)) return [];
        const list = await json(SITE.api + '/servers?id=' + encodeURIComponent(d.id) + '&epNum=' + ep);
        const servers = [...(list.subProviders || []).map(s => ({ ...s, track: 'sub' })), ...(list.dubProviders || []).map(s => ({ ...s, track: 'dub' }))];
        const seenServers = new Set();
        // Streams are collected as each server answers; at the soft deadline (~4.5 s) the ones
        // already verified are returned (with none yet, the full run is awaited).
        const ready = [];
        const run = Promise.allSettled(servers.filter(s => {
            const key = s.track + ':' + s.id;
            if (!s.id || seenServers.has(key)) return false;
            seenServers.add(key); return true;
        }).map(async server => {
            const sourceData = await json(SITE.api + '/sources?id=' + encodeURIComponent(d.id) + '&epNum=' + ep + '&providerId=' + encodeURIComponent(server.id) + '&type=' + server.track + (server.track === 'dub' ? '&isDub=true' : ''));
            if (sourceData.episode_number != null && Number(sourceData.episode_number) !== ep) return [];
            const captions = tracks(sourceData.tracks);
            return await Promise.all((sourceData.sources || []).map(async source => {
                const url = cleanUrl(source.url || source.file);
                if (!/^https?:\/\//.test(url)) return null;
                const headers = { 'User-Agent': UA, ...(sourceData.headers || {}), ...(source.headers || {}) };
                delete headers.Range;
                // Each media check is capped at 2.5 s; a host that slow is not kept.
                const type = await within(validatedMediaType(url, headers), 2500, null);
                if (!type) return null;
                const multi = Array.isArray(sourceData.audio) && sourceData.audio.length > 1;
                const tag = multi ? 'Multi-audio' : server.track === 'sub' ? 'SUB' : 'DUB';
                const quality = /^(?:2160|1440|1080|720|480|360)p$/i.test(String(source.quality || '')) ? source.quality : 'Auto';
                const stream = { name: SITE.name + ' | ' + (server.name || server.id) + ' [' + tag + '] · ' + quality,
                    title: (d.titleEnglish || d.titleRomaji) + ' · Episode ' + ep, url, type, quality,
                    language: multi ? 'und' : server.track === 'sub' ? 'ja' : 'en', provider: SITE.name, headers,
                    subtitles: captions.filter(t => t.kind !== 'thumbnails').map(t => ({ url: cleanUrl(t.url || t.file), name: t.label || t.name || t.lang, language: t.lang || t.language || 'und', headers: { ...headers, ...(t.headers || {}) } })).filter(t => /^https?:\/\//.test(t.url)) };
                ready.push(stream);
                return stream;
            }));
        }));
        await within(run, Math.max(1000, 4500 - (Date.now() - started)), null);
        if (!ready.length) await within(run, 2500, null);
        const seen = new Set();
        return ready.slice().filter(s => {
            if (!s) return false;
            const key = s.language + ':' + s.url + ':' + JSON.stringify(s.headers);
            if (seen.has(key)) return false; seen.add(key); return true;
        });
    } catch (e) { console.log('[' + SITE.name + '] ' + (e && e.message || e)); return []; }
}
module.exports = { getStreams };

// Validate the actual first media route, not just an accessible master playlist.
async function morrowMediaFetch(url, options) {
  let timer;
  try {
    return await Promise.race([fetch(url, options), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Media validation timeout')), 3500);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
async function morrowAccessibleHls(url, headers, playlist) {
  try {
    let base = url, body = playlist;
    for (let depth = 0; depth < 4; depth++) {
      if (!body) {
        const response = await morrowMediaFetch(base, {headers});
        if (!response.ok) return false;
        body = await response.text();
        base = response.url || base;
      }
      if (!body.trimStart().startsWith('#EXTM3U')) return false;
      const lines = body.split(/\r?\n/).map(line => line.trim());
      const variants = [];
      for (let i=0; i<lines.length; i++) if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
        const resolution = /RESOLUTION=(\d+)x(\d+)/i.exec(lines[i]);
        const bandwidth = /(?:^|,)BANDWIDTH=(\d+)/i.exec(lines[i].slice(18));
        const uri = lines.slice(i+1).find(line => line && !line.startsWith('#'));
        if (uri) variants.push({uri,area:resolution?Number(resolution[1])*Number(resolution[2]):0,bitrate:Number(bandwidth?.[1])||0});
      }
      if (variants.length) {
        variants.sort((a,b) => b.area-a.area || b.bitrate-a.bitrate);
        base = new URL(variants[0].uri, base).href; body = null; continue;
      }
      const media = lines.find(line => line && !line.startsWith('#'));
      if (!media) return false;
      const mediaUrl = new URL(media, base).href;
      let response = await morrowMediaFetch(mediaUrl, {headers:{...headers,Range:'bytes=0-1023'}});
      if (response.status === 400 || response.status === 416)
        response = await morrowMediaFetch(mediaUrl, {headers});
      const contentType = response.headers.get('content-type') || '';
      return response.ok && !/text\/html|application\/json/i.test(contentType);
    }
  } catch (_) { return false; }
  return false;
}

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
