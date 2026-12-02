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
  if (target.movie || !name) return true;
  const m = String(name).match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
  // Long shows use absolute numbers inside a season pack ("Naruto Shippuden S16E349").
  if (m) return Number(m[1]) === target.season && (Number(m[2]) === target.episode || Number(m[2]) === target.absolute);
  const e = String(name).match(/\b(?:E|EP|Episode\s*)0*(\d{1,4})\b/i);
  return !e || Number(e[1]) === target.episode || Number(e[1]) === target.absolute;
}
function adhDirect(url) {
  try { return /\.workers\.dev$|\.r2\.cloudflarestorage\.com$|googleusercontent\.com$/i.test(new URL(url).hostname); } catch (_) { return false; }
}
async function adhBytesOk(url) {
  try {
    const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Range: 'bytes=0-1' } }, 7000);
    return (r.status === 200 || r.status === 206) && !/text\/|json/i.test(r.headers.get('content-type') || '');
  } catch (_) { return false; }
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
    if (/hubcloud\.[a-z]+$/i.test(host) && /^(?:pixel|gpdl|fsl|10gbps)/i.test(host)) jobs.push(adhRedirectLink(h, 'https://hubcloud.mov/', 'link').then(u => u && { url: u, server: 'HubCloud 10Gbps' }).catch(() => null));
    else if (/pixeldrain\./i.test(host)) jobs.push(adhPixeldrain(h).then(u => u && { url: u, server: 'HubCloud Pixeldrain' }));
    else if (adhDirect(h)) { const u = /\s/.test(h) ? encodeURI(h) : h; jobs.push(adhBytesOk(u).then(ok => ok && { url: u, server: 'HubCloud FSL' })); }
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
    if (/instant\s*(?:dl|download)/.test(text)) jobs.push(adhRedirectLink(href, page, 'url').then(u => u && { url: u, server: 'GDFlix Instant' }).catch(() => null));
    else if (/pixeldrain\./i.test(href)) jobs.push(adhPixeldrain(href).then(u => u && { url: u, server: 'GDFlix Pixeldrain' }));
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
  const show = post.title.replace(/\s+(?:in\s+)?(?:official\s+)?hindi\b[\s\S]*$/i, '').trim();
  return found.map(s => ({
    name: 'AnimeDubHindi | ' + s.server + ' [Hindi]',
    title: (s.name || (show + (target.movie ? '' : ' · E' + target.episode))) + (s.size ? ' · ' + s.size : '') + ' · Multi Audio',
    url: s.url,
    quality: s.quality,
    type: /\.mkv\b/i.test(s.name) ? 'mkv' : 'mp4',
    language: 'hi',
    headers: { 'User-Agent': ADH_UA },
    subtitles: []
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
