// YumeZone (https://yumezone.live) - Morrow anime provider, 2026-12.
// YumeZone is a SvelteKit site keyed by AniList id. Its player calls two endpoints of the site's own API:
//   GET  /api/yume/watch/{anilistId}/episodes   -> server list (providers_map / provider_capabilities)
//   POST /api/yume/watch/sources                -> {anime_id, episode_number, language, provider,
//                                                   sig, ts, client_cipher_token}
// sig is SHA-256 over a reversed "id:ep:ts:<seeded salt>" + "_yume" string; the reply is {ct} =
// base64 bytes XOR (sig bytes) XOR (index*3 & 255), which decodes to JSON with hls_sources and
// subtitles. Every media URL is served by YumeZone's own /p/ HLS proxy (needs a browser User-Agent).
// Servers taken: Riko (1080p, many VTT subs), Rin, Nexus (anime.nexus encodes, 1080p/720p/360p),
// Rudra (multi-audio incl. Hindi/Tamil/Telugu), Goku, Dexter. "Karl" (FlixCloud) and "Koto" (MegaPlay)
// are skipped because Morrow already has providers for those backends (reanime/anihosts, hianime-site).
// No captcha / Turnstile / login involved.

const YZ_SITE = 'https://yumezone.live';
const YZ_API = YZ_SITE + '/api/yume';
const YZ_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const YZ_MEDIA_HEADERS = { 'User-Agent': YZ_UA, Referer: YZ_SITE + '/', Origin: YZ_SITE };
const YZ_SKIP = /^(karl|koto|megaplay)\b/i;
const YZ_SERVER_ORDER = ['Riko', 'Rudra', 'Rin', 'Nexus', 'Goku', 'Dexter'];

// ---------- request signing (mirrors the site's getWatchSources) ----------

