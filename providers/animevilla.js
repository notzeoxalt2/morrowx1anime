// AnimeVilla (animevilla.org, a.k.a. HindiDubbed4u / hindidubbedanime.com) - Hindi-dubbed anime, movies and
// Doraemon films. Morrow provider, 2026-12.
// Catalog: WordPress REST (wp-json/wp/v2/anime?search=) - one post per TMDB-style season
//   ("Jujutsu Kaisen Season 2 Hindi Dubbed (23) ..."), movies as "<Title> Movie Hindi Dubbed (2021)".
// Season page -> hsalinks.in range pages ("s2-jujutsu-kaisen-1-8-hd", optional 720p/1080p) ->
//   "Episode N" -> hubcloud.mov/drive/{id} -> gamerxyt.com/hubcloud.php -> 10Gbps (pixel.hubcloud.*)
//   redirect chain -> video-downloads.googleusercontent.com MKV (Hindi audio track + embedded subs).
// Some titles also have a /watch/ post with the site's own multi-audio HLS (stream.sweetberries.eu.org).
// File names ("S1E01 - 1080p - Death Note - HindiDubbed4u.In.mkv") are checked against the request.
const AV_SITE = 'https://animevilla.org';
const AV_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AV_TMDB_KEY = '439c478a771f35c05022f9feabcca01c';

