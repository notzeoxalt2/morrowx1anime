/**
 * Morrow Standalone Anime Scraper: Anikage
 * Source Site: https://anikage.cc/
 * Real Server Integration with Native HLS Playback & Multi-Audio (Sub/Dub)
 */

const TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

async function getTitleFromTmdb(id, mediaType) {
  try {
    const isImdb = String(id).startsWith("tt");
    const url = isImdb
      ? `https://api.themoviedb.org/3/find/${id}?api_key=${TMDB_API_KEY}&external_source=imdb_id`
      : `https://api.themoviedb.org/3/${mediaType === "movie" ? "movie" : "tv"}/${id}?api_key=${TMDB_API_KEY}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = await res.json();
    if (isImdb) {
      const match = (json.tv_results && json.tv_results[0]) || (json.movie_results && json.movie_results[0]);
      return match ? (match.name || match.title || match.original_name) : null;
    }
    return json.name || json.title || json.original_name || json.original_title || null;
  } catch {
    return null;
  }
}

async function getStreams(tmdbId, mediaType = "tv", season = 1, episode = 1) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    const safeEpisode = Math.max(1, parseInt(context.animeEpisode || episode, 10) || 1);
    if (!context.anilistId && Number(season) > 1) return [];
    // The anime context already carries the TMDB title; only look it up when it is missing.
    let queryTitle = context.animeTitle || null;

    if (!queryTitle && (String(tmdbId).startsWith("tt") || /^\d+$/.test(String(tmdbId)))) {
      queryTitle = await getTitleFromTmdb(tmdbId, mediaType);
    } else if (!queryTitle) {
      queryTitle = String(tmdbId);
    }

    if (!queryTitle) return [];
    const cleanTitle = String(context.animeTitle || queryTitle).trim();

    const searchRes = await fetch(`https://anikage.cc/api/media/anime/search?q=${encodeURIComponent(cleanTitle)}`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json'
      }
    });
    if (!searchRes.ok) return [];
    const searchJson = await searchRes.json();
    const animeList = (searchJson.data || []).filter(a =>
      mediaType === 'movie' ? a.format === 'MOVIE' : a.format !== 'MOVIE');
    if (!animeList.length) return [];

    const normTitle = cleanTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matches = context.anilistId
      ? animeList.filter(a => Number(a.anilistId) === Number(context.anilistId))
      // Latin titles only: native titles reduce to their Latin fragments
      // ("NARUTO -ナルト- 疾風伝" -> "naruto"), making Shippuden a second exact match.
      : animeList.filter(a => [a.title?.romaji, a.title?.english]
          .some(title => String(title || '').toLowerCase().replace(/[^a-z0-9]/g, '') === normTitle));
    if (matches.length !== 1) return [];
    const anime = matches[0];

    const slug = anime.slug;
    if (!slug) return [];

    const serversRes = await fetch(`https://anikage.cc/api/media/anime/${slug}/episodes/${safeEpisode}/servers`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json'
      }
    });
    if (!serversRes.ok) return [];
    const serversJson = await serversRes.json();
    const serverList = serversJson.servers || [];

    const targetServerIds = serverList.map(item => item.providerId || item.id);
    const fetchTasks = [];
    // The sources endpoint allows ~15 calls per IP per 60 s (x-ratelimit-remaining, retry-after: 60),
    // while an episode lists ~20 server/audio pairs. Firing them all at once exhausted the window and
    // left every later episode with only 429s, so query the first few in small batches and stop early.
    let rateLimited = false;

    for (const s of targetServerIds) {
      const sInfo = serverList.find(item => (item.providerId || item.id) === s);
      const subTypes = sInfo?.subTypes || [];

      for (const t of subTypes) {
        fetchTasks.push(async () => {
          if (rateLimited) return [];
          try {
            const srcUrl = `https://anikage.cc/api/media/anime/${slug}/episodes/${safeEpisode}/sources?provider=${s}&type=${t}`;
            const srcOptions = {
              headers: {
                'User-Agent': USER_AGENT,
                'Referer': `https://anikage.cc/watch/${slug}?ep=${safeEpisode}`,
                'Origin': 'https://anikage.cc'
              }
            };
            const srcRes = await anikageTimed(srcUrl, srcOptions, 9000);
            const remaining = Number(srcRes.headers.get('x-ratelimit-remaining'));
            if (srcRes.status === 429 || (Number.isFinite(remaining) && remaining <= 2)) rateLimited = true;
            if (!srcRes.ok) return [];
            const srcJson = await srcRes.json();
            if (srcJson.subType && srcJson.subType !== t) return [];
            const sources = srcJson.sources || [];
            const subtitles = (srcJson.subtitles || []).map(sub => ({
              url: sub.file ? (/^https?:\/\//i.test(sub.file) ? sub.file : `https://og.bakayaro.live/m3u8/${sub.file}`) : null,
              language: sub.label || 'en',
              name: sub.label || 'English'
            })).filter(sub => sub.url);

            const serverNameFormatted = s.charAt(0).toUpperCase() + s.slice(1);
            const isDub = t === 'dub';
            const results = [];

            for (const src of sources) {
              if (!src.url) continue;
              const isM3u8 = src.isM3U8 !== false;
              const streamUrl = /^https?:\/\//i.test(src.url) ? src.url : `https://og.bakayaro.live/${isM3u8 ? 'm3u8' : 'stream'}/${src.url}`;
              const mediaHeaders = Object.assign({
                'Referer': 'https://anikage.cc/', 'Origin': 'https://anikage.cc', 'User-Agent': USER_AGENT
              }, srcJson.headers || {}, src.headers || {});
              // Sources can contain an embed or an expired resolver response. Only expose media.
              const media = await fetch(streamUrl, { method: isM3u8 ? "GET" : "HEAD", headers: mediaHeaders });
              if (!media.ok) continue;
              const contentType = media.headers.get('content-type') || '';
              const manifest = /mpegurl/i.test(contentType) || isM3u8 ? await media.text() : '';
              if (isM3u8 ? !manifest.trimStart().startsWith('#EXTM3U') : !/^video\//i.test(contentType)) continue;
              const actualServerName = src.label || src.quality || serverNameFormatted;
              const quality = src.resolution || 'Auto';
              const typeTag = isDub ? '[DUB]' : '[SUB]';
              const langDisplay = isDub ? '🗣️ English Dub' : '🇯🇵 Japanese Sub';

              results.push({
                name: `${serverNameFormatted} / ${actualServerName} ${typeTag} • ${quality}`,
                title: `${cleanTitle} · Episode ${safeEpisode} | Anikage • ${serverNameFormatted} ${typeTag} • ${quality} | ${langDisplay}`,
                url: streamUrl,
                quality: quality,
                language: isDub ? 'en' : 'ja',
                type: isM3u8 ? 'm3u8' : 'mp4',
                provider: 'Anikage',
                headers: mediaHeaders,
                subtitles: subtitles
              });
            }

            return results;
          } catch (_) {
            return [];
          }
        });
      }
    }

    const settled = [];
    for (let offset = 0; offset < Math.min(fetchTasks.length, ANIKAGE_MAX_SOURCE_CALLS) && !rateLimited; offset += 4) {
      settled.push(...await Promise.all(fetchTasks.slice(offset, Math.min(offset + 4, ANIKAGE_MAX_SOURCE_CALLS)).map(task => task())));
      if (settled.flat().length >= 6) break;
    }
    const allStreams = settled.flat();

    // Sort: 1080p first, then 720p, then others
    allStreams.sort((a, b) => {
      const qA = a.quality.includes('1080') ? 3 : a.quality.includes('720') ? 2 : 1;
      const qB = b.quality.includes('1080') ? 3 : b.quality.includes('720') ? 2 : 1;
      return qB - qA;
    });

    return (await Promise.all(allStreams.map(async stream =>
      stream.type !== "m3u8" || await morrowAccessibleHls(stream.url, stream.headers) ? stream : null))).filter(Boolean);
  } catch (err) {
    console.error(`[Anikage] ${err && err.message ? err.message : err}`);
    return [];
  }
}