function yzRng(seed) {
  let state = seed;
  return function () {
    let t = (state += 1831565813);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function yzSalt(ts) {
  const a = yzRng(20260620);
  const b = yzRng(98765432);
  let left = '';
  let right = '';
  for (let i = 0; i < 20; i++) {
    left += String.fromCharCode(33 + Math.floor(a() * 90));
    right += String.fromCharCode(33 + Math.floor(b() * 90));
  }
  const mix = ts ^ 8272540;
  let mixed = '';
  for (let i = 0; i < left.length; i++) mixed += String.fromCharCode(left.charCodeAt(i) ^ ((mix >> (i % 16)) & 7));
  return mixed + ':' + right;
}

function yzSign(animeId, episode, ts) {
  const CryptoJS = require('crypto-js');
  const raw = (animeId + ':' + episode + ':' + ts + ':' + yzSalt(ts)).split('').reverse().join('') + '_yume';
  return CryptoJS.SHA256(raw).toString(CryptoJS.enc.Hex);
}

function yzUtf8(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i++];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xe0) out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (c < 0xf0) out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    else {
      const cp = (((c & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function yzDecrypt(ct, sig) {
  const bin = atob(ct);
  const bytes = new Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ sig.charCodeAt(i % sig.length) ^ ((i * 3) % 256);
  return JSON.parse(yzUtf8(bytes));
}

// ---------- API ----------

async function yzEpisodes(anilistId) {
  const r = await fetch(YZ_API + '/watch/' + anilistId + '/episodes', {
    headers: { Accept: 'application/json', 'User-Agent': YZ_UA, Referer: YZ_SITE + '/watch/' + anilistId },
    timeoutMs: 12000
  });
  if (!r.ok) return null;
  const data = await r.json();
  return data && data.success !== false ? data : null;
}

async function yzSources(anilistId, episode, language, provider) {
  try {
    const ts = Math.floor(Date.now() / 1000);
    const sig = yzSign(anilistId, episode, ts);
    const body = {
      anime_id: String(anilistId), episode_number: episode, language, provider,
      sig, ts, client_cipher_token: btoa(sig.split('').reverse().join(''))
    };
    const r = await fetch(YZ_API + '/watch/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': YZ_UA, Origin: YZ_SITE, Referer: YZ_SITE + '/watch/' + anilistId + '/' + episode },
      body: JSON.stringify(body),
      timeoutMs: 12000
    });
    if (!r.ok) return null;
    let data = await r.json();
    const ct = data && (data.ct || data.encrypted);
    if (ct) data = yzDecrypt(ct, sig);
    return data && !data.error ? data : null;
  } catch (_) { return null; }
}

// ---------- AniList entry ----------

async function yzAniList(query, variables) {
  try {
    const r = await fetch('https://graphql.anilist.co', {
      method: 'POST', timeoutMs: 10000,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables })
    });
    if (!r.ok) return null;
    return ((await r.json()).data || {}).Media || null;
  } catch (_) { return null; }
}

async function yzAnilistId(context) {
  if (Number(context.anilistId) > 0) return Number(context.anilistId);
  const mal = Number(context.animeEpisodeMalId || context.animeMalId);
  if (mal > 0) {
    const m = await yzAniList('query($m:Int){Media(idMal:$m,type:ANIME){id}}', { m: mal });
    if (m) return m.id;
  }
  const title = context.animeTitle || (context.animeTitleAliases || [])[0];
  if (title) {
    const m = await yzAniList('query($s:String){Media(search:$s,type:ANIME){id}}', { s: String(title) });
    if (m) return m.id;
  }
  return 0;
}

// ---------- helpers ----------

function yzAbs(path) {
  const p = String(path || '').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  return YZ_SITE + (p.startsWith('/') ? '' : '/') + p;
}

const YZ_LANGS = { english: 'en', arabic: 'ar', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru', spanish: 'es', japanese: 'ja', indonesian: 'id', thai: 'th', vietnamese: 'vi', chinese: 'zh', korean: 'ko', malay: 'ms', polish: 'pl', turkish: 'tr', hindi: 'hi' };

function yzSubLang(s) {
  const code = String(s.lang || '').toLowerCase();
  if (/^[a-z]{2}$/.test(code)) return code;
  const l = String(s.label || s.language || '').toLowerCase();
  for (const k of Object.keys(YZ_LANGS)) if (l.startsWith(k)) return YZ_LANGS[k];
  return 'und';
}

function yzSubtitles(list) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (!s) continue;
    const label = String(s.label || s.language || s.lang || 'Subtitle');
    if (/thumbnail/i.test(String(s.kind || '') + label)) continue;
    // Machine "dubtitles" only mirror the English dub script; leave them out.
    if (/dubtitle|\(ai\)/i.test(label)) continue;
    const raw = [s.file, s.url, s.src].find(u => u && /\/p\//.test(u)) || s.file || s.url;
    const url = yzAbs(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, name: label, language: yzSubLang(s), format: String(s.format || (/\.ass\b/i.test(url) ? 'ass' : 'vtt')).toLowerCase(), headers: YZ_MEDIA_HEADERS });
  }
  return out;
}

const YZ_AUDIO_NAMES = { jpn: 'JP', ja: 'JP', eng: 'EN', en: 'EN', hin: 'Hindi', hi: 'Hindi', tam: 'Tamil', ta: 'Tamil', tel: 'Telugu', te: 'Telugu', spa: 'ES', por: 'PT', fre: 'FR', fra: 'FR', ger: 'DE', deu: 'DE', kor: 'KO', chi: 'ZH', zho: 'ZH' };

