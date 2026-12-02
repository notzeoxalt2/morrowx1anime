// GokuHD (gokuhd.my) - Hindi-dubbed anime series and films (WordPress). Morrow anime provider, 2026-12.
// Posts are found through the site's post-sitemaps (on-site search is WAF-blocked). A post groups
// downloads under headings such as "Download Jujutsu Kaisen S01 {Hindi-English-Japanese} 720p x264" or
// "Naruto: Shippuden [Season 18] {Hindi + English + Japanese} 1080p", each followed by nexdrive.beer
// pages. A nexdrive page lists "Episodes: N:-" markers, each followed by a fastdl.beer/embed?download=ID
// link whose page holds `reurl = ".../dl.php?link=<video-downloads.googleusercontent.com ...>"`, a direct
// MKV/MP4 file (G-Direct). Site seasons follow TMDB seasons, so the TMDB season/episode from the media
// context is used when present; otherwise the AniList entry title gives the season ("Season 2") and
// the entry episode is used. Combined files ("Episodes: 04-6") are skipped.
const GKH_SITE = 'https://gokuhd.my';
const GKH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let gkhPostsCache = null;

function gkhLog(m) { try { console.log('[GokuHD] ' + m); } catch (_) {} }

async function gkhText(url, referer, ms) {
  let timer;
  try {
    const res = await Promise.race([
      fetch(url, { timeoutMs: ms || 7000, headers: { 'User-Agent': GKH_UA, Referer: referer || GKH_SITE + '/' } }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), (ms || 7000) + 300); })
    ]);
    if (!res || !res.ok) return '';
    return await res.text();
  } catch (_) { return ''; } finally { clearTimeout(timer); }
}

function gkhDecode(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}
function gkhStrip(s) { return gkhDecode(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function gkhNorm(s) {
  return gkhDecode(String(s || '')).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function gkhLoose(s) { return gkhNorm(s).replace(/\bthe movie\b/g, ' ').replace(/^the /, '').replace(/\s+/g, ' ').trim(); }

// Slug -> { core title, series? }.  "jujutsu-kaisen-season-1-3-hindi-dubbed-..." -> "jujutsu kaisen", series.
function gkhSlugInfo(slug) {
  const s = String(slug || '').toLowerCase();
  const series = /-season(?:-|$)/.test(s);
  const core = s.replace(/-(?:season|(?:19|20)\d\d|hindi|hind|english|japanese|tamil|telugu|dual|multi|web-dl|webdl|web|blu-ray|bluray|hdrip|dubbed|uncut|complete|\d{3,4}p|netflix|crunchyroll)(?:-.*)?$/, '');
  return { core: gkhNorm(core.replace(/-/g, ' ')), series };
}

async function gkhPosts() {
  if (gkhPostsCache && Date.now() - gkhPostsCache.at < 30 * 60 * 1000) return gkhPostsCache.list;
  const maps = [1, 2, 3, 4].map((i) => GKH_SITE + '/post-sitemap' + i + '.xml');
  const pages = await Promise.all(maps.map((u) => gkhText(u, GKH_SITE + '/', 7000)));
  const out = [], seen = {};
  for (const xml of pages) {
    const re = /<loc>(https:\/\/gokuhd\.my\/([a-z0-9-]{3,})\/)<\/loc>/gi;
    let m;
    while ((m = re.exec(xml)) !== null) {
      if (seen[m[1]]) continue;
      seen[m[1]] = 1;
      const info = gkhSlugInfo(m[2]);
      out.push({ url: m[1], slug: m[2], core: info.core, series: info.series });
    }
  }
  if (out.length) gkhPostsCache = { at: Date.now(), list: out };
  return out;
}

function gkhNames(ctx) {
  let list = [ctx.animeTitle];
  try { const a = JSON.parse(ctx.animeTitleAliases || '[]'); if (Array.isArray(a)) list = list.concat(a); } catch (_) {}
  // An alias that only adds words to the main title ("Naruto" -> "Naruto Shippuden") names a sequel.
  const main = gkhNorm(ctx.animeTitle);
  return list.filter((n, i) => n && (i === 0 || !main || gkhNorm(n).indexOf(main + ' ') !== 0));
}

// Season stated by an AniList entry title ("Jujutsu Kaisen Season 2", "2nd Season", "Part 2" is not a season).
function gkhTitleSeason(names) {
  for (const n of names) {
    const s = String(n);
    let m = s.match(/\bseason\s*(\d{1,2})\b/i) || s.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i) || s.match(/\bS(\d{1,2})\b/);
    if (m) return Number(m[1]);
  }
  return 0;
}
function gkhBaseTitle(s) {
  return gkhNorm(String(s || '').replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+)\b.*$/i, ''));
}

function gkhQuality(s) {
  const t = String(s || '').toLowerCase();
  if (/2160p|\b4k\b/.test(t)) return '2160p';
  if (/1080p/.test(t)) return '1080p';
  if (/720p/.test(t)) return '720p';
  if (/480p/.test(t)) return '480p';
  return '';
}
function gkhRank(q) { return { '2160p': 1, '1080p': 4, '720p': 3, '480p': 1 }[q] || 0; }

