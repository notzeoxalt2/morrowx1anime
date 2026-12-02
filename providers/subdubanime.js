// SubDub Anime (https://www.subdubanime.site) - Hindi dubbed (official + fan dub) anime. Morrow provider, 2026-12.
//
// The Blogger front-end plays everything through the "Blakite" API, which is keyed by TMDB id:
//   https://blakiteapi.xyz/api/get.php?tmdbId=<id>&id=<season>-<episode>   (series)
//   https://blakiteapi.xyz/api/get.php?tmdbId=<id>                         (movies)
// -> {dataId, format: MP4|M3U8, qid, ranges, language: ORG|Fandub|English Dubbed|...}
// Media is served straight from Rumble's CDN:
//   MP4 : https://hugh.cdn.rumble.cloud/video/<dataId>.<code>.mp4
//   HLS : https://hugh.cdn.rumble.cloud/video/<dataId>.<code>.tar?r_file=chunklist.m3u8&...&r_range=<a-b>
// (code per height: 240 oaa, 360 baa, 480 caa, 720 gaa, 1080 haa). Not every rendition exists, so
// each candidate is checked and only working ones are returned.
// Alternate language versions of the same title use zero-padded ids ("0"+id = Hindi fan dub, ...).
// AG48 Anime's "BK" server uses the same API.

const BK_API = "https://blakiteapi.xyz/api/get.php";
const BK_CDN = "https://hugh.cdn.rumble.cloud/video/";
const BK_REFERER = "https://iframe985413457.blogspot.com/";
const BK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BK_CODES = { 240: "oaa", 360: "baa", 480: "caa", 720: "gaa", 1080: "haa" };
const BK_ORDER = [240, 360, 480, 720, 1080];
const BK_TIMEOUT = 9000;

function bkFetch(url, options, timeoutMs) {
  const ms = timeoutMs || BK_TIMEOUT;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout " + url)), ms + 500); });
  const opts = Object.assign({ timeoutMs: ms }, options || {});
  opts.headers = Object.assign({ "User-Agent": BK_UA, Referer: BK_REFERER }, (options && options.headers) || {});
  return Promise.race([fetch(url, opts), timeout]).finally(() => clearTimeout(timer));
}

async function bkGet(key, season, episode, isMovie) {
  const url = BK_API + "?tmdbId=" + encodeURIComponent(key) + (isMovie ? "" : "&id=" + season + "-" + episode);
  try {
    const res = await bkFetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const j = await res.json();
    return j && j.success && j.data && j.data.dataId ? j.data : null;
  } catch (e) {
    return null;
  }
}

function bkLanguage(data) {
  const text = String(data.language || "") + " " + String(data.animeTitle || "");
  if (/english\s*dub/i.test(text)) return { code: "en", label: "English Dub" };
  if (/english\s*sub/i.test(text)) return { code: "ja", label: "Japanese · English Sub" };
  if (/hindi\s*sub/i.test(text)) return { code: "ja", label: "Japanese · Hindi Sub" };
  if (/fan\s*dub|fandub/i.test(text)) return { code: "hi", label: "Hindi Fan Dub" };
  return { code: "hi", label: "Hindi" }; // "ORG" = official Hindi dub
}

function bkCandidates(data) {
  const id = data.dataId;
  const isHls = String(data.format || "").toUpperCase() === "M3U8";
  const out = [];
  if (isHls && data.ranges) {
    String(data.ranges).split(/\r?\n/).forEach(line => {
      const m = line.match(/(\d+-\d+)\s*\(\s*(\d+)\s*p\s*\)/i);
      if (!m || !BK_CODES[m[2]]) return;
      out.push({
        height: Number(m[2]),
        type: "hls",
        url: BK_CDN + id + "." + BK_CODES[m[2]] + ".tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl&r_range=" + m[1]
      });
    });
  }
  if (!out.length) {
    const n = Math.min(Number(data.qid) || BK_ORDER.length, BK_ORDER.length);
    for (let i = 0; i < n; i++) {
      const h = BK_ORDER[i];
      out.push({
        height: h,
        type: isHls ? "hls" : "mp4",
        url: isHls
          ? BK_CDN + id + "." + BK_CODES[h] + ".tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl"
          : BK_CDN + id + "." + BK_CODES[h] + ".mp4"
      });
    }
  }
  return out.sort((a, b) => b.height - a.height);
}

// HEAD for MP4 (never stream the file), playlist body for HLS.
async function bkWorks(c) {
  try {
    if (c.type === "mp4") {
      const res = await bkFetch(c.url, { method: "HEAD" }, 6000);
      const ct = String(res.headers.get("content-type") || "").toLowerCase();
      const len = Number(res.headers.get("content-length") || 0);
      return res.ok && /video|octet/.test(ct) && (!len || len > 20 * 1024 * 1024);
    }
    const res = await bkFetch(c.url, {}, 6000);
    if (!res.ok) return false;
    const body = await res.text();
    if (body.indexOf("#EXTM3U") < 0) return false;
    let total = 0;
    body.replace(/#EXTINF:([\d.]+)/g, (_, d) => { total += Number(d); return _; });
    return total === 0 || total > 300; // reject previews / trailers
  } catch (e) {
    return false;
  }
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const raw = String(tmdbId || "").replace(/^tmdb:/i, "");
    if (!/^\d+$/.test(raw)) return [];
    const isMovie = mediaType === "movie" || (mediaType === "anime" && season == null && episode == null);
    const s = Math.max(1, parseInt(season, 10) || 1);
    const e = Math.max(1, parseInt(episode, 10) || 1);
    // Main entry plus zero-padded alternate-language entries.
    const keys = [raw, "0" + raw, "00" + raw, "000" + raw, "0000" + raw];
    const entries = (await Promise.all(keys.map(k => bkGet(k, s, e, isMovie)))).filter(Boolean);
    const seen = {};
    const jobs = [];
    entries.forEach(data => {
      if (seen[data.dataId]) return;
      seen[data.dataId] = true;
      // The API echoes what it served; never accept a different title/episode.
      if (String(data.tmdbId || "").replace(/^0+/, "") !== raw) return;
      if (!isMovie && (Number(data.seasonNumber) !== s || Number(data.episodeNumber) !== e)) return;
      if (isMovie && /series/i.test(String(data.type || ""))) return;
      const lang = bkLanguage(data);
      const show = String(data.animeTitle || "").trim();
      bkCandidates(data).forEach(c => jobs.push(bkWorks(c).then(ok => ok && {
        name: "SubDub Anime | Rumble " + c.height + "p [" + lang.label + "]",
        title: show + (isMovie ? "" : " · S" + s + " E" + e + (data.title ? " · " + data.title : "")),
        url: c.url,
        quality: c.height + "p",
        language: lang.code,
        type: c.type === "hls" ? "hls" : "url",
        headers: { "User-Agent": BK_UA, Referer: BK_REFERER }
      })));
    });
    return (await Promise.all(jobs)).filter(Boolean);
  } catch (err) {
    console.error("[SubDubAnime] " + (err && err.message || err));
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