module.exports = {
  getStreams
};
globalThis.getStreams = getStreams;

const ANIKAGE_MAX_SOURCE_CALLS = 8;
async function anikageTimed(url, options, ms) {
  let timer;
  try {
    return await Promise.race([fetch(url, options), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Anikage request timeout')), ms);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

// Validate the actual first media route, not just an accessible master playlist.
async function morrowMediaFetch(url, options) {
  let timer;
  try {
    return await Promise.race([fetch(url, options), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Media validation timeout')), 3500);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
async function morrowAccessibleHls(url, headers, playlist) {
  try {
    let base = url, body = playlist;
    for (let depth = 0; depth < 4; depth++) {
      if (!body) {
        const response = await morrowMediaFetch(base, {headers});
        if (!response.ok) return false;
        body = await response.text();
        base = response.url || base;
      }
      if (!body.trimStart().startsWith('#EXTM3U')) return false;
      const lines = body.split(/\r?\n/).map(line => line.trim());
      const variants = [];
      for (let i=0; i<lines.length; i++) if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
        const resolution = /RESOLUTION=(\d+)x(\d+)/i.exec(lines[i]);
        const bandwidth = /(?:^|,)BANDWIDTH=(\d+)/i.exec(lines[i].slice(18));
        const uri = lines.slice(i+1).find(line => line && !line.startsWith('#'));
        if (uri) variants.push({uri,area:resolution?Number(resolution[1])*Number(resolution[2]):0,bitrate:Number(bandwidth?.[1])||0});
      }
      if (variants.length) {
        variants.sort((a,b) => b.area-a.area || b.bitrate-a.bitrate);
        base = new URL(variants[0].uri, base).href; body = null; continue;
      }
      const media = lines.find(line => line && !line.startsWith('#'));
      if (!media) return false;
      const mediaUrl = new URL(media, base).href;
      let response = await morrowMediaFetch(mediaUrl, {headers:{...headers,Range:'bytes=0-1023'}});
      if (response.status === 400 || response.status === 416)
        response = await morrowMediaFetch(mediaUrl, {headers});
      const contentType = response.headers.get('content-type') || '';
      return response.ok && !/text\/html|application\/json/i.test(contentType);
    }
  } catch (_) { return false; }
  return false;
}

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
