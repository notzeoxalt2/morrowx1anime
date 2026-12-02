// 123AnimeHub (123animehub.cc) anime provider for Morrow - 2026-12.
// endpoint reference: VyseTV (gitlab.com/ayman707-ux/vysetv), GNU GPL v3.0 - only the endpoints
// were taken from it; this JavaScript is written independently.
//
// Flow: /ajax/film/search (title) -> /anime/<slug> (the dub is its own "<slug>-dub" page) ->
// /ajax/episode/info?epr=<slug>/<ep> -> EchoVideo embed -> /hs/getSources -> HLS.
// The site names each AniList entry separately ("Jujutsu Kaisen 2nd Season"), so the entry's own
// AniList titles (looked up by AniList id, or by MAL id) plus the entry-relative episode number
// pick later seasons. A page is only used when its name equals the entry's romaji/English title,
// and the EchoVideo page title ("<show> | Episode N") must repeat that name and the episode.

const HUB_ROOT = 'https://123animehub.cc';
const HUB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';

function hubNorm(s) {
  return String(s || '')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\((?:dub|sub)\)/g, ' ').replace(/\bdub\s*$/, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/ tv$/, ''); // a second copy of a show is often named "<title> TV"
}
function hubSlug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }

// The AniList entry's own titles (the context's aliases cover the whole TMDB show, every season).
async function hubAniList(ctx) {
  const id = Number(ctx.anilistId) || 0, mal = Number(ctx.animeMalId) || 0;
  if (!id && !mal) return null;
  const query = id
    ? 'query($v:Int){Media(id:$v,type:ANIME){id idMal title{romaji english} synonyms}}'
    : 'query($v:Int){Media(idMal:$v,type:ANIME){id idMal title{romaji english} synonyms}}';
  const r = await fetch('https://graphql.anilist.co', {
    method: 'POST', timeoutMs: 10000,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { v: id || mal } }),
  });
  if (!r.ok) return null;
  const j = await r.json();
  return (j && j.data && j.data.Media) || null;
}