async function avFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 10000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function avText(url, referer, ms) {
  const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Referer: referer || AV_SITE + '/' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
async function avJson(url, ms) {
  const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Accept: 'application/json' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function avDecode(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
// Loose key: accents dropped, long vowels folded ("Shippuuden" == "Shippūden"), punctuation removed.
function avKey(s) {
  return avDecode(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '').replace(/ou/g, 'o').replace(/uu/g, 'u').replace(/oo/g, 'o');
}

// ---- request ------------------------------------------------------------------------------
async function avTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const movie = mediaType === 'movie' || (season == null && episode == null && !ctx.animeSeason);
  const primary = [], aliases = [];
  if (ctx.animeTitle) primary.push(String(ctx.animeTitle));
  try { const a = JSON.parse(ctx.animeTitleAliases || '[]'); if (Array.isArray(a)) aliases.push(...a.filter(x => typeof x === 'string')); } catch (_) {}
  const id = String(tmdbId || '').replace(/^tmdb:/, '');
  if (/^\d+$/.test(id)) {
    try {
      const key = globalThis.TMDB_API_KEY || AV_TMDB_KEY;
      const j = await avJson('https://api.themoviedb.org/3/' + (movie ? 'movie' : 'tv') + '/' + id + '?api_key=' + key, 8000);
      for (const t of [j.name, j.title, j.original_name, j.original_title]) if (t) primary.unshift(t);
    } catch (_) {}
  }
  // Root names: drop "Season 2" / "2nd Season" / ": Subtitle" so "Demon Slayer: Kimetsu no Yaiba" also matches "Demon Slayer".
  // AniList alias lists can name sequels ("Naruto: Shippuden" under Naruto), so aliases are only a fallback tier.
  const queries = [];
  const rootsOf = list => {
    const roots = [];
    const add = t => { const k = avKey(t); if (k.length >= 2 && !roots.includes(k)) roots.push(k); };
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
    movie,
    roots,
    aliasRoots,
    queries: queries.slice(0, 3),
    season: movie ? 0 : Number(ctx.animeSeason || season || 1),
    episode: movie ? 0 : Number(ctx.animeSeasonEpisode || episode || 1)
  };
}

// "Jujutsu Kaisen Season 2 Hindi Dubbed (23) Watch ..." -> { name, season, movie }
function avParsePost(title) {
  let t = avDecode(title).split(/\s+\|\|?\s+/)[0];
  t = t.replace(/\s+hindi\b[\s\S]*$/i, '').trim();
  const movie = /\bmovie\b|\bfilm\b/i.test(t);
  let season = 1;
  const sm = t.match(/\s+season\s*(\d+)\b/i) || t.match(/\s+(\d+)(?:st|nd|rd|th)\s+season\b/i);
  if (sm) { season = Number(sm[1]); t = t.replace(sm[0], ' '); }
  t = t.replace(/\b(?:the\s+)?movie\b/ig, ' ').replace(/\((?:19|20)\d{2}\)/g, ' ').replace(/\s+/g, ' ').trim();
  return { name: avKey(t), season, movie };
}

async function avFindPost(target) {
  const seen = new Set(), hits = [];
  const lists = await Promise.all(target.queries.map(q =>
    avJson(AV_SITE + '/wp-json/wp/v2/anime?search=' + encodeURIComponent(q) + '&per_page=40&_fields=id,link,title', 9000).catch(() => [])));
  for (const list of lists) for (const p of Array.isArray(list) ? list : []) {
    if (!p || !p.link || seen.has(p.link)) continue;
    seen.add(p.link);
    const info = avParsePost(p.title && p.title.rendered);
    const tier = target.roots.includes(info.name) ? 0 : target.aliasRoots.includes(info.name) ? 1 : -1;
    if (tier < 0) continue;
    if (target.movie !== info.movie) continue;
    if (!target.movie && info.season !== target.season) continue;
    hits.push({ tier, link: p.link, title: avDecode(p.title.rendered).split(/\s+\|\|?\s+/)[0] });
  }
  const best = Math.min(...hits.map(h => h.tier));
  return hits.filter(h => h.tier === best);
}

// ---- download page (hsalinks.in) -----------------------------------------------------------
// Download items: <div class="download-section-item-res"> S2 Episode 1-8 720p </div> ... <a href="hsalinks...">.
// The label's range is the episode range inside the post (absolute for long single-season shows); the
// "S2" prefix is preferred when it matches, and the HubCloud file name is checked afterwards anyway.
function avRanges(html, target) {
  const items = [];
  const re = /download-section-item-res[^>]*>([\s\S]*?)<\/div>[\s\S]*?href="(https?:\/\/(?:www\.)?hsalinks\.[a-z.]+\/[^"]+)"/gi;
  for (const m of html.matchAll(re)) {
    const label = avDecode(m[1]), url = m[2].replace(/&amp;/g, '&');
    if (items.some(x => x.url === url)) continue;
    const slug = url.replace(/\/+$/, '').split('/').pop();
    const quality = (label.match(/(480p|720p|1080p|2160p|4k)/i) || slug.match(/(?:^|-)(480p|720p|1080p|2160p)(?:-|$)/i) || [])[1] || '';
    const r = label.match(/episode\s*0*(\d+)\s*(?:-|to)\s*0*(\d+)/i) || slug.match(/-(\d+)-(\d+)-hd$/i);
    const single = label.match(/episode\s*0*(\d+)\s*$/i);
    const s = label.match(/^\s*S(\d+)/i) || slug.match(/^s(\d+)-/i);
    items.push({ url, quality, from: r ? Number(r[1]) : single ? Number(single[1]) : null, to: r ? Number(r[2]) : single ? Number(single[1]) : null, season: s ? Number(s[1]) : null });
  }
  let out = items;
  if (!target.movie) {
    out = items.filter(x => x.from == null || (target.episode >= x.from && target.episode <= x.to));
    const exact = out.filter(x => x.season === target.season);
    if (exact.length) out = exact;
  }
  // Prefer 1080p, then unlabelled, then lower.
  const rank = q => ({ '2160p': 0, '4k': 0, '1080p': 1, '': 2, '720p': 3, '480p': 4 })[q.toLowerCase()];
  return out.sort((a, b) => rank(a.quality) - rank(b.quality)).slice(0, target.movie ? 2 : 3);
}

async function avHubLinks(range, target, referer) {
  const html = await avText(range.url, referer);
  const links = [];
  if (target.movie) {
    for (const m of html.matchAll(/href="(https?:\/\/hubcloud\.[a-z]+\/(?:drive|video)\/[A-Za-z0-9_-]+)"/gi)) if (!links.includes(m[1])) links.push(m[1]);
    return links.slice(0, 4);
  }
  // "<h5> Episode 3 </h5> ... <a href=hubcloud>" blocks; the ZIP block is skipped.
  const blocks = html.split(/<h5[^>]*>/i).slice(1);
  for (const b of blocks) {
    const head = avDecode(b.split(/<\/h5>/i)[0]);
    const em = head.match(/^episode\s*0*(\d+)$/i);
    if (!em || Number(em[1]) !== target.episode) continue;
    for (const m of b.matchAll(/href="(https?:\/\/hubcloud\.[a-z]+\/(?:drive|video)\/[A-Za-z0-9_-]+)"/gi)) if (!links.includes(m[1])) links.push(m[1]);
  }
  return links.slice(0, 2);
}