// Fetch the master playlist: drops dead links (the proxy 502s for broken upstreams) and reads
// the top resolution and the alternate audio languages it advertises.
async function yzInspect(url) {
  try {
    const r = await fetch(url, { headers: YZ_MEDIA_HEADERS, timeoutMs: 10000 });
    if (!r.ok) return null;
    const text = await r.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return null;
    let height = 0;
    for (const m of text.matchAll(/RESOLUTION=\d+x(\d+)/g)) height = Math.max(height, Number(m[1]));
    const audio = [];
    for (const m of text.matchAll(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g)) {
      const lang = (m[0].match(/LANGUAGE="([^"]+)"/) || [])[1];
      const name = YZ_AUDIO_NAMES[String(lang || '').toLowerCase()] || (lang ? lang.toUpperCase() : '');
      if (name && audio.indexOf(name) < 0) audio.push(name);
    }
    const isMedia = /#EXTINF/.test(text);
    if (isMedia) {
      // Single media playlist: make sure it is a full episode, not a preview.
      let secs = 0;
      for (const m of text.matchAll(/#EXTINF:([\d.]+)/g)) secs += Number(m[1]);
      if (secs > 0 && secs < 300) return null;
    }
    return { height, audio };
  } catch (_) { return null; }
}

function yzQuality(height, fallback) {
  if (height >= 2160) return '2160p';
  if (height >= 1080) return '1080p';
  if (height >= 720) return '720p';
  if (height >= 480) return '480p';
  if (height > 0) return height + 'p';
  const q = String(fallback || '');
  return /^\d{3,4}p$/i.test(q) ? q.toLowerCase() : 'Auto';
}

// ---------- main ----------

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    const anilistId = await yzAnilistId(context);
    if (!anilistId) return [];
    const number = Number(context.animeEpisode || episode || 1);
    if (!Number.isInteger(number) || number < 1) return [];

    const list = await yzEpisodes(anilistId);
    if (!list) return [];
    const map = list.providers_map || {};
    const caps = list.provider_capabilities || {};
    const hls = Array.isArray(list.hls_providers) ? list.hls_providers : Object.keys(map);

    // Which (server, language) pairs actually list this episode.
    const jobs = [];
    for (const server of hls) {
      if (YZ_SKIP.test(server)) continue;
      const entry = map[server];
      if (!entry) continue;
      const eps = entry.episodes || {};
      const has = lang => Array.isArray(eps[lang]) && eps[lang].some(e => Number(e && e.number) === number);
      const multi = /multi/i.test(String((caps[server] || {}).type || ''));
      if (has('sub')) jobs.push({ server, lang: 'sub', multi });
      if (has('dub') && !multi) jobs.push({ server, lang: 'dub', multi });
      if (multi && !has('sub') && has('dub')) jobs.push({ server, lang: 'dub', multi });
    }
    if (!jobs.length) return [];

    const replies = await Promise.all(jobs.map(j => yzSources(anilistId, number, j.lang, j.server)));
    const candidates = [];
    const seenUrl = new Set();
    jobs.forEach((job, i) => {
      const data = replies[i];
      if (!data) return;
      const subtitles = yzSubtitles(data.subtitles);
      const sources = (data.hls_sources || []).concat((data.hls_sources || []).length ? [] : (data.video_sources || []));
      for (const src of sources) {
        const url = yzAbs(src.file || src.url);
        if (!url || seenUrl.has(url)) continue;
        seenUrl.add(url);
        const subType = String(src.sub_type || (caps[job.server] || {}).type || '').toLowerCase();
        // Some servers return several upstream mirrors (e.g. Rin "SR" and "R-HD"): name them apart.
        const mirror = sources.length > 1 ? String(src.label || '').replace(/\((auto|dub|hardsub|softsub)\)/ig, '').trim() : '';
        candidates.push({ job, url, src, subtitles, mirror, hard: /hard|hsub/.test(subType) });
      }
    });

    const inspected = await Promise.all(candidates.map(c => yzInspect(c.url)));
    const label = context.animeTitle || list.anime_name || 'Episode';
    const streams = [];
    candidates.forEach((c, i) => {
      const info = inspected[i];
      if (!info) return;
      const isDub = c.job.lang === 'dub';
      const audioText = info.audio.length > 1 ? info.audio.join('/') : '';
      let tag;
      let language;
      if (c.job.multi || info.audio.length > 2) {
        tag = 'Multi-Audio' + (audioText ? ' ' + audioText : '');
        language = info.audio.indexOf('Hindi') >= 0 ? 'hi' : 'ja';
      } else if (isDub) {
        tag = 'DUB';
        language = 'en';
      } else {
        tag = c.hard ? 'SUB (hardsub)' : 'SUB';
        language = 'ja';
      }
      const subs = isDub && !c.job.multi ? c.subtitles.filter(s => !/sign|song/i.test(s.name)) : c.subtitles;
      streams.push({
        name: 'YumeZone | ' + c.job.server + (c.mirror && c.mirror !== c.job.server ? ' · ' + c.mirror : '') + ' [' + (c.job.multi ? 'MULTI' : isDub ? 'DUB' : 'SUB') + ']',
        title: label + ' • E' + number + ' • ' + tag + (c.hard || !subs.length ? '' : ' • soft subs'),
        url: c.url,
        quality: yzQuality(info.height, c.src.quality),
        type: 'm3u8',
        language,
        headers: YZ_MEDIA_HEADERS,
        subtitles: c.hard ? [] : subs,
        _rank: YZ_SERVER_ORDER.indexOf(c.job.server) < 0 ? 99 : YZ_SERVER_ORDER.indexOf(c.job.server),
        _dub: isDub ? 1 : 0
      });
    });
    streams.sort((a, b) => a._dub - b._dub || a._rank - b._rank);
    streams.forEach(s => { delete s._rank; delete s._dub; });
    return streams;
  } catch (_) {
    return [];
  }
}