async function hubJson(url, referer) {
  const r = await fetch(url, {
    timeoutMs: 12000,
    headers: { 'User-Agent': HUB_UA, Referer: referer || HUB_ROOT + '/', 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, */*' },
  });
  if (!r.ok) throw new Error('123AnimeHub HTTP ' + r.status);
  return r.json();
}

// Search results: [{slug, name (site's romaji-style name), jtitle (English)}]
async function hubSearch(keyword) {
  const data = await hubJson(HUB_ROOT + '/ajax/film/search?keyword=' + encodeURIComponent(keyword));
  const html = String((data && data.html) || '');
  const out = [];
  const re = /<a class="name" data-jtitle="([^"]*)" href="\/anime\/([^"]+)">([^<]*)<\/a>/g;
  let m;
  while ((m = re.exec(html))) out.push({ slug: m[2], jtitle: m[1], name: m[3] });
  return out;
}

async function hubEpisode(slug, number, wanted) {
  const ref = HUB_ROOT + '/anime/' + slug;
  const info = await hubJson(HUB_ROOT + '/ajax/episode/info?epr=' + slug + '/' + number + '&ts=1', ref);
  const target = info && typeof info.target === 'string' ? info.target : '';
  const idMatch = /\/embed-[^/]+\/([A-Za-z0-9+/=_-]+)$/.exec(target);
  if (!idMatch) return null;
  const origin = new URL(target).origin;
  const embed = await fetch(target, { timeoutMs: 10000, headers: { 'User-Agent': HUB_UA, Referer: HUB_ROOT + '/' } });
  if (!embed.ok) return null;
  const page = await embed.text();
  const pageTitle = ((/<title>([^<]*)<\/title>/i.exec(page) || [])[1] || '').replace(/^PlayerCDN\s*-\s*/i, '').trim();
  const tag = /^(.*?)\s*\|\s*Episode\s*0*(\d+)\s*$/i.exec(pageTitle);
  if (!tag || Number(tag[2]) !== number || !wanted.has(hubNorm(tag[1]))) return null;
  const cookieRaw = embed.headers.get('set-cookie') || '';
  const srcHeaders = { 'User-Agent': HUB_UA, Referer: target, Accept: '*/*' };
  if (cookieRaw) srcHeaders.Cookie = cookieRaw.split(';')[0].trim();
  const r = await fetch(origin + '/hs/getSources?id=' + idMatch[1], { timeoutMs: 10000, headers: srcHeaders });
  if (!r.ok) return null;
  const data = await r.json();
  let file = null;
  if (typeof data.sources === 'string') file = data.sources;
  else if (Array.isArray(data.sources) && data.sources[0]) file = data.sources[0].file || data.sources[0].src || data.sources[0].url;
  if (!file) return null;
  const headers = { 'User-Agent': HUB_UA, Referer: origin + '/', Origin: origin };
  // Drop dead links: the playlist must answer with an HLS manifest.
  const check = await fetch(file, { timeoutMs: 10000, headers });
  if (!check.ok) return null;
  const playlist = await check.text();
  if (!playlist.trimStart().startsWith('#EXTM3U')) return null;
  let best = 0;
  for (const line of playlist.split('\n')) {
    const m = /^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/.exec(line);
    if (m) best = Math.max(best, Number(m[1]));
  }
  const subtitles = [];
  for (const t of Array.isArray(data.tracks) ? data.tracks : []) {
    if (t && t.file && t.kind !== 'thumbnails') subtitles.push({ url: t.file, name: t.label || 'Subtitle', language: /^english/i.test(t.label || '') ? 'en' : 'und', headers });
  }
  return { url: file, headers, quality: best ? best + 'p' : 'Auto', pageTitle, subtitles };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const number = Number(ctx.animeEpisode || (mediaType === 'movie' ? 1 : episode) || 1);
    if (!Number.isInteger(number) || number < 1) return [];
    let titles = [];
    const media = await hubAniList(ctx).catch(() => null);
    if (media) titles = [media.title && media.title.romaji, media.title && media.title.english];
    else if (!Number(ctx.anilistId) && Number(season || 1) <= 1) titles = [ctx.animeTitle];
    titles = [...new Set(titles.filter(t => typeof t === 'string' && /[a-z]/i.test(t)))];
    if (!titles.length) return [];
    const wanted = new Set(titles.map(hubNorm).filter(Boolean));

    // Candidate sub pages: exact-name search hits (site name first, then English jtitle),
    // plus the slug of each title, which is how the site names most pages.
    const ranked = [];
    const add = (slug, rank) => { if (slug && !/-dub$/.test(slug) && !ranked.some(x => x.slug === slug)) ranked.push({ slug, rank }); };
    for (const t of titles) {
      const keyword = t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!keyword) continue;
      let hits = [];
      try { hits = await hubSearch(keyword); } catch (_) {}
      for (const h of hits) {
        if (wanted.has(hubNorm(h.name))) add(h.slug, 0);
        else if (wanted.has(hubNorm(h.jtitle))) add(h.slug, 1);
      }
      if (ranked.some(x => x.rank === 0)) break;
    }
    for (const t of titles) add(hubSlug(t), 2);
    for (const t of titles) add(hubSlug(t) + '-tv', 3); // some first copies have no sources
    ranked.sort((a, b) => a.rank - b.rank);

    let sub = null;
    for (const c of ranked.slice(0, 5)) {
      sub = await hubEpisode(c.slug, number, wanted).catch(() => null);
      if (sub) { sub.slug = c.slug; break; }
    }
    if (!sub) return [];
    let dub = null;
    for (const slug of [...new Set([sub.slug, sub.slug.replace(/-tv$/, '')])]) {
      dub = await hubEpisode(slug + '-dub', number, wanted).catch(() => null);
      if (dub) break;
    }

    const out = [];
    for (const [r, isDub] of [[sub, false], [dub, true]]) {
      if (!r) continue;
      out.push({
        provider: '123AnimeHub',
        name: '123AnimeHub | EchoVideo ' + r.quality + ' [' + (isDub ? 'DUB' : 'SUB') + ']',
        title: r.pageTitle,
        url: r.url, type: 'm3u8', quality: r.quality,
        language: isDub ? 'en' : 'ja',
        headers: r.headers, subtitles: r.subtitles,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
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
