// AG48 Anime (https://www.ag48anime.fun) - Hindi / multi-audio anime & cartoons. Morrow provider, 2026-12.
//
// The site is a Blogger blog. Every show/movie post embeds its TMDB id
// (<div id="ag48Cast" data-id=".." data-type="tv|movie">) and a JS table of
// per-episode host ids ("s1e1":{GD:"..",ML:"..",...}) or, for movies, a
// `const videoDataN = {...}` object. We use the two hosts that give real media:
//   GD -> Google Drive direct download (full .mkv, usually Hindi-first multi audio)
//   ML -> vidmoly embed -> HLS master (+ VTT subtitles)
// The other keys (AS/WA/AB = AnimeSalt/Abyss mirrors, megaplay, rumble ...) are
// either covered by existing providers or are embed-only, so they are ignored.

const AG48_BASE = "https://www.ag48anime.fun";
const AG48_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const AG48_TMDB_KEY = (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) || "439c478a771f35c05022f9feabcca01c";
const AG48_TIMEOUT = 10000;

function ag48Fetch(url, options, timeoutMs) {
  const ms = timeoutMs || AG48_TIMEOUT;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout " + url)), ms + 500); });
  const opts = Object.assign({ timeoutMs: ms }, options || {});
  opts.headers = Object.assign({ "User-Agent": AG48_UA }, (options && options.headers) || {});
  return Promise.race([fetch(url, opts), timeout]).finally(() => clearTimeout(timer));
}

async function ag48Json(url) {
  try {
    const res = await ag48Fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) { return null; }
}

function ag48Norm(s) {
  return String(s || "").toLowerCase()
    .replace(/\((?:dub|sub|fandub|hindi|multi ?audio)\)/g, " ")
    .replace(/&amp;/g, "&").replace(/[^a-z0-9]+/g, " ").trim();
}

function ag48Quality(text) {
  const t = String(text || "");
  if (/2160p|\b4k\b/i.test(t)) return "2160p";
  if (/1080p/i.test(t)) return "1080p";
  if (/720p/i.test(t)) return "720p";
  if (/480p/i.test(t)) return "480p";
  if (/360p/i.test(t)) return "360p";
  return "";
}

// Parse a JS object literal of simple string values: {GD:"x","480p":"y",season:1}
function ag48ParseObject(body) {
  const out = {};
  const re = /(?:^|[,{\s])\s*(?:"([^"]+)"|([A-Za-z0-9_]+))\s*:\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(body)) !== null) out[m[1] || m[2]] = m[3];
  return out;
}

async function ag48TmdbTitles(tmdbId, isMovie) {
  const titles = [];
  const ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
  const j = await ag48Json("https://api.themoviedb.org/3/" + (isMovie ? "movie/" : "tv/") + tmdbId + "?api_key=" + AG48_TMDB_KEY);
  const add = t => { if (t && /[a-z]/i.test(t) && !/[^\x00-ɏ]/.test(t) && titles.indexOf(t) < 0) titles.push(t); };
  if (j) [j.name, j.title].forEach(add);
  add(ctx.animeTitle);
  let aliases = [];
  try { aliases = JSON.parse(ctx.animeTitleAliases || "[]"); } catch (e) {}
  if (Array.isArray(aliases)) aliases.slice(0, 4).forEach(add);
  if (j) [j.original_name, j.original_title].forEach(add);
  return titles;
}

async function ag48Search(query) {
  const url = AG48_BASE + "/feeds/posts/default?alt=json&max-results=25&q=" + encodeURIComponent(query);
  const j = await ag48Json(url);
  return (j && j.feed && j.feed.entry) || [];
}

// Find posts for this TMDB id; posts without the id are accepted only on an exact title match.
async function ag48FindPosts(tmdbId, isMovie, titles) {
  const queries = [];
  titles.forEach(t => {
    const root = t.split(/\s*[:–]\s*/)[0].trim();
    [t, root].forEach(q => { if (q.length >= 3 && queries.indexOf(q) < 0) queries.push(q); });
  });
  const lists = await Promise.all(queries.slice(0, 4).map(ag48Search));
  const wanted = titles.map(ag48Norm);
  const seen = {};
  const posts = [];
  lists.flat().forEach(entry => {
    const id = entry && entry.id && entry.id.$t;
    if (!id || seen[id]) return;
    seen[id] = true;
    const content = (entry.content && entry.content.$t) || "";
    const title = (entry.title && entry.title.$t) || "";
    const cast = content.match(/data-id="(\d+)"[^>]*data-type="(tv|movie)"/);
    if (cast) {
      if (cast[1] !== String(tmdbId) || (cast[2] === "movie") !== isMovie) return;
    } else if (wanted.indexOf(ag48Norm(title)) < 0) {
      return;
    }
    const link = (entry.link || []).find(l => l.rel === "alternate");
    posts.push({ title, content, url: link ? link.href : AG48_BASE, categories: (entry.category || []).map(c => c.term) });
  });
  return posts;
}

function ag48PostLanguage(post) {
  const t = post.title;
  if (/\(\s*dub\s*\)/i.test(t)) return "en";
  if (/\(\s*sub\s*\)/i.test(t)) return "ja";
  return "hi"; // the main (non-DUB/SUB) posts carry the Hindi / multi-audio uploads
}

function ag48Entry(post, isMovie, season, episode) {
  if (isMovie) {
    const m = post.content.match(/const\s+videoData\d*\s*=\s*\{([\s\S]*?)\}/);
    return m ? ag48ParseObject(m[1]) : null;
  }
  const re = new RegExp('"s' + season + 'e' + episode + '"\\s*:\\s*\\{([^}]*)\\}');
  const m = post.content.match(re);
  return m ? ag48ParseObject(m[1]) : null;
}