module.exports = { getStreams };

// --- Morrow: anime movies (shared snippet, keep identical across providers) ---
// The app calls anime adapters with mediaType "anime" and no season/episode for a film, and the media
// context carries no AniList id, so adapters looked for a TV entry and found nothing. For such a request
// (or mediaType "movie") the TMDB movie id is mapped to its AniList MOVIE entry (ani.zip, else an AniList
// search by title + year), the context gets that AniList/MAL id as episode 1 of the entry, and the adapter
// runs its movie route (then, if that finds nothing, its episode route for episode 1).
(function () {
  var cache = {};
  function norm(s) { return String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim(); }
  function capped(p, ms) {
    var t;
    return Promise.race([p, new Promise(function (r) { t = setTimeout(function () { r(null); }, ms); })]).then(function (v) { clearTimeout(t); return v; });
  }
  function getJson(url, opts, ms) {
    return capped(Promise.resolve().then(function () { return fetch(url, Object.assign({ timeoutMs: ms }, opts || {})); })
      .then(function (r) { return r && r.ok ? r.json() : null; }).catch(function () { return null; }), ms);
  }
  function aliases(ctx) {
    var out = [ctx.animeTitle];
    try { out = out.concat(JSON.parse(ctx.animeTitleAliases || "[]")); } catch (_) {}
    return out.map(norm).filter(Boolean);
  }
  function overlaps(titles, names) {
    return titles.some(function (t) {
      var words = norm(t).split(" ").filter(function (w) { return w.length >= 4; });
      return names.some(function (n) { return n === norm(t) || words.some(function (w) { return (" " + n + " ").indexOf(" " + w + " ") !== -1; }); });
    });
  }
  function resolve(id, ctx) {
    var key = String(id);
    if (cache[key] && Date.now() - cache[key].at < 30 * 60 * 1000) return cache[key].value;
    var names = aliases(ctx);
    var value = getJson("https://api.ani.zip/mappings?themoviedb_id=" + encodeURIComponent(key), null, 4000).then(function (z) {
      var m = z && z.mappings;
      var titles = z && z.titles ? Object.keys(z.titles).map(function (k) { return z.titles[k]; }) : [];
      if (m && String(m.type).toUpperCase() === "MOVIE" && Number(m.anilist_id) > 0 && (!names.length || overlaps(titles, names))) {
        return { anilistId: Number(m.anilist_id), malId: Number(m.mal_id) || 0 };
      }
      // Fallback: AniList search for a MOVIE with this title (and the TMDB release year when known).
      var key2 = typeof TMDB_API_KEY !== "undefined" ? TMDB_API_KEY : globalThis.TMDB_API_KEY;
      return getJson("https://api.themoviedb.org/3/movie/" + encodeURIComponent(key) + "?api_key=" + key2, null, 4000).then(function (tm) {
        var title = (tm && (tm.title || tm.original_title)) || ctx.animeTitle;
        var year = tm && Number(String(tm.release_date || "").slice(0, 4));
        if (!title) return null;
        var q = "query($s:String){Page(perPage:10){media(search:$s,type:ANIME,format:MOVIE){id idMal startDate{year} title{romaji english} synonyms}}}";
        return getJson("https://graphql.anilist.co", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ query: q, variables: { s: title } }) }, 5000).then(function (a) {
          var list = (a && a.data && a.data.Page && a.data.Page.media) || [];
          var want = names.concat([norm(title)]);
          var hit = list.filter(function (x) {
            var y = x.startDate && x.startDate.year;
            var ts = [x.title && x.title.english, x.title && x.title.romaji].concat(x.synonyms || []);
            return (!year || !y || Math.abs(y - year) <= 1) && ts.some(function (t) { return want.indexOf(norm(t)) !== -1; });
          });
          return hit.length === 1 ? { anilistId: hit[0].id, malId: hit[0].idMal || 0 } : null;
        });
      });
    }).catch(function () { return null; });
    cache[key] = { at: Date.now(), value: value };
    return value;
  }
  function wrap(fn) {
    if (typeof fn !== "function" || fn.__morrowMovie) return fn;
    var wrapped = function (id, mediaType, season, episode) {
      var self = this, args = arguments;
      var g = typeof globalThis !== "undefined" ? globalThis : {};
      var ctx = g.MORROW_MEDIA_CONTEXT || {};
      var film = mediaType === "movie" ||
        (mediaType === "anime" && season == null && episode == null && !ctx.animeSeason && !ctx.animeEpisode && !ctx.anilistId);
      if (!film || !/^\d+$/.test(String(id).replace(/^tmdb:/, ""))) return fn.apply(self, args);
      var tmdbId = String(id).replace(/^tmdb:/, "");
      return resolve(tmdbId, ctx).then(function (entry) {
        var movieCtx = Object.assign({}, ctx, { animeEpisode: "1", animeEpisodeNumbering: "anilist-entry", animeFormat: "MOVIE" });
        if (entry) { movieCtx.anilistId = String(entry.anilistId); if (entry.malId) { movieCtx.animeMalId = String(entry.malId); movieCtx.animeEpisodeMalId = String(entry.malId); } }
        var run = function (type) {
          g.MORROW_MEDIA_CONTEXT = movieCtx;
          return Promise.resolve().then(function () { return fn.call(self, tmdbId, type, 1, 1); })
            .catch(function () { return []; });
        };
        var started = Date.now();
        return run("movie").then(function (list) {
          if (Array.isArray(list) && list.length) return list;
          return Date.now() - started < 7000 && entry ? run("anime") : list;
        });
      });
    };
    wrapped.__morrowMovie = true;
    return wrapped;
  }
  if (typeof module !== "undefined" && module.exports && typeof module.exports.getStreams === "function") {
    module.exports.getStreams = wrap(module.exports.getStreams);
  }
  var gg = typeof globalThis !== "undefined" ? globalThis : null;
  if (gg && typeof gg.getStreams === "function") gg.getStreams = wrap(gg.getStreams);
})();
// --- end Morrow: anime movies ---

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

