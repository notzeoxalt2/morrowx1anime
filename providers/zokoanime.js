/**
 * Morrow Standalone Anime Scraper: ZokoAnime (zokoanime.video)
 * MAL ID -> XOR-obfuscated window.__P payload -> HLS + Subtitles (Sub & Dub)
 */
const ZK_BASE = 'https://zokoanime.video/';
const ZK_KEY = 'otaku-embed-v1';
const ZK_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';

async function zkFetch(url, opts = {}, timeoutMs = 7000) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, { ...opts, headers: { 'User-Agent': ZK_UA, Referer: ZK_BASE, ...(opts.headers || {}) } }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('ZokoAnime timeout')), timeoutMs); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

function zkDecodeB64(value) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const input = String(value).replace(/\s/g, '');
  if (!input || input.length % 4 !== 0) return [];
  const bytes = [];
  for (let i = 0; i < input.length; i += 4) {
    const a = alpha.indexOf(input[i]), b = alpha.indexOf(input[i + 1]);
    const c = input[i + 2] === '=' ? 0 : alpha.indexOf(input[i + 2]);
    const d = input[i + 3] === '=' ? 0 : alpha.indexOf(input[i + 3]);
    if (a < 0 || b < 0 || c < 0 || d < 0) return [];
    bytes.push((a << 2) | (b >> 4));
    if (input[i + 2] !== '=') bytes.push(((b & 15) << 4) | (c >> 2));
    if (input[i + 3] !== '=') bytes.push(((c & 3) << 6) | d);
  }
  return bytes;
}

function zkDeobfuscate(blob) {
  const enc = zkDecodeB64(blob);
  const dec = new Array(enc.length);
  for (let i = 0; i < enc.length; i++) dec[i] = enc[i] ^ ZK_KEY.charCodeAt(i % ZK_KEY.length);
  let out = '';
  for (let i = 0; i < dec.length;) {
    const b1 = dec[i++];
    if (b1 < 0x80) out += String.fromCharCode(b1);
    else if (b1 >= 0xc2 && b1 <= 0xdf) out += String.fromCharCode(((b1 & 0x1f) << 6) | (dec[i++] & 0x3f));
    else if (b1 >= 0xe0 && b1 <= 0xef) out += String.fromCharCode(((b1 & 0x0f) << 12) | ((dec[i++] & 0x3f) << 6) | (dec[i++] & 0x3f));
    else {
      const cp = ((b1 & 7) << 18) | ((dec[i++] & 0x3f) << 12) | ((dec[i++] & 0x3f) << 6) | (dec[i++] & 0x3f);
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    }
  }
  return JSON.parse(out);
}

async function zkResolveMal(id, mediaType) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const season = Number(ctx.animeSeason || 1);
  // The media-level MAL ID belongs to the franchise's base entry. For a
  // mapped later installment, prefer that episode's AniZip MAL crosswalk or
  // resolve the selected AniList entry below; using the base ID with a local
  // episode number can silently request a different season/title.
  let malId = Number(ctx.animeEpisodeMalId) || null;
  let anilistId = Number(ctx.anilistId) || null;
  let title = String(ctx.animeTitle || '').trim();
  if (!anilistId && /^anilist:(\d+)$/i.test(String(id))) anilistId = Number(RegExp.$1);
  if (!title && globalThis.TMDB_API_KEY && /^\d+$/.test(String(id).replace(/^tmdb:/, ''))) {
    try {
      const r = await zkFetch(`https://api.themoviedb.org/3/${mediaType === 'movie' ? 'movie' : 'tv'}/${String(id).replace(/^tmdb:/, '')}?api_key=${globalThis.TMDB_API_KEY}`);
      if (r.ok) { const j = await r.json(); title = j.name || j.title || j.original_name || ''; }
    } catch (_) {}
  }
  if (!malId && (anilistId || title)) {
    try {
      const q = anilistId
        ? { query: 'query($id:Int){Media(id:$id,type:ANIME){idMal title{english romaji}}}', variables: { id: anilistId } }
        : { query: 'query($s:String){Media(search:$s,type:ANIME){idMal title{english romaji}}}', variables: { s: title } };
      const r = await zkFetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(q)
      });
      if (r.ok) {
        const j = await r.json();
        malId = j?.data?.Media?.idMal || null;
        title = title || j?.data?.Media?.title?.english || j?.data?.Media?.title?.romaji || '';
      }
    } catch (_) {}
  }
  if (!malId && season <= 1) malId = Number(ctx.malId) || null;
  return { malId, title: title || 'Anime' };
}

async function getStreams(id, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    if (mediaType !== 'movie' && Number(season) > 1 &&
        (ctx.animeEpisodeNumbering !== 'anilist-entry' || !Number(ctx.anilistId) || !Number(ctx.animeEpisode))) return [];
    const { malId, title } = await zkResolveMal(id, mediaType);
    if (!malId) return [];
    const ep = mediaType === 'movie' ? 1 : Math.max(1, parseInt(ctx.animeEpisode || episode, 10) || 1);

    const tasks = ['sub', 'dub'].map(async (audio) => {
      try {
        const r = await zkFetch(`${ZK_BASE}stream/mal/${malId}/${ep}/${audio}`);
        if (!r.ok) return null;
        const html = await r.text();
        const m = html.match(/window\.__P\s*=\s*["']([^"']+)["']/);
        if (!m) return null;
        const payload = zkDeobfuscate(m[1]);
        if (!payload?.src) return null;
        const subs = (Array.isArray(payload.subtitles) ? payload.subtitles : [])
          .filter(t => t?.src)
          .map(t => ({ url: t.src, language: t.label || t.lang || 'en', name: t.label || 'English' }));
        const isDub = audio === 'dub';
        return {
          provider: 'ZokoAnime',
          name: `ZokoAnime [${isDub ? 'DUB' : 'SUB'}] • Auto`,
          title: `${title} • Episode ${ep} | ZokoAnime [${isDub ? 'DUB' : 'SUB'}]`,
          url: payload.src,
          type: 'm3u8',
          quality: 'Auto',
          language: isDub ? 'en' : 'ja',
          headers: { Referer: ZK_BASE, 'User-Agent': ZK_UA },
          subtitles: subs
        };
      } catch (_) { return null; }
    });

    return (await Promise.all(tasks)).filter(Boolean);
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
