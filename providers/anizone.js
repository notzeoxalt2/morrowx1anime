// AniZone (anizone.to) - anime with its own HLS CDN (*.vid-cdn.xyz). Morrow provider, 2026-12.
// AniZone is a Laravel/Livewire site that names shows by their AniDB main title
// ("Kimetsu no Yaiba: Yuukaku Hen", "Jujutsu Kaisen (2023)"), and exposes no AniList/MAL ids.
// We therefore pin the AniList entry (titles, start year, episode count, format) from AniList and
// match AniZone catalog rows on title + start year. Episode pages (/anime/{slug}/{n}) embed a
// vidstack config: master.m3u8 (multi-audio: Japanese / English / ... tracks) plus ASS subtitles.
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

const AZ_BASE = 'https://anizone.to';
const AZ_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AZ_LANG = { ja: 'Japanese', en: 'English', de: 'German', es: 'Spanish', fr: 'French', it: 'Italian', pt: 'Portuguese', hi: 'Hindi', ko: 'Korean', zh: 'Chinese', ru: 'Russian', ar: 'Arabic' };

async function azFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 10000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

function azNorm(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
// "Jujutsu Kaisen 2nd Season", "Season 2", "Part 2", "(2023)" -> franchise base title.
function azBase(s) {
  return String(s || '')
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ')
    .replace(/\b(?:season|part|cour)\s*\d+\b/gi, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\s+(?:season|part|cour)\b/gi, ' ')
    .replace(/\b(?:second|third|fourth|fifth|final)\s+season\b/gi, ' ')
    .replace(/[\s:–-]+$/g, '');
}
function azHtml(s) { return String(s || '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); }
function azJsString(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    if (n === 'u') { out += String.fromCharCode(parseInt(s.substr(i + 1, 4), 16)); i += 4; }
    else if (n === 'x') { out += String.fromCharCode(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
    else out += ({ n: '\n', r: '\r', t: '\t' })[n] || n;
  }
  return out;
}
// Alpine x-data attributes carry JSON.parse('<js string>') payloads.
function azPayloads(html) {
  const out = [];
  for (const m of azHtml(html).matchAll(/JSON\.parse\('((?:[^'\\]|\\.)*)'\)/g)) {
    try { out.push(JSON.parse(azJsString(m[1]))); } catch (_) {}
  }
  return out;
}

async function azAniList(ctx) {
  const id = Number(ctx.anilistId) || 0;
  const mal = Number(ctx.animeEpisodeMalId || ctx.animeMalId) || 0;
  if (!id && !mal) return null;
  const query = 'query($id:Int,$mal:Int){Media(id:$id,idMal:$mal,type:ANIME){id format episodes startDate{year} title{romaji english native} synonyms}}';
  const res = await azFetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: id ? { id } : { mal } })
  }, 8000);
  if (!res.ok) return null;
  const media = ((await res.json()).data || {}).Media;
  return media || null;
}

async function azSearch(query) {
  try {
    const res = await azFetch(AZ_BASE + '/anime?search=' + encodeURIComponent(query), { headers: { 'User-Agent': AZ_UA, Referer: AZ_BASE + '/' } });
    if (!res.ok) return [];
    const rows = [];
    for (const payload of azPayloads(await res.text())) {
      const list = Array.isArray(payload) ? payload : null;
      if (list) for (const row of list) if (row && row.slug && row.main_title) rows.push(row);
    }
    return rows;
  } catch (_) { return []; }
}

function azPick(rows, media, isMovie) {
  const year = media.startDate && media.startDate.year;
  const titles = [media.title.romaji, media.title.english, media.title.native].concat(media.synonyms || []).filter(Boolean);
  const full = new Set(titles.map(azNorm).filter(Boolean));
  const base = new Set(titles.map(t => azNorm(azBase(t))).filter(v => v.length > 2));
  const scored = [];
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.slug)) continue; seen.add(row.slug);
    if (isMovie !== /movie/i.test(row.type || '')) continue;
    const names = [row.main_title].concat(Object.values(row.title_list || {})).filter(Boolean);
    const rowYear = Number(row.start_year) || 0;
    const exact = names.some(n => full.has(azNorm(n)) || full.has(azNorm(String(n).replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ''))));
    const baseHit = names.some(n => base.has(azNorm(azBase(n))));
    const yearEq = !!year && rowYear === year;
    const yearNear = !year || !rowYear || Math.abs(rowYear - year) <= 1;
    let score = 0;
    if (exact && yearEq) score = 4;
    else if (exact && yearNear) score = 3;
    // Later seasons: AniDB names them "<Base> (YYYY)" or by arc; base title + same start year pins it.
    else if (baseHit && yearEq) score = 2;
    if (score && media.episodes && row.episode_count && Math.abs(row.episode_count - media.episodes) > Math.max(2, media.episodes * 0.25)) score -= 1;
    if (score > 0) scored.push({ row, score });
  }
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[1].score === scored[0].score) return null; // ambiguous
  return scored[0].row;
}

