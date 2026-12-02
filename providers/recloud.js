// ReCloud / NovusCloud (cdn.4animo.xyz -> novuscloud.buzz) anime provider for Morrow - 2026-12.
// endpoint reference: VyseTV (gitlab.com/ayman707-ux/vysetv), GNU GPL v3.0 - only the endpoints
// were taken from it; this JavaScript is written independently.
//
// Flow: /embed/ani/<anilistId>/<episode>/<sub|dub> page -> its `sourcesUrl` JSON -> HLS file plus
// ASS/VTT subtitle tracks (and intro/outro times). Keyed by AniList id and the episode number
// inside that AniList entry, so later seasons resolve to their own entry. The embed page title
// ("Ep 3: ...") is checked against the requested episode.

const RC_ENTRY = 'https://cdn.4animo.xyz';
const RC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';

async function rcText(url, referer, extra) {
  const r = await fetch(url, {
    timeoutMs: 12000,
    headers: Object.assign({ 'User-Agent': RC_UA, Referer: referer }, extra || {}),
  });
  if (!r.ok) throw new Error('ReCloud HTTP ' + r.status);
  return { text: await r.text(), url: r.url || url };
}

async function rcVariant(anilistId, number, dub) {
  const embed = RC_ENTRY + '/embed/ani/' + anilistId + '/' + number + '/' + (dub ? 'dub' : 'sub') + '?k=1';
  const page = await rcText(embed, 'https://google.com/');
  const finalUrl = page.url && /^https?:\/\//.test(page.url) ? page.url : embed;
  const origin = new URL(finalUrl).origin;
  const path = /var\s+sourcesUrl\s*=\s*['"]([^'"]+)['"]/.exec(page.text);
  if (!path) return null;
  const pageTitle = (/<title>([^<]*)<\/title>/i.exec(page.text) || [])[1] || '';
  const epTag = /\bEp\s*0*(\d+)\b/i.exec(pageTitle);
  if (epTag && Number(epTag[1]) !== number) return null;
  const abs = u => (/^https?:\/\//.test(u) ? u : origin + (u.startsWith('/') ? '' : '/') + u);
  const json = JSON.parse((await rcText(abs(path[1]), finalUrl, { Accept: 'application/json, text/plain, */*' })).text);
  const file = json && Array.isArray(json.sources) && json.sources[0] && json.sources[0].file;
  if (!file) return null;
  const headers = { 'User-Agent': RC_UA, Referer: origin + '/', Origin: origin };
  const url = abs(String(file));
  // Drop dead links: the playlist must answer with an HLS manifest.
  const check = await fetch(url, { headers, timeoutMs: 10000 });
  if (!check.ok) return null;
  const playlist = await check.text();
  if (!playlist.trimStart().startsWith('#EXTM3U')) return null;
  // The dub carries its English audio as a separate rendition; a "dub" without one is not a dub.
  const audio = playlist.split('\n').filter(l => /^#EXT-X-MEDIA:.*TYPE=AUDIO/.test(l));
  if (dub && audio.length && !audio.some(l => /LANGUAGE="(?:en|eng)"/i.test(l))) return null;
  let best = 0;
  for (const line of playlist.split('\n')) {
    const m = /^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/.exec(line);
    if (m) best = Math.max(best, Number(m[1]));
  }
  const subtitles = (json.tracks || [])
    .filter(t => t && t.file && t.kind !== 'thumbnails')
    .map(t => {
      const label = String(t.label || 'English');
      return {
        url: abs(String(t.file)),
        name: label,
        language: /^english/i.test(label) ? 'en' : 'und',
        format: String(t.format || (/\.ass\b/.test(t.file) ? 'ass' : 'vtt')).toLowerCase(),
        headers,
      };
    });
  const episodeName = pageTitle.replace(/\s*-\s*[^-]*$/, '').trim();
  return { url, headers, subtitles, quality: best ? best + 'p' : 'Auto', episodeName, host: new URL(origin).hostname };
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
    const results = await Promise.all([false, true].map(dub => rcVariant(anilistId, number, dub).catch(() => null)));
    const out = [];
    results.forEach((r, i) => {
      if (!r) return;
      const dub = i === 1;
      out.push({
        provider: 'ReCloud',
        name: 'ReCloud | ' + r.quality + ' [' + (dub ? 'DUB' : 'SUB') + ']',
        title: (ctx.animeTitle || 'Episode') + ' • ' + (r.episodeName || 'Ep ' + number),
        url: r.url, type: 'm3u8', quality: r.quality,
        language: dub ? 'en' : 'ja',
        headers: r.headers, subtitles: r.subtitles,
      });
    });
    return out;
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
