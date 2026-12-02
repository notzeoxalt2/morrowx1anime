// Anime4up (w1.anime4up.rest) - Arabic-subtitled anime (hard subs). Morrow provider, 2026-12.
// WordPress search (?search_param=animes&s=) lists the shows; each candidate is confirmed by the MAL id its
// page links to. Episode cards ("الحلقة N") give the episode page, whose server list (data-watch tokens) is
// resolved by the page's own POST (<episode url>?a4sl_media=1, ep/kind/id) to the host embed URL, which is
// then extracted (ok.ru, VOE, Streamwish/Vidhide-style, Mp4upload, Uqload, ...). The page only carries the
// Cloudflare beacon script; no captcha or challenge on this path. The in-house "anime4up" servers redirect
// back to the site for non-browser clients and are skipped.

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

// ---- Title matching helpers ----
function mxNorm(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;|[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
// Title without season / part / cour markers ("Jujutsu Kaisen Season 2" -> "jujutsu kaisen").
function mxBase(s) {
  return mxNorm(s)
    .replace(/\b(the )?(final )?(season|saison|temporada|staffel|stagione|part|parte|partie|cour|kisetsu)\s*\d+\b.*$/, '')
    .replace(/\b\d+(st|nd|rd|th)\s+(season|part|cour)\b.*$/, '')
    .replace(/\b(season|part)\s+(ii|iii|iv|v)\b.*$/, '')
    .replace(/\s+(ii|iii|iv|2|3|4|5|6)$/, '')
    .trim();
}
function mxCtxTitles(ctx) {
  let list = [ctx.animeTitle];
  try {
    const a = typeof ctx.animeTitleAliases === 'string' ? JSON.parse(ctx.animeTitleAliases || '[]') : (ctx.animeTitleAliases || []);
    list = list.concat(a);
  } catch (_) {}
  const seen = {}; const all = [];
  for (const t of list) { const n = mxNorm(t); if (n && /[a-z0-9]/.test(n) && !seen[n]) { seen[n] = 1; all.push({ t: String(t), n }); } }
  if (!all.length) return [];
  // The alias list mixes in franchise-wide names (other seasons, films, spin-offs). Keep the entry title
  // first, and drop aliases that extend another title ("Kimetsu no Yaiba: Yuukaku-hen" next to "Kimetsu no
  // Yaiba"), that carry sequel/season/film markers the entry title lacks, or that merely shorten the entry
  // title to the franchise name ("JUJUTSU KAISEN" for "JUJUTSU KAISEN Season 2").
  const primary = all[0].n;
  const marker = /\b(season|saison|temporada|part|cour|movie|film|gekijouban|arc|hen|ova|oad|special|specials|pv|recap|\d+(st|nd|rd|th)|ii|iii|iv)\b|\b\d+\b/;
  const out = [all[0].t];
  for (let i = 1; i < all.length; i++) {
    const a = all[i].n;
    if (marker.test(a) && !marker.test(primary)) continue;
    if (primary.indexOf(a + ' ') === 0) continue;
    if (all.some((o, j) => j !== i && o.n.length < a.length && a.indexOf(o.n + ' ') === 0)) continue;
    out.push(all[i].t);
  }
  return out;
}
// Strict match: some normalized form of a site name equals a normalized ctx title (full or base form).
function mxMatches(siteNames, ctxTitles, allowBase) {
  const want = {};
  for (const t of ctxTitles) { want[mxNorm(t)] = 1; if (allowBase) want[mxBase(t)] = 1; }
  delete want[''];
  return siteNames.some((n) => want[mxNorm(n)] || (allowBase && want[mxBase(n)]));
}
// ---- end of title helpers ----
// Search strings: each latin title as is, plus its franchise part (before ":", " - " or "the movie").
function mxQueries(titles, max) {
  const out = [];
  const add = (q) => { q = mxNorm(q); if (q && q.length >= 3 && /^[a-z0-9 ]+$/.test(q) && out.indexOf(q) === -1) out.push(q); };
  for (const t of titles) {
    add(t);
    add(String(t).split(/\s*[:–—]\s*|\s+-\s+|\s+(?:the\s+)?movie\b/i)[0].replace(/^gekijou?ban\s+/i, ''));
    if (out.length >= (max || 4)) break;
  }
  return out.slice(0, max || 4);
}

// ---- Id helpers: MAL id (and the localized titles ani.zip knows) for the AniList entry ----
const gxIdCache = {};
async function gxIds(ctx) {
  const al = String(ctx.anilistId || '');
  const key = al || 'mal' + (ctx.animeMalId || '');
  if (gxIdCache[key]) return gxIdCache[key];
  let mal = String(ctx.animeEpisodeMalId || ctx.animeMalId || '');
  let titles = {};
  if (al) {
    try {
      const r = await hxFetch('https://api.ani.zip/mappings?anilist_id=' + encodeURIComponent(al), { headers: { 'User-Agent': HX_UA } }, 4500);
      if (r && r.ok) {
        const z = await r.json();
        if (z && z.titles) titles = z.titles;
        if (z && z.mappings && z.mappings.mal_id) mal = String(z.mappings.mal_id);
      }
    } catch (_) {}
    if (!mal) {
      try {
        const r = await hxFetch('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: '{Media(id:' + Number(al) + '){idMal}}' }) }, 4500);
        const j = r && r.ok ? await r.json() : null;
        if (j && j.data && j.data.Media && j.data.Media.idMal) mal = String(j.data.Media.idMal);
      } catch (_) {}
    }
  }
  const v = { anilist: al, mal, titles };
  gxIdCache[key] = v;
  return v;
}
// ---- end of id helpers ----
// Search strings: each latin title, its part before ":" / " - " and its part after it (romaji subtitle).
function gxQueries(titles, max) {
  const out = [];
  const add = (q) => { q = mxNorm(q); if (q && q.length >= 3 && /^[a-z0-9 ]+$/.test(q) && out.indexOf(q) === -1) out.push(q); };
  for (const t of titles) {
    const parts = String(t || '').split(/\s*[:–—]\s*|\s+-\s+/);
    add(t);
    if (parts.length > 1) { add(parts[0]); add(parts.slice(1).join(' ')); }
  }
  return out.slice(0, max || 5);
}

// ---- Anime4up site logic ----
const A4_BASE = 'https://w1.anime4up.rest';
const A4_EP = 'الحلقة'; // "episode"

// MegaMax (megamax.me) is the site's own mirror host: an Inertia.js page whose deferred "streams" prop
// (asked for with the Inertia partial-reload headers its own client sends) is a CryptoJS passphrase-AES
// JSON {ct, iv, s}; the passphrase is a constant in the page's player bundle. Decrypted: {file: <m3u8>}.
const MM_PASS = 'k7v2m4x9bqwpnj6t';
function mmCrypto() {
  try { return require('crypto-js'); } catch (_) { return globalThis.CryptoJS || null; }
}
async function mmResolve(url) {
  try {
    const id = (String(url).match(/megamax\.[a-z]+\/(?:e|iframe|f)\/([A-Za-z0-9]+)/) || [])[1];
    const C = mmCrypto();
    if (!id || !C) return [];
    const page = 'https://megamax.me/e/' + id;
    const html = await hxText(page, { Referer: A4_BASE + '/' }, 6000);
    const pj = html.match(/<script data-page="app" type="application\/json">([\s\S]*?)<\/script>/);
    if (!pj) return [];
    const info = JSON.parse(pj[1]);
    const r = await hxFetch(page, { headers: {
      'User-Agent': HX_UA, Referer: page, Accept: 'text/html, application/xhtml+xml', 'X-Requested-With': 'XMLHttpRequest',
      'X-Inertia': 'true', 'X-Inertia-Version': String(info.version || ''), 'X-Inertia-Partial-Component': String(info.component || 'files/leech/video'),
      'X-Inertia-Partial-Data': 'streams,subtitles'
    } }, 6000);
    if (!r || !r.ok) return [];
    const j = await r.json();
    const st = j && j.props && j.props.streams;
    if (!st || st.status !== 'success' || !st.data) return [];
    const enc = JSON.parse(st.data);
    const params = C.lib.CipherParams.create({ ciphertext: C.enc.Base64.parse(enc.ct), salt: C.enc.Hex.parse(enc.s) });
    const plain = JSON.parse(C.AES.decrypt(params, MM_PASS).toString(C.enc.Utf8));
    const list = (Array.isArray(plain) ? plain : [plain]).filter((v) => v && /^https?:\/\//.test(v.file || ''));
    const hdr = { 'User-Agent': HX_UA, Referer: 'https://megamax.me/', Origin: 'https://megamax.me' };
    for (const v of list) {
      const isHls = /m3u8|mpegurl/i.test(v.file + ' ' + (v.type || ''));
      const q = isHls ? await hxHlsQuality(v.file, hdr) : ((await hxMp4Ok(v.file, hdr)) ? 'Auto' : null);
      if (q) return [{ url: v.file, type: isHls ? 'm3u8' : 'mp4', quality: q, headers: hdr, host: 'MegaMax' }];
    }
    return [];
  } catch (_) { return []; }
}

async function a4Search(q) {
  const html = await hxText(A4_BASE + '/?search_param=animes&s=' + encodeURIComponent(q).replace(/%20/g, '+'), { Referer: A4_BASE + '/' }, 7000);
  const out = [];
  const re = /<h3[^>]*>\s*<a href="(https:\/\/w1\.anime4up\.rest\/anime\/[^"]+)">\s*([^<]*?)\s*<\/a>/g;
  let m;
  while ((m = re.exec(html))) if (!out.some((o) => o.url === m[1])) out.push({ url: m[1], title: hxHtml(m[2]) });
  return out;
}

function a4Cards(html) {
  const out = {};
  const re = /class="ep_num">\s*<a href="([^"]+)">\s*([^<]*?)\s*<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const n = m[2].replace(/\s+/g, ' ').trim().match(new RegExp('^' + A4_EP + ' ([0-9]+)$'));
    if (n && !out[n[1]]) out[n[1]] = m[1];
  }
  return out;
}

