// Anime Dub Hindi (animedubhindi.link + new.adhlinks.com) - official Hindi / multi-audio dubs of anime,
// Shinchan and Doraemon, released as "[AnimeDubHindi] Show S02E03 720p ... Multi Audio ESub.mkv". Morrow provider, 2026-12.
// Catalog: WordPress REST (wp-json/wp/v2/posts?search=), one post per season ("... Season 02 Hindi, Tamil ...
//   (Multi Audio) ... Episodes Download") -> "Download / Watch" -> new.adhlinks.com/episode/{slug}/ with
//   "Episode: 03" blocks and per-quality host buttons.
// Only the direct host buttons are used: HubCloud (-> 10Gbps googleusercontent / pixeldrain / FSL) and
// GDFlix (-> "Instant DL" googleusercontent). The MEGA/"Multi" buttons go through /redirect.php to an ad
// shortener (exe.io) and GDTot needs a login, so those are skipped by design.
// Season numbers are TMDB-style; HubCloud/GDFlix file names (SxxEyy) are checked against the request.
const ADH_SITE = 'https://www.animedubhindi.link';
const ADH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ADH_TMDB_KEY = '439c478a771f35c05022f9feabcca01c';

async function adhFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 10000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function adhText(url, referer, ms) {
  const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Referer: referer || ADH_SITE + '/' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
async function adhJson(url, ms) {
  const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Accept: 'application/json' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function adhDecode(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
// Loose key: accents dropped, "the movie" dropped, long vowels folded, punctuation removed.
function adhKey(s) {
  return adhDecode(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\bthe movie\b|\bmovie\b/g, ' ').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '')
    .replace(/ou/g, 'o').replace(/uu/g, 'u').replace(/oo/g, 'o');
}

// ---- request ------------------------------------------------------------------------------
async function adhTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const movie = mediaType === 'movie' || (season == null && episode == null && !ctx.animeSeason);
  const primary = [], aliases = [];
  if (ctx.animeTitle) primary.push(String(ctx.animeTitle));
  try { const a = JSON.parse(ctx.animeTitleAliases || '[]'); if (Array.isArray(a)) aliases.push(...a.filter(x => typeof x === 'string')); } catch (_) {}
  let year = 0;
  const id = String(tmdbId || '').replace(/^tmdb:/, '');
  if (/^\d+$/.test(id)) {
    try {
      const key = globalThis.TMDB_API_KEY || ADH_TMDB_KEY;
      const j = await adhJson('https://api.themoviedb.org/3/' + (movie ? 'movie' : 'tv') + '/' + id + '?api_key=' + key, 8000);
      for (const t of [j.name, j.title, j.original_name, j.original_title]) if (t) primary.unshift(t);
      year = Number(String(j.release_date || j.first_air_date || '').slice(0, 4)) || 0;
    } catch (_) {}
  }
  // AniList alias lists can name sequels ("Naruto: Shippuden" under Naruto), so aliases are only a fallback tier.
  const queries = [];
  const rootsOf = list => {
    const roots = [];
    const add = t => { const k = adhKey(t); if (k.length >= 2 && !roots.includes(k)) roots.push(k); };
    for (const t of list) {
      if (!/[a-z]/i.test(t)) continue;
      const base = t.replace(/\s*\((?:19|20)\d{2}\)\s*$/, '').replace(/\s+(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+)$/i, '').trim();
      add(t); add(base);
      const head = base.split(/\s*[:\-–]\s+/)[0];
      if (!movie) add(head);
      for (const q of [head, base]) if (q && !queries.includes(q)) queries.push(q);
    }
    return roots;
  };
  const roots = rootsOf(primary), aliasRoots = rootsOf(aliases).filter(r => !roots.includes(r));
  if (!roots.length && !aliasRoots.length) return null;
  return {
    movie, year, roots, aliasRoots,
    queries: queries.slice(0, 3),
    season: movie ? 0 : Number(ctx.animeSeason || season || 1),
    episode: movie ? 0 : Number(ctx.animeSeasonEpisode || episode || 1),
    absolute: movie ? 0 : Number(ctx.animeEpisodeAbsolute || 0)
  };
}

// "Demon Slayer: Kimetsu no Yaiba Season 02 Hindi, English ... Episodes Download" -> { keys, from, to, movie }
function adhParsePost(title) {
  const t = adhDecode(title);
  const sm = t.match(/\bSeason\s*0*(\d+)(?:\s*-\s*0*(\d+))?\b/i);
  const cut = t.search(/\s+(?:in\s+)?(?:official\s+)?(?:hindi|multi\s*audio|dual\s*audio)\b|\s+\[|\s+\((?:19|20)\d{2}\)|\s+(?:19|20)\d{2}\s+bluray|\s+bluray\b|\s+download\b/i);
  let name = sm ? t.slice(0, sm.index) : cut > 0 ? t.slice(0, cut) : t;
  name = name.replace(/^download\s+/i, '').replace(/\s*[:\-–]\s*$/, '').trim();
  const year = Number((t.match(/\((?:\d{4}\)\s*\()?((?:19|20)\d{2})\)/) || t.match(/\b((?:19|20)\d{2})\s+bluray/i) || [])[1]) || 0;
  const episodes = /\bepisodes?\b/i.test(t) || !!sm;
  const movie = !episodes && (/\bmovie\b/i.test(t) || !!year);
  const keys = [adhKey(name)];
  const head = name.split(/\s*[:\-–]\s+/)[0];
  if (head !== name) keys.push(adhKey(head));
  return { keys, from: sm ? Number(sm[1]) : 1, to: sm ? Number(sm[2] || sm[1]) : 1, movie, year };
}

async function adhFindPosts(target) {
  const seen = new Set(), hits = [];
  const lists = await Promise.all(target.queries.map(q =>
    adhJson(ADH_SITE + '/wp-json/wp/v2/posts?search=' + encodeURIComponent(q) + '&per_page=50&_fields=id,link,title', 9000).catch(() => [])));
  for (const list of lists) for (const p of Array.isArray(list) ? list : []) {
    if (!p || !p.link || seen.has(p.link)) continue;
    seen.add(p.link);
    const info = adhParsePost(p.title && p.title.rendered);
    if (target.movie !== info.movie) continue;
    // A movie post's full name must match; a series post may match on the part before a colon.
    const keys = target.movie ? info.keys.slice(0, 1) : info.keys;
    const tier = keys.some(k => target.roots.includes(k)) ? 0 : keys.some(k => target.aliasRoots.includes(k)) ? 1 : -1;
    if (tier < 0) continue;
    if (!target.movie && (target.season < info.from || target.season > info.to)) continue;
    if (target.movie && target.year && info.year && Math.abs(target.year - info.year) > 1) continue;
    hits.push({ tier, exact: info.keys[0] === target.roots[0], link: p.link, title: adhDecode(p.title.rendered) });
  }
  if (!hits.length) return [];
  const best = Math.min(...hits.map(h => h.tier));
  return hits.filter(h => h.tier === best).sort((a, b) => Number(b.exact) - Number(a.exact)).slice(0, 2);
}

// ---- links page (new.adhlinks.com) ---------------------------------------------------------
// Returns [{ quality, hub, gdf }] for the requested episode (or for the movie).
function adhEpisodeHosts(html, target) {
  let block = html;
  if (!target.movie) {
    // "Episode: 03" headings (h2 or h4 depending on the page); the block runs to the next episode heading.
    const heads = [...html.matchAll(/<h[1-6][^>]*>(?:\s*<[^>]+>)*\s*Episode\s*:?\s*0*(\d+)\s*(?:\[\s*\d+\s*\]\s*)?(?:<[^>]+>\s*)*<\/h[1-6]>/gi)];
    block = '';
    heads.forEach((h, i) => {
      if (block || Number(h[1]) !== target.episode) return;
      block = html.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : undefined);
    });
    if (!block) return [];
  }
  const out = [];
  let current = null;
  const re = /\[?\b(2160|1080|720|480|360)p\b|href="(https?:\/\/[^"]+)"/gi;
  for (const m of block.matchAll(re)) {
    if (m[1]) { current = { quality: m[1] + 'p', hub: null, gdf: null }; out.push(current); continue; }
    if (!current) { current = { quality: 'Auto', hub: null, gdf: null }; out.push(current); }
    const href = m[2].replace(/&amp;/g, '&');
    if (!current.hub && /hubcloud\.[a-z]+\/(?:drive|video)\/[A-Za-z0-9_-]+/i.test(href)) current.hub = href;
    else if (!current.gdf && /gdflix\.[a-z]+\/file\/[A-Za-z0-9]+/i.test(href)) current.gdf = href;
  }
  return out.filter(x => x.hub || x.gdf);
}