// Google Drive direct download; a 2-byte ranged GET proves the file still serves video.
async function ag48Drive(fileId) {
  const url = "https://drive.usercontent.google.com/download?id=" + encodeURIComponent(fileId) + "&export=download&confirm=t";
  try {
    const res = await ag48Fetch(url, { headers: { Range: "bytes=0-1" } }, 8000);
    if (!(res.status === 200 || res.status === 206)) return null;
    const ct = String(res.headers.get("content-type") || "").toLowerCase();
    if (/text\/|html|json/.test(ct)) return null; // quota / virus-scan / removed page
    const cd = String(res.headers.get("content-disposition") || "");
    const nameMatch = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="([^"]+)"/i);
    let fileName = "";
    if (nameMatch) { try { fileName = decodeURIComponent(nameMatch[1]); } catch (e) { fileName = nameMatch[1]; } }
    const range = String(res.headers.get("content-range") || "").match(/\/(\d+)$/);
    const bytes = range ? Number(range[1]) : 0;
    if (bytes && bytes < 30 * 1024 * 1024) return null; // previews / samples
    return { url, fileName, bytes };
  } catch (e) {
    return null;
  }
}

async function ag48Vidmoly(id) {
  const embed = "https://vidmoly.org/embed-" + encodeURIComponent(id) + ".html";
  try {
    const res = await ag48Fetch(embed, { headers: { Referer: AG48_BASE + "/" } });
    if (!res.ok) return null;
    const html = await res.text();
    const src = html.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*['"]([^'"]+\.m3u8[^'"]*)['"]/);
    if (!src) return null;
    const master = src[1];
    const headers = { Referer: "https://vidmoly.org/", Origin: "https://vidmoly.org", "User-Agent": AG48_UA };
    const check = await ag48Fetch(master, { headers }, 8000);
    if (!check.ok) return null;
    const body = await check.text();
    if (body.trim().indexOf("#EXTM3U") !== 0) return null;
    let best = "";
    const res2 = body.match(/RESOLUTION=\d+x(\d+)/g) || [];
    res2.forEach(r => { const h = Number(r.split("x")[1]); if (!best || h > Number(best)) best = String(h); });
    const subtitles = [];
    const trackRe = /\{\s*file\s*:\s*['"]([^'"]+\.(?:vtt|srt)[^'"]*)['"]\s*,\s*label\s*:\s*['"]([^'"]*)['"]/g;
    let t;
    while ((t = trackRe.exec(html)) !== null) {
      const label = t[2] || "Subtitles";
      const lang = /english/i.test(label) ? "en" : /hindi/i.test(label) ? "hi" : "und";
      subtitles.push({ url: new URL(t[1], embed).toString(), language: lang, name: label });
    }
    const titleMatch = html.match(/<title>([^<]*)<\/title>/i);
    return { url: master, headers, quality: best ? best + "p" : "", subtitles, fileName: titleMatch ? titleMatch[1].trim() : "" };
  } catch (e) {
    return null;
  }
}

function ag48Size(bytes) {
  if (!bytes) return "";
  return bytes >= 1073741824 ? (bytes / 1073741824).toFixed(2) + " GB" : Math.round(bytes / 1048576) + " MB";
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const raw = String(tmdbId || "").replace(/^tmdb:/i, "");
    if (!/^\d+$/.test(raw)) return [];
    // Morrow sends anime films as mediaType "anime" without season/episode.
    const isMovie = mediaType === "movie" || (mediaType === "anime" && season == null && episode == null);
    const s = Math.max(1, parseInt(season, 10) || 1);
    const e = Math.max(1, parseInt(episode, 10) || 1);
    const titles = await ag48TmdbTitles(raw, isMovie);
    if (!titles.length) return [];
    const posts = await ag48FindPosts(raw, isMovie, titles);
    const jobs = [];
    posts.forEach(post => {
      const entry = ag48Entry(post, isMovie, s, e);
      if (!entry) return;
      const language = ag48PostLanguage(post);
      const audio = language === "hi" ? "Hindi" : language === "en" ? "English Dub" : "Japanese";
      const label = isMovie ? post.title : post.title + " S" + s + " E" + e;
      if (entry.GD) {
        jobs.push(ag48Drive(entry.GD).then(r => r && {
          name: "AG48 Anime | G-Drive " + (ag48Quality(r.fileName) ? ag48Quality(r.fileName) + " " : "") + "[" + audio + "]",
          title: (r.fileName || label) + (r.bytes ? "\n" + ag48Size(r.bytes) : ""),
          url: r.url,
          quality: ag48Quality(r.fileName) || "HD",
          language,
          type: "url",
          headers: { "User-Agent": AG48_UA }
        }));
      }
      if (entry.ML) {
        jobs.push(ag48Vidmoly(entry.ML).then(r => r && {
          name: "AG48 Anime | Vidmoly " + (r.quality || "") + " [" + audio + "]",
          title: r.fileName || label,
          url: r.url,
          quality: r.quality || ag48Quality(r.fileName) || "720p",
          language,
          type: "hls",
          headers: r.headers,
          subtitles: r.subtitles
        }));
      }
    });
    // File names are independent evidence: drop an upload whose SxxEyy names another episode.
    const fileMatches = st => {
      if (isMovie) return true;
      const m = String(st.title || "").match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
      return !m || (Number(m[1]) === s && Number(m[2]) === e);
    };
    const streams = (await Promise.all(jobs.map(j => j.catch(() => null)))).filter(st => st && fileMatches(st));
    const seen = {};
    return streams.filter(st => (seen[st.url] ? false : (seen[st.url] = true)));
  } catch (err) {
    console.error("[AG48] " + (err && err.message || err));
    return [];
  }
}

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
