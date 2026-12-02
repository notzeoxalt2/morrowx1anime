// ToonStream (toonstream.us, formerly toonstream.vip) - Hindi / multi-audio dubbed anime & cartoons. Morrow provider, 2026-12.
// Catalog: toonstream.us/search/all?q= (JSON, TMDB titles) -> /series/{slug}/season/{n} -> /episode/{slug}-{s}x{e}/.
// toonstream.us gates episode pages behind an ad "access" page; the same pages are served openly on
// tooniboy.xyz (the gate's own "continue" target), which is where the server list is read from.
// Episode coordinates are TMDB season/episode (same as the site's NxM routes).
// Servers resolved to direct media: StreamRuby (rubystm), FilesForever (-> StreamHG / Byse / EarnVids),
// VidMoly, Blakite (rumble CDN MP4/HLS), Ravok/MyStream, UPNS (cloudy.upns.one -> real host).
// Not resolvable to media without a browser: Abyss (custom encrypted byte transport), strmup.to
// (ad-click/cookie gate), turbonewvid (host down) - those servers are skipped.
const TS_SITE = 'https://toonstream.us';
const TS_OPEN = 'https://tooniboy.xyz';
const TS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TS_LANG = { english: 'en', eng: 'en', hindi: 'hi', hin: 'hi', tamil: 'ta', telugu: 'te', japanese: 'ja', jpn: 'ja', malayalam: 'ml', kannada: 'kn', bengali: 'bn', marathi: 'mr', spanish: 'es', portuguese: 'pt' };

