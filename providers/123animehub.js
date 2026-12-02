// 123AnimeHub (123animehub.cc) anime provider for Morrow - 2026-12.
// endpoint reference: VyseTV (gitlab.com/ayman707-ux/vysetv), GNU GPL v3.0 - only the endpoints
// were taken from it; this JavaScript is written independently.
//
// Flow: /ajax/film/search (title) -> /anime/<slug> (the dub is its own "<slug>-dub" page) ->
// /ajax/episode/info?epr=<slug>/<ep> -> EchoVideo embed -> /hs/getSources -> HLS.
// The site names each AniList entry separately ("Jujutsu Kaisen 2nd Season"), so the entry's own
// AniList titles (looked up by AniList id, or by MAL id) plus the entry-relative episode number
// pick later seasons. A page is only used when its name equals the entry's romaji/English title,
// and the EchoVideo page title ("<show> | Episode N") must repeat that name and the episode.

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

const HUB_ROOT = 'https://123animehub.cc';
const HUB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';

function hubNorm(s) {
  return String(s || '')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\((?:dub|sub)\)/g, ' ').replace(/\bdub\s*$/, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/ tv$/, ''); // a second copy of a show is often named "<title> TV"
}
function hubSlug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }

// Speed: per-session caches (AniList entry, search hits, the page that worked for a show).
const HUB_CACHE = {};
const HUB_TTL = 30 * 60 * 1000;
function hubCached(key, make) {
  const hit = HUB_CACHE[key];
  if (hit && Date.now() - hit.at < HUB_TTL) return hit.value;
  const value = Promise.resolve().then(make);
  HUB_CACHE[key] = { at: Date.now(), value };
  value.then(v => { if (v == null) delete HUB_CACHE[key]; }, () => { delete HUB_CACHE[key]; });
  return value;
}
// Start make() at each delay until one settles successfully (a stalled first connection is common
// on the CDN); rejects only when every attempt failed or capMs passed.
function hubHedge(make, delays, capMs) {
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

// The AniList entry's own titles (the context's aliases cover the whole TMDB show, every season).
function hubAniList(ctx) {
  const id = Number(ctx.anilistId) || 0, mal = Number(ctx.animeMalId) || 0;
  if (!id && !mal) return Promise.resolve(null);
  return hubCached('al:' + id + ':' + mal, async () => {
    const query = id
      ? 'query($v:Int){Media(id:$v,type:ANIME){id idMal title{romaji english} synonyms}}'
      : 'query($v:Int){Media(idMal:$v,type:ANIME){id idMal title{romaji english} synonyms}}';
    const r = await hubHedge(() => fetch('https://graphql.anilist.co', {
      method: 'POST', timeoutMs: 5000,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { v: id || mal } }),
    }), [0, 2000], 5000);
    if (!r.ok) return null;
    const j = await r.json();
    return (j && j.data && j.data.Media) || null;
  });
}

