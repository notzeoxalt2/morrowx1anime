// PirateXPlay (piratexplay.cc) - Hindi / multi-audio dubbed anime and cartoons (HDToonsPlay uploads). Morrow provider, 2026-12.
// Catalog: /api/search.php?keyword= (JSON, TMDB titles; every URL ends in the TMDB id) ->
// /episode/{title}-season-{s}-{tmdb}-{s}x{e}/ or /movies/{slug}. Episode coordinates are TMDB season/episode.
// Each episode page lists one player per upload (index11.php?id={slug}); the slug is a GDMirror file id, resolved
// through GDMirror's embedhelper2 to StreamHG / EarnVids HLS. The site's other mirrors are not used: Byse asks for a
// captcha, strmup.to is an ad-click gate, turbovidhls is down, Abyss uses a custom byte transport.
// ---- GDMirror file resolver (pro.iqsmartgames.com): file slug -> embedhelper2 -> StreamHG / EarnVids -> HLS ----
// embedhelper2.php answers a file slug with the mirror hosts holding that upload (base64 JSON "mresult": host key ->
// file code, "sources": host key -> embed prefix). StreamHG and EarnVids embeds carry a packed JW Player setup
// whose "links" object holds the HLS master. Abyss (custom byte transport), Byse (captcha) and other mirrors are skipped.
const GD_HOST = 'https://pro.iqsmartgames.com';
const GD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function gdFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 7000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 7000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

function gdB64(s) {
  try { return decodeURIComponent(escape(atob(String(s || '').replace(/-/g, '+').replace(/_/g, '/')))); } catch (_) {
    try { return atob(String(s || '')); } catch (__) { return ''; }
  }
}

function gdUnpack(html) {
  const m = String(html || '').match(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('((?:\\.|[^'\\])*)',\s*(\d+),\s*(\d+),\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/);
  if (!m) return '';
  const p = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  const a = Number(m[2]); let c = Number(m[3]); const k = m[4].split('|');
  const enc = n => (n < a ? '' : enc(Math.floor(n / a))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
  const dict = {};
  while (c--) dict[enc(c)] = k[c] || enc(c);
  return p.replace(/\b\w+\b/g, w => (Object.prototype.hasOwnProperty.call(dict, w) ? dict[w] : w));
}

