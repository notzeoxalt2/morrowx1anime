// AniZone (anizone.to) - anime with its own HLS CDN (*.vid-cdn.xyz). Morrow provider, 2026-12.
// AniZone is a Laravel/Livewire site that names shows by their AniDB main title
// ("Kimetsu no Yaiba: Yuukaku Hen", "Jujutsu Kaisen (2023)"), and exposes no AniList/MAL ids.
// We therefore pin the AniList entry (titles, start year, episode count, format) from AniList and
// match AniZone catalog rows on title + start year. Episode pages (/anime/{slug}/{n}) embed a
// vidstack config: master.m3u8 (multi-audio: Japanese / English / ... tracks) plus ASS subtitles.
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
//   at most 8 streams at once, one ~1.8 s budget for the whole list, no retries or hedged requests):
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
  var BUDGET = 1800, PARALLEL = 8;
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
