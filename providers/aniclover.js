// AniClover (https://aniclover.cc) - Morrow anime provider, 2026-12.
// The site's watch API is keyed by AniList id: api.aniclover.cc/api/watch/{anilistId}/{sub|dub}/{episode}
// returns HLS behind the beta.zanora.xyz m3u8 proxy (same backend as jjba.lol "Jotaro"), with VTT tracks.
// The proxy only answers when Referer is an allowed front-end domain, so streams carry aniclover headers.
// It also exposes /api/hindi (title search for an official Hindi dub); used when it reports a stream.

const AC_SITE = 'https://aniclover.cc';
const AC_API = 'https://api.aniclover.cc/api';
const AC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AC_MEDIA_HEADERS = { Referer: AC_SITE + '/', Origin: AC_SITE, 'User-Agent': AC_UA };
const AC_TIMEOUT = 12000;

async function acJson(url, timeoutMs) {
  const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': AC_UA, Referer: AC_SITE + '/', Origin: AC_SITE }, timeoutMs: timeoutMs || AC_TIMEOUT });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// AniList entry id for the request: from the media context, else via the entry's MAL id.
async function acAniList(context) {
  if (Number(context.anilistId) > 0) return { id: Number(context.anilistId) };
  const mal = Number(context.animeEpisodeMalId || context.animeMalId);
  if (!mal) return null;
  const r = await fetch('https://graphql.anilist.co', {
    method: 'POST', timeoutMs: 10000,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: 'query($m:Int){Media(idMal:$m,type:ANIME){id title{romaji english} seasonYear}}', variables: { m: mal } })
  });
  if (!r.ok) return null;
  const media = ((await r.json()).data || {}).Media;
  return media ? { id: media.id, title: media.title, year: media.seasonYear } : null;
}

// Drop dead links: the master playlist must load through the proxy with our headers.
async function acAlive(url) {
  try {
    const r = await fetch(url, { headers: AC_MEDIA_HEADERS, timeoutMs: 9000 });
    if (!r.ok) return false;
    return (await r.text()).trimStart().startsWith('#EXTM3U');
  } catch (_) { return false; }
}

function acLang(label) {
  const l = String(label || '').toLowerCase();
  const map = { english: 'en', arabic: 'ar', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru', spanish: 'es', japanese: 'ja', indonesian: 'id', thai: 'th', vietnamese: 'vi', chinese: 'zh', korean: 'ko', malay: 'ms', polish: 'pl', turkish: 'tr', hindi: 'hi' };
  for (const k of Object.keys(map)) if (l.startsWith(k)) return map[k];
  return 'und';
}

function acSubtitles(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .filter(s => s && (s.url || s.file) && !/thumbnail/i.test(String(s.kind || s.label || '')))
    .map(s => ({ url: s.url || s.file, name: s.label || s.lang || 'Subtitle', language: acLang(s.lang || s.label), headers: AC_MEDIA_HEADERS }))
    .filter(s => /^https?:\/\//.test(s.url) && !seen.has(s.url) && seen.add(s.url));
}

async function acSource(anilistId, audio, episode) {
  try {
    const data = await acJson(AC_API + '/watch/' + anilistId + '/' + audio + '/' + episode);
    if (!data || data.success === false) return null;
    const picked = (audio === 'dub' ? data.sdub || data.dub : data.ssub || data.sub) || data;
    const streams = picked.streams || data.streams || [];
    const hls = streams.find(s => s && s.url && (s.type === 'hls' || /m3u8/.test(s.url)));
    const url = (hls && hls.url) || picked.streamUrl || data.streamUrl;
    if (!url || !/^https?:\/\//.test(url)) return null;
    return { url, server: data.server || 'HD1', subtitles: acSubtitles(picked.subtitles || data.subtitles) };
  } catch (_) { return null; }
}

async function acHindi(context, info, season, episode) {
  try {
    const q = new URLSearchParams();
    const english = (info.title && info.title.english) || context.animeTitle;
    q.set('title', String(context.animeTitle || english || ''));
    if (english) q.set('englishTitle', english);
    if (info.title && info.title.romaji) q.set('romajiTitle', info.title.romaji);
    q.set('episode', String(episode));
    q.set('season', String(season));
    if (info.year) q.set('seasonYear', String(info.year));
    const data = await acJson(AC_SITE + '/api/hindi?' + q.toString(), 10000);
    if (!data || !data.success || !data.streamUrl) return null;
    return { url: data.streamUrl, server: 'Hindi', subtitles: [] };
  } catch (_) { return null; }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    const info = await acAniList(context);
    if (!info) return [];
    const number = Number(context.animeEpisode || episode || 1);
    if (!Number.isInteger(number) || number < 1) return [];
    const seasonNumber = Number(context.animeSeason || season || 1);

    const [sub, dub, hindi] = await Promise.all([
      acSource(info.id, 'sub', number),
      acSource(info.id, 'dub', number),
      acHindi(context, info, seasonNumber, number)
    ]);
    const label = context.animeTitle || (info.title && (info.title.english || info.title.romaji)) || 'Episode';
    const candidates = [];
    if (sub) candidates.push({ src: sub, tag: 'SUB', language: 'ja' });
    if (dub && (!sub || dub.url !== sub.url)) candidates.push({ src: dub, tag: 'DUB', language: 'en' });
    if (hindi) candidates.push({ src: hindi, tag: 'Hindi', language: 'hi' });

    const alive = await Promise.all(candidates.map(c => acAlive(c.src.url)));
    return candidates.filter((_, i) => alive[i]).map(c => ({
      name: 'AniClover | ' + c.src.server + ' [' + c.tag + ']',
      title: label + ' • E' + number + ' • ' + c.tag,
      url: c.src.url,
      quality: 'Auto',
      type: 'm3u8',
      language: c.language,
      headers: AC_MEDIA_HEADERS,
      subtitles: c.src.subtitles
    }));
  } catch (_) {
    return [];
  }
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