// ---- HubCloud / GDFlix ---------------------------------------------------------------------
function adhNameOk(name, target) {
  // A film request answered by a series episode ("Chainsaw Man S01E01" for the Reze Arc film) is the wrong video.
  if (target.movie) return !/\bS\d{1,2}\s*E\d{1,4}\b/i.test(String(name || ''));
  if (!name) return true;
  const m = String(name).match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
  // Long shows use absolute numbers inside a season pack ("Naruto Shippuden S16E349").
  if (m) return Number(m[1]) === target.season && (Number(m[2]) === target.episode || Number(m[2]) === target.absolute);
  const e = String(name).match(/\b(?:E|EP|Episode\s*)0*(\d{1,4})\b/i);
  return !e || Number(e[1]) === target.episode || Number(e[1]) === target.absolute;
}
function adhDirect(url) {
  try { return /\.workers\.dev$|\.r2\.cloudflarestorage\.com$|googleusercontent\.com$/i.test(new URL(url).hostname); } catch (_) { return false; }
}
function adhGoogle(url) {
  try { return /(^|\.)googleusercontent\.com$/i.test(new URL(url).hostname); } catch (_) { return false; }
}
// Can the player seek in this file? 'seek' = a Range read past the first MB answers 206, 'noseek' = the whole
// file comes back instead (Google video-downloads does that), 'dead' = refused / not media, 'unknown' = no answer.
// HEAD first so a server that ignores Range is never asked for the whole file; R2/worker links refuse HEAD (403)
// but serve ranges, so only a 404/410 HEAD counts as dead.
async function adhSeekCheck(url) {
  const media = r => !/text\/|json|html/i.test(r.headers.get('content-type') || '');
  const get = range => adhFetch(url, { headers: { 'User-Agent': ADH_UA, Range: range } }, 4000);
  let headRanges = false;
  try {
    const h = await adhFetch(url, { method: 'HEAD', headers: { 'User-Agent': ADH_UA } }, 4000);
    if (h.status === 404 || h.status === 410) return 'dead';
    if (h.status >= 200 && h.status < 300) {
      if (!media(h)) return 'dead';
      if (!/bytes/i.test(h.headers.get('accept-ranges') || '')) return 'noseek';
      headRanges = true;
    }
  } catch (_) {}
  try {
    const r = await get('bytes=1048576-1048577');
    if (r.status === 200) return media(r) ? 'noseek' : 'dead';
    if (r.status !== 206) return r.status >= 400 && r.status !== 429 ? 'dead' : 'unknown';
    if (!media(r)) return 'dead';
    // Some HubCloud "Download File" workers refuse HEAD and every request over ~2-4 MB (403), including the
    // open-ended 'bytes=N-' a player sends, so they cannot play at all. A host that refused HEAD (other than
    // R2/Pixeldrain, which never cap) must also serve a 6 MB slice.
    if (headRanges || /(^|\.)(r2\.cloudflarestorage\.com|r2\.dev|pixeldrain\.[a-z]+)$/i.test(new URL(url).hostname)) return 'seek';
    const span = await get('bytes=1048576-7340031');
    return span.status === 206 ? 'seek' : span.status >= 400 ? 'dead' : 'unknown';
  } catch (_) { return 'unknown'; }
}
// Pixeldrain / FSL link -> {url, server, seek} unless it is dead.
async function adhSeekable(url, server) {
  if (!url) return null;
  const seek = await adhSeekCheck(url);
  return seek === 'dead' ? null : { url, server, seek };
}
async function adhRedirectLink(url, referer, wantParam) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const r = await adhFetch(current, { redirect: 'manual', headers: { 'User-Agent': ADH_UA, Referer: referer } }, 12000);
    const loc = r.headers && r.headers.get && r.headers.get('location');
    if (!loc) break;
    current = new URL(loc, current).href;
    let link = '';
    try { const u = new URL(current); link = u.searchParams.get(wantParam) || u.searchParams.get('link') || u.searchParams.get('url') || ''; } catch (_) {}
    if (link && /googleusercontent\.com/i.test(link)) return link;
    if (/googleusercontent\.com/i.test(new URL(current).hostname)) return current;
  }
  return null;
}
async function adhPixeldrain(url) {
  const id = (url.match(/pixeldrain\.[a-z]+\/(?:u|api\/file)\/([A-Za-z0-9]+)/i) || [])[1];
  if (!id) return null;
  try {
    const info = await adhJson('https://pixeldrain.dev/api/file/' + id + '/info', 6000);
    return info && info.success !== false && info.size ? 'https://pixeldrain.dev/api/file/' + id + '?download' : null;
  } catch (_) { return null; }
}
async function adhHubCloud(url, target) {
  let html = await adhText(url, 'https://new.adhlinks.com/');
  const next = (html.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/) || html.match(/href="(https?:\/\/[^"]+\/hubcloud\.php\?[^"]+)"/) || [])[1];
  if (next) html = await adhText(new URL(next.replace(/&amp;/g, '&'), url).href, url);
  const name = adhDecode((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (!adhNameOk(name, target)) return [];
  const size = adhDecode((html.match(/id="size"[^>]*>([^<]+)/i) || [])[1] || '');
  const jobs = [];
  for (const m of html.matchAll(/href="(https?:\/\/[^"]+)"/gi)) {
    const h = m[1].replace(/&amp;/g, '&');
    let host = ''; try { host = new URL(h).hostname; } catch (_) { continue; }
    if (/hubcloud\.[a-z]+$/i.test(host) && /^(?:pixel|gpdl|fsl|10gbps)/i.test(host)) jobs.push(adhRedirectLink(h, 'https://hubcloud.mov/', 'link').then(u => u && { url: u, server: 'HubCloud 10Gbps', seek: 'noseek' }).catch(() => null));
    else if (/pixeldrain\./i.test(host)) jobs.push(adhPixeldrain(h).then(u => adhSeekable(u, 'HubCloud Pixeldrain')));
    else if (adhDirect(h)) { const u = /\s/.test(h) ? encodeURI(h) : h; jobs.push(adhSeekable(u, 'HubCloud FSL')); }
  }
  return (await Promise.all(jobs)).filter(Boolean).map(f => Object.assign(f, { name, size }));
}
async function adhGdflix(url, target) {
  const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Referer: 'https://new.adhlinks.com/' } }, 10000);
  if (!r.ok) return [];
  const page = r.url || url, html = await r.text();
  const name = adhDecode((html.match(/Name\s*:\s*([^<]+)</i) || [])[1] || '');
  if (!adhNameOk(name, target)) return [];
  const size = ((html.match(/Size\s*:\s*([\d.]+\s*[KMGT]i?B)/i) || [])[1] || '').trim();
  const jobs = [];
  for (const m of html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = adhDecode(m[2]).toLowerCase();
    const href = new URL(m[1].replace(/&amp;/g, '&'), page).href;
    if (/instant\s*(?:dl|download)/.test(text)) jobs.push(adhRedirectLink(href, page, 'url').then(u => u && { url: u, server: 'GDFlix Instant', seek: 'noseek' }).catch(() => null));
    else if (/pixeldrain\./i.test(href)) jobs.push(adhPixeldrain(href).then(u => adhSeekable(u, 'GDFlix Pixeldrain')));
  }
  return (await Promise.all(jobs)).filter(Boolean).map(f => Object.assign(f, { name, size }));
}

