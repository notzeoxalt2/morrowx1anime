// UniqueStream / AnimeStream (anime.uniquestream.net) - multi-audio anime (Hindi, Japanese, English and more).
// Morrow provider, 2026-12.
// The site is a Nuxt app over a public JSON API (/api/v1): search -> series (seasons carry MAL ids) ->
// season episodes (paged, 20 max) -> /episode/{id}/media/hls/{locale}. One media call returns the
// requested audio locale plus every other audio version as plain (AES-128 key in-playlist) HLS on
// mediacache.cc, with WebVTT subtitles on media.uniquestream.net. Films use /movie/{id}/media/hls/{locale}
// or a single-episode "season" whose MAL id matches the film. No login or Turnstile on this path
// (Turnstile only guards account sign-up).
const US_BASE = 'https://anime.uniquestream.net';
const US_API = US_BASE + '/api/v1';
const US_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const US_WANT = { 'hi-IN': 'hi', 'ja-JP': 'ja', 'en-US': 'en', 'ta-IN': 'ta', 'te-IN': 'te' };
const US_LABEL = { hi: 'Hindi', ja: 'Japanese', en: 'English', ta: 'Tamil', te: 'Telugu' };
const US_SUB_NAME = { 'en-US': 'English', 'hi-IN': 'Hindi', 'es-419': 'Spanish (LatAm)', 'pt-BR': 'Portuguese', 'fr-FR': 'French', 'de-DE': 'German' };

async function usJson(url, ms) {
  let timer;
  try {
    const res = await Promise.race([
      fetch(url, { timeoutMs: ms || 7000, headers: { 'User-Agent': US_UA, Accept: 'application/json', Referer: US_BASE + '/' } }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 7000); })
    ]);
    if (!res || !res.ok) return null;
    return await res.json();
  } catch (_) { return null; } finally { if (timer) clearTimeout(timer); }
}

