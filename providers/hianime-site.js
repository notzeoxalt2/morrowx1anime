/** Genuine HiAnime catalog and episode API. No streams from other providers. */
// hianime.at now 301s to hianime.fm (Dec 2026).
// --- Morrow: fast requests (shared snippet, keep identical across providers) ---
// TMDB and AniList lookups made through fetch() in this file go through this wrapper:
// - answers are cached per request for 30 min (later episodes and other titles of the show reuse them);
// - TMDB: 4 s cap, and a parallel attempt on api.tmdb.org after 1.5 s (api.themoviedb.org can stall 10 s+);
// - AniList: 3.5 s cap and one retry (started after 1.5 s if the first has not answered).
// Every other request keeps its options, but its own timeoutMs (the runtime only applies its fixed
// ~5.5 s limit) and an abort signal are enforced here: a request past its timeoutMs answers like a
// runtime timeout (status 0), an aborted one rejects.
var fetch = (function (base) {
  if (typeof base !== "function" || base.__morrowMeta) return base;
  var cache = {};
  var TTL = 30 * 60 * 1000;
  function capped(make, ms) {
    var timer;
    return Promise.race([
      Promise.resolve().then(make),
      new Promise(function (_, reject) { timer = setTimeout(function () { reject(new Error("metadata request timeout")); }, ms); })
    ]).then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
  }
  // Start each attempt at its delay (or as soon as the previous one failed); first final answer wins.
  function firstAnswer(attempts) {
    return new Promise(function (resolve, reject) {
      var done = false, started = 0, failed = 0, lastError = null, timers = [];
      function start(i) {
        if (done || attempts[i].started) return;
        attempts[i].started = true;
        started++;
        attempts[i].run().then(function (answer) {
          if (done) return;
          if (answer.final || failed + 1 === attempts.length) { done = true; timers.forEach(clearTimeout); resolve(answer); return; }
          lastError = answer; failed++; next();
        }, function (e) {
          if (done) return;
          lastError = e; failed++;
          if (failed === attempts.length) { done = true; timers.forEach(clearTimeout); if (lastError && lastError.status != null) resolve(lastError); else reject(e); return; }
          next();
        });
      }
      function next() { for (var i = 0; i < attempts.length; i++) if (!attempts[i].started) { start(i); return; } }
      attempts.forEach(function (a, i) { timers.push(setTimeout(function () { start(i); }, a.delay)); });
    });
  }
  function snapshot(r, rateLimitFinal) {
    return r.text().then(function (body) {
      var type = (r.headers && r.headers.get && r.headers.get("content-type")) || "application/json";
      // 2xx and definite client answers (404 etc.) are final; stalls (0), 5xx (and 429 for TMDB) let the other attempt win.
      return { status: r.status, body: body, type: type, url: r.url, final: r.status >= 200 && r.status < 500 && (r.status !== 429 || !!rateLimitFinal) };
    });
  }
  function respond(s) {
    return {
      ok: s.status >= 200 && s.status < 300, status: s.status, statusText: "", url: s.url, redirected: false,
      headers: { get: function (name) { return /^content-type$/i.test(name) ? s.type : null; }, has: function (name) { return /^content-type$/i.test(name); } },
      text: function () { return Promise.resolve(s.body); },
      json: function () { return Promise.resolve().then(function () { return JSON.parse(s.body); }); },
      clone: function () { return respond(s); }
    };
  }
  function bounded(input, options) {
    var ms = options && Number(options.timeoutMs);
    var signal = options && options.signal;
    var canAbort = signal && typeof signal.addEventListener === "function";
    if (!(ms > 0 && ms < 5500) && !canAbort) return base(input, options);
    return new Promise(function (resolve, reject) {
      var done = false, timer;
      function end(fn, v) { if (done) return; done = true; if (timer) clearTimeout(timer); fn(v); }
      if (ms > 0 && ms < 5500) timer = setTimeout(function () { end(resolve, respond({ status: 0, body: "", type: "", url: String(input && input.url || input) })); }, ms);
      if (canAbort) {
        if (signal.aborted) { end(reject, new Error("The operation was aborted")); return; }
        signal.addEventListener("abort", function () { end(reject, new Error("The operation was aborted")); });
      }
      base(input, options).then(function (r) { end(resolve, r); }, function (e) { end(reject, e); });
    });
  }
  function wrapped(input, options) {
    var url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
    var tmdb = /^https:\/\/api\.(?:themoviedb|tmdb)\.org\/3\//i.test(url);
    var anilist = /^https:\/\/graphql\.anilist\.co\/?(?:[?#]|$)/i.test(url);
    if (!tmdb && !anilist) return bounded(input, options);
    var opts = {};
    for (var k in options || {}) if (k !== "signal") opts[k] = options[k];
    opts.timeoutMs = 4000;
    var body = typeof opts.body === "string" ? opts.body : "";
    var key = String(opts.method || "GET").toUpperCase() + " " + url.replace(/^https:\/\/api\.tmdb\.org\//i, "https://api.themoviedb.org/") + " " + body;
    var hit = cache[key];
    if (hit && Date.now() - hit.at < TTL) return hit.value.then(respond);
    var attempts;
    if (tmdb) {
      var main = url.replace(/^https:\/\/api\.tmdb\.org\//i, "https://api.themoviedb.org/");
      var alt = main.replace(/^https:\/\/api\.themoviedb\.org\//i, "https://api.tmdb.org/");
      attempts = [
        { delay: 0, run: function () { return capped(function () { return base(main, opts); }, 4000).then(snapshot); } },
        { delay: 1500, run: function () { return capped(function () { return base(alt, opts); }, 4000).then(snapshot); } }
      ];
    } else {
      // A 429 from AniList (30 requests/min) is final: retrying would only spend more of the limit.
      // AniList sometimes takes 8 s to answer one request while a repeat answers in 0.4 s: the retry starts at 1.5 s.
      var once = function () { return capped(function () { return base(url, opts); }, 3500).then(function (r) { return snapshot(r, true); }); };
      attempts = [{ delay: 0, run: once }, { delay: 1500, run: once }];
    }
    var value = firstAnswer(attempts);
    cache[key] = { at: Date.now(), value: value };
    value.then(function (s) { if (!(s.status >= 200 && s.status < 300)) delete cache[key]; }, function () { delete cache[key]; });
    return value.then(respond);
  }
  wrapped.__morrowMeta = true;
  return wrapped;
})(globalThis.fetch);
// --- end Morrow: fast requests ---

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

// --- Morrow: quality labels (shared snippet, keep identical across providers) ---
// Gives every stream a real quality label and puts the best first:
// - HLS streams without a resolution label ("Auto", blank, "HD", or an odd one such as "800p") get the highest RESOLUTION of their
//   master playlist (classified by width and height), read with the stream's own headers within 0.8 s;
// - for one server, 480p/360p entries are dropped when that server also has 720p or better;
// - streams are sorted highest quality first (equal quality keeps the provider's order).
(function () {
  function tier(w, h) {
    w = Number(w) || 0; h = Number(h) || 0;
    if (w >= 3000 || h >= 1800) return 2160;
    if (w >= 1800 || h >= 1000) return 1080;
    if (w >= 1200 || h >= 700) return 720;
    if (w >= 800 || h >= 460) return 480;
    if (w >= 560 || h >= 340) return 360;
    return w || h ? 240 : 0;
  }
  function labelValue(q) {
    var s = String(q || "").toLowerCase();
    if (/2160|\b4k\b|uhd/.test(s)) return 2160;
    var m = s.match(/(\d{3,4})\s*p/);
    return m ? Number(m[1]) : 0;
  }
  function isHls(st) { return /m3u8|hls/i.test(String(st.type || "")) || /\.m3u8(?:[?#]|$)/i.test(String(st.url || "")); }
  function decodeXor(body, headers) {
    var key = headers && (headers["X-Morrow-Playlist-Xor"] || headers["x-morrow-playlist-xor"]);
    if (!key || /^\s*#EXTM3U/.test(body)) return body;
    try {
      var k = atob(key), raw = atob(String(body).trim()), out = "";
      for (var i = 0; i < raw.length; i++) out += String.fromCharCode(raw.charCodeAt(i) ^ k.charCodeAt(i % k.length));
      return out;
    } catch (_) { return body; }
  }
  function best(st, ms) {
    var timer;
    var cap = new Promise(function (resolve) { timer = setTimeout(function () { resolve(0); }, ms); });
    var headers = {};
    for (var k in st.headers || {}) if (!/^x-morrow-/i.test(k)) headers[k] = st.headers[k];
    var read = Promise.resolve().then(function () { return fetch(st.url, { headers: headers, timeoutMs: ms }); })
      .then(function (r) { return r && r.ok ? r.text() : ""; })
      .then(function (body) {
        body = decodeXor(body, st.headers);
        var top = 0, re = /#EXT-X-STREAM-INF:[^\n]*?RESOLUTION=(\d+)x(\d+)/gi, m;
        while ((m = re.exec(body))) top = Math.max(top, tier(m[1], m[2]));
        return top;
      }).catch(function () { return 0; });
    return Promise.race([read, cap]).then(function (v) { clearTimeout(timer); return v; });
  }
  function serverKey(st) {
    return String(st.name || "").toLowerCase().replace(/\b(?:\d{3,4}p|4k|uhd|fhd|hd|sd|auto)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim() + "|" + String(st.language || "");
  }
  function improve(list, started) {
    if (!Array.isArray(list) || !list.length) return list;
    var ms = Math.max(300, Math.min(800, 4800 - (Date.now() - started)));
    var probes = [];
    list.forEach(function (st) {
      if (!st || typeof st !== "object" || !st.url) return;
      var have = labelValue(st.quality), standard = [240, 360, 480, 720, 1080, 1440, 2160].indexOf(have) !== -1;
      // Probe unlabelled/low HLS, and odd labels such as "800p" (a 1920x800 picture is 1080p).
      if ((have >= 720 && standard) || !isHls(st) || probes.length >= 8) return;
      probes.push(best(st, ms).then(function (top) {
        if (!top || top === have || (standard && top < have)) return;
        var label = top + "p", old = String(st.quality || "");
        st.quality = label;
        var name = String(st.name || "");
        if (old && name.indexOf(old) !== -1) st.name = name.replace(old, label);
        else if (/\bauto\b/i.test(name)) st.name = name.replace(/\bauto\b/i, label);
        else st.name = name + " · " + label;
      }));
    });
    return Promise.all(probes).then(function () {
      var bestPerServer = {};
      list.forEach(function (st) { if (st && st.url) { var k = serverKey(st); bestPerServer[k] = Math.max(bestPerServer[k] || 0, labelValue(st.quality)); } });
      var kept = list.filter(function (st) {
        if (!st || !st.url) return true;
        var v = labelValue(st.quality);
        return !(v && v <= 480 && bestPerServer[serverKey(st)] >= 720);
      });
      return kept.map(function (st, i) { return { st: st, i: i, v: labelValue(st && st.quality) }; })
        .sort(function (a, b) { return b.v - a.v || a.i - b.i; })
        .map(function (x) { return x.st; });
    });
  }
  function wrap(fn) {
    if (typeof fn !== "function" || fn.__morrowQuality) return fn;
    var wrapped = function () {
      var started = Date.now();
      return Promise.resolve(fn.apply(this, arguments)).then(function (list) {
        return Promise.resolve(improve(list, started)).catch(function () { return list; });
      });
    };
    wrapped.__morrowQuality = true;
    if (fn.__morrowHindi) wrapped.__morrowHindi = true;
    return wrapped;
  }
  if (typeof module !== "undefined" && module.exports && typeof module.exports.getStreams === "function") {
    module.exports.getStreams = wrap(module.exports.getStreams);
  }
  var g = typeof globalThis !== "undefined" ? globalThis : typeof global !== "undefined" ? global : null;
  if (g && typeof g.getStreams === "function") g.getStreams = wrap(g.getStreams);
})();
// --- end Morrow: quality labels ---
