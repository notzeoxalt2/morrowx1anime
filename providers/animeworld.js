// AnimeWorld 1.0.0 (2026-12) — animeworld.ac (Italian: SUB ITA and ITA dub; listed in
// BeeTV as animeworld.so). Each series page links its AniList/MAL entry, so matching is
// pinned to MORROW_MEDIA_CONTEXT's anilistId (or MAL id). The site's episode API returns
// the direct MP4 ("grabber") from its own AnimeWorld server, which is range-checked.
const AW_NAME = 'AnimeWorld';
const AW_ROOT = 'https://www.animeworld.ac';
const AW_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function awFetch(url, options, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: timeoutMs || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs || 10000); })
    ]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
function awHeaders(ref, extra) { return Object.assign({ 'User-Agent': AW_UA, Accept: 'text/html,application/json,*/*;q=0.8', 'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8', Referer: ref || AW_ROOT + '/' }, extra || {}); }
async function awText(url, ref) { const r = await awFetch(url, { headers: awHeaders(ref) }, 10000); if (!r.ok) throw new Error('HTTP ' + r.status); return { url: r.url || url, html: await r.text() }; }
function awSearchTerms(titles) {
  const out = [];
  for (const t of titles) {
    const s = String(t || '').trim(); if (!s) continue;
    out.push(s);
    // "Jujutsu Kaisen 2nd Season" / "Season 2" -> "Jujutsu Kaisen 2" and the bare series name.
    const m = s.match(/^(.*?)(?:\s*[:\-]\s*|\s+)(?:season\s*(\d+)|(\d+)(?:st|nd|rd|th)\s+season|part\s*\d+)\b/i);
    if (m) { if (m[2] || m[3]) out.push(m[1] + ' ' + (m[2] || m[3])); out.push(m[1]); }
  }
  return out.filter((v, i, a) => a.indexOf(v) === i).slice(0, 4);
}

async function getStreams(id, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const anilist = Number(ctx.anilistId) || 0, mal = Number(ctx.animeMalId || ctx.malId) || 0;
    if (!anilist && !mal) return [];
    const number = mediaType === 'movie' ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(number) || number < 1) return [];
    const titles = [ctx.animeTitle].concat(Array.isArray(ctx.animeTitleAliases) ? ctx.animeTitleAliases : []).filter(Boolean);
    if (!titles.length) return [];
    // Collect candidate series pages from a few searches.
    const slugs = [];
    for (const term of awSearchTerms(titles)) {
      try {
        const { html } = await awText(AW_ROOT + '/search?keyword=' + encodeURIComponent(term));
        // Top results of each search only; later searches are narrower/wider variants.
        let taken = 0;
        for (const m of html.matchAll(/href="(\/play\/[^"\/]+)"/g)) { if (taken >= 6) break; if (slugs.indexOf(m[1]) < 0) { slugs.push(m[1]); taken++; } }
      } catch (_) {}
    }
    // Keep only pages whose AniList/MAL link is this entry (SUB and ITA dub are separate pages).
    const pages = (await Promise.all(slugs.slice(0, 20).map(async slug => {
      try {
        const p = await awText(AW_ROOT + slug);
        const a = Number((p.html.match(/anilist\.co\/anime\/(\d+)/) || [])[1] || 0);
        const m = Number((p.html.match(/myanimelist\.net\/anime\/(\d+)/) || [])[1] || 0);
        if (anilist ? a !== anilist && !(!a && mal && m === mal) : m !== mal) return null;
        return Object.assign(p, { slug });
      } catch (_) { return null; }
    }))).filter(Boolean);
    const out = [];
    await Promise.all(pages.map(async page => {
      try {
        let epId = null;
        for (const m of page.html.matchAll(/<a\b[^>]*data-episode-num="([^"]+)"[^>]*>/g)) {
          const num = (m[0].match(/data-num="([^"]+)"/) || [])[1] || m[1];
          if (Number(num) === number || (mediaType === 'movie' && !epId)) { epId = (m[0].match(/data-id="([^"]+)"/) || [])[1]; if (epId) break; }
        }
        if (!epId) return;
        const r = await awFetch(AW_ROOT + '/api/episode/info?id=' + encodeURIComponent(epId) + '&alt=0', { headers: awHeaders(page.url, { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' }) }, 10000);
        if (!r.ok) return;
        const j = await r.json();
        const url = j && j.grabber;
        if (!/^https?:\/\/.+\.mp4(?:[?#]|$)/i.test(String(url || ''))) return;
        // Episode number is in the file name (..._Ep_03_SUB_ITA.mp4); reject mismatches.
        const fileEp = Number((url.match(/_Ep_(\d+)/i) || [])[1] || 0);
        if (mediaType !== 'movie' && fileEp && fileEp !== number) return;
        const headers = { 'User-Agent': AW_UA, Referer: AW_ROOT + '/' };
        const probe = await awFetch(url, { headers: Object.assign({ Range: 'bytes=0-15' }, headers) }, 8000);
        if (!(probe.status === 206 || probe.status === 200) || !/video|octet-stream/i.test(probe.headers.get('content-type') || '')) return;
        const dub = /-ita\./i.test(page.slug) || /_ITA\.mp4/i.test(url) && !/SUB_ITA/i.test(url);
        const title = ((page.html.match(/<h1[^>]*>([^<]+)<\/h1>/) || [])[1] || ctx.animeTitle || '').trim().replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
        out.push({
          name: AW_NAME + ' · ' + (dub ? 'ITA (Dub)' : 'SUB ITA'),
          title: title + (mediaType === 'movie' ? '' : ' · Ep ' + number) + '\n' + decodeURIComponent(url.split('/').pop()),
          url, type: 'mp4', quality: /1080/.test(url) ? '1080p' : 'Auto', language: dub ? 'it' : 'ja', provider: AW_NAME, headers, subtitles: []
        });
      } catch (_) {}
    }));
    return out.sort((a, b) => (a.language === 'ja' ? 0 : 1) - (b.language === 'ja' ? 0 : 1));
  } catch (_) { return []; }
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
