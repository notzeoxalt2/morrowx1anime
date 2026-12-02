// AnimeParadise (animeparadise.moe) - anime (Japanese audio, multi-language subtitles). Morrow provider, 2026-12.
// Backend: api.animeparadise.moe (search / episode list, rows carry AniList cover URLs -> AniList id),
// the Next.js server action "getEpisode" on www.animeparadise.moe (returns streamLink + subtitles),
// and stream.animeparadise.moe/m3u8?url=<streamLink> (own HLS proxy; segments come from /ts?url=...).
const AP_SITE = 'https://www.animeparadise.moe';
const AP_API = 'https://api.animeparadise.moe';
const AP_STREAM = 'https://stream.animeparadise.moe';
const AP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// Server-action id of "getEpisode" (Dec 2026 build). Re-discovered from the page chunks when it changes.
const AP_ACTION_ID = '7ff012b7fa8a1ebeb37f9cd6757e285e3e0f73b90b';
const AP_SUB_LANG = { english: 'en', spanish: 'es', portuguese: 'pt', italian: 'it', french: 'fr', german: 'de', arabic: 'ar', russian: 'ru', indonesian: 'id', thai: 'th', vietnamese: 'vi', japanese: 'ja', hindi: 'hi' };

async function apFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 10000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function apJson(url) {
  const res = await apFetch(url, { headers: { 'User-Agent': AP_UA, Accept: 'application/json', Origin: AP_SITE, Referer: AP_SITE + '/' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
function apNorm(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
function apAniListIdOf(row) {
  const img = row && row.posterImage ? (row.posterImage.large || row.posterImage.medium || row.posterImage.small || '') : '';
  const m = String(img).match(/anilistcdn\/media\/anime\/cover\/[a-z]+\/(?:bx|b)?(\d+)-/);
  return m ? Number(m[1]) : 0;
}

async function apAniList(ctx) {
  const id = Number(ctx.anilistId) || 0;
  const mal = Number(ctx.animeEpisodeMalId || ctx.animeMalId) || 0;
  if (!id && !mal) return null;
  const query = 'query($id:Int,$mal:Int){Media(id:$id,idMal:$mal,type:ANIME){id format episodes startDate{year} title{romaji english}}}';
  const res = await apFetch('https://graphql.anilist.co', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: id ? { id } : { mal } })
  }, 8000);
  if (!res.ok) return null;
  return ((await res.json()).data || {}).Media || null;
}

async function apSearch(q) {
  try { const j = await apJson(AP_API + '/search?q=' + encodeURIComponent(q)); return Array.isArray(j.data) ? j.data : []; } catch (_) { return []; }
}

// Parse a React Server Components payload ("<id>:<json>" lines) and return the getEpisode result.
function apParseAction(text) {
  for (const line of String(text).split('\n')) {
    const m = line.match(/^[0-9a-f]+:(\{"episode".*)$/);
    if (!m) continue;
    try { const v = JSON.parse(m[1]); if (v && v.episode) return v; } catch (_) {}
  }
  return null;
}

async function apCallAction(actionId, uid, origin) {
  const url = AP_SITE + '/watch/' + encodeURIComponent(uid) + '?origin=' + encodeURIComponent(origin);
  const res = await apFetch(url, {
    method: 'POST',
    headers: { 'User-Agent': AP_UA, 'Next-Action': actionId, 'Content-Type': 'text/plain;charset=UTF-8', Accept: 'text/x-component', Origin: AP_SITE, Referer: url },
    body: JSON.stringify([uid, origin])
  }, 12000);
  if (!res.ok) return null;
  return apParseAction(await res.text());
}

async function apDiscoverAction(uid, origin) {
  const page = await apFetch(AP_SITE + '/watch/' + encodeURIComponent(uid) + '?origin=' + encodeURIComponent(origin), { headers: { 'User-Agent': AP_UA } });
  if (!page.ok) return null;
  const chunks = [...new Set([...(await page.text()).matchAll(/\/_next\/static\/chunks\/[A-Za-z0-9_.-]+\.js/g)].map(m => m[0]))];
  const found = await Promise.all(chunks.map(async path => {
    try {
      const r = await apFetch(AP_SITE + path, { headers: { 'User-Agent': AP_UA } }, 10000);
      const js = r.ok ? await r.text() : '';
      const m = js.match(/createServerReference\)\("([0-9a-f]{40,})",[^)]*?"getEpisode"\)/);
      return m ? m[1] : null;
    } catch (_) { return null; }
  }));
  return found.find(Boolean) || null;
}

async function apHlsOk(url, headers) {
  const res = await apFetch(url, { headers }, 10000);
  if (!res.ok) return null;
  const body = (await res.text()).trim();
  if (!body.startsWith('#EXTM3U')) return null;
  const heights = [...body.matchAll(/#EXT-X-STREAM-INF:[^\n]*RESOLUTION=\d+x(\d+)/g)].map(m => Number(m[1]));
  const variant = (body.split(/\r?\n/).find(l => l && !l.startsWith('#')) || '').trim();
  if (variant) {
    const v = await apFetch(new URL(variant, url).href, { headers }, 10000);
    if (!v.ok || !(await v.text()).trim().startsWith('#EXTM3U')) return null;
  }
  return { maxHeight: heights.length ? Math.max(...heights) : 0 };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const ctxTitle = ctx.animeTitle ? String(ctx.animeTitle) : '';
    // AniList entry (needed for romaji search title, and for the id when the context only has a MAL id).
    const [media, ctxRows] = await Promise.all([apAniList(ctx).catch(() => null), ctxTitle ? apSearch(ctxTitle) : Promise.resolve([])]);
    const anilistId = Number(ctx.anilistId) || (media && media.id) || 0;
    if (!anilistId) return [];
    const isMovie = mediaType === 'movie' || !!(media && /MOVIE/.test(media.format || ''));
    const ep = isMovie ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(ep) || ep < 1) return [];

    let show = ctxRows.find(r => apAniListIdOf(r) === anilistId);
    if (!show && media) {
      const queries = [...new Set([media.title.romaji, media.title.english].filter(q => q && apNorm(q) !== apNorm(ctxTitle)))];
      for (const rows of await Promise.all(queries.map(apSearch))) { show = rows.find(r => apAniListIdOf(r) === anilistId); if (show) break; }
    }
    if (!show) return [];

    const list = await apJson(AP_API + '/anime/' + encodeURIComponent(show._id) + '/episode');
    const entry = (list.data || []).find(e => Number(e.number) === ep && e.uid);
    if (!entry) return [];

    let data = await apCallAction(AP_ACTION_ID, entry.uid, show._id).catch(() => null);
    if (!data) {
      const fresh = await apDiscoverAction(entry.uid, show._id).catch(() => null);
      if (fresh && fresh !== AP_ACTION_ID) data = await apCallAction(fresh, entry.uid, show._id).catch(() => null);
    }
    const epData = data && data.episode;
    if (!epData || !epData.streamLink || epData.uid !== entry.uid || Number(epData.number) !== ep) return [];

    const headers = { 'User-Agent': AP_UA, Referer: AP_SITE + '/', Origin: AP_SITE };
    const url = AP_STREAM + '/m3u8?url=' + epData.streamLink;
    const hls = await apHlsOk(url, headers);
    if (!hls) return [];
    // Full-URL WebVTT tracks play everywhere; bare ids are ASS files on a third-party drive and are skipped.
    const subtitles = (epData.subData || [])
      .filter(s => s && /^https?:\/\//.test(s.src || ''))
      .map(s => ({ url: s.src, name: s.label || 'Subtitles', language: AP_SUB_LANG[String(s.label || '').toLowerCase().split(/[\s(]/)[0]] || 'und', format: s.type || 'vtt', headers }));
    const showTitle = (show.alternativeTitle && (show.alternativeTitle.english || show.alternativeTitle.romaji)) || show.title;
    return [{
      name: 'AnimeParadise [SUB]',
      title: showTitle + ' · E' + ep + (epData.title ? ' · ' + epData.title : '') + (subtitles.length ? ' · Subs: ' + subtitles.map(s => s.name).join(', ') : ''),
      url,
      type: 'm3u8',
      quality: hls.maxHeight ? hls.maxHeight + 'p' : 'Auto',
      language: 'ja',
      headers,
      subtitles,
      provider: 'AnimeParadise'
    }];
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