// ---- main ---------------------------------------------------------------------------------
async function adhPostStreams(post, target) {
  const html = await adhText(post.link, ADH_SITE + '/');
  const pages = [];
  for (const m of html.matchAll(/href="(https?:\/\/[a-z0-9.]*adhlinks\.[a-z]+\/(?:episode|movie)\/[^"]+)"/gi)) if (!pages.includes(m[1])) pages.push(m[1]);
  const hosts = [];
  for (const page of pages.slice(0, 2)) {
    try {
      for (const h of adhEpisodeHosts(await adhText(page, post.link), target)) hosts.push(h);
    } catch (_) {}
    if (hosts.length) break;
  }
  // Best two qualities; GDFlix is resolved only for the best one (its Instant links are generated per request).
  const rank = q => ({ '2160p': 0, '1080p': 1, '720p': 2, Auto: 3, '480p': 4, '360p': 5 })[q] ?? 6;
  const picked = hosts.sort((a, b) => rank(a.quality) - rank(b.quality)).slice(0, 2);
  const jobs = [];
  picked.forEach((h, i) => {
    if (h.hub) jobs.push(adhHubCloud(h.hub, target).then(l => l.map(x => Object.assign(x, { quality: h.quality }))).catch(() => []));
    if (h.gdf && (i === 0 || !h.hub)) jobs.push(adhGdflix(h.gdf, target).then(l => l.map(x => Object.assign(x, { quality: h.quality }))).catch(() => []));
  });
  const found = (await Promise.all(jobs)).flat();
  // Seekable servers (FSL/R2, Pixeldrain: byte ranges) first, Google files (10Gbps, GDFlix Instant: no ranges,
  // so no seeking) last; a Google copy is dropped when the same file (same name) has a server that seeks.
  const fileKey = s => String(s.name || s.quality || '').toLowerCase();
  const seekFiles = new Set(found.filter(s => s.seek === 'seek').map(fileKey));
  const tier = s => s.seek === 'seek' ? 0 : adhGoogle(s.url) || s.seek === 'noseek' ? 2 : 1;
  const ordered = found
    .filter(s => !(adhGoogle(s.url) && seekFiles.has(fileKey(s))))
    .map((s, i) => ({ s, i }))
    .sort((a, b) => tier(a.s) - tier(b.s) || a.i - b.i)
    .map(x => x.s);
  const show = post.title.replace(/\s+(?:in\s+)?(?:official\s+)?hindi\b[\s\S]*$/i, '').trim();
  return ordered.map(s => ({
    name: 'AnimeDubHindi | ' + s.server + ' [Hindi]',
    title: (s.name || (show + (target.movie ? '' : ' · E' + target.episode))) + (s.size ? ' · ' + s.size : '') + ' · Multi Audio',
    url: s.url,
    quality: s.quality,
    type: /\.mkv\b/i.test(s.name) ? 'mkv' : 'mp4',
    language: 'hi',
    headers: { 'User-Agent': ADH_UA },
    subtitles: [],
    behaviorHints: tier(s) === 2 ? { seekable: false } : undefined
  }));
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const target = await adhTarget(tmdbId, mediaType, season, episode);
    if (!target || (!target.movie && !(target.episode >= 1))) return [];
    const posts = await adhFindPosts(target);
    if (!posts.length) return [];
    for (const post of posts) {
      const out = await adhPostStreams(post, target).catch(() => []);
      if (out.length) {
        const seen = new Set();
        return out.filter(s => !seen.has(s.url) && seen.add(s.url));
      }
    }
    return [];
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
