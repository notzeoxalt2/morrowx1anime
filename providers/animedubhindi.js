// Anime Dub Hindi (animedubhindi.link + new.adhlinks.com) - official Hindi / multi-audio dubs of anime,
// Shinchan and Doraemon, released as "[AnimeDubHindi] Show S02E03 720p ... Multi Audio ESub.mkv". Morrow provider, 2026-12.
// Catalog: WordPress REST (wp-json/wp/v2/posts?search=), one post per season ("... Season 02 Hindi, Tamil ...
//   (Multi Audio) ... Episodes Download") -> "Download / Watch" -> new.adhlinks.com/episode/{slug}/ with
//   "Episode: 03" blocks and per-quality host buttons.
// Only the direct host buttons are used: HubCloud (-> 10Gbps googleusercontent / pixeldrain / FSL) and
// GDFlix (-> "Instant DL" googleusercontent). The MEGA/"Multi" buttons go through /redirect.php to an ad
// shortener (exe.io) and GDTot needs a login, so those are skipped by design.
// Season numbers are TMDB-style; HubCloud/GDFlix file names (SxxEyy) are checked against the request.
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

const ADH_SITE = 'https://www.animedubhindi.link';
const ADH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ADH_TMDB_KEY = '439c478a771f35c05022f9feabcca01c';

async function adhFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 4000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 4000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
// Speed (2026-12): per-session cache (search hits, post and links pages) and hedged requests.
const ADH_CACHE = {};
function adhCached(key, make) {
  const hit = ADH_CACHE[key];
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.value;
  const value = Promise.resolve().then(make);
  ADH_CACHE[key] = { at: Date.now(), value };
  value.then(v => { if (v == null || (Array.isArray(v) && !v.length)) delete ADH_CACHE[key]; }, () => { delete ADH_CACHE[key]; });
  return value;
}
// Start make() now and again after delayMs; the first success wins.
function adhHedged(make, delayMs) {
  return new Promise((resolve, reject) => {
    let left = 2, done = false, timer;
    const run = () => Promise.resolve().then(make).then(v => { if (!done) { done = true; clearTimeout(timer); resolve(v); } }, e => { if (!done && --left === 0) { done = true; reject(e); } });
    run();
    timer = setTimeout(run, delayMs);
  });
}
async function adhText(url, referer, ms) {
  const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Referer: referer || ADH_SITE + '/' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
async function adhJson(url, ms) {
  const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Accept: 'application/json' } }, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function adhDecode(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
// Loose key: accents dropped, "the movie" dropped, long vowels folded, punctuation removed.
function adhKey(s) {
  return adhDecode(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\bthe movie\b|\bmovie\b/g, ' ').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '')
    .replace(/ou/g, 'o').replace(/uu/g, 'u').replace(/oo/g, 'o');
}

// ---- request ------------------------------------------------------------------------------
async function adhTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const movie = mediaType === 'movie' || (season == null && episode == null && !ctx.animeSeason);
  const primary = [], aliases = [];
  if (ctx.animeTitle) primary.push(String(ctx.animeTitle));
  try { const a = JSON.parse(ctx.animeTitleAliases || '[]'); if (Array.isArray(a)) aliases.push(...a.filter(x => typeof x === 'string')); } catch (_) {}
  let year = 0;
  const id = String(tmdbId || '').replace(/^tmdb:/, '');
  if (/^\d+$/.test(id)) {
    try {
      const key = globalThis.TMDB_API_KEY || ADH_TMDB_KEY;
      const j = await adhJson('https://api.themoviedb.org/3/' + (movie ? 'movie' : 'tv') + '/' + id + '?api_key=' + key, 8000);
      for (const t of [j.name, j.title, j.original_name, j.original_title]) if (t) primary.unshift(t);
      year = Number(String(j.release_date || j.first_air_date || '').slice(0, 4)) || 0;
    } catch (_) {}
  }
  // AniList alias lists can name sequels ("Naruto: Shippuden" under Naruto), so aliases are only a fallback tier.
  const queries = [];
  const rootsOf = list => {
    const roots = [];
    const add = t => { const k = adhKey(t); if (k.length >= 2 && !roots.includes(k)) roots.push(k); };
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
    movie, year, roots, aliasRoots,
    queries: queries.slice(0, 3),
    season: movie ? 0 : Number(ctx.animeSeason || season || 1),
    episode: movie ? 0 : Number(ctx.animeSeasonEpisode || episode || 1),
    absolute: movie ? 0 : Number(ctx.animeEpisodeAbsolute || 0)
  };
}

