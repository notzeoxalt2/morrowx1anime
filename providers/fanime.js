// FAnime (https://fanime.tv) - Morrow anime provider, 2026-12.
// Catalogue rows have no AniList/MAL ids, so the AniList entry (titles, year, episode count) is looked up
// and matched against /api/instantsearch?content=anime rows by title + year (+ episode count when the
// site title is only a shortened form). The watch page inlines every episode's servers; the
// "vidstream" embed (fanime.tv/embed/...) server-renders {hlsUrl, tracks} that point at the xyxcdn.top
// HLS proxy (requires fanime Referer/Origin). The "kiwi" server is only a Kwik download page and is skipped.

const FA_SITE = 'https://fanime.tv';
const FA_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FA_MEDIA_HEADERS = { Referer: FA_SITE + '/', Origin: FA_SITE, 'User-Agent': FA_UA };

function faNorm(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\((?:tv|uncensored)\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/^the\s+/, '').trim();
}
function faTokens(s) { return faNorm(s).split(' ').filter(w => w && !['the', 'a', 'no', 'of', 'season', 'arc', 'hen'].includes(w)); }

async function faGet(url, extra, timeoutMs) {
  return fetch(url, { headers: Object.assign({ 'User-Agent': FA_UA, Referer: FA_SITE + '/' }, extra || {}), timeoutMs: timeoutMs || 10000 });
}

async function faAniList(context) {
  const id = Number(context.anilistId) || 0;
  const mal = Number(context.animeEpisodeMalId || context.animeMalId) || 0;
  if (!id && !mal) return null;
  const query = id
    ? 'query($i:Int){Media(id:$i,type:ANIME){id title{romaji english} synonyms seasonYear episodes format}}'
    : 'query($m:Int){Media(idMal:$m,type:ANIME){id title{romaji english} synonyms seasonYear episodes format}}';
  const r = await fetch('https://graphql.anilist.co', {
    method: 'POST', timeoutMs: 10000,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: id ? { i: id } : { m: mal } })
  });
  if (!r.ok) return null;
  return ((await r.json()).data || {}).Media || null;
}

async function faSearch(q) {
  try {
    const r = await faGet(FA_SITE + '/api/instantsearch?content=anime&q=' + encodeURIComponent(q), { Accept: 'application/json' });
    if (!r.ok) return [];
    return (await r.json()).items || [];
  } catch (_) { return []; }
}

// Score a catalogue row against the AniList entry; 0 = reject.
function faScore(row, media, names) {
  const year = Number(row.release_year) || 0;
  // Winter cours often start in late December, so the site's year may be one lower than AniList's.
  const yearGap = media.seasonYear && year ? Math.abs(year - media.seasonYear) : 0;
  if (yearGap > 1) return 0;
  const isMovie = String(media.format || '').toUpperCase() === 'MOVIE';
  if (!isMovie && Number(row.total_episodes) === 0 && Number(row.sub_episodes) <= 1) return 0;
  const title = faNorm(row.title);
  if (names.some(n => faNorm(n) === title)) return year && !yearGap ? 4 : 3;
  // Shortened site titles ("Demon Slayer: Entertainment District Arc") must agree on year and episode count.
  const rowTokens = faTokens(row.title);
  const eps = Number(row.total_episodes) || Number(row.sub_episodes) || 0;
  if (rowTokens.length >= 2 && year && media.episodes && eps === media.episodes &&
      names.some(n => { const t = new Set(faTokens(n)); return rowTokens.every(w => t.has(w)); })) return 1;
  return 0;
}

