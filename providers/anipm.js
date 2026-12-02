// ani.pm (https://ani.pm, moved to anipm.pk; mirrors ani.vg) - Morrow anime provider, 2026-12.
// ani.pm publishes an open partner embed keyed by AniList id. Chain (no captcha, no WASM):
//   1. /embed/ani/{anilistId}/{ep}/{sub|dub}  -> embed config JSON with a short-lived nonce
//   2. /api/partner/v1/session?n=&id=&ep=&lang= -> settlar player token (+ sub/dub availability)
//   3. embed.settlar.io/api/embed/session?t=   -> HLS master on media.settlar.io + subtitle tracks
// Cloudflare on both hosts rejects non-browser user agents, so every request sends a browser UA.

const PM_HOSTS = ['https://ani.pm', 'https://anipm.pk', 'https://ani.vg'];
const PM_PLAYER = 'https://embed.settlar.io';
const PM_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PM_MEDIA_HEADERS = { 'User-Agent': PM_UA, Referer: PM_PLAYER + '/', Origin: PM_PLAYER };

async function pmFetch(url, extra, timeoutMs) {
  return fetch(url, { headers: Object.assign({ 'User-Agent': PM_UA, Accept: 'application/json, text/html' }, extra || {}), timeoutMs: timeoutMs || 10000 });
}

// AniList entry id: media context first, else the partner lookup by MAL id.
async function pmAniListId(host, context) {
  if (Number(context.anilistId) > 0) return Number(context.anilistId);
  const mal = Number(context.animeEpisodeMalId || context.animeMalId);
  if (!mal) return 0;
  const r = await pmFetch(host + '/api/partner/v1/lookup?mal=' + mal);
  if (!r.ok) return 0;
  const row = ((await r.json()).data || [])[0];
  return row && row.available && Number(row.anilistId) > 0 ? Number(row.anilistId) : 0;
}

async function pmNonce(host, anilistId, episode, lang) {
  const embed = host + '/embed/ani/' + anilistId + '/' + episode + '/' + lang;
  const r = await pmFetch(embed, { Accept: 'text/html' });
  if (!r.ok) return null;
  const html = await r.text();
  const m = html.match(/<script type="application\/json" id="anipm-embed-config">([\s\S]*?)<\/script>/);
  if (!m) return null;
  const cfg = JSON.parse(m[1]);
  if (!cfg.nonce || !cfg.title || Number(cfg.title.anilistId) !== Number(anilistId)) return null;
  return { nonce: cfg.nonce, embed, title: cfg.title.name };
}

function pmLang(code, label) {
  const c = String(code || '').toLowerCase();
  if (/^[a-z]{2}$/.test(c)) return c;
  return /english/i.test(String(label || '')) ? 'en' : 'und';
}

async function pmSource(host, anilistId, episode, lang, nonce, embed) {
  const q = new URLSearchParams({ n: nonce, id: String(anilistId), adult: '1', ep: String(episode), lang, hardsub: '0' });
  const r = await pmFetch(host + '/api/partner/v1/session?' + q.toString(), { Referer: embed });
  if (!r.ok) return null;
  const session = await r.json();
  if (!session.token || Number(session.episode) !== Number(episode) || session.lang !== lang) return null;
  const s = await pmFetch(PM_PLAYER + '/api/embed/session?t=' + encodeURIComponent(session.token), { Referer: PM_PLAYER + '/embed/v1?t=' + session.token });
  if (!s.ok) return null;
  const player = await s.json();
  if (!player.source || !/^https:\/\//.test(player.source) || (player.kind && !/^(hls|mp4|file)$/.test(player.kind))) return null;
  const subtitles = (player.subtitles || [])
    .filter(t => t && t.url && /^https:\/\//.test(t.url))
    .map(t => ({ url: t.url, name: t.label || 'Subtitle', language: pmLang(t.srclang, t.label), headers: PM_MEDIA_HEADERS }));
  return { url: player.source, kind: player.kind || 'hls', title: player.title, audioLang: player.audioLang, subtitles, availability: session.availability || {} };
}

// Drop dead links: the master must come back as a playlist (or an mp4 range).
async function pmAlive(src) {
  try {
    const headers = Object.assign({}, PM_MEDIA_HEADERS);
    if (src.kind !== 'hls') headers.Range = 'bytes=0-1';
    const r = await fetch(src.url, { headers, timeoutMs: 9000 });
    if (!r.ok) return false;
    if (src.kind !== 'hls') return true;
    return (await r.text()).trimStart().startsWith('#EXTM3U');
  } catch (_) { return false; }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  const context = globalThis.MORROW_MEDIA_CONTEXT || {};
  const number = Number(context.animeEpisode || episode || 1);
  if (!Number.isInteger(number) || number < 1) return [];
  for (const host of PM_HOSTS) {
    try {
      const anilistId = await pmAniListId(host, context);
      if (!anilistId) return [];
      const first = await pmNonce(host, anilistId, number, 'sub');
      if (!first) continue;
      const sub = await pmSource(host, anilistId, number, 'sub', first.nonce, first.embed).catch(() => null);
      let dub = null;
      if (!sub || sub.availability.dub !== false) {
        // The shell reuses its nonce when switching language; only fetch a fresh one if that fails.
        dub = await pmSource(host, anilistId, number, 'dub', first.nonce, first.embed).catch(() => null);
        if (!dub) {
          const second = await pmNonce(host, anilistId, number, 'dub').catch(() => null);
          if (second) dub = await pmSource(host, anilistId, number, 'dub', second.nonce, second.embed).catch(() => null);
        }
      }
      const candidates = [];
      if (sub) candidates.push({ src: sub, tag: 'SUB', language: sub.audioLang || 'ja' });
      if (dub) candidates.push({ src: dub, tag: 'DUB', language: dub.audioLang || 'en' });
      if (!candidates.length) continue;
      const alive = await Promise.all(candidates.map(c => pmAlive(c.src)));
      return candidates.filter((_, i) => alive[i]).map(c => ({
        name: 'ani.pm | Settlar [' + c.tag + ']',
        title: (c.src.title || (first.title + ' — Episode ' + number)) + ' • ' + c.tag,
        url: c.src.url,
        quality: 'Auto',
        type: c.src.kind === 'hls' ? 'm3u8' : 'mp4',
        language: c.language,
        headers: PM_MEDIA_HEADERS,
        subtitles: c.src.subtitles
      }));
    } catch (_) { /* try the next mirror */ }
  }
  return [];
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
