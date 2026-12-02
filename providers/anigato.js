/**
 * Morrow Standalone Anime Scraper: AniGato (anigato.lol)
 * Direct AniList ID -> /api/watch/{anilistId}/{sub|dub}/{ep} -> HLS + Multi-Lang Subtitles
 */
const AG_ORIGIN = 'https://anigato.lol';
const AG_UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36';

async function agFetch(url, opts = {}, timeoutMs = 8000) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, { ...opts, headers: { 'User-Agent': AG_UA, ...(opts.headers || {}) } }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('AniGato timeout')), timeoutMs); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

async function agResolveId(id, mediaType) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  let anilistId = Number(ctx.anilistId) || null;
  let title = String(ctx.animeTitle || '').trim();
  if (!anilistId && /^anilist:(\d+)$/i.test(String(id))) anilistId = Number(RegExp.$1);
  if (!title && globalThis.TMDB_API_KEY && /^\d+$/.test(String(id).replace(/^tmdb:/, ''))) {
    try {
      const r = await agFetch(`https://api.themoviedb.org/3/${mediaType === 'movie' ? 'movie' : 'tv'}/${String(id).replace(/^tmdb:/, '')}?api_key=${globalThis.TMDB_API_KEY}`);
      if (r.ok) { const j = await r.json(); title = j.name || j.title || j.original_name || ''; }
    } catch (_) {}
  }
  if (!anilistId && title) {
    try {
      const r = await agFetch('https://graphql.anilist.co', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: 'query($s:String){Media(search:$s,type:ANIME){id title{english romaji}}}', variables: { s: title } })
      });
      if (r.ok) {
        const j = await r.json();
        anilistId = j?.data?.Media?.id || null;
        title = title || j?.data?.Media?.title?.english || j?.data?.Media?.title?.romaji || '';
      }
    } catch (_) {}
  }
  return { anilistId, title: title || 'Anime' };
}

async function getStreams(id, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    if (mediaType !== 'movie' && Number(season) > 1 &&
        (ctx.animeEpisodeNumbering !== 'anilist-entry' || !Number(ctx.anilistId) || !Number(ctx.animeEpisode))) return [];
    const { anilistId, title } = await agResolveId(id, mediaType);
    if (!anilistId) return [];
    const ep = mediaType === 'movie' ? 1 : Math.max(1, parseInt(ctx.animeEpisode || episode, 10) || 1);
    const page = `${AG_ORIGIN}/watch/${anilistId}/${ep}`;

    const tasks = ['sub', 'dub'].map(async (audio) => {
      try {
        const r = await agFetch(`${AG_ORIGIN}/api/watch/${anilistId}/${audio}/${ep}`, {
          headers: { Referer: page, Accept: 'application/json' }
        });
        if (!r.ok) return [];
        const data = await r.json();
        if (!data?.success || (audio === 'dub' && data.dubUnavailable)) return [];
        const isDub = audio === 'dub';
        const out = [];
        for (const s of (data.streams || [])) {
          const rawUrl = String(s.url || '').trim();
          if (!rawUrl || rawUrl.includes('..')) continue;
          const absUrl = rawUrl.startsWith('http') ? rawUrl : (rawUrl.startsWith('/') ? AG_ORIGIN + rawUrl : AG_ORIGIN + '/' + rawUrl);
          const subs = (Array.isArray(s.subtitles) ? s.subtitles : []).map(t => {
            const su = t.url || t.file || '';
            if (!su) return null;
            return {
              url: su.startsWith('http') ? su : (su.startsWith('/') ? AG_ORIGIN + su : AG_ORIGIN + '/' + su),
              language: t.label || t.lang || 'en',
              name: t.label || t.lang || 'English'
            };
          }).filter(Boolean);
          out.push({
            provider: 'AniGato',
            name: `AniGato (${s.serverName || s.name || 'Server'}) [${isDub ? 'DUB' : 'SUB'}] • ${s.quality || 'Auto'}`,
            title: `${title} • Episode ${ep} | AniGato [${isDub ? 'DUB' : 'SUB'}]`,
            url: absUrl,
            type: 'm3u8',
            quality: s.quality || 'Auto',
            language: isDub ? 'en' : 'ja',
            headers: { Referer: AG_ORIGIN + '/', Origin: AG_ORIGIN, 'User-Agent': AG_UA },
            subtitles: subs
          });
        }
        return out;
      } catch (_) { return []; }
    });

    return (await Promise.all(tasks)).flat();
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
