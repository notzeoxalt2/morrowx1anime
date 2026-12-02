/**
 * Morrow Standalone Anime Scraper: AniTVPlus (animetvplus.xyz / embed.animetvplus.site)
 * MAL ID -> /home/api/v1/resolve -> UQLoad Dean-Edwards Unpack -> HLS + Subtitles
 */
const ATP_SEARCH = 'https://search.animetvplus.site';
const ATP_EMBED = 'https://embed.animetvplus.site';
const ATP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36';

async function atpFetch(url, opts = {}, timeoutMs = 8000) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, { ...opts, headers: { 'User-Agent': ATP_UA, ...(opts.headers || {}) } }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('AniTVPlus timeout')), timeoutMs); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

function atpUnpack(html) {
  const m = String(html).match(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/);
  if (!m) return '';
  const radix = Number(m[2]), count = Number(m[3]);
  const unesc = s => s.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  const dict = unesc(m[4]).split('|');
  const alpha = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const tok = n => n < radix ? alpha[n] : tok(Math.floor(n / radix)) + alpha[n % radix];
  const lut = {};
  for (let i = 0; i < count; i++) if (dict[i]) lut[tok(i)] = dict[i];
  return unesc(m[1]).replace(/\b\w+\b/g, w => lut[w] || w);
}

async function atpResolveMal(id, mediaType) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const season = Number(ctx.animeSeason || 1);
  // `malId` is the parent series mapping. Later installments need their own
  // crosswalk so a season-local episode number cannot be applied to the base
  // entry by mistake.
  let malId = Number(ctx.animeEpisodeMalId) || null;
  let anilistId = Number(ctx.anilistId) || null;
  let title = String(ctx.animeTitle || '').trim();
  if (!anilistId && /^anilist:(\d+)$/i.test(String(id))) anilistId = Number(RegExp.$1);
  if (!title && globalThis.TMDB_API_KEY && /^\d+$/.test(String(id).replace(/^tmdb:/, ''))) {
    try {
      const r = await atpFetch(`https://api.themoviedb.org/3/${mediaType === 'movie' ? 'movie' : 'tv'}/${String(id).replace(/^tmdb:/, '')}?api_key=${globalThis.TMDB_API_KEY}`);
      if (r.ok) { const j = await r.json(); title = j.name || j.title || j.original_name || ''; }
    } catch (_) {}
  }
  if (!malId && (anilistId || title)) {
    try {
      const q = anilistId
        ? { query: 'query($id:Int){Media(id:$id,type:ANIME){idMal title{english romaji}}}', variables: { id: anilistId } }
        : { query: 'query($s:String){Media(search:$s,type:ANIME){idMal title{english romaji}}}', variables: { s: title } };
      const r = await atpFetch('https://graphql.anilist.co', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(q)
      });
      if (r.ok) {
        const j = await r.json();
        malId = j?.data?.Media?.idMal || null;
        title = title || j?.data?.Media?.title?.english || j?.data?.Media?.title?.romaji || '';
      }
    } catch (_) {}
  }
  // A fuzzy search result is not a safe substitute for a known later
  // installment when AniList resolution is unavailable.
  if (!malId && title && (!anilistId || season <= 1)) {
    try {
      const r = await atpFetch(`${ATP_SEARCH}/v1/search?q=${encodeURIComponent(title)}&offset=0&limit=5`);
      if (r.ok) { const j = await r.json(); malId = j?.data?.[0]?.mal_id || null; }
    } catch (_) {}
  }
  if (!malId && season <= 1) malId = Number(ctx.malId) || null;
  return { malId, title: title || 'Anime' };
}

async function getStreams(id, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const { malId, title } = await atpResolveMal(id, mediaType);
    if (!malId) return [];
    const ep = mediaType === 'movie' ? 1 : Math.max(1, parseInt(ctx.animeEpisode || episode, 10) || 1);

    const r = await atpFetch(`${ATP_EMBED}/home/api/v1/resolve?mal=${malId}&ep=${ep}`, { headers: { Accept: 'application/json' } });
    if (!r.ok) return [];
    const resolved = await r.json();
    const embedUrl = resolved?.uqload?.embed_url;
    if (!resolved?.ok || !embedUrl) return [];

    const er = await atpFetch(embedUrl, { headers: { Accept: 'text/html', Referer: ATP_EMBED + '/' } });
    if (!er.ok) return [];
    const html = await er.text();
    const unpacked = atpUnpack(html) || html;
    const m3u8 = unpacked.match(/https?:\/\/[^"'\s<>]+?\.m3u8(?:\?[^"'\s<>]*)?/i)?.[0];
    if (!m3u8) return [];

    const subs = [];
    const subRe = /\{[^{}]*file\s*:\s*["']([^"']+\.(?:vtt|srt|ass)[^"']*)["'][^{}]*label\s*:\s*["']([^"']+)["'][^{}]*\}/gi;
    let sm;
    while ((sm = subRe.exec(unpacked))) {
      if (!/empty\.srt|upload captions/i.test(sm[1] + sm[2])) {
        subs.push({ url: sm[1].startsWith('http') ? sm[1] : new URL(sm[1], embedUrl).href, language: sm[2], name: sm[2] });
      }
    }

    const embedOrigin = new URL(embedUrl).origin;
    return [{
      provider: 'AniTVPlus',
      name: 'AniTVPlus (UQLoad) [SUB] • Auto',
      title: `${title} • Episode ${ep} | AniTVPlus`,
      url: m3u8.replace(/&amp;/gi, '&'),
      type: 'm3u8',
      quality: 'Auto',
      language: 'ja',
      headers: { Referer: embedUrl, Origin: embedOrigin, 'User-Agent': ATP_UA },
      subtitles: subs
    }];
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