async function hubJson(url, referer, ms) {
  const r = await fetch(url, {
    timeoutMs: ms || 6000,
    headers: { 'User-Agent': HUB_UA, Referer: referer || HUB_ROOT + '/', 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, */*' },
  });
  if (!r.ok) throw new Error('123AnimeHub HTTP ' + r.status);
  return r.json();
}

// Search results: [{slug, name (site's romaji-style name), jtitle (English)}]
// The search endpoint often takes 6-8 s, so it only gets a short budget and runs alongside the
// direct slug guesses (which is how the site names most pages).
async function hubSearch(keyword) {
  const data = await hubJson(HUB_ROOT + '/ajax/film/search?keyword=' + encodeURIComponent(keyword), null, 4000);
  const html = String((data && data.html) || '');
  const out = [];
  const re = /<a class="name" data-jtitle="([^"]*)" href="\/anime\/([^"]+)">([^<]*)<\/a>/g;
  let m;
  while ((m = re.exec(html))) out.push({ slug: m[2], jtitle: m[1], name: m[3] });
  return out;
}

async function hubEpisode(slug, number, wanted) {
  const ref = HUB_ROOT + '/anime/' + slug;
  const info = await hubJson(HUB_ROOT + '/ajax/episode/info?epr=' + slug + '/' + number + '&ts=1', ref);
  const target = info && typeof info.target === 'string' ? info.target : '';
  const idMatch = /\/embed-[^/]+\/([A-Za-z0-9+/=_-]+)$/.exec(target);
  if (!idMatch) return null;
  const origin = new URL(target).origin;
  const embed = await fetch(target, { timeoutMs: 5000, headers: { 'User-Agent': HUB_UA, Referer: HUB_ROOT + '/' } });
  if (!embed.ok) return null;
  const page = await embed.text();
  const pageTitle = ((/<title>([^<]*)<\/title>/i.exec(page) || [])[1] || '').replace(/^PlayerCDN\s*-\s*/i, '').trim();
  const tag = /^(.*?)\s*\|\s*Episode\s*0*(\d+)\s*$/i.exec(pageTitle);
  if (!tag || Number(tag[2]) !== number || !wanted.has(hubNorm(tag[1]))) return null;
  const cookieRaw = embed.headers.get('set-cookie') || '';
  const srcHeaders = { 'User-Agent': HUB_UA, Referer: target, Accept: '*/*' };
  if (cookieRaw) srcHeaders.Cookie = cookieRaw.split(';')[0].trim();
  const r = await fetch(origin + '/hs/getSources?id=' + idMatch[1], { timeoutMs: 5000, headers: srcHeaders });
  if (!r.ok) return null;
  const data = await r.json();
  let file = null;
  if (typeof data.sources === 'string') file = data.sources;
  else if (Array.isArray(data.sources) && data.sources[0]) file = data.sources[0].file || data.sources[0].src || data.sources[0].url;
  if (!file) return null;
  const headers = { 'User-Agent': HUB_UA, Referer: origin + '/', Origin: origin };
  // Drop dead links: the playlist must answer with an HLS manifest. The CDN's first connection
  // sometimes stalls for 10 s+ while a second one answers in 0.2 s, so hedge after 1.2 s.
  const playlist = await hubHedge(async () => {
    const check = await fetch(file, { timeoutMs: 3500, headers });
    if (!check.ok) throw new Error('playlist HTTP ' + check.status);
    return check.text();
  }, [0, 1200, 2400], 4500).catch(() => '');
  if (!playlist.trimStart().startsWith('#EXTM3U')) return null;
  let best = 0;
  for (const line of playlist.split('\n')) {
    const m = /^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/.exec(line);
    if (m) best = Math.max(best, Number(m[1]));
  }
  const subtitles = [];
  for (const t of Array.isArray(data.tracks) ? data.tracks : []) {
    if (t && t.file && t.kind !== 'thumbnails') subtitles.push({ url: t.file, name: t.label || 'Subtitle', language: /^english/i.test(t.label || '') ? 'en' : 'und', headers });
  }
  return { url: file, headers, quality: best ? best + 'p' : 'Auto', pageTitle, subtitles };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const started = Date.now();
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const number = Number(ctx.animeEpisode || (mediaType === 'movie' ? 1 : episode) || 1);
    if (!Number.isInteger(number) || number < 1) return [];
    let titles = [];
    const media = await hubAniList(ctx).catch(() => null);
    if (media) titles = [media.title && media.title.romaji, media.title && media.title.english];
    else if (!Number(ctx.anilistId) && Number(season || 1) <= 1) titles = [ctx.animeTitle];
    titles = [...new Set(titles.filter(t => typeof t === 'string' && /[a-z]/i.test(t)))];
    if (!titles.length) return [];
    const wanted = new Set(titles.map(hubNorm).filter(Boolean));

    // Candidate sub pages: exact-name search hits (site name first, then English jtitle),
    // plus the slug of each title, which is how the site names most pages.
    // Speed: the slug guesses (and their dub pages) are tried right away, in parallel with the slow
    // search; the best-ranked page that answers wins. The working page is remembered per show.
    const showKey = 'page:' + [...wanted].join('|');
    const tryPage = slug => hubCached('ep:' + slug + ':' + number, () => hubEpisode(slug, number, wanted).catch(() => null));
    const pickBest = async candidates => {
      const results = await Promise.all(candidates.map(c => tryPage(c.slug)));
      let best = null;
      results.forEach((r, i) => { if (r && (!best || candidates[i].rank < best.rank)) best = { rank: candidates[i].rank, slug: candidates[i].slug, r }; });
      return best;
    };
    const guesses = [];
    const addTo = (list, slug, rank) => { if (slug && !/-dub$/.test(slug) && !list.some(x => x.slug === slug)) list.push({ slug, rank }); };
    const known = HUB_CACHE[showKey] && Date.now() - HUB_CACHE[showKey].at < HUB_TTL ? HUB_CACHE[showKey].value : null;
    if (known) addTo(guesses, known, -1);
    for (const t of titles) addTo(guesses, hubSlug(t), 2);
    for (const t of titles) addTo(guesses, hubSlug(t) + '-tv', 3); // some first copies have no sources
    const searchDone = known ? Promise.resolve([]) : Promise.all(titles.map(t => {
      const keyword = t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      return keyword ? hubCached('search:' + keyword, () => hubSearch(keyword)).catch(() => []) : [];
    })).then(lists => {
      const ranked = [];
      for (const h of lists.flat()) {
        if (wanted.has(hubNorm(h.name))) addTo(ranked, h.slug, 0);
        else if (wanted.has(hubNorm(h.jtitle))) addTo(ranked, h.slug, 1);
      }
      return ranked.filter(x => !guesses.some(g => g.slug === x.slug)).slice(0, 3);
    });
    const guessed = pickBest(guesses.slice(0, 5));
    // Dub pages ("<slug>-dub") are fetched alongside, for every guess.
    guesses.slice(0, 5).forEach(g => { tryPage(g.slug + '-dub'); tryPage(g.slug.replace(/-tv$/, '') + '-dub'); });
    let best = await guessed;
    // A search hit outranks a slug guess (rank 0/1 vs 2/3); wait for the search only when it can still win.
    if (!best || best.rank > 1) {
      // The search gets until ~5.5 s after the start; past that the slug guesses' answer stands.
      const fromSearch = await Promise.race([searchDone.then(pickBest), new Promise(resolve => setTimeout(() => resolve(null), Math.max(0, 5500 - (Date.now() - started))))]);
      if (fromSearch && (!best || fromSearch.rank < best.rank)) best = fromSearch;
    }
    if (!best) return [];
    HUB_CACHE[showKey] = { at: Date.now(), value: best.slug };
    const sub = best.r;
    let dub = null;
    for (const slug of [...new Set([best.slug, best.slug.replace(/-tv$/, '')])]) {
      dub = await tryPage(slug + '-dub');
      if (dub) break;
    }

    const out = [];
    for (const [r, isDub] of [[sub, false], [dub, true]]) {
      if (!r) continue;
      out.push({
        provider: '123AnimeHub',
        name: '123AnimeHub | EchoVideo ' + r.quality + ' [' + (isDub ? 'DUB' : 'SUB') + ']',
        title: r.pageTitle,
        url: r.url, type: 'm3u8', quality: r.quality,
        language: isDub ? 'en' : 'ja',
        headers: r.headers, subtitles: r.subtitles,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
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
