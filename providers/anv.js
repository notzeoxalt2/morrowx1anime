// ANV (anv.to) anime provider for Morrow - 2026-12.
// endpoint reference: VyseTV (gitlab.com/ayman707-ux/vysetv), GNU GPL v3.0 - only the endpoints
// were taken from it; this JavaScript is written independently.
//
// Flow: a page of the site hands out a `shiro_watch` cookie -> POST /api/episode with the
// AniList id (+ MAL id) and the episode number inside that AniList entry -> sub and dub variants,
// each on a few mirrors ("Orange", "Pear", ...), proxied through anv.to/stream/... as HLS with
// VTT subtitles. The cookie must ride along with the playlist, segment and subtitle requests.
// Matching is by AniList id only, so later seasons / cours resolve to their own entry.

const ANV_ROOT = 'https://anv.to';
const ANV_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';
const ANV_FALLBACK_PAGE = ANV_ROOT + '/anime/sasaki-and-peeps-season-2-f23c7-episode-9';

function anvFetch(url, options) {
  const opts = Object.assign({ timeoutMs: 12000 }, options || {});
  opts.headers = Object.assign({ 'User-Agent': ANV_UA, Referer: ANV_ROOT + '/' }, opts.headers || {});
  return fetch(url, opts);
}

// The cookie comes with any watch page; the newest one from the RSS feed is the safest pick.
async function anvCookie(fresh) {
  const cache = globalThis.__anvCookie;
  if (!fresh && cache && cache.until > Date.now()) return cache.value;
  let page = ANV_FALLBACK_PAGE;
  try {
    const feed = await (await anvFetch(ANV_ROOT + '/recents.xml')).text();
    const m = /<link>(https:\/\/anv\.to\/anime\/[^<]+)<\/link>/.exec(feed);
    if (m) page = m[1];
  } catch (_) {}
  const r = await anvFetch(page, { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
  const raw = (r.headers.get('set-cookie') || '');
  const m = /shiro_watch=([^;,\s]+)/.exec(raw);
  if (!m) return null;
  const value = 'shiro_watch=' + m[1];
  globalThis.__anvCookie = { value, until: Date.now() + 12 * 3600 * 1000 };
  return value;
}

async function anvEpisode(anilistId, malId, episode, cookie) {
  const r = await anvFetch(ANV_ROOT + '/api/episode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: '*/*', Origin: ANV_ROOT, Cookie: cookie },
    body: JSON.stringify({ anilistId: Number(anilistId), malId: malId ? Number(malId) : null, episode: Number(episode) }),
  });
  return { status: r.status, data: r.status === 200 ? await r.json() : null };
}

function anvAbs(u) { return /^https?:\/\//.test(u) ? u : ANV_ROOT + (u.startsWith('/') ? '' : '/') + u; }

// Highest RESOLUTION in a master playlist; null when the playlist is not live (dead link).
async function anvProbe(url, headers) {
  try {
    const r = await fetch(url, { headers, timeoutMs: 10000 });
    if (!r.ok) return null;
    const text = await r.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return null;
    let best = 0;
    for (const line of text.split('\n')) {
      const m = /^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/.exec(line);
      if (m) best = Math.max(best, Number(m[1]));
    }
    return best ? best + 'p' : 'Auto';
  } catch (_) { return null; }
}

// AniList id of the entry; when the app only knows the entry's MAL id, ask AniList for it.
async function morrowAnilistId(ctx) {
  const id = Number(ctx.anilistId) || 0;
  if (id) return id;
  const mal = Number(ctx.animeMalId) || 0;
  if (!mal) return 0;
  try {
    const r = await fetch('https://graphql.anilist.co', {
      method: 'POST', timeoutMs: 10000,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: 'query($v:Int){Media(idMal:$v,type:ANIME){id}}', variables: { v: mal } }),
    });
    if (!r.ok) return 0;
    const j = await r.json();
    return Number(j && j.data && j.data.Media && j.data.Media.id) || 0;
  } catch (_) { return 0; }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const anilistId = await morrowAnilistId(ctx);
    if (!anilistId) return [];
    const number = Number(ctx.animeEpisode || (mediaType === 'movie' ? 1 : episode) || 1);
    if (!Number.isInteger(number) || number < 1) return [];

    let cookie = await anvCookie(false);
    if (!cookie) return [];
    let got = await anvEpisode(anilistId, ctx.animeMalId, number, cookie);
    if (got.status === 403) {
      cookie = await anvCookie(true);
      if (!cookie) return [];
      got = await anvEpisode(anilistId, ctx.animeMalId, number, cookie);
    }
    const data = got.data;
    if (!data || data.status !== 'ready' || !Array.isArray(data.variants)) return [];

    const headers = { 'User-Agent': ANV_UA, Referer: ANV_ROOT + '/', Origin: ANV_ROOT, Cookie: cookie };
    const title = (ctx.animeTitle || 'Episode') + ' • E' + number;
    const jobs = [];
    for (const variant of data.variants) {
      const kind = String(variant.id || 'sub').toLowerCase() === 'dub' ? 'DUB' : 'SUB';
      for (const src of variant.sources || []) {
        if (!src || !src.url) continue;
        jobs.push((async () => {
          const url = anvAbs(String(src.url));
          const quality = await anvProbe(url, headers);
          if (!quality) return null;
          const subtitles = (src.tracks || [])
            .filter(t => t && t.src && t.kind !== 'thumbnails')
            .map(t => ({
              url: anvAbs(String(t.src)),
              name: t.label || t.language || 'Subtitle',
              language: t.language || 'und',
              format: String(t.type || 'vtt').toLowerCase(),
              headers,
            }));
          return {
            provider: 'ANV',
            name: 'ANV | ' + (src.label || 'Server') + ' [' + kind + ']',
            title: title + ' • ' + (src.label || 'Server'),
            url, type: 'm3u8', quality,
            language: kind === 'DUB' ? 'en' : 'ja',
            headers, subtitles,
          };
        })().catch(() => null));
      }
    }
    return (await Promise.all(jobs)).filter(Boolean);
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