function gkhHeadings(html) {
  const out = [];
  // Walk headings and collect nexdrive links until the next quality heading.
  const parts = html.split(/(?=<h[2-6][^>]*>)/i);
  let cur = null;
  for (const p of parts) {
    const hm = p.match(/^<h[2-6][^>]*>([\s\S]*?)<\/h[2-6]>/i);
    if (hm) {
      const label = gkhStrip(hm[1]);
      if (/\d{3,4}p/i.test(label) && /\{|\[|season|s\d/i.test(label)) { cur = { label, nex: [] }; out.push(cur); }
    }
    if (!cur) continue;
    const nre = /href="(https:\/\/nexdrive\.[a-z]+\/[^"#?]+)"/gi;
    let n;
    while ((n = nre.exec(p)) !== null) { const u = gkhDecode(n[1]); if (cur.nex.indexOf(u) < 0) cur.nex.push(u); }
  }
  return out.filter((h) => h.nex.length);
}

function gkhHeadingSeason(label) {
  const m = label.match(/\bS(\d{1,2})(?:E\d+)?\b/i) || label.match(/\bseason\s*(\d{1,2})\b/i);
  return m ? Number(m[1]) : 0;
}

// nexdrive page -> { title, eps: {n: [fastdl]}, single: [fastdl] } ; ranges are skipped.
function gkhNexEntries(html) {
  const title = gkhStrip((html.match(/entry-title"?[^>]*>([^<]*)/i) || [])[1] || '');
  const eps = {}, single = [];
  const re = /Episodes?\s*:?\s*(\d{1,4})(?:\s*[-–T]\s*(\d{1,4}))?\s*:-|href="(https:\/\/fastdl\.[a-z]+\/embed(?:\.php)?\?download=[^"]+)"/gi;
  let m, cur = null, any = false;
  while ((m = re.exec(html)) !== null) {
    if (m[1]) { any = true; cur = m[2] ? -1 : Number(m[1]); continue; }
    const u = gkhDecode(m[3]);
    if (!any) { single.push(u); continue; }
    if (cur > 0) { (eps[cur] = eps[cur] || []); if (eps[cur].indexOf(u) < 0) eps[cur].push(u); }
  }
  return { title, eps, single };
}

async function gkhFastdl(url) {
  const html = await gkhText(url, 'https://nexdrive.beer/', 6000);
  if (!html) return '';
  const m = html.match(/reurl\s*=\s*"https?:\/\/[^"]*?[?&]link=(https?:\/\/[^"&]+)"/i) ||
    html.match(/(https?:\/\/video-downloads\.googleusercontent\.com\/[^"'\\ ]+)/i);
  if (!m) return '';
  let u = m[1];
  try { u = decodeURIComponent(u); } catch (_) {}
  return /^https?:\/\//.test(u) ? u : '';
}

async function gkhFileInfo(url) {
  let timer;
  try {
    const res = await Promise.race([
      // HEAD: the Google file host ignores Range and would send the whole file.
      fetch(url, { method: 'HEAD', timeoutMs: 4000, headers: { 'User-Agent': GKH_UA } }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('t')), 4300); })
    ]);
    if (!res || res.status !== 200) return null;
    const type = res.headers.get('content-type') || '';
    if (/text\/|json|html/i.test(type)) return null;
    const disp = res.headers.get('content-disposition') || '';
    const name = gkhDecode((disp.match(/filename="?([^";]+)/i) || [])[1] || '');
    const size = Number(((res.headers.get('content-range') || '').split('/')[1]) || res.headers.get('content-length') || 0);
    return { name, size };
  } catch (_) { return null; } finally { clearTimeout(timer); }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  const started = Date.now();
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const movie = mediaType === 'movie' || String(ctx.animeFormat || '').toUpperCase() === 'MOVIE';
    const names = gkhNames(ctx);
    if (!names.length) return [];
    let wantSeason = 0, wantEp = 0;
    if (!movie) {
      const ts = Number(ctx.animeSeason) || 0, te = Number(ctx.animeSeasonEpisode) || 0;
      if (ts > 0 && te > 0) { wantSeason = ts; wantEp = te; }
      else { wantSeason = gkhTitleSeason(names) || Number(season) || 1; wantEp = Number(ctx.animeEpisode || episode) || 1; }
    }
    gkhLog('ctx season=' + ctx.animeSeason + ' seasonEp=' + ctx.animeSeasonEpisode + ' ep=' + ctx.animeEpisode + ' -> S' + wantSeason + 'E' + wantEp + (movie ? ' movie' : ''));
    const posts = await gkhPosts();
    const keys = {};
    for (const n of names) {
      const a = movie ? gkhLoose(n) : gkhBaseTitle(n);
      if (a) keys[a] = 1;
      if (!movie) { const b = gkhNorm(n); if (b) keys[b] = 1; }
    }
    const matches = posts.filter((p) => p.series === !movie && keys[movie ? gkhLoose(p.core) : p.core]);
    if (!matches.length) { gkhLog('no post for ' + Object.keys(keys).join(' / ')); return []; }
    gkhLog('keys ' + Object.keys(keys).join(' / ')); gkhLog('posts ' + matches.map((p) => p.slug).join(', '));
    const pages = await Promise.all(matches.slice(0, 3).map((p) => gkhText(p.url, GKH_SITE + '/', 7000).then((h) => ({ p, h }))));
    let heads = [];
    for (const { p, h } of pages) {
      if (!h) continue;
      for (const hd of gkhHeadings(h)) {
        hd.post = p.url;
        hd.season = gkhHeadingSeason(hd.label);
        hd.quality = gkhQuality(hd.label);
        heads.push(hd);
      }
    }
    if (!movie) {
      const exact = heads.filter((h) => h.season === wantSeason);
      // A post without season numbers in its headings is a single season.
      heads = exact.length ? exact : (wantSeason === 1 && heads.every((h) => !h.season) ? heads : []);
    }
    heads.sort((a, b) => gkhRank(b.quality) - gkhRank(a.quality));
    heads = heads.slice(0, 2);
    if (!heads.length) { gkhLog('no heading for S' + wantSeason); return []; }
    // Each heading: all its nexdrive pages (single episodes, later additions, batch pages).
    const jobs = [];
    for (const h of heads) for (const nx of h.nex.slice(0, 4)) jobs.push(gkhText(nx, h.post, 7000).then((html) => ({ h, html })));
    const nexPages = await Promise.all(jobs);
    const cands = [];
    const byHead = new Map();
    for (const { h, html } of nexPages) {
      if (!html) continue;
      const e = gkhNexEntries(html);
      if (!byHead.has(h)) byHead.set(h, []);
      byHead.get(h).push(e);
    }
    for (const [h, entries] of byHead) {
      let siteEp = wantEp;
      if (!movie) {
        // Long shows number a season's files by absolute episode (Shippuden S18 starts at 373):
        // the season's first file is then the lowest number on the heading's pages.
        const nums = [].concat.apply([], entries.map((e) => Object.keys(e.eps).map(Number)));
        const min = nums.length ? Math.min.apply(null, nums) : 0;
        if (!nums.includes(wantEp) && min > 1) siteEp = min + wantEp - 1;
      }
      for (const e of entries) {
        const links = movie ? e.single.concat(e.eps[1] || []) : (e.eps[siteEp] || []);
        for (const u of links.slice(0, 2)) if (!cands.some((c) => c.fd === u)) cands.push({ fd: u, h, title: e.title, siteEp });
      }
    }
    if (!cands.length) { gkhLog('no episode link'); return []; }
    const resolved = await Promise.all(cands.slice(0, 4).map(async (c) => {
      const url = await gkhFastdl(c.fd);
      if (!url) return null;
      const info = await gkhFileInfo(url);
      if (!info) return null;
      // The file name states the episode: reject a different one or a multi-episode file.
      if (!movie && info.name) {
        const em = info.name.match(/S(\d{1,2})E(\d{1,4})(?:\s*[-T]\s*E?\d+)?/i) || info.name.match(/()(?:^|[^A-Za-z0-9])E(\d{1,4})(?![0-9])(?:\s*[-T]\s*E?\d+)?/);
        if (em && (/E\d+\s*[-T]\s*E?\d+/i.test(em[0]) || (Number(em[2]) !== wantEp && Number(em[2]) !== c.siteEp))) return null;
      }
      return Object.assign({ url }, c, info);
    }));
    const out = [], sizes = {};
    for (const r of resolved) {
      if (!r || (r.size && sizes[r.size])) continue;
      if (r.size) sizes[r.size] = 1;
      const label = r.h.label.replace(/^Download\s+/i, '');
      const hindi = /hindi/i.test(label + ' ' + r.name + ' ' + r.title);
      const quality = gkhQuality(r.name) || r.h.quality || 'Auto';
      const multi = /\{[^}]*-[^}]*\}|\+|multi/i.test(label);
      const size = r.size ? (r.size >= 1073741824 ? (r.size / 1073741824).toFixed(2) + ' GB' : Math.round(r.size / 1048576) + ' MB') : '';
      out.push({
        name: 'GokuHD | G-Direct' + (hindi ? '' : ' [Dub]') + ' · ' + quality,
        title: [(multi ? 'Multi-Audio · ' : '') + (r.name || label), movie || /S\d+E\d+/i.test(r.name) ? '' : 'S' + String(wantSeason).padStart(2, '0') + 'E' + String(wantEp).padStart(2, '0'), size].filter(Boolean).join(' · '),
        url: r.url,
        quality,
        type: 'mp4',
        language: hindi ? 'hi' : (/english/i.test(label) ? 'en' : 'hi'),
        headers: { 'User-Agent': GKH_UA },
        subtitles: [],
        provider: 'GokuHD'
      });
    }
    gkhLog(out.length + ' streams in ' + (Date.now() - started) + ' ms');
    return out;
  } catch (e) { gkhLog('error ' + (e && e.message)); return []; }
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
