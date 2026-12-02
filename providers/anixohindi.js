// AniXoHindi (anixohindi.cc) - Hindi-dubbed anime. Morrow provider, 2026-12.
// The site's own player (embed.anixohindi.cc) is addressed directly by AniList id or MAL id plus the
// episode number inside that entry: /embed/ani/{anilistId}/{ep} and /embed/mal/{malId}/{ep}.
// Each embed page carries an XOR-obfuscated relative MP4 path (_p0 / _k0) served by the same host.
// The AniList route ("Server 1/2") and the MAL route ("Server 3, MAL fallback") can point to different
// encodes, so both are returned when they are distinct files.
const AXH_EMBED = 'https://embed.anixohindi.cc';
const AXH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function axhFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 10000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

function axhDecode(page) {
  const payload = page.match(/const\s+_p0\s*=\s*'([^']+)'/);
  const key = page.match(/const\s+_k0\s*=\s*'([^']+)'/);
  if (!payload || !key) return null;
  let raw;
  try { raw = atob(payload[1]); } catch (_) { return null; }
  let out = '';
  for (let i = 0; i < raw.length; i++) out += String.fromCharCode(raw.charCodeAt(i) ^ key[1].charCodeAt(i % key[1].length));
  return /^\/stream\//.test(out) ? AXH_EMBED + out : (/^https?:\/\//.test(out) ? out : null);
}

function axhUnescape(s) { return String(s || '').replace(/\\(['"\\])/g, '$1').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&'); }

async function axhSource(route, episode, serverLabel) {
  const embedUrl = AXH_EMBED + '/embed/' + route + '/' + episode;
  try {
    const res = await axhFetch(embedUrl, { headers: { 'User-Agent': AXH_UA, Referer: 'https://anixohindi.cc/' } });
    if (!res.ok) return null;
    const page = await res.text();
    // The page states the episode it plays; never accept a different one.
    const ep = page.match(/const\s+episode\s*=\s*(\d+)/);
    if (!ep || Number(ep[1]) !== Number(episode)) return null;
    const url = axhDecode(page);
    if (!url) return null;
    const title = axhUnescape((page.match(/const\s+animeTitle\s*=\s*'((?:\\.|[^'\\])*)'/) || [])[1]);
    const label = (page.match(/label:\s*'([^']+)'/) || [])[1] || 'Hindi Dub';
    const headers = { 'User-Agent': AXH_UA, Referer: AXH_EMBED + '/' };
    // Drop dead links: the stream must answer a byte-range probe with video content.
    const probe = await axhFetch(url, { headers: Object.assign({ Range: 'bytes=0-1' }, headers) }, 8000);
    const type = probe.headers.get('content-type') || '';
    if (!(probe.status === 200 || probe.status === 206) || !/^video\//i.test(type)) return null;
    const size = Number(((probe.headers.get('content-range') || '').split('/')[1]) || probe.headers.get('content-length') || 0);
    const quality = (label.match(/(\d{3,4})p/) || [])[1];
    return { url, headers, title, label, server: serverLabel, size, quality: quality ? quality + 'p' : 'Auto' };
  } catch (_) { return null; }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const anilistId = Number(ctx.anilistId) || 0;
    // Entry MAL id (animeEpisodeMalId) is the MAL id of the AniList entry; animeMalId can be the franchise root.
    const malId = Number(ctx.animeEpisodeMalId || (!anilistId ? ctx.animeMalId : 0)) || 0;
    const ep = mediaType === 'movie' ? 1 : Number(ctx.animeEpisode || episode || 1);
    if ((!anilistId && !malId) || !Number.isInteger(ep) || ep < 1) return [];
    const jobs = [];
    if (anilistId) jobs.push(axhSource('ani/' + anilistId, ep, 'Server 1'));
    if (malId) jobs.push(axhSource('mal/' + malId, ep, anilistId ? 'Server 3 (MAL)' : 'Server 1'));
    const found = (await Promise.all(jobs)).filter(Boolean);
    const out = [];
    const seenSizes = new Set();
    for (const src of found) {
      // Server 1 and 3 often serve the same encode under different tokens; keep distinct files only.
      if (src.size && seenSizes.has(src.size)) continue;
      if (src.size) seenSizes.add(src.size);
      const sizeText = src.size ? ' · ' + (src.size / 1073741824 >= 1 ? (src.size / 1073741824).toFixed(2) + ' GB' : Math.round(src.size / 1048576) + ' MB') : '';
      out.push({
        name: 'AniXoHindi | ' + src.server + ' [Hindi Dub]',
        title: (src.title || ctx.animeTitle || 'Episode') + ' · E' + ep + ' · ' + src.label + sizeText,
        url: src.url,
        quality: src.quality,
        type: 'mp4',
        language: 'hi',
        headers: src.headers,
        provider: 'AniXoHindi'
      });
    }
    return out;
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