// "Demon Slayer: Kimetsu no Yaiba Season 02 Hindi, English ... Episodes Download" -> { keys, from, to, movie }
function adhParsePost(title) {
  const t = adhDecode(title);
  const sm = t.match(/\bSeason\s*0*(\d+)(?:\s*-\s*0*(\d+))?\b/i);
  const cut = t.search(/\s+(?:in\s+)?(?:official\s+)?(?:hindi|multi\s*audio|dual\s*audio)\b|\s+\[|\s+\((?:19|20)\d{2}\)|\s+(?:19|20)\d{2}\s+bluray|\s+bluray\b|\s+download\b/i);
  let name = sm ? t.slice(0, sm.index) : cut > 0 ? t.slice(0, cut) : t;
  name = name.replace(/^download\s+/i, '').replace(/\s*[:\-–]\s*$/, '').trim();
  const year = Number((t.match(/\((?:\d{4}\)\s*\()?((?:19|20)\d{2})\)/) || t.match(/\b((?:19|20)\d{2})\s+bluray/i) || [])[1]) || 0;
  const episodes = /\bepisodes?\b/i.test(t) || !!sm;
  const movie = !episodes && (/\bmovie\b/i.test(t) || !!year);
  const keys = [adhKey(name)];
  const head = name.split(/\s*[:\-–]\s+/)[0];
  if (head !== name) keys.push(adhKey(head));
  return { keys, from: sm ? Number(sm[1]) : 1, to: sm ? Number(sm[2] || sm[1]) : 1, movie, year };
}

function adhFindPosts(target) {
  return adhCached('posts:' + JSON.stringify([target.movie, target.season, target.queries, target.roots]), () => adhFindPostsNow(target));
}
async function adhFindPostsNow(target) {
  const seen = new Set(), hits = [];
  // The WordPress search takes 1-3 s (sometimes much longer): hedge after 1.2 s.
  const lists = await Promise.all(target.queries.map(q =>
    adhHedged(() => adhJson(ADH_SITE + '/wp-json/wp/v2/posts?search=' + encodeURIComponent(q) + '&per_page=50&_fields=id,link,title', 5000), 1200).catch(() => [])));
  for (const list of lists) for (const p of Array.isArray(list) ? list : []) {
    if (!p || !p.link || seen.has(p.link)) continue;
    seen.add(p.link);
    const info = adhParsePost(p.title && p.title.rendered);
    if (target.movie !== info.movie) continue;
    // A movie post's full name must match; a series post may match on the part before a colon.
    const keys = target.movie ? info.keys.slice(0, 1) : info.keys;
    const tier = keys.some(k => target.roots.includes(k)) ? 0 : keys.some(k => target.aliasRoots.includes(k)) ? 1 : -1;
    if (tier < 0) continue;
    if (!target.movie && (target.season < info.from || target.season > info.to)) continue;
    if (target.movie && target.year && info.year && Math.abs(target.year - info.year) > 1) continue;
    hits.push({ tier, exact: info.keys[0] === target.roots[0], link: p.link, title: adhDecode(p.title.rendered) });
  }
  if (!hits.length) return [];
  const best = Math.min(...hits.map(h => h.tier));
  return hits.filter(h => h.tier === best).sort((a, b) => Number(b.exact) - Number(a.exact)).slice(0, 2);
}

// ---- links page (new.adhlinks.com) ---------------------------------------------------------
// Returns [{ quality, hub, gdf }] for the requested episode (or for the movie).
function adhEpisodeHosts(html, target) {
  let block = html;
  if (!target.movie) {
    // "Episode: 03" headings (h2 or h4 depending on the page); the block runs to the next episode heading.
    const heads = [...html.matchAll(/<h[1-6][^>]*>(?:\s*<[^>]+>)*\s*Episode\s*:?\s*0*(\d+)\s*(?:\[\s*\d+\s*\]\s*)?(?:<[^>]+>\s*)*<\/h[1-6]>/gi)];
    block = '';
    heads.forEach((h, i) => {
      if (block || Number(h[1]) !== target.episode) return;
      block = html.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : undefined);
    });
    if (!block) return [];
  }
  const out = [];
  let current = null;
  const re = /\[?\b(2160|1080|720|480|360)p\b|href="(https?:\/\/[^"]+)"/gi;
  for (const m of block.matchAll(re)) {
    if (m[1]) { current = { quality: m[1] + 'p', hub: null, gdf: null }; out.push(current); continue; }
    if (!current) { current = { quality: 'Auto', hub: null, gdf: null }; out.push(current); }
    const href = m[2].replace(/&amp;/g, '&');
    if (!current.hub && /hubcloud\.[a-z]+\/(?:drive|video)\/[A-Za-z0-9_-]+/i.test(href)) current.hub = href;
    else if (!current.gdf && /gdflix\.[a-z]+\/file\/[A-Za-z0-9]+/i.test(href)) current.gdf = href;
  }
  return out.filter(x => x.hub || x.gdf);
}