async function azMaster(url, headers) {
  const res = await azFetch(url, { headers }, 8000);
  if (!res.ok) return null;
  const body = (await res.text()).trim();
  if (!body.startsWith('#EXTM3U')) return null;
  const audio = [];
  for (const m of body.matchAll(/^#EXT-X-MEDIA:([^\n]*TYPE=AUDIO[^\n]*)$/gm)) {
    const lang = (m[1].match(/LANGUAGE="([^"]+)"/) || [])[1] || '';
    const name = (m[1].match(/NAME="([^"]+)"/) || [])[1] || AZ_LANG[lang] || lang;
    if (name && !audio.some(a => a.name === name)) audio.push({ name, lang: lang.toLowerCase() });
  }
  const heights = [...body.matchAll(/RESOLUTION=\d+x(\d+)/g)].map(m => Number(m[1]));
  // Make sure at least one variant playlist is reachable (drop dead links).
  const firstVariant = (body.split(/\r?\n/).find(l => l && !l.startsWith('#')) || '').trim();
  if (firstVariant) {
    const v = await azFetch(new URL(firstVariant, url).href, { headers }, 8000);
    if (!v.ok || !(await v.text()).trim().startsWith('#EXTM3U')) return null;
  }
  return { audio, maxHeight: heights.length ? Math.max(...heights) : 0 };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const media = await azAniList(ctx);
    if (!media) return [];
    const isMovie = mediaType === 'movie' || /MOVIE/.test(media.format || '');
    const ep = isMovie ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(ep) || ep < 1) return [];
    // AniZone search is a phrase match ("Kimetsu no Yaiba: Yuukaku-hen" finds nothing while the row is
    // "Kimetsu no Yaiba: Yuukaku Hen"), so also search the franchise prefix before ':' / ' - '.
    const prefix = s => String(s || '').split(/\s*[:：]\s*|\s+[-–]\s+/)[0];
    const queries = [...new Set([media.title.romaji, media.title.english, azBase(media.title.romaji), prefix(media.title.romaji), prefix(media.title.english)]
      .filter(Boolean).map(s => s.trim()).filter(s => s.length > 2))].slice(0, 5);
    const rows = (await Promise.all(queries.map(azSearch))).flat();
    const show = azPick(rows, media, isMovie);
    if (!show) return [];
    if (show.episode_count && ep > show.episode_count) return [];

    const pageUrl = AZ_BASE + '/anime/' + show.slug + '/' + ep;
    const res = await azFetch(pageUrl, { headers: { 'User-Agent': AZ_UA, Referer: AZ_BASE + '/anime/' + show.slug } });
    if (!res.ok) return [];
    const html = await res.text();
    const pageTitle = azHtml((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '');
    const pageEp = pageTitle.match(/Episode\s+(\d+)/i);
    if (!isMovie && (!pageEp || Number(pageEp[1]) !== ep)) return [];

    const players = azPayloads(html).filter(p => p && !Array.isArray(p) && typeof p.src === 'string' && /\.m3u8(?:\?|$)/.test(p.src));
    const headers = { 'User-Agent': AZ_UA, Referer: AZ_BASE + '/', Origin: AZ_BASE };
    const streams = await Promise.all(players.map(async (player, index) => {
      try {
        const info = await azMaster(player.src, headers);
        if (!info) return null;
        const subtitles = (player.subtitles || [])
          .filter(s => s && /^https?:\/\//.test(s.file || ''))
          .sort((a, b) => (a.forced === 'yes') - (b.forced === 'yes') || (b.default === true) - (a.default === true))
          .map(s => ({ url: s.file, name: s.title || AZ_LANG[s.language] || s.language || 'Subtitles', language: s.language || 'und', format: s.format || 'ass', headers }));
        const names = info.audio.map(a => a.name);
        const multi = info.audio.length > 1;
        const onlyLang = info.audio.length === 1 ? info.audio[0].lang : 'ja';
        const tag = multi ? 'Multi audio' : onlyLang === 'en' ? 'DUB' : 'SUB';
        return {
          name: 'AniZone' + (players.length > 1 ? ' ' + (index + 1) : '') + ' [' + tag + ']',
          title: show.main_title + ' · E' + ep + (names.length ? ' · Audio: ' + names.join(', ') : '') + (subtitles.length ? ' · ' + subtitles.length + ' subs' : ''),
          url: player.src,
          type: 'm3u8',
          quality: info.maxHeight ? info.maxHeight + 'p' : 'Auto',
          language: multi ? 'und' : onlyLang,
          headers,
          subtitles,
          provider: 'AniZone'
        };
      } catch (_) { return null; }
    }));
    return streams.filter(Boolean);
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