// ---- HubCloud ------------------------------------------------------------------------------
function avDirect(url) {
  try { const h = new URL(url).hostname; return /\.workers\.dev$|\.r2\.dev$|\.r2\.cloudflarestorage\.com$|googleusercontent\.com$/i.test(h); } catch (_) { return false; }
}
async function avTenGbps(url) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const r = await avFetch(current, { redirect: 'manual', headers: { 'User-Agent': AV_UA, Referer: 'https://hubcloud.mov/' } }, 9000);
    const loc = r.headers && r.headers.get && r.headers.get('location');
    if (!loc) break;
    current = new URL(loc, current).href;
    let link = '';
    try { link = new URL(current).searchParams.get('link') || ''; } catch (_) {}
    if (link && /googleusercontent\.com/i.test(link)) return link;
    if (/googleusercontent\.com/i.test(new URL(current).hostname)) return current;
  }
  return null;
}
async function avPixeldrain(url) {
  const id = (url.match(/pixeldrain\.[a-z]+\/(?:u|api\/file)\/([A-Za-z0-9]+)/i) || [])[1];
  if (!id) return null;
  try {
    const info = await avJson('https://pixeldrain.dev/api/file/' + id + '/info', 6000);
    return info && info.success !== false && info.size ? 'https://pixeldrain.dev/api/file/' + id + '?download' : null;
  } catch (_) { return null; }
}
// Episode files are named "S1E03 - 1080p - Show - HindiDubbed4u.In.mkv".
function avNameOk(name, target) {
  if (target.movie) return true;
  const sn = String(name).match(/season\s*0*(\d+)/i);
  if (sn && Number(sn[1]) !== target.season) return false;
  const m = String(name).match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i) || String(name).match(/\bE(?:p(?:isode)?)?\s*0*(\d{1,4})\b/i);
  if (!m) return true;
  if (m.length === 3) return Number(m[1]) === target.season && Number(m[2]) === target.episode;
  return Number(m[1]) === target.episode;
}
async function avHubCloud(driveUrl, target) {
  let html = await avText(driveUrl, AV_SITE + '/');
  const next = (html.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/) || html.match(/href="(https?:\/\/[^"]+\/hubcloud\.php\?[^"]+)"/) || html.match(/id="download"[^>]*href="([^"]+)"/) || html.match(/href="([^"]+)"[^>]*id="download"/) || [])[1];
  let page = driveUrl;
  if (next) { page = new URL(next.replace(/&amp;/g, '&'), driveUrl).href; html = await avText(page, driveUrl); }
  const name = avDecode((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || (html.match(/class="card-header[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '');
  if (!avNameOk(name, target)) return [];
  const size = avDecode((html.match(/id="size"[^>]*>([^<]+)/i) || [])[1] || '');
  const quality = (name.match(/\b(2160p|1080p|720p|480p)\b/i) || [])[1] || 'Auto';
  const hrefs = [...html.matchAll(/href="(https?:\/\/[^"]+)"/gi)].map(m => m[1].replace(/&amp;/g, '&'));
  const jobs = [];
  for (const h of hrefs) {
    let host = ''; try { host = new URL(h).hostname; } catch (_) { continue; }
    if (/hubcloud\.[a-z]+$/i.test(host) && /^(?:pixel|gpdl|fsl|10gbps)/i.test(host)) jobs.push(avTenGbps(h).then(u => u && { url: u, server: '10Gbps' }).catch(() => null));
    else if (/pixeldrain\./i.test(host)) jobs.push(avPixeldrain(h).then(u => u && { url: u, server: 'Pixeldrain' }));
    // Direct worker/R2 links: some public r2.dev buckets answer 403, so keep only ones that serve bytes.
    else if (avDirect(h)) { const u = /\s/.test(h) ? encodeURI(h) : h; jobs.push(avMediaOk(u).then(ok => ok && { url: u, server: 'FSL' })); }
  }
  const found = (await Promise.all(jobs)).filter(Boolean);
  return found.map(f => ({ url: /\s/.test(f.url) ? encodeURI(f.url) : f.url, server: f.server, name, size, quality }));
}

// ---- site's own player (/watch/ posts) ------------------------------------------------------
function avB64(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return atob(s); }
async function avWatchStreams(target, postHtml, postUrl) {
  const watch = [];
  for (const m of postHtml.matchAll(/href="(https?:\/\/animevilla\.org\/watch\/[^"]+)"[^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
    const url = m[1], text = avDecode(m[2]);
    if (watch.includes(url)) continue;
    if (!target.movie) {
      const slugEp = (url.replace(/\/+$/, '').match(/-0*(\d{1,4})$/) || [])[1];
      const textEp = (text.match(/^E\s*0*(\d+)$/i) || [])[1];
      if (Number(textEp || slugEp) !== target.episode) continue;
    }
    watch.push(url);
  }
  const out = [];
  for (const url of watch.slice(0, 2)) {
    try {
      const html = await avText(url, postUrl);
      for (const f of html.matchAll(/<iframe[^>]+src=['"]([^'"]+)['"]/gi)) {
        const src = f[1];
        let list = [];
        const p = src.match(/[?&]player=([A-Za-z0-9_\-+/=]+)/);
        if (p) { try { list = (JSON.parse(avB64(p[1])).qualities || []).map(q => ({ url: q.url, quality: q.label })); } catch (_) {} }
        else if (/sweetberries|\.m3u8|\.mp4|\.mkv/i.test(src)) list = [{ url: src, quality: (decodeURIComponent(src).match(/\b(1080p|720p|480p)\b/) || [])[1] || 'Auto' }];
        for (const q of list.reverse()) {
          if (!q.url || !avNameOk(decodeURIComponent(q.url.split('/').pop()), target)) continue;
          if (await avMediaOk(q.url)) { out.push({ url: q.url, quality: q.quality, server: 'AnimeVilla HLS' }); break; }
        }
      }
    } catch (_) {}
  }
  return out;
}
async function avMediaOk(url) {
  try {
    if (/\.m3u8(?:[?#]|$)/i.test(url)) {
      const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Referer: AV_SITE + '/' } }, 7000);
      return r.ok && (await r.text()).trimStart().startsWith('#EXTM3U');
    }
    const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Referer: AV_SITE + '/', Range: 'bytes=0-1' } }, 7000);
    return (r.status === 200 || r.status === 206) && !/text\/|json/i.test(r.headers.get('content-type') || '');
  } catch (_) { return false; }
}