function usNorm(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
function usRoot(s) {
  return usNorm(String(s || '')
    .replace(/\s*[:\-]?\s*(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|the\s+final\s+season.*)$/i, '')
    .replace(/\s*\(tv\)\s*$/i, ''));
}

function usNames(ctx) {
  let list = [ctx.animeTitle];
  try { list = list.concat(JSON.parse(ctx.animeTitleAliases || '[]')); } catch (_) {}
  const out = [];
  for (const t of list) for (const v of [usNorm(t), usRoot(t)]) if (v && out.indexOf(v) === -1) out.push(v);
  return out;
}

async function usEpisodePage(seasonId, page) {
  const list = await usJson(US_API + '/season/' + seasonId + '/episodes?page=' + page + '&limit=20&order_by=asc');
  return Array.isArray(list) ? list.filter(e => e && !e.is_clip) : [];
}

// Episode with episode_number === number inside a season whose first number is `first`.
async function usEpisodeByNumber(seasonId, number, first) {
  const index = Math.max(1, Math.round(number - first + 1));
  const page = Math.ceil(index / 20);
  for (const p of [page, page + 1, page - 1]) {
    if (p < 1) continue;
    const list = await usEpisodePage(seasonId, p);
    const hit = list.find(e => Number(e.episode_number) === number);
    if (hit) return hit;
    if (!list.length) break;
  }
  return null;
}

async function usSeasonFirst(seasonId) {
  const list = await usEpisodePage(seasonId, 1);
  const nums = list.map(e => Number(e.episode_number)).filter(n => n > 0);
  return nums.length ? { first: Math.min.apply(null, nums), list } : null;
}

function usRange(title) {
  const m = String(title || '').match(/\((\d+)\s*-\s*(\d+|current)\)\s*$/i);
  return m ? { from: Number(m[1]), to: /current/i.test(m[2]) ? 1e9 : Number(m[2]) } : null;
}

// Pick the site episode for this AniList entry episode.
async function usPickEpisode(series, ctx, ep, isMovie) {
  const malId = Number(ctx.animeEpisodeMalId || ctx.animeMalId) || 0;
  const seasons = (series.seasons || []).filter(s => s && s.content_id);
  const strong = malId ? seasons.filter(s => Number(s.mal_id) === malId) : [];
  if (isMovie) {
    // Film: a single-episode season with the film's MAL id; take its longest episode (skip trailers).
    for (const s of strong.filter(x => Number(x.episode_count) <= 3)) {
      const list = await usEpisodePage(s.content_id, 1);
      const best = list.filter(e => Number(e.duration_ms) > 40 * 60 * 1000).sort((a, b) => b.duration_ms - a.duration_ms)[0];
      if (best) return best;
    }
    return null;
  }
  const tv = strong.filter(s => Number(s.episode_count) > 1);
  const absolute = Number(ctx.animeEpisodeAbsolute) || 0;
  if (tv.length === 1 && !usRange(tv[0].title)) {
    const info = await usSeasonFirst(tv[0].content_id);
    if (!info) return null;
    if (ep > Number(tv[0].episode_count) + 2) return null;
    return usEpisodeByNumber(tv[0].content_id, info.first + ep - 1, info.first);
  }
  // Long shows split into arcs titled "(from-to)" (One Piece): absolute episode number.
  const ranged = seasons.filter(s => usRange(s.title));
  if (ranged.length) {
    const target = absolute || ep;
    const s = ranged.find(x => { const r = usRange(x.title); return target >= r.from && target <= r.to; });
    if (!s) return null;
    return usEpisodeByNumber(s.content_id, target, usRange(s.title).from);
  }
  if (tv.length > 1) return null;
  // No MAL match: only for a series whose own title is this entry's title, walk the numbered seasons
  // in order and locate the absolute episode (Naruto: 9 cour seasons of one AniList entry).
  if (!series.__exact) return null;
  const target = absolute || ep;
  const ordered = seasons.filter(s => Number(s.episode_count) > 1 && /season\s*\d+|^\s*$/i.test(String(s.title).replace(series.title, '')))
    .sort((a, b) => Number(a.season_number) - Number(b.season_number));
  let start = 1;
  for (const s of ordered) {
    const count = Number(s.episode_count) || 0;
    if (target < start + count) {
      const info = await usSeasonFirst(s.content_id);
      if (!info) return null;
      // Season numbering is either absolute (27, 28, ...) or season-local (1, 2, ...).
      const number = info.first === start ? target : info.first + (target - start);
      return usEpisodeByNumber(s.content_id, number, info.first);
    }
    start += count;
  }
  return null;
}

function usSubs(list) {
  return (list || []).filter(s => s && s.url && /^(en-US|hi-IN)$/.test(s.language)).map(s => ({
    url: s.url, language: String(s.language).slice(0, 2), name: US_SUB_NAME[s.language] || s.language
  }));
}

async function usMedia(kind, id, wantHindi) {
  const first = wantHindi ? 'hi-IN' : 'ja-JP';
  const data = await usJson(US_API + '/' + kind + '/' + id + '/media/hls/' + first, 8000);
  if (!data) return [];
  const all = [];
  if (data.hls && data.hls.playlist) all.push(data.hls);
  for (const v of (data.versions && data.versions.hls) || []) if (v && v.playlist) all.push(v);
  const seen = new Set();
  return all.filter(v => {
    if (!US_WANT[v.locale] || seen.has(v.locale)) return false;
    seen.add(v.locale);
    return true;
  });
}

async function usSearch(names, ctx) {
  const titles = [];
  let raw = [ctx.animeTitle];
  try { raw = raw.concat(JSON.parse(ctx.animeTitleAliases || '[]')); } catch (_) {}
  for (const t of raw) {
    const q = String(t || '').replace(/\s*[:\-]?\s*(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+)\s*$/i, '').trim();
    if (q && /^[\x20-\x7e]+$/.test(q) && titles.indexOf(q.toLowerCase()) === -1) titles.push(q.toLowerCase());
    if (titles.length >= 3) break;
  }
  const results = await Promise.all(titles.map(q => usJson(US_API + '/search?query=' + encodeURIComponent(q), 6000)));
  const series = [], movies = [];
  for (const r of results) {
    if (!r) continue;
    for (const s of r.series || []) if (!series.some(x => x.content_id === s.content_id)) series.push(s);
    for (const m of r.movies || []) if (!movies.some(x => x.content_id === m.content_id)) movies.push(m);
  }
  return { series, movies };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const isMovie = mediaType === 'movie' || String(ctx.animeFormat || '').toUpperCase() === 'MOVIE';
    const ep = isMovie ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isFinite(ep) || ep < 1 || !ctx.animeTitle) return [];
    const names = usNames(ctx);
    const malId = Number(ctx.animeEpisodeMalId || ctx.animeMalId) || 0;
    const found = await usSearch(names, ctx);

    let target = null; // { kind, id, title }
    // Series candidates: exact title first, then others sharing the first word (checked by MAL id only).
    const exact = found.series.filter(s => names.indexOf(usNorm(s.title)) !== -1 || names.indexOf(usRoot(s.title)) !== -1);
    const others = found.series.filter(s => exact.indexOf(s) === -1).slice(0, malId ? 4 : 0);
    const details = await Promise.all(exact.concat(others).slice(0, 6).map(s => usJson(US_API + '/series/' + s.content_id).then(d => {
      if (d) d.__exact = exact.indexOf(s) !== -1;
      return d;
    })));
    const usable = details.filter(Boolean);
    const byMal = usable.filter(d => malId && (d.seasons || []).some(x => Number(x.mal_id) === malId));
    for (const d of byMal.length ? byMal : usable.filter(x => x.__exact && !isMovie)) {
      const e = await usPickEpisode(d, ctx, ep, isMovie);
      if (e) { target = { kind: 'episode', id: e.content_id, title: d.title + (isMovie ? '' : ' · E' + ep), locales: e.audio_locales || [] }; break; }
    }
    if (!target && isMovie) {
      const m = found.movies.find(x => names.indexOf(usNorm(x.title)) !== -1);
      if (m) target = { kind: 'movie', id: m.content_id, title: m.title, locales: ['hi-IN'] };
    }
    if (!target) return [];

    const wantHindi = !target.locales.length || target.locales.indexOf('hi-IN') !== -1;
    const versions = await usMedia(target.kind, target.id, wantHindi);
    const order = ['hi-IN', 'ja-JP', 'en-US', 'ta-IN', 'te-IN'];
    versions.sort((a, b) => order.indexOf(a.locale) - order.indexOf(b.locale));
    return versions.map(v => {
      const lang = US_WANT[v.locale];
      const tag = lang === 'ja' ? 'SUB' : lang === 'en' ? 'DUB' : US_LABEL[lang] + ' Dub';
      return {
        name: 'UniqueStream | ' + US_LABEL[lang] + ' [' + tag + '] · Auto',
        title: target.title + ' · ' + US_LABEL[lang] + ' audio',
        url: v.playlist,
        quality: 'Auto',
        type: 'm3u8',
        headers: { 'User-Agent': US_UA, Referer: US_BASE + '/', Origin: US_BASE },
        subtitles: usSubs(v.subtitles),
        language: lang,
        provider: 'UniqueStream'
      };
    });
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
