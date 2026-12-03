// JKAnime (jkanime.bz, the open mirror of jkanime.net) - Spanish-subtitled anime. Morrow provider, 2026-12.
// Search /buscar/{q}/ lists entries by romaji title; the episode page /{slug}/{ep}/ carries the site's own
// "Desu" player (jkplayer/um, a signed HLS playlist on its CDN) plus a base64 `servers` list of file hosts
// (VOE, Streamwish, Filemoon, Mp4upload...). Entries are matched to the AniList entry's own titles.
const JK_HOST = 'https://jkanime.bz';

// ---- AniList entry titles (matching by the entry itself, never by franchise-wide aliases) ----
const AL_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
async function alFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 7000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 7000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function alText(url, headers, ms) {
  try {
    const r = await alFetch(url, { headers: Object.assign({ 'User-Agent': AL_UA }, headers || {}) }, ms || 7000);
    if (!r || !r.ok) return '';
    return await r.text();
  } catch (_) { return ''; }
}
function alNorm(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;|[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
// Film titles differ in "Movie"/"Gekijouban"/"The Movie" words between sites; compare without them.
function alKey(s, film) {
  const k = alNorm(s);
  return film ? k.replace(/\b(gekijouban|gekijoban|the movie|movie|film|pelicula)\b/g, ' ').replace(/\s+/g, ' ').trim() : k;
}
async function alMedia(ctx) {
  const id = Number(ctx && ctx.anilistId) || 0;
  // Some requests carry only the MAL id of the entry.
  const mal = id ? 0 : Number(ctx && (ctx.animeEpisodeMalId || ctx.animeMalId)) || 0;
  if (!id && !mal) return null;
  try {
    const q = 'query($id:Int,$mal:Int){Media(id:$id,idMal:$mal,type:ANIME){idMal title{romaji english native} synonyms format episodes startDate{year}}}';
    const r = await alFetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: q, variables: id ? { id } : { mal } })
    }, 5000);
    if (!r.ok) return null;
    const j = await r.json();
    return (j && j.data && j.data.Media) || null;
  } catch (_) { return null; }
}
// { names: [...latin titles], want: {key:1}, year, film, queries: [...] }
function alTargets(ctx, media, film) {
  const names = media
    ? [media.title && media.title.romaji, media.title && media.title.english].concat(media.synonyms || [])
    : [ctx.animeTitle];
  const want = {};
  const latin = [];
  for (const n of names) {
    if (!n || !/[a-z]/i.test(n)) continue;
    const k = alKey(n, film);
    if (k && !want[k]) { want[k] = 1; latin.push(String(n)); }
  }
  const year = media && media.startDate && Number(media.startDate.year) || 0;
  const queries = [];
  const add = (q) => { q = String(q || '').trim(); if (q.length >= 3 && /^[\x20-\x7e]+$/.test(q) && queries.indexOf(q) === -1) queries.push(q); };
  add(latin[0]); add(latin[1]);
  if (latin[0]) add(latin[0].split(/\s*[:–—]\s*|\s+-\s+/)[0]);
  return { names: latin, want, year, film, queries: queries.slice(0, 3) };
}
function alIs(t, siteName) { return !!t.want[alKey(siteName, t.film)]; }
// ---- end AniList helpers ----

// ---- Generic file-host extractors (inline copy; this file has no shared module) ----
// Each resolver fetches the host's embed page and reads the media URL the page itself hands to its
// player: VOE (obfuscated JSON block), packed JWPlayer pages (Streamwish/Filemoon/Vidhide clones,
// uqload), Vidmoly-style plain `sources`, ok.ru (data-options), Sibnet, Sendvid, Mp4upload, YourUpload.
// Hosts that answer with a captcha or a proof-of-work page simply yield nothing.
const HX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function hxFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 7000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 7000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

async function hxText(url, headers, ms) {
  try {
    const r = await hxFetch(url, { headers: Object.assign({ 'User-Agent': HX_UA }, headers || {}) }, ms);
    if (!r || !r.ok) return '';
    return await r.text();
  } catch (_) { return ''; }
}

