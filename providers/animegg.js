// AnimeGG (www.animegg.org) - English sub and dub anime on the site's own MP4 host. Morrow provider, 2026-12.
// Search -> /series/<slug> (entries mirror MAL entries: seasons and films are separate series, so
// episode numbers are AniList-entry relative) -> /<slug>-episode-N -> one embed per audio version
// (/embed/<id>, data-version subbed|dubbed) -> `videoSources` list of /play/<id>/video.mp4 files per quality.
// The /play URL redirects (same Referer) to a short-lived vidcache.net file, so the /play URL itself is returned.
const EGG_ROOT = 'https://www.animegg.org';
const EGG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function eggFetch(url, referer, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, { headers: { 'User-Agent': EGG_UA, Referer: referer || EGG_ROOT + '/' }, timeoutMs: ms || 7000 }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 7000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function eggPage(url, referer, ms) {
  const r = await eggFetch(url, referer, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
function eggText(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
// "Jujutsu Kaisen (TV)" -> "jujutsukaisen"; keeps season words so "2nd Season" never matches the first season.
function eggNorm(s) {
  return eggText(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\((?:tv|series)\)\s*$/, '').replace(/[^a-z0-9]/g, '');
}
function eggUnique(list) {
  const out = [];
  for (const t of list) { const s = eggText(t); if (s && /[a-z]/i.test(s) && !out.some(v => eggNorm(v) === eggNorm(s))) out.push(s); }
  return out;
}
// The site names series by their MAL romaji title (seasons and films are their own entries). The app's
// alias list spans the whole franchise ("JUJUTSU KAISEN" for season 2), so when the entry is known its own
// titles are read from AniList and only those are matched. Without an id the app titles are used.
async function eggTitles(ctx, film) {
  const anilistId = Number(ctx.anilistId) || 0;
  const malId = Number(ctx.animeEpisodeMalId || (!anilistId ? ctx.animeMalId : 0)) || 0;
  if (anilistId || malId) {
    try {
      const q = 'query($id:Int,$mal:Int){Media(id:$id,idMal:$mal,type:ANIME){title{romaji english} synonyms format}}';
      const r = await fetch('https://graphql.anilist.co', {
        method: 'POST', timeoutMs: 5000,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: q, variables: anilistId ? { id: anilistId } : { mal: malId } })
      });
      const m = r.ok ? ((await r.json()).data || {}).Media : null;
      if (m && m.title) {
        const base = [m.title.romaji, m.title.english].concat(m.synonyms || []);
        const isFilm = film || m.format === 'MOVIE';
        // Films are often listed as "<title> Movie".
        return eggUnique(isFilm ? base.concat(base.map(t => t + ' Movie')) : base);
      }
    } catch (_) {}
    // AniList unreachable: only the entry title itself, never the franchise aliases.
    return eggUnique([ctx.animeTitle]);
  }
  let list = [ctx.animeTitle];
  try { list = list.concat(JSON.parse(ctx.animeTitleAliases || '[]')); } catch (_) {}
  return eggUnique(list);
}
function eggCards(html) {
  const found = [];
  for (const m of html.matchAll(/<a\s+href="(\/series\/[a-z0-9-]+)\/?"\s+class="mse"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = eggText((m[2].match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i) || [])[1]);
    if (title && !found.some(v => v.href === m[1])) found.push({ href: m[1], title });
  }
  return found;
}
function eggEpisodePath(html, number) {
  // Some slugs carry a duplicate suffix ("-episode-1-1"); a plain "-episode-N" link wins over those.
  const plain = new Set(), suffixed = new Set();
  for (const m of html.matchAll(/<a\s+href="(\/[a-z0-9-]+-episode-(\d+)(-\d+)?)"\s+class="anm_det_pop"/gi)) {
    if (Number(m[2]) === number) (m[3] ? suffixed : plain).add(m[1]);
  }
  const paths = plain.size ? plain : suffixed;
  return paths.size === 1 ? [...paths][0] : null;
}
function eggServers(html) {
  const list = [];
  for (const m of html.matchAll(/<a\b[^>]*data-version=["'](subbed|dubbed)["'][^>]*>/gi)) {
    const id = (m[0].match(/data-id=["'](\d+)["']/) || [])[1];
    const mirror = (m[0].match(/data-mirror=["']([^"']+)["']/) || [])[1] || 'AnimeGG';
    if (id && !list.some(v => v.id === id)) list.push({ id, audio: m[1].toLowerCase(), mirror: eggText(mirror) });
  }
  return list;
}

async function eggEmbed(server, watch, showTitle, ep) {
  try {
    const embed = EGG_ROOT + '/embed/' + server.id;
    const html = await eggPage(embed, watch, 7000);
    // The embed names the episode it plays; never accept another one.
    const heading = eggText((html.match(/property=["']og:title["']\s+content=["']([^"']*)/i) || [])[1]);
    if (eggNorm(heading) !== eggNorm(showTitle + ' Episode ' + ep)) return [];
    const section = (html.match(/var\s+videoSources\s*=\s*\[([\s\S]*?)\]\s*;/) || [])[1] || '';
    const out = [];
    for (const m of section.matchAll(/\{[^{}]*\bfile:\s*["'](\/play\/\d+\/video\.mp4\?[^"']*)["'][^{}]*\}/g)) {
      const label = (m[0].match(/\blabel:\s*["']([^"']+)/) || [])[1] || '';
      const q = Number((label.match(/(\d{3,4})p/) || [])[1]) || 0;
      if (out.some(v => v.path === m[1] || (q && v.q === q))) continue;
      out.push({ path: m[1], q, label, server, embed });
    }
    return out;
  } catch (_) { return []; }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const started = Date.now();
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const film = mediaType === 'movie' || String(ctx.animeFormat || '').toUpperCase() === 'MOVIE';
    const ep = film ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(ep) || ep < 1) return [];
    const titles = await eggTitles(ctx, film);
    if (!titles.length) return [];
    // Title list order matters: the entry's romaji title first, then other names; the hit matching
    // the earliest title wins.
    const rank = new Map();
    titles.forEach((t, i) => { const n = eggNorm(t); if (!rank.has(n)) rank.set(n, i); });

    // 1) Direct guess: the site's slugs are the series title with punctuation dropped and spaces as "-"
    //    ("Kimetsu no Yaiba: Mugen Ressha-hen (TV)" -> kimetsu-no-yaiba-mugen-ressha-hen-tv), and episode pages are
    //    /<slug>-episode-N. A guessed page counts only when its own series link names one of the entry titles.
    // 2) Otherwise the site search (slow when uncached: 1-6 s), started at the same time.
    const slugOf = t => eggText(t).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 -]/g, '').trim().replace(/ /g, '-');
    const paths = [];
    const add = p => { if (p && !paths.includes(p)) paths.push(p); };
    if (film) {
      // Films: "<title>" or "<title> Movie", sometimes at "-episode-1-1".
      for (const t of titles.filter(t => !/ Movie$/.test(t)).slice(0, 2)) {
        for (const slug of [slugOf(t), slugOf(t) + '-movie']) { add(slug + '-episode-1'); add(slug + '-episode-1-1'); }
      }
    } else {
      for (const t of titles.slice(0, 3)) add(slugOf(t) + '-episode-' + ep);
      add(slugOf(titles[0]) + '-tv-episode-' + ep);
    }
    const guesses = await Promise.all(paths.slice(0, 8).map(async path => {
      const watch = EGG_ROOT + '/' + path;
      const html = await eggPage(watch, EGG_ROOT + '/', 5000).catch(() => '');
      const link = html.match(/href="(\/series\/[a-z0-9-]+)">\s*([^<]+)</);
      if (!link) return null;
      const r = rank.get(eggNorm(link[2]));
      const servers = eggServers(html);
      return r === undefined || !servers.length ? null : { rank: r, href: link[1], title: eggText(link[2]), watch, servers };
    }));
    let show = null, watch = '', servers = [];
    const direct = guesses.filter(Boolean).sort((a, b) => a.rank - b.rank);
    if (direct.length && direct.every(g => g.href === direct[0].href || g.rank > direct[0].rank)) {
      show = direct[0]; watch = show.watch; servers = show.servers;
    } else {
      const hits = [];
      const collect = html => {
        for (const c of eggCards(html)) {
          const r = rank.get(eggNorm(c.title));
          if (r !== undefined && !hits.some(v => v.href === c.href)) hits.push(Object.assign({ rank: r }, c));
        }
      };
      const searches = titles.slice(0, 3).map(t =>
        eggPage(EGG_ROOT + '/search/?q=' + encodeURIComponent(t), null, 6000).catch(() => ''));
      // When the entry's first title matches, the other searches are not awaited.
      collect(await searches[0]);
      if (!hits.some(h => h.rank === 0)) (await Promise.all(searches.slice(1))).forEach(collect);
      if (!hits.length) return [];
      const top = Math.min(...hits.map(h => h.rank));
      const best = hits.filter(h => h.rank === top);
      // The site may keep a separate "-dub" series next to the main one; the main one carries both versions.
      if (best.length === 1) show = best[0];
      else if (best.length === 2) {
        const main = best.find(v => !/-dub$/.test(v.href));
        const dub = best.find(v => /-dub$/.test(v.href));
        if (main && dub && dub.href === main.href + '-dub') show = main;
      }
      if (!show) return [];
      // Episode pages are normally /<series-slug>-episode-N; long series pages (One Piece: 1100+ rows) are slow,
      // so that path is tried first and the series page's own episode list is the fallback.
      const seriesUrl = EGG_ROOT + show.href;
      watch = EGG_ROOT + show.href.replace(/^\/series/, '') + '-episode-' + ep;
      servers = eggServers(await eggPage(watch, seriesUrl, 6000).catch(() => ''));
      if (!servers.length) {
        if (Date.now() - started > 6500) return [];
        const path = eggEpisodePath(await eggPage(seriesUrl, null, 8000), ep);
        if (!path) return [];
        watch = EGG_ROOT + path;
        servers = eggServers(await eggPage(watch, seriesUrl, 7000));
      }
    }
    if (!servers.length) return [];
    const groups = await Promise.all(servers.map(s => eggEmbed(s, watch, show.title, ep)));

    const out = [];
    for (const list of groups) {
      list.sort((a, b) => b.q - a.q);
      for (const src of list) {
        const dub = src.server.audio === 'dubbed';
        const quality = src.q ? src.q + 'p' : 'Auto';
        out.push({
          name: 'AnimeGG | ' + src.server.mirror + ' [' + (dub ? 'DUB' : 'SUB') + '] · ' + quality,
          title: show.title + (film ? '' : ' · Episode ' + ep) + (dub ? ' · English Dub' : ' · English Sub'),
          url: EGG_ROOT + src.path,
          quality,
          type: 'mp4',
          language: dub ? 'en' : 'ja',
          headers: { Referer: src.embed, 'User-Agent': EGG_UA },
          subtitles: [],
          provider: 'AnimeGG'
        });
      }
    }
    return out;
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
