/** Genuine HiAnime catalog and episode API. No streams from other providers. */
// hianime.at now 301s to hianime.fm (Dec 2026).
const HI_ROOT = 'https://hianime.fm';
function hiNorm(s) { return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function hiAttr(s, name) { const m = s.match(new RegExp('(?:^|\\s)' + name + '=["\x27]([^"\x27]*)["\x27]', 'i')); return m ? m[1].replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/&quot;/g, '"') : ''; }
function hiBase64(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let bits = 0, value = 0, out = '';
  for (const c of s.replace(/=+$/, '')) { const n = alphabet.indexOf(c); if (n < 0) continue; value = (value << 6) | n; bits += 6; if (bits >= 8) { bits -= 8; out += String.fromCharCode((value >>> bits) & 255); } }
  return out;
}
async function hiText(url, referer = HI_ROOT + '/') {
  const r = await fetch(url, { headers: { Referer: referer, Accept: '*/*' } });
  if (!r.ok) throw new Error('HiAnime HTTP ' + r.status);
  return r.text();
}
async function hiJson(url) { return JSON.parse(await hiText(url)); }
async function hiMegaSource(embed, html) {
  const origin = new URL(embed).origin;
  const fileId = (html.match(/data-id=["']([^"']+)/) || [])[1]; if (!fileId) return null;
  const clientPath = (html.match(/<script\b[^>]*src=["']([^"']*newclient[^"']+)/) || [])[1]; if (!clientPath) return null;
  const client = await hiText(new URL(clientPath, origin).href, embed);
  const keyText = (client.match(/trustAesKey[^\n]+?\],"([^"]+)"/) || [])[1];
  const ivText = (client.match(/trustAesIv[^\n]+?\],"([^"]+)"/) || [])[1];
  if (!keyText || !ivText || !globalThis.crypto?.subtle) return null;
  const route = (client.match(/["'](stream\/getSourcesNew)["']/) || [])[1]; if (!route) return null;
  const response = await fetch(origin + '/' + route + '?id=' + encodeURIComponent(fileId) + '&id=' + encodeURIComponent(fileId), { headers: { Referer: embed, 'X-Requested-With': 'XMLHttpRequest' } });
  if (!response.ok) return null;
  const data = await response.json();
  let src = data.sources?.file;
  if (!src && data.enc) {
    const keyBytes = new Uint8Array(32), ivBytes = new Uint8Array(16);
    keyBytes.set(new TextEncoder().encode(keyText).subarray(0, 32));
    ivBytes.set(new TextEncoder().encode(ivText).subarray(0, 16));
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
    const raw = hiBase64(String(data.enc).replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    const decoded = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, key, bytes)));
    src = decoded.file || decoded.url;
  }
  return src ? { src, subtitles: (data.tracks || []).filter(t => t.kind === 'captions' || t.kind === 'subtitles').map(t => ({ src: t.file, label: t.label, lang: /^English/i.test(t.label || '') ? 'en' : 'und' })) } : null;
}
async function hiPlayable(url, headers) {
  for (let depth = 0; depth < 4; depth++) {
    const r = await fetch(url, { headers }); if (!r.ok) return false;
    const body = await r.text(); if (!body.trimStart().startsWith('#EXTM3U')) return false;
    const lines = body.split(/\r?\n/).map(s => s.trim());
    const variants = [];
    for (let i = 0; i < lines.length - 1; i++) if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      const next = lines.slice(i + 1).find(s => s && !s.startsWith('#'));
      if (next) variants.push({ url: new URL(next, url).href, rate: Number((lines[i].match(/BANDWIDTH=(\d+)/) || [])[1] || 0) });
    }
    if (variants.length) { url = variants.sort((a, b) => b.rate - a.rate)[0].url; continue; }
    const segment = lines.find(s => s && !s.startsWith('#')); if (!segment) return false;
    let probe = await fetch(new URL(segment, url).href, { headers: { ...headers, Range: 'bytes=0-1023' } });
    if (probe.status === 400 || probe.status === 416) probe = await fetch(new URL(segment, url).href, { headers });
    return probe.ok && !/text\/html|application\/json/i.test(probe.headers.get('content-type') || '');
  }
  return false;
}
function hiExpectedMal(context, season) {
  const installmentMal = Number(context.animeEpisodeMalId);
  if (Number.isInteger(installmentMal) && installmentMal > 0) return installmentMal;

  // The top-level MAL ID names the franchise/base entry. It is only a valid
  // fallback for season 1; comparing it with a later installment's stream ID
  // rejects valid sources and can also misidentify a different season.
  if (Number(season) > 1) return null;
  const seriesMal = Number(context.animeMalId) || Number((String(context.originalId || '').match(/^mal:(\d+)$/) || [])[1]);
  return Number.isInteger(seriesMal) && seriesMal > 0 ? seriesMal : null;
}
async function hiEpisode(siteId, number) {
  const episodes = await hiJson(HI_ROOT + '/api/theme/episode/list/' + siteId);
  const matching = (episodes.html || '').match(/<a\b[^>]*>/g)?.filter(a => Number(hiAttr(a, 'data-number')) === number && hiAttr(a, 'data-id')) || [];
  if (matching.length !== 1) return null;
  const epId = hiAttr(matching[0], 'data-id'), watch = hiAttr(matching[0], 'href');
  const servers = await hiJson(HI_ROOT + '/api/theme/episode/servers?episodeId=' + encodeURIComponent(epId));
  return { watch, options: (servers.html || '').match(/<div\b[^>]*data-server-name[^>]*>/g) || [] };
}
// MAL id named by the episode's ZokoAnime embed (null when only MegaPlay is listed).
function hiMalOf(options) {
  for (const tag of options) { const m = hiBase64(hiAttr(tag, 'data-hash')).match(/^https:\/\/zokoanime\.video\/stream\/mal\/(\d+)\//); if (m) return Number(m[1]); }
  return null;
}
async function getStreams(id, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    if (!context.anilistId && Number(season) > 1) return [];
    let aliases = [context.animeTitle].filter(Boolean);
    if (!aliases.length && globalThis.TMDB_API_KEY && /^\d+$/.test(String(id).replace(/^tmdb:/, ''))) {
      const meta = await hiJson('https://api.themoviedb.org/3/' + (mediaType === 'movie' ? 'movie' : 'tv') + '/' + String(id).replace(/^tmdb:/, '') + '?api_key=' + globalThis.TMDB_API_KEY);
      aliases = [meta.name, meta.title, meta.original_name, meta.original_title].filter(Boolean);
    }
    if (!aliases.length) return [];
    const number = mediaType === 'movie' ? 1 : Number(context.animeEpisode || episode);
    if (!Number.isInteger(number) || number < 1) return [];
    const hits = new Map(), candidates = new Map();
    // Search the installment title and (in AniList-entry mode) the series title together.
    let seriesAliases = [];
    try { seriesAliases = JSON.parse(context.animeTitleAliases || '[]').filter(a => typeof a === 'string' && /^[\x20-\x7e‘’]+$/.test(a)); } catch (_) {}
    const queries = [...new Set(aliases.concat(context.anilistId ? seriesAliases.slice(0, 2) : []))].slice(0, 3);
    const pages = await Promise.all(queries.map(q => hiText(HI_ROOT + '/search?keyword=' + encodeURIComponent(q)).catch(() => '')));
    for (const html of pages) {
      for (const block of html.split(/<div\b[^>]*class="flw-item\b/).slice(1)) {
        const anchor = block.match(/<a\b[^>]*class="dynamic-name"[^>]*>/); if (!anchor) continue;
        // Some catalog names carry a format suffix ("Jujutsu Kaisen (TV)"); compare without it.
        const href = hiAttr(anchor[0], 'href'), names = [hiAttr(anchor[0], 'title'), hiAttr(anchor[0], 'data-jname')].map(n => String(n || '').replace(/\s*\((?:TV|Movie|ONA|OVA)\)\s*$/i, ''));
        const siteId = (href.match(/-(\d+)\/?$/) || [])[1];
        const format = (block.match(/class="fdi-item">\s*(Movie|TV|ONA|OVA|Special)\s*</i) || [])[1];
        if (!siteId || !format || ((mediaType === 'movie') !== (format.toLowerCase() === 'movie'))) continue;
        const row = { href, title: names[0] || aliases[0], names };
        if (names.some(n => aliases.some(a => hiNorm(n) === hiNorm(a)))) hits.set(siteId, row);
        else candidates.set(siteId, row);
      }
    }
    const expectedMal = hiExpectedMal(context, season);
    let picked = null;
    if (hits.size === 1) {
      const [siteId, show] = [...hits][0];
      const ep = await hiEpisode(siteId, number);
      const mal = ep && hiMalOf(ep.options);
      if (ep && (!expectedMal || mal === null || mal === expectedMal)) picked = { show, ...ep };
    }
    if (!picked && expectedMal) {
      // HiAnime names later installments its own way ("Demon Slayer: Entertainment District Arc",
      // "Solo Leveling Season 2: Arise from the Shadow"). Rank the catalog rows by word overlap
      // with the installment title and accept only the one whose ZokoAnime embed carries the
      // installment's MAL id.
      const want = new Set(hiNorm(aliases[0]).split(' '));
      const score = c => Math.max(...c.names.map(n => { const w = hiNorm(n).split(' '); return w.filter(x => want.has(x)).length / new Set([...w, ...want]).size; }));
      const ranked = [...candidates.entries(), ...hits.entries()].sort((a, b) => score(b[1]) - score(a[1])).slice(0, 4);
      const verified = (await Promise.all(ranked.map(async ([siteId, show]) => {
        try { const ep = await hiEpisode(siteId, number); return ep && hiMalOf(ep.options) === expectedMal ? { show, ...ep } : null; } catch (_) { return null; }
      }))).filter(Boolean);
      if (verified.length === 1) picked = verified[0];
    }
    if (!picked) return [];
    const { show, watch, options } = picked;
    const output = await Promise.all(options.map(async tag => {
      try {
        const audio = hiAttr(tag, 'data-type'), server = hiAttr(tag, 'data-server-name');
        if (!['sub', 'dub'].includes(audio)) return null;
        const embed = hiBase64(hiAttr(tag, 'data-hash'));
        const identity = embed.match(/^https:\/\/zokoanime\.video\/stream\/mal\/(\d+)\/(\d+)\/(sub|dub)(?:\?|$)/);
        const mega = /^https:\/\/megaplay\.buzz\/stream\/s-2\/\d+\/(sub|dub)(?:\?|$)/.test(embed);
        if (!mega && (!identity || Number(identity[2]) !== number || identity[3] !== audio)) return null;
        if (mega && !embed.includes('/' + audio + '?') && !embed.endsWith('/' + audio)) return null;
        if (identity && expectedMal && expectedMal !== Number(identity[1])) return null;
        const html = await hiText(embed, watch);
        let data;
        if (mega) { data = await hiMegaSource(embed, html); if (!data) return null; }
        else {
          const blob = (html.match(/window\.__P\s*=\s*["']([^"']+)/) || [])[1]; if (!blob) return null;
          const raw = hiBase64(blob), key = 'otaku-embed-v1';
          let encoded = ''; for (let i = 0; i < raw.length; i++) encoded += '%' + (raw.charCodeAt(i) ^ key.charCodeAt(i % key.length)).toString(16).padStart(2, '0');
          data = JSON.parse(decodeURIComponent(encoded));
        }
        if (!/^https:\/\//.test(data.src || '')) return null;
        const headers = { Referer: embed, Origin: new URL(embed).origin };
        if (!await hiPlayable(data.src, headers)) return null;
        return { provider: 'HiAnime', name: 'HiAnime | ' + server + ' [' + audio.toUpperCase() + ']', title: show.title + ' • Episode ' + number, url: data.src, type: 'm3u8', quality: 'Auto', language: audio === 'dub' ? 'en' : 'ja', headers, subtitles: (data.subtitles || []).filter(s => s.src || s.url).map(s => ({ url: s.src || s.url, language: s.language || s.lang || 'und', name: s.label || s.language || 'Subtitle', headers })) };
      } catch (_) { return null; }
    }));
    // ZokoAnime and ZokoStream usually resolve to the same manifest; keep one row per URL.
    const seenUrls = new Set();
    return output.filter(s => s && !seenUrls.has(s.url) && seenUrls.add(s.url));
  } catch (_) { return []; }
}
globalThis.getStreams = getStreams;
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