async function tsFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 10000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
function tsHeaders(referer, extra) {
  const h = { 'User-Agent': TS_UA };
  if (referer) { h.Referer = referer; try { h.Origin = new URL(referer).origin; } catch (_) {} }
  return Object.assign(h, extra || {});
}
function tsText(s) { return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(); }
function tsNorm(s) { return tsText(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
function tsAbs(u, base) { try { const x = new URL(String(u).replace(/\\\//g, '/'), base); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (_) { return null; } }
function tsLit(s) { return s.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|([\\'"/nrt]))/gi, (_, x, u, c) => x || u ? String.fromCharCode(parseInt(x || u, 16)) : ({ n: '\n', r: '\r', t: '\t' }[c] || c)); }
// Dean Edwards p.a.c.k.e.r unpacker (StreamHG, VidMoly, Ravok, EarnVids...).
function tsUnpack(html) {
  return html.replace(/}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g, (_, p, radix, count, words) => {
    const table = tsLit(words).split('|'), r = Number(radix);
    if (r < 2 || r > 62 || Number(count) > 20000) return '';
    const num = s => { let n = 0; for (const c of s) { const v = c >= 'a' && c <= 'z' ? c.charCodeAt(0) - 87 : c >= 'A' && c <= 'Z' ? c.charCodeAt(0) - 29 : Number(c); if (!Number.isFinite(v) || v >= r) return -1; n = n * r + v; } return n; };
    return tsLit(p).replace(/\b[0-9a-zA-Z]+\b/g, t => { const n = num(t); return n >= 0 && table[n] ? table[n] : t; });
  });
}

// Upload titles like "[Toonhub4u] Jujutsu Kaisen S02E03 [BDRip 720p]" must name the requested episode.
function tsTitleOk(title, target) {
  if (!title || !target.tv) return true;
  const m = String(title).match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i) || String(title).match(/\(S(\d{1,2})-E(\d{1,4})\)/i);
  if (!m) return true;
  return Number(m[1]) === target.season && Number(m[2]) === target.episode;
}

async function tsMediaOk(url, headers) {
  try {
    if (/\.mp4(?:[?#]|$)/i.test(url)) {
      const r = await tsFetch(url, { headers: Object.assign({ Range: 'bytes=0-1' }, headers) }, 8000);
      if (!(r.status === 200 || r.status === 206) || !/^video\/|octet-stream/i.test(r.headers.get('content-type') || '')) return null;
      return { url, type: 'mp4', quality: 'Auto' };
    }
    const r = await tsFetch(url, { headers }, 5000);
    if (!r.ok) return null;
    const body = (await r.text()).trim();
    if (!body.startsWith('#EXTM3U')) return null;
    const base = r.url || url;
    const heights = [...body.matchAll(/RESOLUTION=\d+x(\d+)/g)].map(m => Number(m[1]));
    const first = (body.split(/\r?\n/).find(l => l && !l.startsWith('#')) || '').trim();
    if (/#EXT-X-STREAM-INF/.test(body) && first) {
      const v = await tsFetch(new URL(first, base).href, { headers }, 8000);
      if (!v.ok || !(await v.text()).trim().startsWith('#EXTM3U')) return null;
    }
    return { url, type: 'm3u8', quality: heights.length ? Math.max(...heights) + 'p' : 'Auto' };
  } catch (_) { return null; }
}

// Caption tracks from a JW Player style config (file/label/kind).
function tsTracks(content, base, headers) {
  const subs = [];
  for (const m of content.matchAll(/\{[^{}]*?file\s*["']?\s*:\s*["']([^"']+)["'][^{}]*?\}/g)) {
    const block = m[0];
    if (/kind\s*["']?\s*:\s*["']thumbnails/i.test(block)) continue;
    if (!/kind\s*["']?\s*:\s*["'](?:captions|subtitles)/i.test(block) && !/\.(?:vtt|srt)(?:[?#]|$)/i.test(m[1])) continue;
    const url = tsAbs(tsLit(m[1]), base); if (!url || /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(url)) continue;
    const label = tsLit((block.match(/label\s*["']?\s*:\s*["']([^"']+)/) || [])[1] || 'Subtitles');
    if (!subs.some(s => s.url === url)) subs.push({ url, name: label, language: TS_LANG[label.toLowerCase().split(/[\s(]/)[0]] || 'und', headers });
  }
  return subs;
}

async function tsGeneric(html, actual, target, label) {
  const content = tsUnpack(html);
  const title = tsText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (!tsTitleOk(title, target)) return [];
  const headers = tsHeaders(actual);
  const urls = [];
  // StreamHG style: var links={"hls4":"/stream/..","hls3":"..","hls2":".."}
  const links = content.match(/links\s*=\s*(\{[^}]+\})/);
  if (links) { try { const o = JSON.parse(links[1]); for (const k of ['hls2', 'hls4', 'hls3']) if (o[k]) urls.push(tsAbs(o[k], actual)); } catch (_) {} }
  for (const m of content.matchAll(/(?:file|src|hls|source)\s*["']?\s*[:=]\s*["']((?:\\.|[^"'\\])+\.(?:m3u8|mp4|txt)(?:\?(?:\\.|[^"'\\])*)?)["']/gi)) urls.push(tsAbs(tsLit(m[1]), actual));
  const unique = [...new Set(urls.filter(u => u && /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(u)))];
  const subtitles = tsTracks(content, actual, headers);
  const out = [];
  // Check candidate renditions in parallel; keep the first working one in page order.
  const checked = await Promise.all(unique.slice(0, 4).map(u => tsMediaOk(u, headers)));
  const media = checked.find(Boolean);
  if (media) out.push(Object.assign(media, { label, headers, subtitles }));
  return out;
}

async function tsStreamRuby(html, actual, target, label) {
  const code = (actual.match(/\/e\/([A-Za-z0-9]{12})/) || [])[1];
  if (!code || !/action="\/dl"/.test(html)) return null;
  const r = await tsFetch(new URL('/dl', actual).href, {
    method: 'POST',
    headers: tsHeaders(actual, { 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: 'op=embed&file_code=' + code + '&auto=1&referer=' + encodeURIComponent(TS_OPEN + '/')
  });
  if (!r.ok) return [];
  return tsGeneric(await r.text(), actual, target, label);
}

async function tsFilesForever(html, actual, target, label, depth) {
  const sid = (html.match(/const\s+sid\s*=\s*["']([^"']+)/) || [])[1];
  if (!sid) return null;
  const r = await tsFetch(new URL('/embedhelper2.php', actual).href, {
    method: 'POST',
    headers: tsHeaders(actual, { 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: 'sid=' + encodeURIComponent(sid) + '&UserFavSite=&currentDomain=' + encodeURIComponent(JSON.stringify([new URL(TS_OPEN).hostname, new URL(actual).hostname]))
  });
  if (!r.ok) return [];
  const j = await r.json();
  if (j.domain_blocked || !j.sources || !j.mresult) return [];
  let ids; try { ids = JSON.parse(atob(j.mresult)); } catch (_) { return []; }
  const jobs = [];
  for (const key of Object.keys(j.sources)) {
    const src = j.sources[key];
    if (!ids[key] || !src || !src.siteUrl) continue;
    const url = tsAbs(src.siteUrl + ids[key] + (src.embed_suffix || ''), actual);
    if (url) jobs.push(tsResolve(url, target, label + ' · ' + (src.friendlyName || key).replace(/^\w/, c => c.toUpperCase()), actual, depth + 1));
  }
  return (await Promise.all(jobs)).flat();
}

async function tsByse(actual, target, label, depth) {
  const u = new URL(actual);
  const code = (u.pathname.match(/^\/e\/([^/]+)$/) || [])[1];
  if (!/byse/i.test(u.hostname) || !code) return null;
  const r = await tsFetch(new URL('/api/videos/' + code + '/embed/details', actual).href, { headers: tsHeaders(actual) });
  if (!r.ok) return [];
  const j = await r.json();
  if (j.title && !tsTitleOk(j.title, target)) return [];
  const next = tsAbs(j.embed_frame_url, actual);
  return next ? tsResolve(next, target, label, actual, depth + 1) : [];
}

async function tsMyStream(html, actual, target, label) {
  const content = tsUnpack(html);
  const m = content.match(/(?:VPlayer|FirePlayer)\(\s*["']([a-z0-9]+)["']\s*,\s*(\{[\s\S]*?\})\s*,\s*(?:true|false)/i);
  if (!m) return null;
  let config = {}; try { config = JSON.parse(m[2]); } catch (_) {}
  if (config.title && !tsTitleOk(config.title, target)) return [];
  const r = await tsFetch(new URL('/player/index.php?data=' + encodeURIComponent(m[1]) + '&do=getVideo', actual).href, {
    method: 'POST',
    headers: tsHeaders(actual, { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }),
    body: 'hash=' + encodeURIComponent(m[1]) + '&r=' + encodeURIComponent(TS_OPEN + '/')
  });
  if (!r.ok) return [];
  const data = await r.json();
  const url = tsAbs(data.securedLink || data.videoSource, actual);
  if (!url) return [];
  const headers = tsHeaders(actual);
  const media = await tsMediaOk(url, headers);
  if (!media) return [];
  const subtitles = [];
  for (const t of config.tracks || []) {
    if (!/captions|subtitles/i.test(t.kind || '') || !t.file) continue;
    const su = tsAbs(t.file, actual); if (!su) continue;
    try { const s = await tsFetch(su, { headers }, 6000); if (s.ok && (await s.text()).trimStart().startsWith('WEBVTT')) subtitles.push({ url: su, name: t.label || 'Subtitles', language: TS_LANG[String(t.label || t.language || '').toLowerCase()] || 'und', format: 'vtt', headers }); } catch (_) {}
  }
  return [Object.assign(media, { label, headers, subtitles })];
}

async function tsBlakite(html, actual, target, label) {
  const cfgText = (html.match(/window\.CFG\s*=\s*(\{[\s\S]*?\});/) || [])[1];
  if (!cfgText) return null;
  let cfg; try { cfg = JSON.parse(cfgText); } catch (_) { return []; }
  if (cfg.err || !cfg.dataId) return [];
  if (target.tv && cfg.uid && cfg.uid !== target.season + '-' + target.episode) return [];
  const CODE = { 240: 'oaa', 360: 'baa', 480: 'caa', 720: 'gaa', 1080: 'haa' }, ORDER = [240, 360, 480, 720, 1080];
  const B = 'https://hugh.cdn.rumble.cloud/video/' + cfg.dataId + '.';
  const isHls = String(cfg.format || '').toUpperCase() === 'M3U8';
  const list = [];
  if (isHls && cfg.ranges) {
    for (const line of String(cfg.ranges).split(/\r?\n/)) {
      const m = line.match(/(\d+-\d+)\s*\(\s*(\d+)\s*p\s*\)/i);
      if (m && CODE[m[2]]) list.push({ h: Number(m[2]), url: B + CODE[m[2]] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl&r_range=' + m[1] });
    }
  }
  if (!list.length) for (const h of ORDER.slice(0, Math.min(cfg.qid || ORDER.length, ORDER.length))) list.push({ h, url: isHls ? B + CODE[h] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl' : B + CODE[h] + '.mp4' });
  const headers = { 'User-Agent': TS_UA };
  // Keep the best two working renditions (each quality is a separate file on the CDN).
  const checked = await Promise.all(list.sort((a, b) => b.h - a.h).slice(0, 3).map(async it => {
    const media = isHls ? await tsMediaOk(it.url, headers) : await tsMediaOk(it.url, headers);
    return media ? Object.assign(media, { quality: it.h + 'p', type: isHls ? 'm3u8' : 'mp4', label: label + ' ' + it.h + 'p', headers, subtitles: [] }) : null;
  }));
  return checked.filter(Boolean).slice(0, 2);
}

async function tsUpns(actual, target, label, depth) {
  const u = new URL(actual);
  if (!/upns\./i.test(u.hostname)) return null;
  const id = u.hash.replace(/^#/, '');
  if (!id) return [];
  const r = await tsFetch(u.origin + '/api/public/resolve?file1=' + encodeURIComponent(id), { headers: tsHeaders(actual) });
  if (!r.ok) return [];
  const j = await r.json();
  const next = j && j.ok !== false && tsAbs(j.url, actual);
  return next ? tsResolve(next, target, label, actual, depth + 1) : [];
}

async function tsResolve(url, target, label, referer, depth) {
  if (depth > 3) return [];
  try {
    const host = new URL(url).hostname;
    if (/abyss|strmup\.|turbonewvid/i.test(host)) return [];
    const upns = await tsUpns(url, target, label, depth); if (upns) return upns;
    const byse = await tsByse(url, target, label, depth); if (byse) return byse;
    if (/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(url)) { const m = await tsMediaOk(url, tsHeaders(referer)); return m ? [Object.assign(m, { label, headers: tsHeaders(referer), subtitles: [] })] : []; }
    const r = await tsFetch(url, { headers: tsHeaders(referer || TS_OPEN + '/') });
    if (!r.ok) return [];
    const actual = r.url || url;
    if (/abyss|strmup\.|junimedclk/i.test(new URL(actual).hostname)) return [];
    const html = await r.text();
    const handlers = [
      () => tsStreamRuby(html, actual, target, label),
      () => tsFilesForever(html, actual, target, label, depth),
      () => tsBlakite(html, actual, target, label),
      () => tsMyStream(html, actual, target, label)
    ];
    for (const h of handlers) { const out = await h(); if (out) return out; }
    const byse2 = await tsByse(actual, target, label, depth); if (byse2) return byse2;
    return tsGeneric(html, actual, target, label);
  } catch (_) { return []; }
}

function tsServerName(url) {
  const h = new URL(url).hostname;
  if (/rubystm|streamruby|nuvorel/i.test(h)) return 'StreamRuby';
  if (/filesforever/i.test(h)) return 'FilesForever';
  if (/vidmoly/i.test(h)) return 'VidMoly';
  if (/blakite/i.test(h)) return 'Blakite';
  if (/ravok|as-cdn/i.test(h)) return 'MyStream';
  if (/upns/i.test(h)) return 'UPNS';
  return h.replace(/^www\./, '').split('.')[0].replace(/^\w/, c => c.toUpperCase());
}

async function tsTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const isMovie = mediaType === 'movie' || (season == null && episode == null && !ctx.animeSeason);
  const titles = [];
  const key = globalThis.TMDB_API_KEY || '439c478a771f35c05022f9feabcca01c';
  const id = String(tmdbId || '').replace(/^tmdb:/, '');
  if (/^\d+$/.test(id)) {
    try {
      const r = await tsFetch('https://api.themoviedb.org/3/' + (isMovie ? 'movie' : 'tv') + '/' + id + '?api_key=' + key, { headers: { Accept: 'application/json' } }, 8000);
      if (r.ok) { const j = await r.json(); for (const t of [j.name, j.title, j.original_name, j.original_title]) if (t) titles.push(t); }
    } catch (_) {}
  }
  if (ctx.animeTitle) titles.push(String(ctx.animeTitle));
  if (!titles.length) return null;
  return {
    tv: !isMovie,
    titles: [...new Set(titles)],
    season: isMovie ? 0 : Number(ctx.animeSeason || season || 1),
    episode: isMovie ? 0 : Number(ctx.animeSeasonEpisode || episode || 1)
  };
}

async function tsCatalog(target) {
  const wanted = new Set(target.titles.map(tsNorm));
  const rows = [];
  for (const q of target.titles.slice(0, 3)) {
    try {
      const r = await tsFetch(TS_SITE + '/search/all?q=' + encodeURIComponent(q), { headers: tsHeaders(TS_SITE + '/', { Accept: 'application/json' }) });
      if (!r.ok) continue;
      const j = await r.json();
      for (const row of j.data || []) {
        if (!row || !row.url || rows.some(x => x.url === row.url)) continue;
        if ((row.type === 'movie') !== !target.tv) continue;
        // "Jujutsu Kaisen (Sony Yay Dub)" is a second dub of the same show: strip the trailing tag.
        const name = String(row.title || '').replace(/\s*\((?:[^)]*\bdub\b[^)]*|camrip|hindi[^)]*)\)\s*$/i, '');
        if (wanted.has(tsNorm(name))) rows.push({ url: row.url, title: row.title });
      }
      if (rows.length) break;
    } catch (_) {}
  }
  return rows;
}

async function tsEpisodeUrl(row, target) {
  if (!target.tv) return TS_OPEN + row.url.replace(/\/?$/, '/');
  const r = await tsFetch(TS_SITE + row.url.replace(/\/$/, '') + '/season/' + target.season, { headers: tsHeaders(TS_SITE + row.url) });
  if (!r.ok) return null;
  const html = await r.text();
  for (const m of html.matchAll(/href="(\/episode\/[a-z0-9-]+-(\d+)x(\d+)\/?)"/gi)) {
    if (Number(m[2]) === target.season && Number(m[3]) === target.episode) return TS_OPEN + m[1];
  }
  return null;
}

async function tsShow(row, target) {
  const epUrl = await tsEpisodeUrl(row, target);
  if (!epUrl) return [];
  const r = await tsFetch(epUrl, { headers: tsHeaders(TS_OPEN + '/') });
  if (!r.ok || !/tooniboy|toonstream/.test(new URL(r.url || epUrl).hostname)) return [];
  const html = await r.text();
  const pageTitle = tsText((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (target.tv) { const m = pageTitle.match(/(\d+)x(\d+)/); if (!m || Number(m[1]) !== target.season || Number(m[2]) !== target.episode) return []; }
  const audio = tsText((html.match(/class="btn rtg active">([\s\S]*?)<\/span>/) || [])[1] || '') || 'Multi Audio';
  const embeds = [];
  // Only the player tabs (#options-N); the page also has YouTube/ad iframes elsewhere.
  for (const m of html.matchAll(/id="options-\d+"[^>]*>\s*<iframe\b[^>]*?\b(?:data-src|src)\s*=\s*"([^"]+)"/gi)) {
    const url = tsAbs(m[1], epUrl);
    if (url && !/a-ads|googletag|doubleclick/i.test(url) && !embeds.includes(url)) embeds.push(url);
  }
  const counts = {};
  const resolved = await Promise.all(embeds.map(url => {
    const name = tsServerName(url); counts[name] = (counts[name] || 0) + 1;
    const label = name + (counts[name] > 1 ? ' ' + counts[name] : '');
    // Bound each server so one stalled host cannot hold the whole result set.
    let timer;
    return Promise.race([
      tsResolve(url, target, label, epUrl, 0).catch(() => []),
      new Promise(resolve => { timer = setTimeout(() => resolve([]), 10000); })
    ]).finally(() => clearTimeout(timer));
  }));
  const showTitle = pageTitle.replace(/\s*-\s*Tooniboy.*$/i, '') || row.title;
  const lang = /hindi|multi/i.test(audio) ? 'hi' : 'und';
  const out = [];
  for (const s of resolved.flat()) {
    if (out.some(x => x.url === s.url)) continue;
    out.push({
      name: 'ToonStream | ' + s.label + ' [' + audio + ']',
      title: showTitle + (row.title !== showTitle && /dub/i.test(row.title) ? ' · ' + row.title : '') + (s.subtitles && s.subtitles.length ? ' · ' + s.subtitles.map(x => x.name).join(', ') + ' subs' : ''),
      url: s.url, type: s.type, quality: s.quality, language: lang, headers: s.headers, subtitles: s.subtitles || [], provider: 'ToonStream'
    });
  }
  return out;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const target = await tsTarget(tmdbId, mediaType, season, episode);
    if (!target || (target.tv && (!(target.season >= 0) || !(target.episode >= 1)))) return [];
    const rows = await tsCatalog(target);
    if (!rows.length) return [];
    return (await Promise.all(rows.slice(0, 2).map(row => tsShow(row, target).catch(() => [])))).flat();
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