// ---- HubCloud / GDFlix ---------------------------------------------------------------------
function adhNameOk(name, target) {
  if (target.movie || !name) return true;
  const m = String(name).match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
  // Long shows use absolute numbers inside a season pack ("Naruto Shippuden S16E349").
  if (m) return Number(m[1]) === target.season && (Number(m[2]) === target.episode || Number(m[2]) === target.absolute);
  const e = String(name).match(/\b(?:E|EP|Episode\s*)0*(\d{1,4})\b/i);
  return !e || Number(e[1]) === target.episode || Number(e[1]) === target.absolute;
}
function adhDirect(url) {
  try { return /\.workers\.dev$|\.r2\.cloudflarestorage\.com$|googleusercontent\.com$/i.test(new URL(url).hostname); } catch (_) { return false; }
}
async function adhBytesOk(url) {
  try {
    const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Range: 'bytes=0-1' } }, 3000);
    return (r.status === 200 || r.status === 206) && !/text\/|json/i.test(r.headers.get('content-type') || '');
  } catch (_) { return false; }
}
async function adhRedirectLink(url, referer, wantParam) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const r = await adhFetch(current, { redirect: 'manual', headers: { 'User-Agent': ADH_UA, Referer: referer } }, 4000);
    const loc = r.headers && r.headers.get && r.headers.get('location');
    if (!loc) break;
    current = new URL(loc, current).href;
    let link = '';
    try { const u = new URL(current); link = u.searchParams.get(wantParam) || u.searchParams.get('link') || u.searchParams.get('url') || ''; } catch (_) {}
    if (link && /googleusercontent\.com/i.test(link)) return link;
    if (/googleusercontent\.com/i.test(new URL(current).hostname)) return current;
  }
  return null;
}
async function adhPixeldrain(url) {
  const id = (url.match(/pixeldrain\.[a-z]+\/(?:u|api\/file)\/([A-Za-z0-9]+)/i) || [])[1];
  if (!id) return null;
  try {
    const info = await adhJson('https://pixeldrain.dev/api/file/' + id + '/info', 3000);
    return info && info.success !== false && info.size ? 'https://pixeldrain.dev/api/file/' + id + '?download' : null;
  } catch (_) { return null; }
}
async function adhHubCloud(url, target) {
  let html = await adhText(url, 'https://new.adhlinks.com/');
  const next = (html.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/) || html.match(/href="(https?:\/\/[^"]+\/hubcloud\.php\?[^"]+)"/) || [])[1];
  if (next) html = await adhText(new URL(next.replace(/&amp;/g, '&'), url).href, url);
  const name = adhDecode((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (!adhNameOk(name, target)) return [];
  const size = adhDecode((html.match(/id="size"[^>]*>([^<]+)/i) || [])[1] || '');
  const jobs = [];
  for (const m of html.matchAll(/href="(https?:\/\/[^"]+)"/gi)) {
    const h = m[1].replace(/&amp;/g, '&');
    let host = ''; try { host = new URL(h).hostname; } catch (_) { continue; }
    if (/hubcloud\.[a-z]+$/i.test(host) && /^(?:pixel|gpdl|fsl|10gbps)/i.test(host)) jobs.push(adhRedirectLink(h, 'https://hubcloud.mov/', 'link').then(u => u && { url: u, server: 'HubCloud 10Gbps' }).catch(() => null));
    else if (/pixeldrain\./i.test(host)) jobs.push(adhPixeldrain(h).then(u => u && { url: u, server: 'HubCloud Pixeldrain' }));
    else if (adhDirect(h)) { const u = /\s/.test(h) ? encodeURI(h) : h; jobs.push(adhBytesOk(u).then(ok => ok && { url: u, server: 'HubCloud FSL' })); }
  }
  return (await Promise.all(jobs)).filter(Boolean).map(f => Object.assign(f, { name, size }));
}
async function adhGdflix(url, target) {
  const r = await adhFetch(url, { headers: { 'User-Agent': ADH_UA, Referer: 'https://new.adhlinks.com/' } }, 4000);
  if (!r.ok) return [];
  const page = r.url || url, html = await r.text();
  const name = adhDecode((html.match(/Name\s*:\s*([^<]+)</i) || [])[1] || '');
  if (!adhNameOk(name, target)) return [];
  const size = ((html.match(/Size\s*:\s*([\d.]+\s*[KMGT]i?B)/i) || [])[1] || '').trim();
  const jobs = [];
  for (const m of html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = adhDecode(m[2]).toLowerCase();
    const href = new URL(m[1].replace(/&amp;/g, '&'), page).href;
    if (/instant\s*(?:dl|download)/.test(text)) jobs.push(adhRedirectLink(href, page, 'url').then(u => u && { url: u, server: 'GDFlix Instant' }).catch(() => null));
    else if (/pixeldrain\./i.test(href)) jobs.push(adhPixeldrain(href).then(u => u && { url: u, server: 'GDFlix Pixeldrain' }));
  }
  return (await Promise.all(jobs)).filter(Boolean).map(f => Object.assign(f, { name, size }));
}

