// AnimeVilla (animevilla.org, a.k.a. HindiDubbed4u / hindidubbedanime.com) - Hindi-dubbed anime, movies and
// Doraemon films. Morrow provider, 2026-12.
// Catalog: WordPress REST (wp-json/wp/v2/anime?search=) - one post per TMDB-style season
//   ("Jujutsu Kaisen Season 2 Hindi Dubbed (23) ..."), movies as "<Title> Movie Hindi Dubbed (2021)".
// Season page -> hsalinks.in range pages ("s2-jujutsu-kaisen-1-8-hd", optional 720p/1080p) ->
//   "Episode N" -> hubcloud.mov/drive/{id} -> gamerxyt.com/hubcloud.php -> 10Gbps (pixel.hubcloud.*)
//   redirect chain -> video-downloads.googleusercontent.com MKV (Hindi audio track + embedded subs).
// Some titles also have a /watch/ post with the site's own multi-audio HLS (stream.sweetberries.eu.org).
// File names ("S1E01 - 1080p - Death Note - HindiDubbed4u.In.mkv") are checked against the request.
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

const AV_SITE = 'https://animevilla.org';
const AV_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AV_TMDB_KEY = '439c478a771f35c05022f9feabcca01c';

async function avFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 4000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 4000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
// Speed (2026-12): per-session cache (search hits, season post pages, range pages) and hedged requests.
const AV_CACHE = {};
function avCached(key, make) {
  const hit = AV_CACHE[key];
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.value;
  const value = Promise.resolve().then(make);
  AV_CACHE[key] = { at: Date.now(), value };
  value.then(v => { if (v == null || (Array.isArray(v) && !v.length)) delete AV_CACHE[key]; }, () => { delete AV_CACHE[key]; });
  return value;
}
// Start make() now and again after delayMs; the first success wins.
function avHedged(make, delayMs) {
  return new Promise((resolve, reject) => {
    let left = 2, done = false, timer;
    const run = () => Promise.resolve().then(make).then(v => { if (!done) { done = true; clearTimeout(timer); resolve(v); } }, e => { if (!done && --left === 0) { done = true; reject(e); } });
    run();
    timer = setTimeout(run, delayMs);
  });
}
async function avText(url, referer, ms) {
  const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Referer: referer || AV_SITE + '/' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
async function avJson(url, ms) {
  const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Accept: 'application/json' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function avDecode(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
// Loose key: accents dropped, long vowels folded ("Shippuuden" == "Shippūden"), punctuation removed.
function avKey(s) {
  return avDecode(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '').replace(/ou/g, 'o').replace(/uu/g, 'u').replace(/oo/g, 'o');
}

// ---- request ------------------------------------------------------------------------------
async function avTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const movie = mediaType === 'movie' || (season == null && episode == null && !ctx.animeSeason);
  const primary = [], aliases = [];
  if (ctx.animeTitle) primary.push(String(ctx.animeTitle));
  try { const a = JSON.parse(ctx.animeTitleAliases || '[]'); if (Array.isArray(a)) aliases.push(...a.filter(x => typeof x === 'string')); } catch (_) {}
  const id = String(tmdbId || '').replace(/^tmdb:/, '');
  if (/^\d+$/.test(id)) {
    try {
      const key = globalThis.TMDB_API_KEY || AV_TMDB_KEY;
      const j = await avJson('https://api.themoviedb.org/3/' + (movie ? 'movie' : 'tv') + '/' + id + '?api_key=' + key, 4500);
      for (const t of [j.name, j.title, j.original_name, j.original_title]) if (t) primary.unshift(t);
    } catch (_) {}
  }
  // Root names: drop "Season 2" / "2nd Season" / ": Subtitle" so "Demon Slayer: Kimetsu no Yaiba" also matches "Demon Slayer".
  // AniList alias lists can name sequels ("Naruto: Shippuden" under Naruto), so aliases are only a fallback tier.
  const queries = [];
  const rootsOf = list => {
    const roots = [];
    const add = t => { const k = avKey(t); if (k.length >= 2 && !roots.includes(k)) roots.push(k); };
    for (const t of list) {
      if (!/[a-z]/i.test(t)) continue;
      const base = t.replace(/\s*\((?:19|20)\d{2}\)\s*$/, '').replace(/\s+(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+)$/i, '').trim();
      add(t); add(base);
      const head = base.split(/\s*[:\-–]\s+/)[0];
      if (!movie) add(head);
      for (const q of [head, base]) if (q && !queries.includes(q)) queries.push(q);
    }
    return roots;
  };
  const roots = rootsOf(primary), aliasRoots = rootsOf(aliases).filter(r => !roots.includes(r));
  if (!roots.length && !aliasRoots.length) return null;
  return {
    movie,
    roots,
    aliasRoots,
    queries: queries.slice(0, 3),
    season: movie ? 0 : Number(ctx.animeSeason || season || 1),
    episode: movie ? 0 : Number(ctx.animeSeasonEpisode || episode || 1)
  };
}

// "Jujutsu Kaisen Season 2 Hindi Dubbed (23) Watch ..." -> { name, season, movie }
function avParsePost(title) {
  let t = avDecode(title).split(/\s+\|\|?\s+/)[0];
  t = t.replace(/\s+hindi\b[\s\S]*$/i, '').trim();
  const movie = /\bmovie\b|\bfilm\b/i.test(t);
  let season = 1;
  const sm = t.match(/\s+season\s*(\d+)\b/i) || t.match(/\s+(\d+)(?:st|nd|rd|th)\s+season\b/i);
  if (sm) { season = Number(sm[1]); t = t.replace(sm[0], ' '); }
  t = t.replace(/\b(?:the\s+)?movie\b/ig, ' ').replace(/\((?:19|20)\d{2}\)/g, ' ').replace(/\s+/g, ' ').trim();
  return { name: avKey(t), season, movie };
}

function avFindPost(target) {
  return avCached('posts:' + JSON.stringify([target.movie, target.season, target.queries, target.roots]), () => avFindPostNow(target));
}
async function avFindPostNow(target) {
  const seen = new Set(), hits = [];
  // The WordPress search takes 1-3 s (sometimes much longer): hedge after 1.2 s.
  const lists = await Promise.all(target.queries.map(q =>
    avHedged(() => avJson(AV_SITE + '/wp-json/wp/v2/anime?search=' + encodeURIComponent(q) + '&per_page=40&_fields=id,link,title', 5000), 1200).catch(() => [])));
  for (const list of lists) for (const p of Array.isArray(list) ? list : []) {
    if (!p || !p.link || seen.has(p.link)) continue;
    seen.add(p.link);
    const info = avParsePost(p.title && p.title.rendered);
    const tier = target.roots.includes(info.name) ? 0 : target.aliasRoots.includes(info.name) ? 1 : -1;
    if (tier < 0) continue;
    if (target.movie !== info.movie) continue;
    if (!target.movie && info.season !== target.season) continue;
    hits.push({ tier, link: p.link, title: avDecode(p.title.rendered).split(/\s+\|\|?\s+/)[0] });
  }
  const best = Math.min(...hits.map(h => h.tier));
  return hits.filter(h => h.tier === best);
}

// ---- download page (hsalinks.in) -----------------------------------------------------------
// Download items: <div class="download-section-item-res"> S2 Episode 1-8 720p </div> ... <a href="hsalinks...">.
// The label's range is the episode range inside the post (absolute for long single-season shows); the
// "S2" prefix is preferred when it matches, and the HubCloud file name is checked afterwards anyway.
function avRanges(html, target) {
  const items = [];
  const re = /download-section-item-res[^>]*>([\s\S]*?)<\/div>[\s\S]*?href="(https?:\/\/(?:www\.)?hsalinks\.[a-z.]+\/[^"]+)"/gi;
  for (const m of html.matchAll(re)) {
    const label = avDecode(m[1]), url = m[2].replace(/&amp;/g, '&');
    if (items.some(x => x.url === url)) continue;
    const slug = url.replace(/\/+$/, '').split('/').pop();
    const quality = (label.match(/(480p|720p|1080p|2160p|4k)/i) || slug.match(/(?:^|-)(480p|720p|1080p|2160p)(?:-|$)/i) || [])[1] || '';
    const r = label.match(/episode\s*0*(\d+)\s*(?:-|to)\s*0*(\d+)/i) || slug.match(/-(\d+)-(\d+)-hd$/i);
    const single = label.match(/episode\s*0*(\d+)\s*$/i);
    const s = label.match(/^\s*S(\d+)/i) || slug.match(/^s(\d+)-/i);
    items.push({ url, quality, from: r ? Number(r[1]) : single ? Number(single[1]) : null, to: r ? Number(r[2]) : single ? Number(single[1]) : null, season: s ? Number(s[1]) : null });
  }
  let out = items;
  if (!target.movie) {
    out = items.filter(x => x.from == null || (target.episode >= x.from && target.episode <= x.to));
    const exact = out.filter(x => x.season === target.season);
    if (exact.length) out = exact;
  }
  // Prefer 1080p, then unlabelled, then lower.
  const rank = q => ({ '2160p': 0, '4k': 0, '1080p': 1, '': 2, '720p': 3, '480p': 4 })[q.toLowerCase()];
  return out.sort((a, b) => rank(a.quality) - rank(b.quality)).slice(0, target.movie ? 2 : 3);
}