function hxOrigin(u) { const m = String(u).match(/^(https?:\/\/[^/]+)/i); return m ? m[1] : ''; }
function hxAbs(u, base) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (/^\/\//.test(u)) return 'https:' + u;
  return hxOrigin(base) + (u.charAt(0) === '/' ? '' : '/') + u;
}
function hxJoin(rel, base) {
  if (/^https?:\/\//i.test(rel)) return rel;
  if (/^\/\//.test(rel)) return 'https:' + rel;
  if (rel.charAt(0) === '/') return hxOrigin(base) + rel;
  return base.split('?')[0].replace(/[^/]*$/, '') + rel;
}
function hxHtml(s) { return String(s || '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); }

function hxUnpack(src) {
  const out = [];
  const re = /\}\s*\(\s*'((?:\\'|[^'])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\'|[^'])*)'\.split\('\|'\)/g;
  let m;
  while ((m = re.exec(src))) {
    const p = m[1].replace(/\\'/g, "'"); const a = +m[2]; let c = +m[3]; const k = m[4].split('|');
    const enc = (n) => (n < a ? '' : enc(Math.floor(n / a))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
    const dict = {};
    while (c--) dict[enc(c)] = k[c] || enc(c);
    out.push(p.replace(/\b\w+\b/g, (w) => (Object.prototype.hasOwnProperty.call(dict, w) ? dict[w] : w)));
  }
  return out.join('\n');
}

function hxVoe(html) {
  const m = html.match(/<script type="application\/json">\s*\[\s*"([^"]+)"/);
  if (!m) return null;
  try {
    let s = m[1].replace(/[a-zA-Z]/g, (c) => { const b = c <= 'Z' ? 65 : 97; return String.fromCharCode((c.charCodeAt(0) - b + 13) % 26 + b); });
    const junk = ['@$', '^^', '~@', '%?', '*~', '!!', '#&'];
    for (let i = 0; i < junk.length; i++) s = s.split(junk[i]).join('');
    s = atob(s);
    let t = '';
    for (let i = 0; i < s.length; i++) t += String.fromCharCode(s.charCodeAt(i) - 3);
    return JSON.parse(atob(t.split('').reverse().join('')));
  } catch (_) { return null; }
}

// Highest variant height of an HLS master (also proves the playlist answers). With deep=true the
// best variant's first segment must answer too and must not be an image-disguised ad/decoy segment.
async function hxHlsQuality(url, headers, deep) {
  const body = await hxText(url, headers, 5000);
  if (!/#EXTM3U/.test(body)) return null;
  let best = 0, bestUri = '';
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const r = lines[i].match(/^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/);
    if (r && Number(r[1]) >= best) { best = Number(r[1]); bestUri = (lines[i + 1] || '').trim(); }
  }
  const quality = best ? best + 'p' : 'Auto';
  if (!deep) return quality;
  try {
    let media = body;
    let base = url;
    if (bestUri || /#EXT-X-STREAM-INF/.test(body)) {
      base = hxJoin(bestUri || lines.find((l) => l && l.charAt(0) !== '#'), url);
      media = await hxText(base, headers, 4000);
    }
    const seg = media.split(/\r?\n/).find((l) => l && l.charAt(0) !== '#');
    if (!seg) return null;
    const segUrl = hxJoin(seg.trim(), base);
    if (/tiktokcdn|\.image(\?|$)|\.(png|jpe?g|gif|webp|ico|css|js|html)(\?|$)/i.test(segUrl)) return null;
    const r = await hxFetch(segUrl, { headers: Object.assign({ Range: 'bytes=0-187' }, headers) }, 4000);
    if (!(r.status === 200 || r.status === 206)) return null;
    return quality;
  } catch (_) { return null; }
}

// A progressive file must answer a byte-range request with video bytes.
async function hxMp4Ok(url, headers) {
  try {
    const r = await hxFetch(url, { headers: Object.assign({ Range: 'bytes=0-1' }, headers) }, 4500);
    const ct = r.headers.get('content-type') || '';
    return (r.status === 200 || r.status === 206) && !/text\/html|json/i.test(ct);
  } catch (_) { return false; }
}

function hxPick(text) {
  // links = {"hls4":"/stream/..","hls3":"..","hls2":".."} (Filemoon / Vidhide / Streamwish clones)
  const links = text.match(/links\s*=\s*(\{[^}]*\})/);
  if (links) {
    try {
      const o = JSON.parse(links[1]);
      const list = [o.hls2, o.hls4, o.hls3].filter(Boolean);
      if (list.length) return list;
    } catch (_) {}
  }
  const m = text.match(/(?:sources|source)\s*:\s*\[\s*\{\s*(?:src|file)\s*:\s*["']([^"']+)["']/) ||
    text.match(/\bfile\s*:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/) ||
    text.match(/\bsrc\s*:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/) ||
    text.match(/["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/) ||
    text.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/);
  return m ? [m[1]] : [];
}

// Resolve one embed URL to [{url,type,quality,headers,host}] (empty when the host gives nothing).
async function hxResolve(embedUrl, referer, depth) {
  try {
    let url = String(embedUrl || '').trim();
    if (!url) return [];
    if (/^\/\//.test(url)) url = 'https:' + url;
    const host = (url.match(/^https?:\/\/([^/]+)/i) || [])[1] || '';
    const lh = host.toLowerCase();
    // ok.ru: the embed page's data-options carries the player metadata.
    if (/ok\.ru|odnoklassniki/.test(lh)) {
      const html = await hxText(url.replace('/video/', '/videoembed/'), { Referer: referer || '' });
      const opt = html.match(/data-options="([^"]+)"/);
      if (!opt) return [];
      const o = JSON.parse(hxHtml(opt[1]));
      const meta = JSON.parse(o.flashvars && o.flashvars.metadata || '{}');
      const hdr = { 'User-Agent': HX_UA, Referer: 'https://ok.ru/', Origin: 'https://ok.ru' };
      if (meta.hlsManifestUrl) {
        const q = await hxHlsQuality(meta.hlsManifestUrl, hdr);
        if (q) return [{ url: meta.hlsManifestUrl, type: 'm3u8', quality: q, headers: hdr, host: 'OK.ru' }];
      }
      const order = ['full', 'quad', 'hd', 'sd', 'low', 'lowest', 'mobile'];
      const qmap = { full: '1080p', quad: '1440p', hd: '720p', sd: '480p', low: '360p', lowest: '240p', mobile: '144p' };
      const vids = (meta.videos || []).filter((v) => v.url).sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
      return vids.length ? [{ url: vids[0].url, type: 'mp4', quality: qmap[vids[0].name] || 'Auto', headers: hdr, host: 'OK.ru' }] : [];
    }
    const html = await hxText(url, { Referer: referer || hxOrigin(url) + '/' });
    if (!html) return [];
    const origin = hxOrigin(url);
    const hdr = { 'User-Agent': HX_UA, Referer: origin + '/', Origin: origin };
    // VOE family: random domains, a JS redirect page first, then an obfuscated JSON block.
    const voe = hxVoe(html);
    if (voe) {
      const src = voe.source || voe.direct_access_url;
      if (!src) return [];
      const isHls = /\.m3u8/.test(src);
      const q = isHls ? await hxHlsQuality(src, hdr) : 'Auto';
      if (!q) return [];
      return [{ url: src, type: isHls ? 'm3u8' : 'mp4', quality: q, headers: hdr, host: 'VOE' }];
    }
    const redirect = html.match(/window\.location\.href\s*=\s*'(https?:\/\/[^']+\/e\/[^']+)'/);
    if (redirect && (depth || 0) < 2) return hxResolve(redirect[1], referer, (depth || 0) + 1);
    if (/sibnet\.ru/.test(lh)) {
      const p = html.match(/src\s*:\s*"(\/v\/[^"]+\.mp4)"/);
      if (!p) return [];
      return [{ url: 'https://video.sibnet.ru' + p[1], type: 'mp4', quality: 'Auto', headers: { 'User-Agent': HX_UA, Referer: url }, host: 'Sibnet' }];
    }
    if (/sendvid/.test(lh)) {
      const p = html.match(/<source[^>]+src="([^"]+\.mp4[^"]*)"/) || html.match(/property="og:video"[^>]+content="([^"]+)"/);
      return p ? [{ url: hxHtml(p[1]), type: 'mp4', quality: 'Auto', headers: hdr, host: 'Sendvid' }] : [];
    }
    let text = html;
    if (/eval\(function\(p,a,c,k,e,d\)/.test(html)) text = hxUnpack(html) + '\n' + html;
    const cands = hxPick(text).map((m) => hxAbs(hxHtml(m).replace(/\\\//g, '/'), url));
    let media = '', q = null, isHls = false;
    for (const c of cands) {
      if (/novideo|\/404\.mp4|placeholder/i.test(c)) continue;
      isHls = /\.m3u8|\/master\.txt|\/hls/i.test(c);
      q = isHls ? await hxHlsQuality(c, hdr, true) : ((await hxMp4Ok(c, hdr)) ? 'Auto' : null);
      if (q) { media = c; break; }
    }
    if (!media) return [];
    const label = (text.match(/label\s*:\s*["'](\d{3,4})p?["']/) || [])[1];
    let name = host.replace(/^www\./, '').split('.').slice(-2, -1)[0] || host;
    name = name.charAt(0).toUpperCase() + name.slice(1);
    return [{ url: media, type: isHls ? 'm3u8' : 'mp4', quality: q !== 'Auto' ? q : (label ? label + 'p' : 'Auto'), headers: hdr, host: name }];
  } catch (_) { return []; }
}
// ---- end of host extractors ----
// Same as hxResolve but never takes longer than `ms` (slow hosts are dropped, not waited for).
function hxResolveCapped(embedUrl, referer, ms) {
  let timer;
  return Promise.race([
    hxResolve(embedUrl, referer).catch(() => []),
    new Promise((r) => { timer = setTimeout(() => r([]), ms || 6500); })
  ]).then((v) => { clearTimeout(timer); return v; });
}

function jkCards(html) {
  const out = [];
  const re = /<h5><a\s+href="https:\/\/jkanime\.[a-z]+\/([a-z0-9-]+)\/">([^<]+)<\/a><\/h5>/g;
  let m;
  while ((m = re.exec(html))) out.push({ slug: m[1], title: hxHtml(m[2]).replace(/\s*\((?:TV|Serie)\)\s*$/i, '').trim() });
  return out;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const film = mediaType === 'movie' || String(ctx.animeFormat || '').toUpperCase() === 'MOVIE';
    const ep = film ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(ep) || ep < 1) return [];
    const media = await alMedia(ctx);
    const t = alTargets(ctx, media, film);
    if (!t.queries.length) return [];
    const pages = await Promise.all(t.queries.map((q) => alText(JK_HOST + '/buscar/' + encodeURIComponent(q).replace(/%20/g, '%20') + '/', { Referer: JK_HOST + '/' }, 6000)));
    const slugs = {};
    for (const html of pages) for (const c of jkCards(html)) if (alIs(t, c.title)) slugs[c.slug] = c;
    const list = Object.keys(slugs);
    if (list.length !== 1) return [];
    const slug = list[0];
    const pageUrl = JK_HOST + '/' + slug + '/' + ep + '/';
    const html = await alText(pageUrl, { Referer: JK_HOST + '/' + slug + '/' }, 7000);
    if (!html || html.indexOf('jkplayer') === -1) return [];
    const jobs = [];
    // Desu: the site's own HLS.
    const desu = (html.match(/src="(https:\/\/jkanime\.[a-z]+\/jkplayer\/um\?e=[^"]+)"/) || [])[1];
    if (desu) {
      jobs.push((async () => {
        const p = await alText(hxHtml(desu), { Referer: pageUrl }, 6000);
        const u = (p.match(/url:\s*'(https:\/\/[^']+\.m3u8[^']*)'/) || [])[1];
        if (!u) return [];
        const headers = { 'User-Agent': HX_UA, Referer: JK_HOST + '/', Origin: JK_HOST };
        return [{ url: u, type: 'm3u8', quality: 'Auto', headers, host: 'Desu' }];
      })().catch(() => []));
    }
    const sm = html.match(/var servers = (\[[\s\S]*?\]);/);
    if (sm) {
      let servers = [];
      try { servers = JSON.parse(sm[1]); } catch (_) {}
      const wanted = /^(voe|streamwish|filemoon|mp4upload)$/i;
      for (const s of servers) {
        if (!s || !s.remote || !wanted.test(String(s.server || ''))) continue;
        let link = '';
        try { link = atob(s.remote).trim(); } catch (_) { continue; }
        if (!/^https?:\/\//.test(link)) continue;
        jobs.push(hxResolveCapped(link, JK_HOST + '/', 6500).then((r) => r.map((x) => Object.assign(x, { server: s.server }))));
      }
    }
    const found = [].concat.apply([], await Promise.all(jobs));
    const out = [];
    const seen = {};
    const label = (ctx.animeTitle || slugs[slug].title) + (film ? '' : ' · E' + ep) + ' · Japanese, Spanish subs';
    for (const f of found) {
      if (!f || !f.url || seen[f.url]) continue;
      seen[f.url] = 1;
      const server = f.server || f.host;
      out.push({
        name: 'JKAnime | ' + server + ' [SUB] · ' + (f.quality || 'Auto'),
        title: label,
        url: f.url,
        quality: f.quality || 'Auto',
        type: f.type,
        headers: f.headers,
        subtitles: [],
        language: 'ja',
        provider: 'JKAnime'
      });
    }
    // The site's own player first.
    out.sort((a, b) => (/\| Desu /.test(b.name) ? 1 : 0) - (/\| Desu /.test(a.name) ? 1 : 0));
    return out;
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
//   at most 8 streams at once, one ~0.8 s budget for the whole list, no retries or hedged requests):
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
  var BUDGET = 800, PARALLEL = 8;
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

// MORROW_LANG_LABEL: say the audio/subtitle language up front, like "(Hindi)".
(function () {
  var orig = module.exports && module.exports.getStreams;
  if (typeof orig !== "function") return;
  module.exports.getStreams = function () {
    return Promise.resolve(orig.apply(this, arguments)).then(function (list) {
      return (list || []).map(function (s) {
        if (s && typeof s.name === "string" && s.name.indexOf("(Spanish)") !== 0) s.name = "(Spanish) " + s.name;
        return s;
      });
    });
  };
})();