// ---- main ---------------------------------------------------------------------------------
async function adhPostStreams(post, target, deadlineAt) {
  const html = await adhCached('post:' + post.link, () => adhHedged(() => adhText(post.link, ADH_SITE + '/'), 1200));
  const pages = [];
  for (const m of html.matchAll(/href="(https?:\/\/[a-z0-9.]*adhlinks\.[a-z]+\/(?:episode|movie)\/[^"]+)"/gi)) if (!pages.includes(m[1])) pages.push(m[1]);
  const hosts = [];
  for (const page of pages.slice(0, 2)) {
    try {
      for (const h of adhEpisodeHosts(await adhCached('links:' + page, () => adhHedged(() => adhText(page, post.link), 1200)), target)) hosts.push(h);
    } catch (_) {}
    if (hosts.length) break;
  }
  // Best two qualities; GDFlix is resolved only for the best one (its Instant links are generated per request).
  const rank = q => ({ '2160p': 0, '1080p': 1, '720p': 2, Auto: 3, '480p': 4, '360p': 5 })[q] ?? 6;
  const picked = hosts.sort((a, b) => rank(a.quality) - rank(b.quality)).slice(0, 2);
  // Links land in `found` as each host resolves; at the deadline the ready ones are returned
  // (with none ready, wait for the rest).
  const jobs = [], found = [];
  picked.forEach((h, i) => {
    if (h.hub) jobs.push(adhHubCloud(h.hub, target).then(l => { found.push(...l.map(x => Object.assign(x, { quality: h.quality }))); }).catch(() => null));
    if (h.gdf && (i === 0 || !h.hub)) jobs.push(adhGdflix(h.gdf, target).then(l => { found.push(...l.map(x => Object.assign(x, { quality: h.quality }))); }).catch(() => null));
  });
  const all = Promise.all(jobs);
  let timer;
  await Promise.race([all, new Promise(resolve => { timer = setTimeout(resolve, Math.max(500, (deadlineAt || Date.now() + 4500) - Date.now())); })]);
  clearTimeout(timer);
  // Nothing yet: wait for the rest, but at most 2.5 s more.
  if (!found.length) await Promise.race([all, new Promise(resolve => setTimeout(resolve, 2500))]);
  const show = post.title.replace(/\s+(?:in\s+)?(?:official\s+)?hindi\b[\s\S]*$/i, '').trim();
  return found.map(s => ({
    name: 'AnimeDubHindi | ' + s.server + ' [Hindi]',
    title: (s.name || (show + (target.movie ? '' : ' · E' + target.episode))) + (s.size ? ' · ' + s.size : '') + ' · Multi Audio',
    url: s.url,
    quality: s.quality,
    type: /\.mkv\b/i.test(s.name) ? 'mkv' : 'mp4',
    language: 'hi',
    headers: { 'User-Agent': ADH_UA },
    subtitles: []
  }));
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const deadlineAt = Date.now() + 4500;
    const target = await adhTarget(tmdbId, mediaType, season, episode);
    if (!target || (!target.movie && !(target.episode >= 1))) return [];
    const posts = await adhFindPosts(target);
    if (!posts.length) return [];
    for (const post of posts) {
      const out = await adhPostStreams(post, target, deadlineAt).catch(() => []);
      if (out.length) {
        const seen = new Set();
        return out.filter(s => !seen.has(s.url) && seen.add(s.url));
      }
    }
    return [];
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