// Mirror embeds for one GDMirror file slug: [{ host, url }]
async function gdMirrors(slug, siteHost) {
  try {
    const body = 'sid=' + encodeURIComponent(slug) + '&UserFavSite=&currentDomain=' + encodeURIComponent(JSON.stringify([siteHost, 'pro.iqsmartgames.com']));
    const r = await gdFetch(GD_HOST + '/embedhelper2.php', {
      method: 'POST',
      headers: { 'User-Agent': GD_UA, Referer: GD_HOST + '/embed/' + slug, Origin: GD_HOST, 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    if (!r.ok) return [];
    const j = await r.json();
    if (!j || j.domain_blocked || !j.sources || !j.mresult) return [];
    let ids; try { ids = JSON.parse(gdB64(j.mresult)); } catch (_) { return []; }
    const out = [];
    for (const key of Object.keys(ids || {})) {
      const src = j.sources[key];
      if (!src || !src.siteUrl || !ids[key]) continue;
      const name = String(src.friendlyName || key).toLowerCase();
      if (!/streamhg|earnvids/.test(name)) continue;
      out.push({ host: name === 'streamhg' ? 'StreamHG' : 'EarnVids', url: src.siteUrl + ids[key] + (src.embed_suffix || '') });
    }
    return out.sort((a, b) => (a.host === 'StreamHG' ? 0 : 1) - (b.host === 'StreamHG' ? 0 : 1));
  } catch (_) { return []; }
}

// StreamHG / EarnVids embed -> HLS master URL (+ headers)
async function gdHls(embedUrl) {
  try {
    const origin = new URL(embedUrl).origin;
    const r = await gdFetch(embedUrl, { headers: { 'User-Agent': GD_UA, Referer: GD_HOST + '/' } });
    if (!r.ok) return null;
    const html = await r.text();
    if (/no longer available|file was deleted|expired or has been deleted/i.test(html)) return null;
    const code = gdUnpack(html) || html;
    const links = (code.match(/var\s+links\s*=\s*(\{[^;]*?\})\s*;/) || [])[1];
    let obj = {};
    if (links) { try { obj = JSON.parse(links); } catch (_) {} }
    const cands = [obj.hls2, obj.hls3].filter(Boolean)
      .map(u => { try { return new URL(u, origin).href; } catch (_) { return null; } })
      .filter(u => u && /\.(m3u8|txt)(\?|$)/i.test(u));
    if (!cands.length) {
      const m = code.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/);
      if (m) cands.push(m[0]);
    }
    if (!cands.length) return null;
    const headers = { 'User-Agent': GD_UA, Referer: origin + '/', Origin: origin };
    // Some edge servers answer 5xx: keep the first candidate whose master playlist actually loads.
    // (A slow answer is not a failure: only a definite error or a non-playlist body rules a candidate out.)
    const ok = await Promise.all(cands.map(u => gdFetch(u, { headers }, 2500)
      .then(x => (x.ok ? x.text().then(t => (/^\s*#EXTM3U/.test(t) ? 2 : 0)) : 0)).catch(() => 1)));
    // hls2 (plain .ts segments) first, then hls3. hls4 is not used: it relays segments through an ad-image CDN that answers 403.
    const url = cands.find((u, i) => ok[i] >= 1);
    if (!url) return null;
    const title = ((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '').trim();
    return { url, title, headers };
  } catch (_) { return null; }
}

function gdQuality(name) {
  const m = String(name || '').match(/(2160|1080|720|480|360)\s*p/i);
  return m ? m[1] + 'p' : 'Auto';
}

function gdLangText(name) {
  const s = String(name || '');
  const langs = [];
  if (/\bhin(di)?\b/i.test(s)) langs.push('Hindi');
  if (/\btam(il)?\b/i.test(s)) langs.push('Tamil');
  if (/\btel(ugu)?\b/i.test(s)) langs.push('Telugu');
  if (/\beng(lish)?\b/i.test(s)) langs.push('English');
  if (/\bjap(anese)?\b|\bjpn\b/i.test(s)) langs.push('Japanese');
  return langs;
}
// ---- end GDMirror resolver ----

const PX_SITE = 'https://piratexplay.cc';

function pxNorm(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }

async function pxTmdbTitle(id, isMovie) {
  try {
    const key = globalThis.TMDB_API_KEY || (typeof TMDB_API_KEY !== 'undefined' ? TMDB_API_KEY : '');
    if (!key || !/^\d+$/.test(id)) return '';
    const r = await gdFetch('https://api.themoviedb.org/3/' + (isMovie ? 'movie' : 'tv') + '/' + id + '?api_key=' + key, { headers: { Accept: 'application/json' } }, 5000);
    if (!r.ok) return '';
    const j = await r.json();
    return j.name || j.title || j.original_name || j.original_title || '';
  } catch (_) { return ''; }
}

async function pxSearch(q, page) {
  try {
    const r = await gdFetch(PX_SITE + '/api/search.php/?keyword=' + encodeURIComponent(q) + '&page=' + page, { headers: { 'User-Agent': GD_UA, Referer: PX_SITE + '/', Accept: 'application/json' } }, 6000);
    if (!r.ok) return [];
    const j = await r.json();
    return ((j && j.data) || []).map(x => x && x.tmdb).filter(Boolean);
  } catch (_) { return []; }
}

// Catalog entry whose URL ends in this TMDB id (and has the right type).
async function pxFind(id, isMovie, titles) {
  const want = isMovie ? 'movie' : 'series';
  const hit = list => list.find(x => x.type === want && new RegExp('-' + id + '$').test(String(x.url || '')));
  const queries = titles.filter((t, i) => t && titles.findIndex(o => pxNorm(o) === pxNorm(t)) === i).slice(0, 3);
  const first = await Promise.all(queries.map(q => pxSearch(q, 1)));
  for (const list of first) { const h = hit(list); if (h) return h; }
  const second = await Promise.all(queries.slice(0, 2).map(q => pxSearch(q, 2)));
  for (const list of second) { const h = hit(list); if (h) return h; }
  return null;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const id = String(tmdbId || '').replace(/^tmdb:/, '');
    if (!/^\d+$/.test(id)) return [];
    const isMovie = mediaType === 'movie';
    const s = isMovie ? 0 : Number(ctx.animeSeason || season || 1);
    const e = isMovie ? 0 : Number(ctx.animeSeasonEpisode || episode || 1);
    if (!isMovie && (!(s >= 0) || !(e >= 1))) return [];
    const tmdbTitle = await pxTmdbTitle(id, isMovie);
    const entry = await pxFind(id, isMovie, [tmdbTitle, ctx.animeTitle]);
    if (!entry) return [];
    let pageUrl;
    if (isMovie) pageUrl = PX_SITE + '/movies/' + entry.url;
    else {
      const base = String(entry.url).replace(/-season-\d+-\d+$/, '');
      pageUrl = PX_SITE + '/episode/' + base + '-season-' + s + '-' + id + '-' + s + 'x' + e + '/';
    }
    const r = await gdFetch(pageUrl, { headers: { 'User-Agent': GD_UA, Referer: PX_SITE + '/' } });
    if (!r.ok) return [];
    const html = await r.text();
    const slugs = [];
    for (const m of html.matchAll(/\/public\/player\/index\d*\.php\?id=([a-z0-9]+)/gi)) if (slugs.indexOf(m[1]) === -1) slugs.push(m[1]);
    if (!slugs.length) return [];

    const label = entry.title || tmdbTitle || ctx.animeTitle || 'Video';
    const epRe = isMovie ? null : new RegExp('S0*' + s + '\\s*E0*' + e + '(?!\\d)', 'i');
    const resolved = await Promise.all(slugs.slice(0, 6).map(async slug => {
      // The player page's <title> is the upload's file name (mirror pages may only say "Embed").
      const namePromise = gdFetch(PX_SITE + '/public/player/index11.php?id=' + slug, { headers: { 'User-Agent': GD_UA, Referer: pageUrl } }, 6000)
        .then(x => (x.ok ? x.text() : '')).then(t => ((t.match(/<title>([^<]*)<\/title>/i) || [])[1] || '').trim()).catch(() => '');
      const mirrors = await gdMirrors(slug, 'piratexplay.cc');
      const found = await Promise.all(mirrors.map(async m => {
        const hls = await gdHls(m.url);
        return hls ? Object.assign(hls, { host: m.host }) : null;
      }));
      const fileName = await namePromise;
      return found.filter(Boolean).map(v => Object.assign(v, { title: fileName && !/^error/i.test(fileName) ? fileName : (/^embed$/i.test(v.title) ? '' : v.title) }));
    }));
    const out = [];
    const seen = new Set();
    for (const list of resolved) for (const v of list) {
      if (seen.has(v.url)) continue;
      // The upload's own file name must be this episode (batch archives and other episodes are dropped).
      if (/\.(rar|zip)\b/i.test(v.title) || /E\d+\s*-\s*\d+/i.test(v.title)) continue;
      if (epRe && (!v.title || (/S\d+\s*E\d+/i.test(v.title) && !epRe.test(v.title)))) continue;
      seen.add(v.url);
      const langs = gdLangText(v.title);
      const multi = /multi\s*audio|dual\s*audio/i.test(v.title) || langs.length > 1;
      const hindi = langs.indexOf('Hindi') !== -1 || multi;
      const quality = gdQuality(v.title);
      out.push({
        name: 'PirateXPlay | ' + v.host + (hindi ? ' [Hindi Dub]' : '') + ' · ' + quality,
        title: (v.title || label).replace(/_?\[HDToonsPlay\]/i, '').replace(/\.(mkv|mp4)$/i, '') + (langs.length ? ' · ' + langs.join('/') : multi ? ' · Multi Audio' : ''),
        url: v.url,
        quality,
        type: 'm3u8',
        headers: v.headers,
        language: hindi ? 'hi' : 'und',
        provider: 'PirateXPlay'
      });
    }
    const rank = q => ({ '2160p': 0, '1080p': 1, '720p': 2, '480p': 3, '360p': 4 })[q] ?? 5;
    out.sort((a, b) => rank(a.quality) - rank(b.quality));
    return out.slice(0, 8);
  } catch (_) { return []; }
}

globalThis.getStreams = getStreams;
module.exports = { getStreams };

// --- Morrow: anime movies (shared snippet, keep identical across providers) ---
// The app calls anime adapters with mediaType "anime" and no season/episode for a film, and the media
// context carries no AniList id, so adapters looked for a TV entry and found nothing. For such a request
// (or mediaType "movie") the TMDB movie id is mapped to its AniList MOVIE entry (ani.zip, else an AniList
// search by title + year), the context gets that AniList/MAL id as episode 1 of the entry, and the adapter
// runs its movie route (then, if that finds nothing, its episode route for episode 1).
(function () {
  var cache = {};
  function norm(s) { return String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim(); }
  function capped(p, ms) {
    var t;
    return Promise.race([p, new Promise(function (r) { t = setTimeout(function () { r(null); }, ms); })]).then(function (v) { clearTimeout(t); return v; });
  }
  function getJson(url, opts, ms) {
    return capped(Promise.resolve().then(function () { return fetch(url, Object.assign({ timeoutMs: ms }, opts || {})); })
      .then(function (r) { return r && r.ok ? r.json() : null; }).catch(function () { return null; }), ms);
  }
  function aliases(ctx) {
    var out = [ctx.animeTitle];
    try { out = out.concat(JSON.parse(ctx.animeTitleAliases || "[]")); } catch (_) {}
    return out.map(norm).filter(Boolean);
  }
  function overlaps(titles, names) {
    return titles.some(function (t) {
      var words = norm(t).split(" ").filter(function (w) { return w.length >= 4; });
      return names.some(function (n) { return n === norm(t) || words.some(function (w) { return (" " + n + " ").indexOf(" " + w + " ") !== -1; }); });
    });
  }
  function resolve(id, ctx) {
    var key = String(id);
    if (cache[key] && Date.now() - cache[key].at < 30 * 60 * 1000) return cache[key].value;
    var names = aliases(ctx);
    var value = getJson("https://api.ani.zip/mappings?themoviedb_id=" + encodeURIComponent(key), null, 4000).then(function (z) {
      var m = z && z.mappings;
      var titles = z && z.titles ? Object.keys(z.titles).map(function (k) { return z.titles[k]; }) : [];
      if (m && String(m.type).toUpperCase() === "MOVIE" && Number(m.anilist_id) > 0 && (!names.length || overlaps(titles, names))) {
        return { anilistId: Number(m.anilist_id), malId: Number(m.mal_id) || 0 };
      }
      // Fallback: AniList search for a MOVIE with this title (and the TMDB release year when known).
      var key2 = typeof TMDB_API_KEY !== "undefined" ? TMDB_API_KEY : globalThis.TMDB_API_KEY;
      return getJson("https://api.themoviedb.org/3/movie/" + encodeURIComponent(key) + "?api_key=" + key2, null, 4000).then(function (tm) {
        var title = (tm && (tm.title || tm.original_title)) || ctx.animeTitle;
        var year = tm && Number(String(tm.release_date || "").slice(0, 4));
        if (!title) return null;
        var q = "query($s:String){Page(perPage:10){media(search:$s,type:ANIME,format:MOVIE){id idMal startDate{year} title{romaji english} synonyms}}}";
        return getJson("https://graphql.anilist.co", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ query: q, variables: { s: title } }) }, 5000).then(function (a) {
          var list = (a && a.data && a.data.Page && a.data.Page.media) || [];
          var want = names.concat([norm(title)]);
          var hit = list.filter(function (x) {
            var y = x.startDate && x.startDate.year;
            var ts = [x.title && x.title.english, x.title && x.title.romaji].concat(x.synonyms || []);
            return (!year || !y || Math.abs(y - year) <= 1) && ts.some(function (t) { return want.indexOf(norm(t)) !== -1; });
          });
          return hit.length === 1 ? { anilistId: hit[0].id, malId: hit[0].idMal || 0 } : null;
        });
      });
    }).catch(function () { return null; });
    cache[key] = { at: Date.now(), value: value };
    return value;
  }
  function wrap(fn) {
    if (typeof fn !== "function" || fn.__morrowMovie) return fn;
    var wrapped = function (id, mediaType, season, episode) {
      var self = this, args = arguments;
      var g = typeof globalThis !== "undefined" ? globalThis : {};
      var ctx = g.MORROW_MEDIA_CONTEXT || {};
      var film = mediaType === "movie" ||
        (mediaType === "anime" && season == null && episode == null && !ctx.animeSeason && !ctx.animeEpisode && !ctx.anilistId);
      if (!film || !/^\d+$/.test(String(id).replace(/^tmdb:/, ""))) return fn.apply(self, args);
      var tmdbId = String(id).replace(/^tmdb:/, "");
      return resolve(tmdbId, ctx).then(function (entry) {
        var movieCtx = Object.assign({}, ctx, { animeEpisode: "1", animeEpisodeNumbering: "anilist-entry", animeFormat: "MOVIE" });
        if (entry) { movieCtx.anilistId = String(entry.anilistId); if (entry.malId) { movieCtx.animeMalId = String(entry.malId); movieCtx.animeEpisodeMalId = String(entry.malId); } }
        var run = function (type) {
          g.MORROW_MEDIA_CONTEXT = movieCtx;
          return Promise.resolve().then(function () { return fn.call(self, tmdbId, type, 1, 1); })
            .catch(function () { return []; });
        };
        var started = Date.now();
        return run("movie").then(function (list) {
          if (Array.isArray(list) && list.length) return list;
          return Date.now() - started < 7000 && entry ? run("anime") : list;
        });
      });
    };
    wrapped.__morrowMovie = true;
    return wrapped;
  }
  if (typeof module !== "undefined" && module.exports && typeof module.exports.getStreams === "function") {
    module.exports.getStreams = wrap(module.exports.getStreams);
  }
  var gg = typeof globalThis !== "undefined" ? globalThis : null;
  if (gg && typeof gg.getStreams === "function") gg.getStreams = wrap(gg.getStreams);
})();
// --- end Morrow: anime movies ---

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

// --- Morrow: stream check (shared snippet, keep identical across providers) ---
// Runs once on the finished list, after the provider's own work:
// - opens each stream the way the player will, with its own headers (one request at a time per stream,
//   at most 8 streams at once, one ~0.8 s budget for the whole list, no retries or hedged requests):
//   files -> HEAD, then the first 1 KB by Range when the server takes ranges; HLS -> playlist -> best variant -> the first 1 KB of one segment;
// - behaviorHints.morrowCheck = "ok" (media bytes read), "responds" (URL answered, media not confirmed in time)
//   or "unknown" (not reached in time); behaviorHints.seekable = false only when known (a live/event playlist,
//   or a file server that ignores byte ranges);
// - drops a stream only on a definite failure: HTTP 4xx/5xx (not 416/429) or an HTML/JSON page instead of media;
//   also previews/wrong videos: a finished playlist under 5 min (45 min for a film), or a film-request file under 200 MB;
// - removes status emoji and "Working"/"Unverified" words from names and titles (the app shows its own badge);
// - Hindi audio: name starts with "(Hindi)" ("(Hindi) Multi-Audio" when the stream carries several audio
//   tracks including Hindi) and language is "hi".
(function () {
  var BUDGET = 800, PARALLEL = 8;
  var HINDI_RE = /\bhindi\b|\bhin\b|\[\s*hi\s*\]|\(\s*hi\s*\)|🇮🇳|हिन्दी|हिंदी/i;
  var MULTI_RE = /multi[\s-]*audio|\[\s*multi\s*\]|dual[\s-]*audio/i;
  // Only badges: status emoji, "[Working]"/"(Unverified)", or a "| Working" / "· Unverified" segment
  // (a show title such as "Working!!" is left alone).
  var EMOJI_RE = /\s*(?:✅|⚠️|⚠|❌|✔️|✔)️?\s*/g;
  var WORD_RE = /\s*[\[(]\s*(?:working|unverified)\s*[\])]|\s*[|·•]\s*(?:working|unverified)\s*(?=$|[|·•])/gi;
  function clean(s) {
    var t = String(s || ""), c = t.replace(EMOJI_RE, " ").replace(WORD_RE, " ");
    return c === t ? t : c.replace(/\s{2,}/g, " ").replace(/^\s*[|·•]\s*|\s*[|·•]\s*$/g, "").trim();
  }
  function labelHindi(st) {
    var text = String(st.name || "") + " " + String(st.title || "") + " " + String(st.description || "");
    var lang = String(st.language || "").toLowerCase();
    if (!(lang === "hi" || lang === "hin" || lang.indexOf("hindi") !== -1 || HINDI_RE.test(text))) return;
    var rest = String(st.name || "").replace(/^([​‌‍﻿]*)\(Hindi\)\s*(?:Multi-Audio\s*(?:·\s*)?)?/, "$1");
    var lead = (/^[​‌‍﻿]*/.exec(rest) || [""])[0];
    rest = rest.slice(lead.length);
    st.name = lead + (MULTI_RE.test(text) ? "(Hindi) Multi-Audio · " : "(Hindi) ") + rest;
    st.language = "hi";
  }
  function decodeXor(body, headers) {
    var key = headers && (headers["X-Morrow-Playlist-Xor"] || headers["x-morrow-playlist-xor"]);
    if (!key || /^\s*#EXTM3U/.test(body)) return body;
    try {
      var k = atob(key), raw = atob(String(body).trim()), out = "";
      for (var i = 0; i < raw.length; i++) out += String.fromCharCode(raw.charCodeAt(i) ^ k.charCodeAt(i % k.length));
      return out;
    } catch (_) { return body; }
  }
  function looksHls(st) {
    return /m3u8|hls/i.test(String(st.type || "")) || /\.m3u8(?:[?#]|$)|\/m3u8\/|[?&]t\.m3u8/i.test(String(st.url || "")) ||
      !!(st.headers && (st.headers["X-Morrow-Playlist-Xor"] || st.headers["x-morrow-playlist-xor"]));
  }
  // Judge by the bytes: some CDNs label real TS segments text/html or image/* (disguised .jpg/.html files).
  function isPage(type, body) {
    var head = String(body || "").slice(0, 64);
    if (head) return /^\s*(?:<!doctype|<html|<head|<body|<\?xml|\{")/i.test(head);
    return /text\/html|application\/json/i.test(type || "");
  }
  function failed(status) { return status >= 400 && status !== 416 && status !== 429; }
  function get(url, headers, deadline, range, method) {
    var ms = deadline - Date.now();
    if (ms < 150) return Promise.resolve({ status: 0 });
    var h = {};
    for (var k in headers || {}) if (!/^x-morrow-/i.test(k)) h[k] = headers[k];
    if (range) h.Range = range;
    var timer;
    var cap = new Promise(function (r) { timer = setTimeout(function () { r({ status: 0 }); }, ms); });
    // Redirects are followed by hand with the same headers (like the player): some file hosts hop to an
    // edge that checks the Referer, which an automatic redirect may drop.
    function open(u, hops) {
      return Promise.resolve().then(function () { return fetch(u, { method: method || "GET", headers: h, timeoutMs: Math.max(150, deadline - Date.now()), redirect: "manual" }); }).then(function (r) {
        var loc = r && r.status >= 300 && r.status < 400 && r.headers && r.headers.get && r.headers.get("location");
        if (loc && hops < 4) { try { return open(new URL(loc, u).href, hops + 1); } catch (_) {} }
        return r;
      });
    }
    var req = open(url, 0).then(function (r) {
      if (!r || !r.status) return { status: 0 };
      var hd = function (n) { return (r.headers && r.headers.get && r.headers.get(n)) || ""; };
      return r.text().then(function (body) {
        return { status: r.status, body: body || "", type: hd("content-type"), ranges: hd("content-range") || hd("accept-ranges"), length: Number(hd("content-length")) || 0, url: r.url || url };
      }, function () { return { status: r.status, body: "", type: hd("content-type"), ranges: "", url: r.url || url }; });
    }).catch(function () { return { status: 0 }; });
    return Promise.race([req, cap]).then(function (v) { clearTimeout(timer); return v; });
  }
  function media(r, hints) {
    if (!r.status) return "responds";
    if (failed(r.status) || isPage(r.type, r.body)) return "dead";
    if (r.status === 200 && hints && !/bytes/i.test(r.ranges)) hints.seekable = false;
    return r.status === 416 ? "responds" : "ok";
  }
  function check(st, deadline) {
    var headers = st.headers || {}, hints = {};
    if (!looksHls(st)) {
      // HEAD first: a server that ignores Range would otherwise send the whole file to a 1 KB check.
      var ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
      return get(st.url, headers, deadline, null, "HEAD").then(function (hd) {
        if (!hd.status) return { v: "unknown" };
        var headOk = hd.status >= 200 && hd.status < 300;
        if (headOk && /text\/html|application\/json/i.test(hd.type || "")) return { v: "dead" };
        // A film request answered by an episode-sized file (under ~200 MB) is the wrong video.
        if (headOk && ctx.animeFormat === "MOVIE" && hd.length > 0 && hd.length < 200000000) return { v: "dead" };
        if (headOk && !/bytes/i.test(hd.ranges || "")) return { v: "responds" };
        return get(st.url, headers, deadline, "bytes=0-1023").then(function (r) {
          if (!r.status) return { v: headOk ? "responds" : "unknown" };
          var v = media(r, hints);
          var size = Number((/\/(\d+)\s*$/.exec(r.ranges || "") || [])[1]) || 0;
          if (v === "ok" && ctx.animeFormat === "MOVIE" && size > 0 && size < 200000000) v = "dead";
          return { v: v, hints: hints };
        });
      });
    }
    function playlist(url, depth) {
      return get(url, headers, deadline).then(function (r) {
        if (!r.status) return { v: depth ? "responds" : "unknown" };
        if (failed(r.status)) return { v: "dead" };
        var body = decodeXor(r.body, headers), base = r.url || url;
        // A 2xx answer that is not a playlist (an HTML page, or an encrypted blob only the site's own player reads).
        if (!/^\s*#EXTM3U/.test(body)) {
          // ...unless the "playlist" is really a media file (mislabelled type).
          var head = String(r.body || "").slice(0, 16);
          return { v: !depth && !isPage(r.type, r.body) && (/^G/.test(head) || head.indexOf("ftyp") !== -1 || /^\x1aE/.test(head) || /^video\//i.test(r.type)) ? "ok" : "dead" };
        }
        var lines = body.split(/\r?\n/).map(function (l) { return l.trim(); });
        var best = null, bw = -1;
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].indexOf("#EXT-X-STREAM-INF") !== 0) continue;
          var b = Number((/BANDWIDTH=(\d+)/i.exec(lines[i]) || [])[1]) || 0;
          for (var j = i + 1; j < lines.length; j++) if (lines[j] && lines[j][0] !== "#") { if (b > bw) { bw = b; best = lines[j]; } break; }
        }
        if (best) return depth < 2 ? playlist(new URL(best, base).href, depth + 1) : { v: "responds" };
        var segs = lines.filter(function (l) { return l && l[0] !== "#"; });
        if (!segs.length) return { v: "dead" };
        if (!/#EXT-X-ENDLIST/i.test(body)) hints.seekable = false;
        // Previews and partial uploads: a finished playlist far shorter than an episode (5 min) or a film (45 min).
        var total = 0, ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
        body.replace(/#EXTINF:\s*([\d.]+)/g, function (_, d) { total += Number(d) || 0; return _; });
        if (/#EXT-X-ENDLIST/i.test(body) && total > 0 && total < (ctx.animeFormat === "MOVIE" ? 2700 : 300)) return { v: "dead" };
        return get(new URL(segs[Math.min(1, segs.length - 1)], base).href, headers, deadline, "bytes=0-1023").then(function (s) {
          var v = media(s, null);
          return { v: v, hints: hints };
        });
      });
    }
    return playlist(st.url, 0);
  }
  function verify(list, started) {
    if (!Array.isArray(list)) return list;
    list.forEach(function (st) {
      if (!st || typeof st !== "object") return;
      st.name = clean(st.name); if (st.title) st.title = clean(st.title);
      labelHindi(st);
    });
    if (!list.length) return list;
    // Never push a slow provider past the app's 15 s limit: the check ends by ~11.5 s after the call started.
    var deadline = Math.min(Date.now() + BUDGET, (started || Date.now()) + 11500), next = 0, results = new Array(list.length);
    function worker() {
      if (next >= list.length) return Promise.resolve();
      var i = next++, st = list[i];
      if (!st || typeof st !== "object" || !/^https?:\/\//i.test(String(st.url || "")) || Date.now() > deadline - 200) {
        results[i] = { v: "unknown" };
        return worker();
      }
      return check(st, deadline).catch(function () { return { v: "unknown" }; }).then(function (r) { results[i] = r; return worker(); });
    }
    var workers = [];
    for (var w = 0; w < Math.min(PARALLEL, list.length); w++) workers.push(worker());
    return Promise.all(workers).then(function () {
      return list.filter(function (st, i) {
        var r = results[i] || { v: "unknown" };
        if (r.v === "dead") return false;
        if (st && typeof st === "object") {
          var bh = st.behaviorHints && typeof st.behaviorHints === "object" ? st.behaviorHints : {};
          bh.morrowCheck = r.v;
          if (r.hints && r.hints.seekable === false) bh.seekable = false;
          st.behaviorHints = bh;
        }
        return true;
      });
    });
  }
  function wrap(fn) {
    if (typeof fn !== "function" || fn.__morrowCheck) return fn;
    var wrapped = function () {
      var started = Date.now();
      return Promise.resolve(fn.apply(this, arguments)).then(function (list) {
        return Promise.resolve(verify(list, started)).catch(function () { return list; });
      });
    };
    wrapped.__morrowCheck = true;
    if (fn.__morrowHindi) wrapped.__morrowHindi = true;
    return wrapped;
  }
  if (typeof module !== "undefined" && module.exports && typeof module.exports.getStreams === "function") {
    module.exports.getStreams = wrap(module.exports.getStreams);
  }
  var g = typeof globalThis !== "undefined" ? globalThis : typeof global !== "undefined" ? global : null;
  if (g && typeof g.getStreams === "function") g.getStreams = wrap(g.getStreams);
})();
// --- end Morrow: stream check ---