// ---- main ---------------------------------------------------------------------------------
async function avPostStreams(post, target) {
  const html = await avText(post.link, AV_SITE + '/');
  const ranges = avRanges(html, target);
  const [own, hub] = await Promise.all([
    avWatchStreams(target, html, post.link).catch(() => []),
    (async () => {
      const lists = await Promise.all(ranges.map(r => avHubLinks(r, target, post.link).catch(() => [])));
      const drives = [...new Set(lists.flat())].slice(0, 4);
      return (await Promise.all(drives.map(d => avHubCloud(d, target).catch(() => [])))).flat();
    })()
  ]);
  const label = target.movie ? post.title.replace(/\s+hindi\b[\s\S]*$/i, '') : post.title.replace(/\s+hindi\b[\s\S]*$/i, '') + ' · E' + target.episode;
  const out = [];
  for (const s of own) out.push({
    name: 'AnimeVilla | HLS · Multi Audio [Hindi]', title: label + ' · Hindi/Tamil/Telugu/English/Japanese audio', url: s.url,
    quality: s.quality, type: 'm3u8', language: 'hi', headers: { 'User-Agent': AV_UA, Referer: AV_SITE + '/' }, subtitles: []
  });
  for (const s of hub) {
    if (out.some(x => x.url === s.url)) continue;
    out.push({
      name: 'AnimeVilla | HubCloud ' + s.server + ' [Hindi]', title: (s.name || label) + (s.size ? ' · ' + s.size : ''), url: s.url,
      quality: s.quality, type: /\.mkv/i.test(s.name) ? 'mkv' : 'mp4', language: 'hi', headers: { 'User-Agent': AV_UA }, subtitles: []
    });
  }
  return out;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const target = await avTarget(tmdbId, mediaType, season, episode);
    if (!target || (!target.movie && !(target.episode >= 1))) return [];
    const posts = await avFindPost(target);
    if (!posts.length) return [];
    const all = (await Promise.all(posts.slice(0, 2).map(p => avPostStreams(p, target).catch(() => [])))).flat();
    const seen = new Set();
    return all.filter(s => !seen.has(s.url) && seen.add(s.url));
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