async function avHubLinks(range, target, referer) {
  const html = await avCached('range:' + range.url, () => avHedged(() => avText(range.url, referer), 1200));
  const links = [];
  if (target.movie) {
    for (const m of html.matchAll(/href="(https?:\/\/hubcloud\.[a-z]+\/(?:drive|video)\/[A-Za-z0-9_-]+)"/gi)) if (!links.includes(m[1])) links.push(m[1]);
    return links.slice(0, 4);
  }
  // "<h5> Episode 3 </h5> ... <a href=hubcloud>" blocks; the ZIP block is skipped.
  const blocks = html.split(/<h5[^>]*>/i).slice(1);
  for (const b of blocks) {
    const head = avDecode(b.split(/<\/h5>/i)[0]);
    const em = head.match(/^episode\s*0*(\d+)$/i);
    if (!em || Number(em[1]) !== target.episode) continue;
    for (const m of b.matchAll(/href="(https?:\/\/hubcloud\.[a-z]+\/(?:drive|video)\/[A-Za-z0-9_-]+)"/gi)) if (!links.includes(m[1])) links.push(m[1]);
  }
  return links.slice(0, 2);
}

// ---- HubCloud ------------------------------------------------------------------------------
function avDirect(url) {
  try { const h = new URL(url).hostname; return /\.workers\.dev$|\.r2\.dev$|\.r2\.cloudflarestorage\.com$|googleusercontent\.com$/i.test(h); } catch (_) { return false; }
}
async function avTenGbps(url) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const r = await avFetch(current, { redirect: 'manual', headers: { 'User-Agent': AV_UA, Referer: 'https://hubcloud.mov/' } }, 4000);
    const loc = r.headers && r.headers.get && r.headers.get('location');
    if (!loc) break;
    current = new URL(loc, current).href;
    let link = '';
    try { link = new URL(current).searchParams.get('link') || ''; } catch (_) {}
    if (link && /googleusercontent\.com/i.test(link)) return link;
    if (/googleusercontent\.com/i.test(new URL(current).hostname)) return current;
  }
  return null;
}
async function avPixeldrain(url) {
  const id = (url.match(/pixeldrain\.[a-z]+\/(?:u|api\/file)\/([A-Za-z0-9]+)/i) || [])[1];
  if (!id) return null;
  try {
    const info = await avJson('https://pixeldrain.dev/api/file/' + id + '/info', 3000);
    return info && info.success !== false && info.size ? 'https://pixeldrain.dev/api/file/' + id + '?download' : null;
  } catch (_) { return null; }
}
// Episode files are named "S1E03 - 1080p - Show - HindiDubbed4u.In.mkv".
function avNameOk(name, target) {
  if (target.movie) return true;
  const sn = String(name).match(/season\s*0*(\d+)/i);
  if (sn && Number(sn[1]) !== target.season) return false;
  const m = String(name).match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i) || String(name).match(/\bE(?:p(?:isode)?)?\s*0*(\d{1,4})\b/i);
  if (!m) return true;
  if (m.length === 3) return Number(m[1]) === target.season && Number(m[2]) === target.episode;
  return Number(m[1]) === target.episode;
}
async function avHubCloud(driveUrl, target) {
  let html = await avText(driveUrl, AV_SITE + '/');
  const next = (html.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/) || html.match(/href="(https?:\/\/[^"]+\/hubcloud\.php\?[^"]+)"/) || html.match(/id="download"[^>]*href="([^"]+)"/) || html.match(/href="([^"]+)"[^>]*id="download"/) || [])[1];
  let page = driveUrl;
  if (next) { page = new URL(next.replace(/&amp;/g, '&'), driveUrl).href; html = await avText(page, driveUrl); }
  const name = avDecode((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || (html.match(/class="card-header[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '');
  if (!avNameOk(name, target)) return [];
  const size = avDecode((html.match(/id="size"[^>]*>([^<]+)/i) || [])[1] || '');
  const quality = (name.match(/\b(2160p|1080p|720p|480p)\b/i) || [])[1] || 'Auto';
  const hrefs = [...html.matchAll(/href="(https?:\/\/[^"]+)"/gi)].map(m => m[1].replace(/&amp;/g, '&'));
  const jobs = [];
  for (const h of hrefs) {
    let host = ''; try { host = new URL(h).hostname; } catch (_) { continue; }
    if (/hubcloud\.[a-z]+$/i.test(host) && /^(?:pixel|gpdl|fsl|10gbps)/i.test(host)) jobs.push(avTenGbps(h).then(u => u && { url: u, server: '10Gbps' }).catch(() => null));
    else if (/pixeldrain\./i.test(host)) jobs.push(avPixeldrain(h).then(u => u && { url: u, server: 'Pixeldrain' }));
    // Direct worker/R2 links: some public r2.dev buckets answer 403, so keep only ones that serve bytes.
    else if (avDirect(h)) { const u = /\s/.test(h) ? encodeURI(h) : h; jobs.push(avMediaOk(u).then(ok => ok && { url: u, server: 'FSL' })); }
  }
  const found = (await Promise.all(jobs)).filter(Boolean);
  return found.map(f => ({ url: /\s/.test(f.url) ? encodeURI(f.url) : f.url, server: f.server, name, size, quality }));
}

// ---- site's own player (/watch/ posts) ------------------------------------------------------
function avB64(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return atob(s); }
async function avWatchStreams(target, postHtml, postUrl) {
  const watch = [];
  for (const m of postHtml.matchAll(/href="(https?:\/\/animevilla\.org\/watch\/[^"]+)"[^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
    const url = m[1], text = avDecode(m[2]);
    if (watch.includes(url)) continue;
    if (!target.movie) {
      const slugEp = (url.replace(/\/+$/, '').match(/-0*(\d{1,4})$/) || [])[1];
      const textEp = (text.match(/^E\s*0*(\d+)$/i) || [])[1];
      if (Number(textEp || slugEp) !== target.episode) continue;
    }
    watch.push(url);
  }
  const out = [];
  for (const url of watch.slice(0, 2)) {
    try {
      const html = await avText(url, postUrl);
      for (const f of html.matchAll(/<iframe[^>]+src=['"]([^'"]+)['"]/gi)) {
        const src = f[1];
        let list = [];
        const p = src.match(/[?&]player=([A-Za-z0-9_\-+/=]+)/);
        if (p) { try { list = (JSON.parse(avB64(p[1])).qualities || []).map(q => ({ url: q.url, quality: q.label })); } catch (_) {} }
        else if (/sweetberries|\.m3u8|\.mp4|\.mkv/i.test(src)) list = [{ url: src, quality: (decodeURIComponent(src).match(/\b(1080p|720p|480p)\b/) || [])[1] || 'Auto' }];
        for (const q of list.reverse()) {
          if (!q.url || !avNameOk(decodeURIComponent(q.url.split('/').pop()), target)) continue;
          if (await avMediaOk(q.url)) { out.push({ url: q.url, quality: q.quality, server: 'AnimeVilla HLS' }); break; }
        }
      }
    } catch (_) {}
  }
  return out;
}
async function avMediaOk(url) {
  try {
    if (/\.m3u8(?:[?#]|$)/i.test(url)) {
      const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Referer: AV_SITE + '/' } }, 3000);
      return r.ok && (await r.text()).trimStart().startsWith('#EXTM3U');
    }
    const r = await avFetch(url, { headers: { 'User-Agent': AV_UA, Referer: AV_SITE + '/', Range: 'bytes=0-1' } }, 3000);
    return (r.status === 200 || r.status === 206) && !/text\/|json/i.test(r.headers.get('content-type') || '');
  } catch (_) { return false; }
}

// ---- main ---------------------------------------------------------------------------------
async function avPostStreams(post, target, deadlineAt) {
  const html = await avCached('post:' + post.link, () => avHedged(() => avText(post.link, AV_SITE + '/'), 1200));
  const ranges = avRanges(html, target);
  // Each source lands in own/hub as soon as it resolves; at the deadline the ready ones are returned
  // (with nothing ready, wait for the rest).
  const own = [], hub = [];
  const work = Promise.all([
    avWatchStreams(target, html, post.link).catch(() => []).then(list => { own.push(...list); }),
    (async () => {
      const lists = await Promise.all(ranges.map(r => avHubLinks(r, target, post.link).catch(() => [])));
      const drives = [...new Set(lists.flat())].slice(0, 4);
      await Promise.all(drives.map(d => avHubCloud(d, target).catch(() => []).then(list => { hub.push(...list); })));
    })()
  ]);
  let timer;
  await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, Math.max(500, (deadlineAt || Date.now() + 4500) - Date.now())); })]);
  clearTimeout(timer);
  // Nothing yet: wait for the rest, but at most 2.5 s more.
  if (!own.length && !hub.length) await Promise.race([work, new Promise(resolve => setTimeout(resolve, 2500))]);
  const label = target.movie ? post.title.replace(/\s+hindi\b[\s\S]*$/i, '') : post.title.replace(/\s+hindi\b[\s\S]*$/i, '') + ' · E' + target.episode;
  const out = [];
  for (const s of own) out.push({
    name: 'AnimeVilla | HLS · Multi Audio [Hindi]', title: label + ' · Hindi/Tamil/Telugu/English/Japanese audio', url: s.url,
    quality: s.quality, type: 'm3u8', language: 'hi', headers: { 'User-Agent': AV_UA, Referer: AV_SITE + '/' }, subtitles: []
  });
  for (const s of hub) {
    if (out.some(x => x.url === s.url)) continue;
    out.push({
      name: 'AnimeVilla | HubCloud ' + s.server + ' [Hindi]', title: (s.name || label) + (s.size ? ' · ' + s.size : ''), url: s.url,
      quality: s.quality, type: /\.mkv/i.test(s.name) ? 'mkv' : 'mp4', language: 'hi', headers: { 'User-Agent': AV_UA }, subtitles: []
    });
  }
  return out;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const deadlineAt = Date.now() + 4500;
    const target = await avTarget(tmdbId, mediaType, season, episode);
    if (!target || (!target.movie && !(target.episode >= 1))) return [];
    const posts = await avFindPost(target);
    if (!posts.length) return [];
    const all = (await Promise.all(posts.slice(0, 2).map(p => avPostStreams(p, target, deadlineAt).catch(() => [])))).flat();
    const seen = new Set();
    return all.filter(s => !seen.has(s.url) && seen.add(s.url));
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
