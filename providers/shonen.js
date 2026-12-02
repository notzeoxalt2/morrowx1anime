/**
 * Morrow Standalone Anime Scraper: Shonen (shonen.to)
 * HTML /browse?q= -> /sources/shonen?id=&episode=&language=sub -> HLS/MP4 + Subtitles
 */
const SHN_BASE = 'https://shonen.to';
const SHN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

function shnNorm(s) {
  return String(s || '').toLowerCase().replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/&amp;/g, '&').replace(/[^a-z0-9]+/g, ' ').trim();
}

async function shnFetch(url, opts = {}, timeoutMs = 8000) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, { ...opts, headers: { 'User-Agent': SHN_UA, ...(opts.headers || {}) } }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Shonen timeout')), timeoutMs); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

async function getStreams(id, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const laterSeason = mediaType !== 'movie' && Number(season) > 1;
    // Shonen's catalog is title-addressed, not AniList-ID-addressed. Without
    // Morrow's selected installment coordinate it can only find the franchise
    // page and apply a season-local number to the wrong installment.
    if (laterSeason &&
        (ctx.animeEpisodeNumbering !== 'anilist-entry' || !Number(ctx.anilistId) ||
         !Number(ctx.animeEpisode) || !String(ctx.animeTitle || '').trim())) return [];
    let title = String(ctx.animeTitle || '').trim();
    if (!title && globalThis.TMDB_API_KEY && /^\d+$/.test(String(id).replace(/^tmdb:/, ''))) {
      try {
        const r = await shnFetch(`https://api.themoviedb.org/3/${mediaType === 'movie' ? 'movie' : 'tv'}/${String(id).replace(/^tmdb:/, '')}?api_key=${globalThis.TMDB_API_KEY}`);
        if (r.ok) { const j = await r.json(); title = j.name || j.title || j.original_name || ''; }
      } catch (_) {}
    }
    if (!title) return [];

    const ep = mediaType === 'movie' ? 1 : Math.max(1, parseInt(ctx.animeEpisode || episode, 10) || 1);
    const aliases = typeof globalThis.morrowAnimeTitleAliases === 'function' ? globalThis.morrowAnimeTitleAliases(ctx) : [title];
    const normAliases = (laterSeason ? [title] : aliases).map(shnNorm);

    let animeId = null, matchedTitle = title;
    for (const q of [...new Set(laterSeason ? [title] : aliases)].slice(0, 2)) {
      const r = await shnFetch(`${SHN_BASE}/browse?q=${encodeURIComponent(q)}`, { headers: { Accept: 'text/html' } });
      if (!r.ok) continue;
      const html = await r.text();
      const cards = html.match(/<a\b(?=[^>]*\bclass=["'][^"']*\bcard\b[^"']*["'])[^>]*>[\s\S]*?<\/a>/gi) || [];
      for (const card of cards) {
        const href = card.match(/\bhref=["']([^"']+)["']/i)?.[1];
        const ct = card.match(/\btitle=["']([^"']+)["']/i)?.[1] || card.match(/<div\b[^>]*class=["'][^"']*\bct\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
        const mid = href && href.match(/\/anime\/(\d+)/)?.[1];
        if (!mid || !ct) continue;
        if (normAliases.includes(shnNorm(ct))) { animeId = mid; matchedTitle = ct; break; }
        if (!laterSeason && !animeId && shnNorm(ct).includes(normAliases[0])) { animeId = mid; matchedTitle = ct; }
      }
      if (animeId) break;
    }
    if (!animeId) return [];

    const srcRes = await shnFetch(`${SHN_BASE}/sources/shonen?id=${animeId}&episode=${ep}&language=sub`, {
      headers: { Accept: 'application/json', Referer: `${SHN_BASE}/watch/${animeId}/${ep}` }
    });
    if (!srcRes.ok) return [];
    const payload = await srcRes.json();
    const data = payload?.data;
    if (!data || data.provider !== 'shonen') return [];

    const sourceItems = Array.isArray(data.sources) ? data.sources : [];
    const tracks = [...(Array.isArray(data.tracks) ? data.tracks : []), ...sourceItems.flatMap(i => Array.isArray(i?.tracks) ? i.tracks : [])];
    const seenSubs = new Set();
    const subs = tracks
      .filter(t => t?.kind === 'subtitles' && typeof t.file === 'string' && /^https?:\/\//i.test(t.file))
      .filter(t => !seenSubs.has(t.file) && seenSubs.add(t.file))
      .map(t => ({ url: t.file, language: t.label || 'en', name: t.label || 'English' }));

    const files = [data.source, ...sourceItems.map(i => i?.file)].filter(f => typeof f === 'string' && /^https?:\/\//i.test(f));
    return [...new Set(files)].map((url, idx) => ({
      provider: 'Shonen',
      name: `Shonen [SUB] • Server ${idx + 1}`,
      title: `${matchedTitle} • Episode ${ep} | Shonen [SUB]`,
      url,
      type: /\.mp4(?:$|[?#])/i.test(url) ? 'mp4' : 'm3u8',
      quality: 'Auto',
      language: 'ja',
      headers: { Referer: `${SHN_BASE}/`, 'User-Agent': SHN_UA },
      subtitles: subs
    }));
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