// --- Morrow: stream check (shared snippet, keep identical across providers) ---
// Runs once on the finished list, after the provider's own work:
// - opens each stream the way the player will, with its own headers (one request at a time per stream,
//   at most 8 streams at once, one ~1.8 s budget for the whole list, no retries or hedged requests):
//   files -> HEAD, then the first 1 KB by Range when the server takes ranges; HLS -> playlist -> best variant -> the first 1 KB of one segment;
// - behaviorHints.morrowCheck = "ok" (media bytes read), "responds" (URL answered, media not confirmed in time)
//   or "unknown" (not reached in time); behaviorHints.seekable = false only when known (a live/event playlist,
//   or a file server that ignores byte ranges);
// - drops a stream only on a definite failure: HTTP 4xx/5xx (not 416/429) or an HTML/JSON page instead of media;
//   also previews/wrong videos: a finished playlist under 5 min (45 min for a film), or a film-request file under 200 MB;
// - removes status emoji and "Working"/"Unverified" words from names and titles (the app shows its own badge);
// - Hindi audio: name starts with "(Hindi)" ("(Hindi) Multi-Audio" when the stream carries several audio
//   tracks including Hindi) and language is "hi".
(function () {
  var BUDGET = 1800, PARALLEL = 8;
  var HINDI_RE = /\bhindi\b|\bhin\b|\[\s*hi\s*\]|\(\s*hi\s*\)|🇮🇳|हिन्दी|हिंदी/i;
  var MULTI_RE = /multi[\s-]*audio|\[\s*multi\s*\]|dual[\s-]*audio/i;
  // Only badges: status emoji, "[Working]"/"(Unverified)", or a "| Working" / "· Unverified" segment
  // (a show title such as "Working!!" is left alone).
  var EMOJI_RE = /\s*(?:✅|⚠️|⚠|❌|✔️|✔)️?\s*/g;
  var WORD_RE = /\s*[\[(]\s*(?:working|unverified)\s*[\])]|\s*[|·•]\s*(?:working|unverified)\s*(?=$|[|·•])/gi;
  function clean(s) {
    var t = String(s || ""), c = t.replace(EMOJI_RE, " ").replace(WORD_RE, " ");
    return c === t ? t : c.replace(/\s{2,}/g, " ").replace(/^\s*[|·•]\s*|\s*[|·•]\s*$/g, "").trim();
  }
  function labelHindi(st) {
    var text = String(st.name || "") + " " + String(st.title || "") + " " + String(st.description || "");
    var lang = String(st.language || "").toLowerCase();
    if (!(lang === "hi" || lang === "hin" || lang.indexOf("hindi") !== -1 || HINDI_RE.test(text))) return;
    var rest = String(st.name || "").replace(/^([​‌‍﻿]*)\(Hindi\)\s*(?:Multi-Audio\s*(?:·\s*)?)?/, "$1");
    var lead = (/^[​‌‍﻿]*/.exec(rest) || [""])[0];
    rest = rest.slice(lead.length);
    st.name = lead + (MULTI_RE.test(text) ? "(Hindi) Multi-Audio · " : "(Hindi) ") + rest;
    st.language = "hi";
  }
  function decodeXor(body, headers) {
    var key = headers && (headers["X-Morrow-Playlist-Xor"] || headers["x-morrow-playlist-xor"]);
    if (!key || /^\s*#EXTM3U/.test(body)) return body;
    try {
      var k = atob(key), raw = atob(String(body).trim()), out = "";
      for (var i = 0; i < raw.length; i++) out += String.fromCharCode(raw.charCodeAt(i) ^ k.charCodeAt(i % k.length));
      return out;
    } catch (_) { return body; }
  }
  function looksHls(st) {
    return /m3u8|hls/i.test(String(st.type || "")) || /\.m3u8(?:[?#]|$)|\/m3u8\/|[?&]t\.m3u8/i.test(String(st.url || "")) ||
      !!(st.headers && (st.headers["X-Morrow-Playlist-Xor"] || st.headers["x-morrow-playlist-xor"]));
  }
  // Judge by the bytes: some CDNs label real TS segments text/html or image/* (disguised .jpg/.html files).
  function isPage(type, body) {
    var head = String(body || "").slice(0, 64);
    if (head) return /^\s*(?:<!doctype|<html|<head|<body|<\?xml|\{")/i.test(head);
    return /text\/html|application\/json/i.test(type || "");
  }
  function failed(status) { return status >= 400 && status !== 416 && status !== 429; }
  function get(url, headers, deadline, range, method) {
    var ms = deadline - Date.now();
    if (ms < 150) return Promise.resolve({ status: 0 });
    var h = {};
    for (var k in headers || {}) if (!/^x-morrow-/i.test(k)) h[k] = headers[k];
    if (range) h.Range = range;
    var timer;
    var cap = new Promise(function (r) { timer = setTimeout(function () { r({ status: 0 }); }, ms); });
    // Redirects are followed by hand with the same headers (like the player): some file hosts hop to an
    // edge that checks the Referer, which an automatic redirect may drop.
    function open(u, hops) {
      return Promise.resolve().then(function () { return fetch(u, { method: method || "GET", headers: h, timeoutMs: Math.max(150, deadline - Date.now()), redirect: "manual" }); }).then(function (r) {
        var loc = r && r.status >= 300 && r.status < 400 && r.headers && r.headers.get && r.headers.get("location");
        if (loc && hops < 4) { try { return open(new URL(loc, u).href, hops + 1); } catch (_) {} }
        return r;
      });
    }
    var req = open(url, 0).then(function (r) {
      if (!r || !r.status) return { status: 0 };
      var hd = function (n) { return (r.headers && r.headers.get && r.headers.get(n)) || ""; };
      return r.text().then(function (body) {
        return { status: r.status, body: body || "", type: hd("content-type"), ranges: hd("content-range") || hd("accept-ranges"), length: Number(hd("content-length")) || 0, url: r.url || url };
      }, function () { return { status: r.status, body: "", type: hd("content-type"), ranges: "", url: r.url || url }; });
    }).catch(function () { return { status: 0 }; });
    return Promise.race([req, cap]).then(function (v) { clearTimeout(timer); return v; });
  }
  function media(r, hints) {
    if (!r.status) return "responds";
    if (failed(r.status) || isPage(r.type, r.body)) return "dead";
    if (r.status === 200 && hints && !/bytes/i.test(r.ranges)) hints.seekable = false;
    return r.status === 416 ? "responds" : "ok";
  }
  function check(st, deadline) {
    var headers = st.headers || {}, hints = {};
    if (!looksHls(st)) {
      // HEAD first: a server that ignores Range would otherwise send the whole file to a 1 KB check.
      var ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
      return get(st.url, headers, deadline, null, "HEAD").then(function (hd) {
        if (!hd.status) return { v: "unknown" };
        var headOk = hd.status >= 200 && hd.status < 300;
        if (headOk && /text\/html|application\/json/i.test(hd.type || "")) return { v: "dead" };
        // A film request answered by an episode-sized file (under ~200 MB) is the wrong video.
        if (headOk && ctx.animeFormat === "MOVIE" && hd.length > 0 && hd.length < 200000000) return { v: "dead" };
        if (headOk && !/bytes/i.test(hd.ranges || "")) return { v: "responds" };
        return get(st.url, headers, deadline, "bytes=0-1023").then(function (r) {
          if (!r.status) return { v: headOk ? "responds" : "unknown" };
          var v = media(r, hints);
          var size = Number((/\/(\d+)\s*$/.exec(r.ranges || "") || [])[1]) || 0;
          if (v === "ok" && ctx.animeFormat === "MOVIE" && size > 0 && size < 200000000) v = "dead";
          return { v: v, hints: hints };
        });
      });
    }
    function playlist(url, depth) {
      return get(url, headers, deadline).then(function (r) {
        if (!r.status) return { v: depth ? "responds" : "unknown" };
        if (failed(r.status)) return { v: "dead" };
        var body = decodeXor(r.body, headers), base = r.url || url;
        // A 2xx answer that is not a playlist (an HTML page, or an encrypted blob only the site's own player reads).
        if (!/^\s*#EXTM3U/.test(body)) {
          // ...unless the "playlist" is really a media file (mislabelled type).
          var head = String(r.body || "").slice(0, 16);
          return { v: !depth && !isPage(r.type, r.body) && (/^G/.test(head) || head.indexOf("ftyp") !== -1 || /^\x1aE/.test(head) || /^video\//i.test(r.type)) ? "ok" : "dead" };
        }
        var lines = body.split(/\r?\n/).map(function (l) { return l.trim(); });
        var best = null, bw = -1;
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].indexOf("#EXT-X-STREAM-INF") !== 0) continue;
          var b = Number((/BANDWIDTH=(\d+)/i.exec(lines[i]) || [])[1]) || 0;
          for (var j = i + 1; j < lines.length; j++) if (lines[j] && lines[j][0] !== "#") { if (b > bw) { bw = b; best = lines[j]; } break; }
        }
        if (best) return depth < 2 ? playlist(new URL(best, base).href, depth + 1) : { v: "responds" };
        var segs = lines.filter(function (l) { return l && l[0] !== "#"; });
        if (!segs.length) return { v: "dead" };
        if (!/#EXT-X-ENDLIST/i.test(body)) hints.seekable = false;
        // Previews and partial uploads: a finished playlist far shorter than an episode (5 min) or a film (45 min).
        var total = 0, ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
        body.replace(/#EXTINF:\s*([\d.]+)/g, function (_, d) { total += Number(d) || 0; return _; });
        if (/#EXT-X-ENDLIST/i.test(body) && total > 0 && total < (ctx.animeFormat === "MOVIE" ? 2700 : 300)) return { v: "dead" };
        return get(new URL(segs[Math.min(1, segs.length - 1)], base).href, headers, deadline, "bytes=0-1023").then(function (s) {
          var v = media(s, null);
          return { v: v, hints: hints };
        });
      });
    }
    return playlist(st.url, 0);
  }
  function verify(list, started) {
    if (!Array.isArray(list)) return list;
    list.forEach(function (st) {
      if (!st || typeof st !== "object") return;
      st.name = clean(st.name); if (st.title) st.title = clean(st.title);
      labelHindi(st);
    });
    if (!list.length) return list;
    // Never push a slow provider past the app's 15 s limit: the check ends by ~11.5 s after the call started.
    var deadline = Math.min(Date.now() + BUDGET, (started || Date.now()) + 11500), next = 0, results = new Array(list.length);
    function worker() {
      if (next >= list.length) return Promise.resolve();
      var i = next++, st = list[i];
      if (!st || typeof st !== "object" || !/^https?:\/\//i.test(String(st.url || "")) || Date.now() > deadline - 200) {
        results[i] = { v: "unknown" };
        return worker();
      }
      return check(st, deadline).catch(function () { return { v: "unknown" }; }).then(function (r) { results[i] = r; return worker(); });
    }
    var workers = [];
    for (var w = 0; w < Math.min(PARALLEL, list.length); w++) workers.push(worker());
    return Promise.all(workers).then(function () {
      return list.filter(function (st, i) {
        var r = results[i] || { v: "unknown" };
        if (r.v === "dead") return false;
        if (st && typeof st === "object") {
          var bh = st.behaviorHints && typeof st.behaviorHints === "object" ? st.behaviorHints : {};
          bh.morrowCheck = r.v;
          if (r.hints && r.hints.seekable === false) bh.seekable = false;
          st.behaviorHints = bh;
        }
        return true;
      });
    });
  }
  function wrap(fn) {
    if (typeof fn !== "function" || fn.__morrowCheck) return fn;
    var wrapped = function () {
      var started = Date.now();
      return Promise.resolve(fn.apply(this, arguments)).then(function (list) {
        return Promise.resolve(verify(list, started)).catch(function () { return list; });
      });
    };
    wrapped.__morrowCheck = true;
    if (fn.__morrowHindi) wrapped.__morrowHindi = true;
    return wrapped;
  }
  if (typeof module !== "undefined" && module.exports && typeof module.exports.getStreams === "function") {
    module.exports.getStreams = wrap(module.exports.getStreams);
  }
  var g = typeof globalThis !== "undefined" ? globalThis : typeof global !== "undefined" ? global : null;
  if (g && typeof g.getStreams === "function") g.getStreams = wrap(g.getStreams);
})();
// --- end Morrow: stream check ---