function faLang(label) {
  const l = String(label || '').toLowerCase();
  const map = { english: 'en', arabic: 'ar', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru', spanish: 'es', japanese: 'ja', indonesian: 'id', hindi: 'hi' };
  for (const k of Object.keys(map)) if (l.startsWith(k)) return map[k];
  return 'und';
}

async function faResolveEmbed(embedUrl, watchUrl) {
  const r = await faGet(embedUrl, { Referer: watchUrl, 'Sec-Fetch-Dest': 'iframe', Accept: 'text/html' }, 12000);
  if (!r.ok) return null;
  const html = await r.text();
  const m = html.match(/"hlsUrl":"([^"]+)"/);
  if (!m) return null;
  const hlsUrl = JSON.parse('"' + m[1] + '"');
  const t = html.match(/"tracks":(\[[^\]]*\])/);
  let tracks = [];
  try { tracks = t ? JSON.parse(t[1]) : []; } catch (_) { tracks = []; }
  return {
    url: hlsUrl,
    subtitles: tracks.filter(x => x && x.file && /^https?:\/\//.test(x.file) && (x.kind || 'subtitles') !== 'thumbnails')
      .map(x => ({ url: x.file, name: x.label || 'Subtitle', language: x.srclang || faLang(x.label), headers: FA_MEDIA_HEADERS }))
  };
}

// Drop dead links: the master and its first variant playlist must load.
async function faAlive(url) {
  try {
    const r = await fetch(url, { headers: FA_MEDIA_HEADERS, timeoutMs: 9000 });
    if (!r.ok) return false;
    const text = await r.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return false;
    const variant = text.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
    if (!variant) return /#EXTINF/.test(text);
    const v = await fetch(new URL(variant, url).href, { headers: FA_MEDIA_HEADERS, timeoutMs: 9000 });
    return v.ok && (await v.text()).includes('#EXTINF');
  } catch (_) { return false; }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    const media = await faAniList(context);
    if (!media) return [];
    const number = Number(context.animeEpisode || episode || 1);
    if (!Number.isInteger(number) || number < 1) return [];

    const names = [media.title && media.title.english, media.title && media.title.romaji].concat(media.synonyms || [], [context.animeTitle]).filter(Boolean);
    const queries = [...new Set([media.title && media.title.english, media.title && media.title.romaji, context.animeTitle].filter(Boolean))].slice(0, 3);
    // Site search is literal; arc titles often only match their franchise prefix ("Demon Slayer").
    const english = String((media.title && media.title.english) || context.animeTitle || '');
    const prefix = english.includes(':') ? english.split(':')[0].trim() : '';
    if (prefix && prefix.length >= 4) queries.push(prefix);
    const rows = new Map();
    for (const list of await Promise.all(queries.map(faSearch))) for (const row of list) rows.set(String(row.id), row);
    const scored = [...rows.values()].map(row => ({ row, score: faScore(row, media, names) })).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return [];
    const show = scored[0].row;

    const watchUrl = FA_SITE + '/watch/' + show.id + '/' + show.slug;
    const page = await faGet(watchUrl, { Accept: 'text/html' }, 12000);
    if (!page.ok) return [];
    const html = await page.text();
    const m = html.match(/const episodesData=(\[[\s\S]*?\]);/);
    if (!m) return [];
    const episodes = JSON.parse(m[1]);
    const ep = episodes.find(e => Number(e.number) === number);
    if (!ep) return [];

    const embeds = [];
    for (const server of ep.servers || []) {
      if (server.server !== 'vidstream') continue;
      for (const s of server.streams || []) if (s.stream_type === 'embed' && /^https:\/\/fanime\.tv\/embed\//.test(s.url)) embeds.push({ url: s.url, audio: s.subtype === 'dub' ? 'dub' : 'sub', quality: s.quality });
    }
    const resolved = await Promise.all(embeds.map(async e => {
      try {
        const src = await faResolveEmbed(e.url, watchUrl);
        if (!src || !(await faAlive(src.url))) return null;
        return {
          name: 'FAnime | Vidstream [' + (e.audio === 'dub' ? 'DUB' : 'SUB') + ']',
          title: show.title.replace(/&amp;/g, '&') + ' • E' + number + ' • ' + (e.audio === 'dub' ? 'DUB' : 'SUB'),
          url: src.url,
          quality: e.quality || 'Auto',
          type: 'm3u8',
          language: e.audio === 'dub' ? 'en' : 'ja',
          headers: FA_MEDIA_HEADERS,
          subtitles: src.subtitles
        };
      } catch (_) { return null; }
    }));
    return resolved.filter(Boolean);
  } catch (_) {
    return [];
  }
}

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