async function a4Episode(animeUrl, html, ep, isMovie) {
  let cards = a4Cards(html);
  if (cards[ep]) return cards[ep];
  const first = (html.match(/<a href="([^"]+)" class="anime-first-ep/) || [])[1];
  if (first && (ep === 1 || isMovie)) return first;
  // Long shows are paginated newest-first, 48 cards a page.
  const nums = Object.keys(cards).map(Number);
  if (!nums.length) return '';
  const max = Math.max.apply(null, nums);
  if (ep > max) return '';
  const page = Math.floor((max - ep) / 48) + 1;
  for (const p of [page, page + 1]) {
    if (p < 2) continue;
    cards = a4Cards(await hxText(animeUrl.replace(/\/?$/, '/') + 'page/' + p + '/', { Referer: animeUrl }, 7000));
    if (cards[ep]) return cards[ep];
  }
  return '';
}

async function a4Servers(epUrl, ep, isMovie) {
  const html = await hxText(epUrl, { Referer: A4_BASE + '/' }, 7000);
  if (!html) return [];
  const title = (html.match(/<title>([^<]*)/) || [])[1] || '';
  if (!isMovie && !new RegExp(A4_EP + '[ ]+' + ep + '(?![0-9])').test(title)) return [];
  const epId = (html.match(/const episodeId\s*=\s*(\d+)/) || [])[1];
  if (!epId) return [];
  const servers = [];
  const re = /data-watch="([a-f0-9]{64})"[\s\S]{0,1500}?watch-server-name">([^<]*)</g;
  let m;
  while ((m = re.exec(html))) servers.push({ id: m[1], name: m[2].trim() });
  // Post back to the URL the page was fetched from (the canonical link may name a mirror domain that
  // redirects, which would turn the POST into a GET).
  let ref = epUrl;
  try { ref = A4_BASE + encodeURI(decodeURI(epUrl.replace(/^https?:\/\/[^/]+/, ''))).replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase()).replace(/\/?$/, '/'); } catch (_) {}
  const post = ref + '?a4sl_media=1';
  // In-house "anime4up" servers bounce non-browser clients back to the site; Mega/VK need their own apps;
  // the DoodStream mirror (playmogo) carries a Turnstile gate. "megamax" and "megamax 2" are the same file
  // (iframe / embed views), so only the first is used.
  const skip = /^(anime4up|mega$|vk|doodstream|dood)/i;
  let seenMegamax = false;
  const picked = servers.filter((s) => {
    if (skip.test(s.name)) return false;
    if (/^megamax/i.test(s.name)) { if (seenMegamax) return false; seenMegamax = true; }
    return true;
  });
  const jobs = picked.slice(0, 8).map(async (s) => {
    try {
      const r = await hxFetch(post, {
        method: 'POST', redirect: 'manual',
        headers: { 'User-Agent': HX_UA, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", Referer: ref, Origin: A4_BASE },
        body: 'ep=' + epId + '&kind=watch&id=' + s.id
      }, 6000);
      if (!r || !r.ok) return [];
      const j = await r.json();
      const play = j && typeof j.play === 'string' ? j.play : '';
      if (!/^https?:\/\//.test(play) || /anime4up|olu6ivg|mega\.nz|vkvideo|vk\.com|playmogo/i.test(play)) return [];
      if (/megamax\./i.test(play)) return await mmResolve(play);
      return await hxResolveCapped(play, A4_BASE + "/", 5000);
    } catch (_) { return []; }
  });
  return [].concat.apply([], await Promise.all(jobs));
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const isMovie = mediaType === 'movie' || ctx.animeFormat === 'MOVIE';
    const ep = isMovie ? 1 : Number(ctx.animeEpisode || episode || 1);
    const titles = mxCtxTitles(ctx);
    if (!titles.length || !(ep >= 1)) return [];
    const ids = await gxIds(ctx);
    if (!ids.mal) return [];
    const queries = gxQueries(titles, 3);
    const cands = [];
    for (const list of await Promise.all(queries.map(a4Search))) for (const c of list) if (!cands.some((o) => o.url === c.url)) cands.push(c);
    // Closest names first; confirm by the MAL id on the show page.
    const rank = (c) => (mxMatches([c.title], titles, true) ? 0 : (mxNorm(c.title).indexOf(mxNorm(queries[0] || '').split(' ')[0]) === 0 ? 1 : 2));
    cands.sort((a, b) => rank(a) - rank(b));
    let show = null;
    for (let i = 0; i < Math.min(cands.length, 9) && !show; i += 3) {
      const pages = await Promise.all(cands.slice(i, i + 3).map(async (c) => ({ c, html: await hxText(c.url, { Referer: A4_BASE + '/' }, 7000) })));
      show = pages.find((p) => (p.html.match(/myanimelist\.net\/anime\/(\d+)/) || [])[1] === ids.mal) || null;
    }
    if (!show) return [];
    const epUrl = await a4Episode(show.c.url, show.html, ep, isMovie);
    if (!epUrl) return [];
    const all = await a4Servers(epUrl, ep, isMovie);
    const out = [];
    const dup = {};
    for (const s of all) {
      if (dup[s.url]) continue;
      dup[s.url] = 1;
      out.push({
        name: 'Anime4up | ' + s.host + ' [AR SUB] · ' + s.quality,
        title: (show.c.title || ctx.animeTitle) + (isMovie ? '' : ' · E' + ep) + ' · AR SUB',
        url: s.url,
        quality: s.quality,
        type: s.type,
        headers: s.headers,
        subtitles: [],
        language: 'ja',
        provider: 'Anime4up'
      });
    }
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
        if (s && typeof s.name === "string" && s.name.indexOf("(Arabic)") !== 0) s.name = "(Arabic) " + s.name;
        return s;
      });
    });
  };
})();
