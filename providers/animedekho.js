/**
 * AnimeDekho (https://animedekho.tv) — Hindi-dub anime, series and movies.
 * Morrow provider, 2026-12.
 *
 * Flow (the site's own WordPress REST API, /wp-json/dgt/v1/):
 *   suggest?q=<title>                      → catalog entries (series/movie); pinned by the
 *                                            TMDB link on the entry page, else exact title+year
 *   episodes?series=<id>&season=<n>        → TMDB-numbered episodes
 *   POST watch {post_id, episode_id}       → server list (episode_id 0 for movies)
 *
 * When the site switches on its ad-shortener gate, /watch answers {"gated":true}; the provider
 * then returns nothing. It never touches the gate, dgt_verify, /skip/, shorteners or tv-mode.
 *
 * Servers resolved to direct media:
 *   HydraX / NeoCDN      → Abyss player → native /sora/ MP4 (AES-CTR decode, same as animesalt.js)
 *   Vidstream            → MyStream (ravok/as-cdn) multi-audio HLS, Hindi default
 *   Vidstream-2          → /play/get2.php file list (workers.dev MKV)
 *   Vidstream-3          → blakiteapi → rumble.cloud MP4
 *   SRuby / HubCopy      → StreamRuby multi-audio HLS (HubCopy also mirrors Vidmoly)
 *   Vidmoly              → Vidmoly HLS
 *   VidSrc (GDFlix)      → R2 / MGT / pixeldrain direct files
 *   OPlayer (HubCloud)   → FSL / 10Gbps (googleusercontent) / pixeldrain direct files
 * Every final URL is checked with a ranged request (or playlist fetch); dead links are dropped.
 */

const AD_NAME = 'AnimeDekho';
const AD_BASE = 'https://animedekho.tv';
const AD_API = AD_BASE + '/wp-json/dgt/v1/';
const AD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AD_TMDB_KEY = '439c478a771f35c05022f9feabcca01c';
const AD_LANG = { hin: 'hi', hi: 'hi', hindi: 'hi', tam: 'ta', ta: 'ta', tamil: 'ta', tel: 'te', te: 'te', telugu: 'te', eng: 'en', en: 'en', english: 'en', jpn: 'ja', ja: 'ja', japanese: 'ja', ben: 'bn', bn: 'bn', bengali: 'bn', mal: 'ml', ml: 'ml', malayalam: 'ml', kan: 'kn', kn: 'kn', kannada: 'kn', kor: 'ko', ko: 'ko', korean: 'ko', mar: 'mr', mr: 'mr', marathi: 'mr' };
const AD_LANG_LABEL = { hi: 'Hindi', ta: 'Tamil', te: 'Telugu', en: 'English', ja: 'Japanese', bn: 'Bengali', ml: 'Malayalam', kn: 'Kannada', ko: 'Korean', mr: 'Marathi' };

// ---------------------------------------------------------------- helpers

async function adFetch(url, options) {
  const opts = Object.assign({ timeoutMs: 10000 }, options || {});
  opts.headers = Object.assign({ 'User-Agent': AD_UA }, opts.headers || {});
  let timer;
  try {
    return await Promise.race([
      fetch(url, opts),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout ' + url)), opts.timeoutMs + 1000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function adText(url, options) { const r = await adFetch(url, options); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return { text: await r.text(), url: r.url || url }; }
async function adJson(url, options) { const r = await adFetch(url, Object.assign({}, options, { headers: Object.assign({ Accept: 'application/json' }, (options || {}).headers || {}) })); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return r.json(); }

function adDecode(s) {
  return String(s || '').replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
function adNorm(s) { return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function adAbs(u, base) { try { const x = new URL(adDecode(u).replace(/\\\//g, '/'), base); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (_) { return null; } }
function adB64(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return atob(s); }
function adIframes(html, base) { const out = []; for (const m of String(html).matchAll(/<iframe\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) { const u = adAbs(m[1], base); if (u) out.push(u); } return out; }
function adTitleOf(html) { const m = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i); return m ? adDecode(m[1]).trim() : ''; }
function adLiteral(s) { return s.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|([\\'"/nrt]))/gi, (_, x, u, c) => x || u ? String.fromCharCode(parseInt(x || u, 16)) : ({ n: '\n', r: '\r', t: '\t' }[c] || c)); }
function adUnpack(html) {
  return String(html).replace(/}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g, (_, p, radix, count, words) => {
    const table = adLiteral(words).split('|'), r = Number(radix);
    if (r < 2 || r > 62 || Number(count) > 10000) return '';
    const num = s => { let n = 0; for (const c of s) { const v = c >= 'a' && c <= 'z' ? c.charCodeAt(0) - 87 : c >= 'A' && c <= 'Z' ? c.charCodeAt(0) - 29 : Number(c); if (!Number.isFinite(v) || v >= r) return -1; n = n * r + v; } return n; };
    return adLiteral(p).replace(/\b[0-9a-zA-Z]+\b/g, t => { const n = num(t); return n >= 0 && table[n] ? table[n] : t; });
  });
}

// A file/page title that names a different episode of the requested season is a wrong upload.
function adEpisodeMatches(title, target) {
  if (!target.tv || !title) return true;
  const t = String(title).replace(/\b(?:19|20)\d{2}\b/g, ' ').replace(/\b\d{3,4}p\b/gi, ' ');
  let season = null, ep = null, m;
  if ((m = t.match(/\bS(\d{1,2})\s*[-.]?\s*E(\d{1,4})\b/i))) { season = +m[1]; ep = +m[2]; }
  else if ((m = t.match(/\bseason\s*[-:]?\s*(\d{1,2})\b[\s\S]{0,12}?\b(?:episode|ep)\s*[-:]?\s*(\d{1,4})\b/i))) { season = +m[1]; ep = +m[2]; }
  else if ((m = t.match(/\b(?:episode|ep)\s*[-:.]?\s*(\d{1,4})\b/i))) { ep = +m[1]; }
  if (ep == null) return true;
  if (ep === target.episode) return true;
  // Different episode number: only acceptable as absolute numbering from another season label.
  return season != null && season !== target.season;
}

// Ranged probe; follows redirects by hand (some edges reject an Origin header or need the Referer kept).
async function adProbeFile(url, headers) {
  const h = Object.assign({}, headers || {}, { Range: 'bytes=0-1' });
  let current = url;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      current = url;
      let r = await adFetch(current, { headers: h, redirect: 'manual', timeoutMs: 9000 });
      for (let hop = 0; hop < 4 && r.status >= 300 && r.status < 400; hop++) {
        const next = r.headers.get('location'); if (!next) break;
        current = new URL(next, current).href;
        r = await adFetch(current, { headers: h, redirect: 'manual', timeoutMs: 9000 });
      }
      const type = (r.headers.get('content-type') || '').toLowerCase();
      if ((r.status === 206 || r.status === 200) && !/text\/html|application\/json/.test(type)) {
        const range = r.headers.get('content-range') || '';
        const size = Number((range.match(/\/(\d+)/) || [])[1] || r.headers.get('content-length') || 0);
        return { ok: true, size };
      }
      if (r.status === 404 || r.status === 403 || r.status === 410) return { ok: false };
    } catch (_) { }
  }
  return { ok: false };
}
// Fetch a playlist; follow the best variant and confirm a segment answers.
async function adProbeHls(url, headers, depth) {
  depth = depth || 0; if (depth > 2) return false;
  try {
    const r = await adFetch(url, { headers, timeoutMs: 10000 }); if (!r.ok) return false;
    const base = r.url || url, body = (await r.text()).trim();
    if (!body.startsWith('#EXTM3U')) return false;
    const lines = body.split(/\r?\n/).map(l => l.trim());
    const variants = [];
    for (let i = 0; i < lines.length; i++) if (lines[i].startsWith('#EXT-X-STREAM-INF')) { const u = lines.slice(i + 1).find(l => l && !l.startsWith('#')); const res = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]); if (u) variants.push({ u, a: res ? res[1] * res[2] : 0 }); }
    if (variants.length) { variants.sort((a, b) => b.a - a.a); for (const v of variants.slice(0, 2)) if (await adProbeHls(new URL(v.u, base).href, headers, depth + 1)) return true; return false; }
    const seg = lines.find(l => l && !l.startsWith('#')); if (!seg) return false;
    const s = await adFetch(new URL(seg, base).href, { headers: Object.assign({}, headers, { Range: 'bytes=0-1023' }), timeoutMs: 9000 });
    return (s.ok || s.status === 206) && !/text\/html|application\/json/i.test(s.headers.get('content-type') || '');
  } catch (_) { return false; }
}
function adAudioTracks(master) {
  const tracks = [];
  for (const m of String(master).matchAll(/^#EXT-X-MEDIA:(.*)$/gim)) {
    const attrs = m[1], read = k => { const f = attrs.match(new RegExp('(?:^|,)' + k + '="([^"]*)"', 'i')) || attrs.match(new RegExp('(?:^|,)' + k + '=([^,]*)', 'i')); return f ? f[1].trim() : ''; };
    if (read('TYPE').toUpperCase() !== 'AUDIO') continue;
    const code = AD_LANG[read('LANGUAGE').toLowerCase().split(/[-_]/)[0]] || AD_LANG[read('NAME').toLowerCase()] || 'und';
    if (!tracks.some(t => t.language === code)) tracks.push({ language: code, label: AD_LANG_LABEL[code] || read('NAME') || code, isDefault: /^yes$/i.test(read('DEFAULT')) });
  }
  return tracks;
}
// Name the best rendition by width so letterboxed encodes (1280x536) still read as 720p.
function adMasterQuality(body) {
  let w = 0, h = 0;
  for (const m of String(body).matchAll(/RESOLUTION=(\d+)x(\d+)/g)) if (+m[1] > w) { w = +m[1]; h = +m[2]; }
  if (!w) return 'Auto';
  return w >= 3200 ? '2160p' : w >= 1800 ? '1080p' : w >= 1200 ? '720p' : w >= 800 ? '480p' : h + 'p';
}
function adHeightOf(label) { return parseInt(String(label || '').replace(/[^0-9]/g, ''), 10) || 0; }

// ---------------------------------------------------------------- Abyss / Hydrax (from animesalt.js)
// The player page embeds `const datas = "<base64 JSON>"`; its `media` field is AES-256-CTR encrypted
// (key = ASCII md5hex(user_id:slug:md5_id), counter = first 16 key bytes). Abyss's native mode plays
// https://<host>/sora/<size>/<token>, token = btoa(btoa(AES-CTR('/mp4/<md5_id>/<res_id>/<size>?v=<slug>')))
// keyed by md5 of the size *number*; the player's md5 hashes numbers as raw digit values. The MP4 needs
// the player Referer and must not carry an Origin header.
const ABYSS_REFERER = 'https://player.abyssplayer.com/';
function abyssCrypto() { try { return require('crypto-js'); } catch (_) { return globalThis.CryptoJS || null; } }
function abyssWordArray(C, bytes) { const words = []; for (let i = 0; i < bytes.length; i++) words[i >>> 2] |= bytes[i] << (24 - (i % 4) * 8); return C.lib.WordArray.create(words, bytes.length); }
function abyssWordBytes(wa) { const out = new Uint8Array(wa.sigBytes); for (let i = 0; i < wa.sigBytes; i++) out[i] = (wa.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 255; return out; }
function abyssMd5(C, value) {
  if (typeof value === 'number') return C.MD5(abyssWordArray(C, String(value).split('').map(Number))).toString();
  return C.MD5(String(value)).toString();
}
function abyssCtr(C, keySource, bytes) {
  const keyHex = abyssMd5(C, keySource), keyBytes = Array.from(keyHex, ch => ch.charCodeAt(0));
  const counter = keyBytes.slice(0, 16), blocks = Math.ceil(bytes.length / 16), stream = [];
  for (let b = 0; b < blocks; b++) { stream.push(...counter); for (let i = 15; i >= 0; i--) { counter[i] = (counter[i] + 1) & 255; if (counter[i]) break; } }
  const key = abyssWordArray(C, keyBytes);
  const keystream = abyssWordBytes(C.AES.encrypt(abyssWordArray(C, stream), key, { mode: C.mode.ECB, padding: C.pad.NoPadding }).ciphertext);
  const out = new Uint8Array(bytes.length); for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ keystream[i]; return out;
}
function abyssLatin1(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 8192))); return s; }
function abyssUtf8(bytes) { if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes); return decodeURIComponent(escape(abyssLatin1(bytes))); }
function abyssBtoa(s) { return btoa(s).replace(/=+$/, ''); }
function abyssPlayerData(html) {
  const C = abyssCrypto(); if (!C) return null;
  const match = String(html).match(/(?:const|let|var)\s+datas\s*=\s*["']([A-Za-z0-9+/=_-]+)["']/); if (!match) return null;
  const data = JSON.parse(adB64(match[1]));
  if (typeof data.media === 'string') {
    const raw = Uint8Array.from(data.media, ch => ch.charCodeAt(0) & 255);
    data.media = JSON.parse(abyssUtf8(abyssCtr(C, data.user_id + ':' + data.slug + ':' + data.md5_id, raw)));
  }
  return data;
}
function abyssSoraUrl(C, data, source, host) {
  const path = '/mp4/' + data.md5_id + '/' + source.res_id + '/' + source.size + '?v=' + data.slug;
  return 'https://' + host + '/sora/' + source.size + '/' + abyssBtoa(abyssBtoa(abyssLatin1(abyssCtr(C, source.size, Array.from(new TextEncoder().encode(path))))));
}
async function adAbyss(slug, ctx) {
  const page = 'https://abyssplayer.com/' + slug;
  const { text: html } = await adText(page, { headers: { Referer: AD_BASE + '/' } });
  const fileTitle = adTitleOf(html);
  if (!adEpisodeMatches(fileTitle, ctx.target)) return [];
  const C = abyssCrypto(), data = abyssPlayerData(html), mp4 = data && data.media && data.media.mp4;
  if (!C || !mp4 || !Array.isArray(mp4.sources) || !Array.isArray(mp4.domains) || !data.md5_id || !data.slug) return [];
  const usable = mp4.sources.filter(s => s && Number(s.size) > 0 && s.res_id != null && s.label);
  const av1Sizes = usable.filter(s => String(s.codec).toLowerCase() === 'av1').map(s => Number(s.size));
  const h264 = usable.filter(s => String(s.codec || 'h264').toLowerCase() === 'h264' && !av1Sizes.includes(Number(s.size))), pool = h264.length ? h264 : usable;
  const byLabel = {};
  for (const s of pool) { const prev = byLabel[s.label]; if (!prev || (!!s.status > !!prev.status) || (!!s.status === !!prev.status && Number(s.size) > Number(prev.size))) byLabel[s.label] = s; }
  const picks = Object.values(byLabel).filter(s => adHeightOf(s.label) >= 480).sort((a, b) => adHeightOf(b.label) - adHeightOf(a.label)).slice(0, 2);
  const headers = { Referer: ABYSS_REFERER, 'User-Agent': AD_UA };
  const out = await Promise.all(picks.map(async s => {
    const host = mp4.domains.find(d => String(d).includes(s.sub)) || mp4.domains[Number(s.size) % mp4.domains.length]; if (!host) return null;
    const url = abyssSoraUrl(C, data, { size: Number(s.size), res_id: s.res_id }, host);
    const probe = await adProbeFile(url, headers); if (!probe.ok) return null;
    return { url, type: 'mp4', quality: s.label, headers, fileTitle, size: probe.size || Number(s.size) };
  }));
  return out.filter(Boolean);
}

// ---------------------------------------------------------------- MyStream (Vidstream: ravok.buzz / as-cdn)
async function adMyStream(url, ctx) {
  const { text: html, url: actual } = await adText(url, { headers: { Referer: ctx.playerReferer || AD_BASE + '/' } });
  const content = adUnpack(html);
  const match = content.match(/(?:VPlayer|FirePlayer)\(\s*["']([a-z0-9]+)["']\s*,\s*(\{[\s\S]*?\})\s*,\s*(?:true|false)/i);
  if (!match) return [];
  let config = {}; try { config = JSON.parse(match[2]); } catch (_) { }
  if (config.title && !adEpisodeMatches(config.title, ctx.target)) return [];
  const origin = new URL(actual).origin;
  const api = await adJson(origin + '/player/index.php?data=' + encodeURIComponent(match[1]) + '&do=getVideo', {
    method: 'POST',
    headers: { Referer: actual, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
    body: 'hash=' + encodeURIComponent(match[1]) + '&r=' + encodeURIComponent(AD_BASE + '/')
  });
  const master = adAbs(api.securedLink || api.videoSource, actual); if (!master) return [];
  const headers = { Referer: actual, Origin: origin, 'User-Agent': AD_UA };
  const mr = await adFetch(master, { headers }); if (!mr.ok) return [];
  const body = (await mr.text()).trim(); if (!body.startsWith('#EXTM3U')) return [];
  if (!await adProbeHls(master, headers)) return [];
  const subtitles = [];
  await Promise.all((config.tracks || []).filter(t => t && t.kind === 'captions' && t.file).map(async t => {
    const su = adAbs(t.file, actual); if (!su) return;
    try { const sr = await adFetch(su, { headers, timeoutMs: 8000 }); const body = sr.ok ? await sr.text() : ''; if (/^\s*(?:WEBVTT|\d+\s*\r?\n\s*\d{1,2}:\d{2})/.test(body) && body.includes('-->')) subtitles.push({ url: su, label: t.label || 'Subtitles', lang: AD_LANG[String(t.language || t.label || '').toLowerCase()] || 'und', headers }); } catch (_) { }
  }));
  return [{ url: master, type: 'm3u8', quality: adMasterQuality(body), headers, subtitles, tracks: adAudioTracks(body), fileTitle: config.title || '' }];
}

// ---------------------------------------------------------------- StreamRuby (rubystm / nuvorel / streamruby)
async function adStreamRuby(url, ctx) {
  const first = await adText(url, { headers: { Referer: ctx.playerReferer || AD_BASE + '/' } });
  let html = first.text; const actual = first.url, origin = new URL(actual).origin;
  const code = new URL(actual).pathname.replace(/\.html?$/i, '').split('/').pop().split('-').pop();
  if (!/sources\s*:\s*\[/.test(html) && /name=["']op["'][^>]*value=["']embed/.test(html) && /^[A-Za-z0-9]{12}$/.test(code)) {
    const r = await adFetch(origin + '/dl', { method: 'POST', headers: { Referer: actual, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'op=embed&file_code=' + code + '&auto=1&referer=' + encodeURIComponent(AD_BASE + '/') });
    if (!r.ok) return []; html = await r.text();
  }
  html = adUnpack(html);
  const m = html.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i); if (!m) return [];
  const master = adAbs(m[1], actual); if (!master) return [];
  const headers = { Referer: origin + '/', Origin: origin, 'User-Agent': AD_UA };
  const mr = await adFetch(master, { headers }); if (!mr.ok) return [];
  const body = (await mr.text()).trim(); if (!body.startsWith('#EXTM3U')) return [];
  if (!await adProbeHls(master, headers)) return [];
  const duration = Number((html.match(/duration\s*:\s*["']?([\d.]+)/) || [])[1] || 0);
  return [{ url: master, type: 'm3u8', quality: adMasterQuality(body), headers, subtitles: [], tracks: adAudioTracks(body), duration }];
}

// ---------------------------------------------------------------- Vidmoly
async function adVidmoly(url, ctx) {
  const { text, url: actual } = await adText(url, { headers: { Referer: ctx.playerReferer || AD_BASE + '/' } });
  const fileTitle = adTitleOf(text);
  if (!adEpisodeMatches(fileTitle, ctx.target)) return [];
  const html = adUnpack(text);
  const m = html.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i); if (!m) return [];
  const master = adAbs(m[1], actual); if (!master) return [];
  const origin = new URL(actual).origin, headers = { Referer: origin + '/', Origin: origin, 'User-Agent': AD_UA };
  const mr = await adFetch(master, { headers }); if (!mr.ok) return [];
  const body = (await mr.text()).trim(); if (!body.startsWith('#EXTM3U')) return [];
  if (!await adProbeHls(master, headers)) return [];
  const subtitles = [];
  for (const s of html.matchAll(/file\s*:\s*["']([^"']+\.vtt[^"']*)["']\s*,\s*label\s*:\s*["']([^"']+)["']/gi)) { const su = adAbs(s[1], actual); if (su) subtitles.push({ url: su, label: s[2], lang: AD_LANG[s[2].toLowerCase()] || 'und' }); }
  return [{ url: master, type: 'm3u8', quality: adMasterQuality(body), headers, subtitles, tracks: adAudioTracks(body), fileTitle }];
}

// ---------------------------------------------------------------- HubCopy (mirror wrapper → StreamRuby / Vidmoly)
async function adHubCopy(url, ctx) {
  const { text, url: actual } = await adText(url, { headers: { Referer: AD_BASE + '/' } });
  const fileTitle = adTitleOf(text);
  if (!adEpisodeMatches(fileTitle, ctx.target)) return [];
  const m = text.match(/const\s+D\s*=\s*(\{[\s\S]*?\})\s*,\s*KEY/); if (!m) return [];
  let D; try { D = JSON.parse(m[1]); } catch (_) { return []; }
  const wanted = ['streamruby', 'vidmoly'].filter(h => (D.players || []).some(p => p.host === h));
  for (const host of wanted) {
    try {
      const r = await adFetch(new URL('/e/' + D.slug + '/v/' + encodeURIComponent(host) + '?t=' + encodeURIComponent(D.t), actual).href, { headers: { Referer: actual }, redirect: 'manual' });
      const loc = r.headers.get('location'); if (!loc) continue;
      const target = new URL(loc, actual).href;
      const res = host === 'streamruby' ? await adStreamRuby(target, ctx) : await adVidmoly(target, ctx);
      if (res.length) return res.map(s => Object.assign(s, { fileTitle: s.fileTitle || fileTitle, via: host === 'streamruby' ? 'StreamRuby' : 'Vidmoly' }));
    } catch (_) { }
  }
  return [];
}

// ---------------------------------------------------------------- Vidstream-2 (/play/… → get2.php file list)
async function adPlayGet2(url, ctx) {
  const { text, url: actual } = await adText(url, { headers: { Referer: ctx.pageUrl } });
  const frame = adIframes(text, actual).find(u => /\/play\/get2?\.php/.test(u)); if (!frame) return [];
  const { text: page } = await adText(frame, { headers: { Referer: actual } });
  const m = page.match(/const\s+CFG\s*=\s*(\{[\s\S]*?\})\s*;\s*\n/) || page.match(/const\s+CFG\s*=\s*(\{.*?\});/); if (!m) return [];
  let cfg; try { cfg = JSON.parse(m[1]); } catch (_) { return []; }
  if (!adEpisodeMatches(cfg.title, ctx.target)) return [];
  const list = (cfg.sources || []).filter(s => s && s.url).sort((a, b) => adHeightOf(b.q) - adHeightOf(a.q)).slice(0, 3);
  const out = await Promise.all(list.map(async s => {
    const p = await adProbeFile(s.url, {}); if (!p.ok) return null;
    return { url: s.url, type: 'mkv', quality: s.q, headers: {}, size: p.size, fileTitle: cfg.title };
  }));
  // The list sometimes repeats one file under two quality labels; keep the higher label only.
  const sizes = {};
  return out.filter(s => s && (!s.size || !sizes[s.size]) && (sizes[s.size] = 1));
}

// ---------------------------------------------------------------- Vidstream-3 (blakiteapi → rumble.cloud)
async function adBlakite(url, ctx) {
  const inner = new URL(url).searchParams.get('id') || url;
  const { text } = await adText(inner, { headers: { Referer: AD_BASE + '/' } });
  const m = text.match(/CFG\s*=\s*(\{[\s\S]*?\})\s*;/); if (!m) return [];
  let cfg; try { cfg = JSON.parse(m[1]); } catch (_) { return []; }
  if (cfg.err || !cfg.dataId || !adEpisodeMatches(cfg.title, ctx.target)) return [];
  const B = (text.match(/const\s+B\s*=\s*'([^']+)'/) || [])[1] || 'https://hugh.cdn.rumble.cloud/video/';
  const code = { 240: 'oaa', 360: 'baa', 480: 'caa', 720: 'gaa', 1080: 'haa' }, order = [240, 360, 480, 720, 1080];
  const isHls = String(cfg.format || '').toUpperCase() === 'M3U8';
  const items = [];
  if (isHls && cfg.ranges) {
    for (const line of String(cfg.ranges).split(/\r?\n/)) { const r = line.match(/(\d+-\d+)\s*\(\s*(\d+)\s*p\s*\)/i); if (r && code[+r[2]]) items.push({ h: +r[2], url: B + cfg.dataId + '.' + code[+r[2]] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl&r_range=' + r[1] }); }
  } else {
    const n = Math.min(cfg.qid || order.length, order.length);
    for (let i = 0; i < n; i++) items.push({ h: order[i], url: isHls ? B + cfg.dataId + '.' + code[order[i]] + '.tar?r_file=chunklist.m3u8&r_type=application%2Fvnd.apple.mpegurl' : B + cfg.dataId + '.' + code[order[i]] + '.mp4' });
  }
  const picks = items.filter(i => i.h >= 480).sort((a, b) => b.h - a.h).slice(0, 2);
  const out = await Promise.all(picks.map(async i => {
    if (isHls) return await adProbeHls(i.url, {}) ? { url: i.url, type: 'm3u8', quality: i.h + 'p', headers: {}, fileTitle: cfg.title } : null;
    const p = await adProbeFile(i.url, {}); return p.ok ? { url: i.url, type: 'mp4', quality: i.h + 'p', headers: {}, size: p.size, fileTitle: cfg.title } : null;
  }));
  return out.filter(Boolean);
}

// ---------------------------------------------------------------- VidSrc (GDFlix) / OPlayer (HubCloud) link services
function adPixeldrain(u) { const m = String(u || '').match(/pixeldrain\.[a-z]+\/(?:u|api\/file)\/([A-Za-z0-9]+)/); return m ? 'https://pixeldrain.dev/api/file/' + m[1] : null; }
async function adLinkService(url, kind) {
  const data = await adJson(url + (url.includes('?') ? '&' : '?') + 'fetch=1', { headers: { Referer: url }, timeoutMs: 20000 });
  const cands = [];
  if (kind === 'gdflix') {
    const r = data.results || {};
    if (r.cloud_r2 && r.cloud_r2.url) cands.push({ url: r.cloud_r2.url, via: 'R2' });
    if (r.direct_mgt && r.direct_mgt.url) cands.push({ url: r.direct_mgt.url, via: 'MGT' });
    if (r.pixeldrain && adPixeldrain(r.pixeldrain.url)) cands.push({ url: adPixeldrain(r.pixeldrain.url), via: 'PixelDrain' });
    if (r.instant_dl && r.instant_dl.url) cands.push({ url: r.instant_dl.url, via: 'Instant (play soon)', fallback: true });
  } else {
    const l = data.links || {};
    if (l.fsl) cands.push({ url: l.fsl, via: 'FSL' });
    if (l.fsl_v2) cands.push({ url: l.fsl_v2, via: 'FSL-2' });
    if (l.server_10gbps_download) cands.push({ url: l.server_10gbps_download, via: '10Gbps (play soon)' });
    for (const b of l.buttons || []) { const p = adPixeldrain(b && b.url); if (p) cands.push({ url: p, via: 'PixelDrain' }); }
  }
  const seen = {}, list = cands.filter(c => /^https?:\/\//.test(c.url) && !seen[c.url] && (seen[c.url] = 1));
  const checked = await Promise.all(list.map(async c => { const p = await adProbeFile(c.url, {}); return p.ok ? Object.assign(c, { size: p.size }) : null; }));
  let ok = checked.filter(Boolean);
  if (ok.some(c => !c.fallback)) ok = ok.filter(c => !c.fallback);
  const fileTitle = (decodeURIComponent((list.find(c => c.via === 'MGT') || {}).url || '').split('/').pop() || '');
  return ok.map(c => ({ url: c.url, type: /\.mp4(?:$|\?)/i.test(c.url) ? 'mp4' : 'mkv', quality: '', headers: {}, size: c.size, via: c.via, fileTitle }));
}

// ---------------------------------------------------------------- per-server dispatch
async function adResolveHost(url, ctx) {
  const host = new URL(url).hostname.toLowerCase(), path = new URL(url).pathname;
  if (/(?:^|\.)(?:abyssplayer\.com|abyss\.to)$/.test(host) || host === 'short.icu') { const slug = path.split('/').filter(Boolean).pop(); return slug ? adAbyss(slug, ctx) : []; }
  if (/ravok\.|as-cdn/.test(host)) return adMyStream(url, ctx);
  if (/rubystm|streamruby|nuvorel/.test(host)) return adStreamRuby(url, ctx);
  if (/vidmoly/.test(host)) return adVidmoly(url, ctx);
  if (/hubcopy/.test(host)) return adHubCopy(url, ctx);
  if (/blakiteapi/.test(host)) return adBlakite(url, ctx);
  if (host.endsWith('animedekho.tv')) {
    if (/^\/aaa\/get\/play\.php/.test(path)) return adLinkService(url, 'gdflix');
    if (/^\/aaa\/ad\/goblin\/?$/.test(path)) return adLinkService(url, 'hubcloud');
  }
  return []; // other hosts (mirror pickers, encrypted players) are not resolved
}
async function adResolveSource(src, ctx) {
  const url = src.embed; if (!url) return [];
  const u = new URL(url), path = u.pathname;
  if (/^\/aaa\/myth\/(?:play2?|dl2?)\.php/.test(path)) { // NeoCDN: base64 of an Abyss / short.icu link
    let target = null; try { target = adB64(u.searchParams.get('id') || ''); } catch (_) { }
    return target && /^https?:\/\//.test(target) ? adResolveHost(target, ctx) : [];
  }
  if (/^\/aaa\/blakite\//.test(path)) return adBlakite(url, ctx);
  if (/^\/play\//.test(path)) return adPlayGet2(url, ctx);
  if (/^\/player\.php$/.test(path) || /^\/embed\//.test(path)) {
    const { text, url: actual } = await adText(url, { headers: { Referer: ctx.pageUrl } });
    const frame = adIframes(text, actual)[0]; if (!frame) return [];
    return adResolveHost(frame, Object.assign({}, ctx, { playerReferer: actual }));
  }
  return adResolveHost(url, ctx);
}

// ---------------------------------------------------------------- catalog
async function adTarget(tmdbId, mediaType, season, episode) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  const key = globalThis.TMDB_API_KEY || AD_TMDB_KEY;
  let isMovie = mediaType === 'movie';
  let info = null;
  try { info = await adJson('https://api.themoviedb.org/3/' + (isMovie ? 'movie' : 'tv') + '/' + tmdbId + '?api_key=' + key); } catch (_) { }
  if (!info && mediaType === 'anime') { try { info = await adJson('https://api.themoviedb.org/3/movie/' + tmdbId + '?api_key=' + key); isMovie = !!info; } catch (_) { } }
  const titles = [];
  const add = t => { if (t && !titles.some(x => adNorm(x) === adNorm(t))) titles.push(String(t)); };
  if (info) { add(info.name || info.title); add(info.original_name || info.original_title); }
  if (mediaType === 'anime') { add(ctx.animeTitle); for (const a of ctx.animeTitleAliases || []) add(a); }
  if (!titles.length) return null;
  const date = info && (info.first_air_date || info.release_date) || '';
  const useAnime = mediaType === 'anime' && ctx.animeSeason != null;
  return {
    tmdbId: String(tmdbId), tv: !isMovie, titles, year: parseInt(date.slice(0, 4), 10) || null,
    season: isMovie ? 0 : Number(useAnime ? ctx.animeSeason : season) || 1,
    episode: isMovie ? 0 : Number(useAnime ? (ctx.animeSeasonEpisode || episode) : episode) || 1
  };
}
async function adFindEntry(target) {
  const type = target.tv ? 'series' : 'movie', pool = [];
  const queries = target.titles.slice(0, 3);
  const results = await Promise.all(queries.map(q => adJson(AD_API + 'suggest?q=' + encodeURIComponent(q)).then(j => j.items || []).catch(() => [])));
  for (const list of results) for (const it of list) if (it && it.type === type && it.id && !pool.some(p => p.id === it.id)) pool.push(it);
  if (!pool.length) return null;
  // Pin by the TMDB link on the entry page.
  const tmdbRe = new RegExp('themoviedb\\.org/' + (target.tv ? 'tv' : 'movie') + '/' + target.tmdbId + '(?![0-9])');
  const pinned = await Promise.all(pool.slice(0, 6).map(async it => {
    try { const { text } = await adText(it.url, { headers: { Referer: AD_BASE + '/' } }); return { it, page: text, hasTmdb: /themoviedb\.org\/(?:tv|movie)\/\d+/.test(text), match: tmdbRe.test(text) }; } catch (_) { return { it, page: '', hasTmdb: false, match: false }; }
  }));
  const hit = pinned.find(p => p.match); if (hit) return Object.assign({ pageHtml: hit.page }, hit.it);
  // Fallback: exact title (+year when both sides have one), only for entries without a conflicting TMDB link.
  const norms = target.titles.map(adNorm);
  const exact = pinned.filter(p => !p.hasTmdb && norms.includes(adNorm(p.it.title)) && (!p.it.year || !target.year || Math.abs(p.it.year - target.year) <= 1));
  return exact.length === 1 ? Object.assign({ pageHtml: exact[0].page }, exact[0].it) : null;
}

// ---------------------------------------------------------------- main
async function getStreams(tmdbId, mediaType = 'tv', season = 1, episode = 1) {
  try {
    let target = await adTarget(tmdbId, mediaType, season, episode); if (!target) return [];
    let entry = await adFindEntry(target);
    // "anime" ids can be TMDB movies; a tv lookup that finds nothing here gets one movie retry.
    if (!entry && mediaType === 'anime' && target.tv) {
      const movie = await adTarget(tmdbId, 'movie', 0, 0);
      if (movie) { const hit = await adFindEntry(movie); if (hit) { target = movie; entry = hit; } }
    }
    if (!entry) { console.log('[' + AD_NAME + '] no catalog match for ' + target.titles[0]); return []; }
    let episodeId = 0, pageUrl = entry.url, epName = '';
    if (target.tv) {
      const eps = await adJson(AD_API + 'episodes?series=' + entry.id + '&season=' + target.season);
      const ep = (eps.episodes || []).find(e => !e.special && Number(e.episode) === target.episode);
      if (!ep) { console.log('[' + AD_NAME + '] S' + target.season + 'E' + target.episode + ' not listed'); return []; }
      episodeId = ep.id; pageUrl = ep.url || pageUrl; epName = ep.name || '';
    }
    const wr = await adFetch(AD_API + 'watch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Referer: pageUrl, Origin: AD_BASE },
      body: JSON.stringify({ post_id: entry.id, episode_id: episodeId })
    });
    let watch = {}; try { watch = await wr.json(); } catch (_) { }
    // Ad-shortener gate: stop here. Never follow the gate, dgt_verify, /skip/ or tv-mode pairing.
    if (watch && watch.gated) { console.log('[' + AD_NAME + '] AnimeDekho is gated right now'); return []; }
    if (!wr.ok || !watch || !Array.isArray(watch.sources)) { console.log('[' + AD_NAME + '] watch failed (HTTP ' + wr.status + ')'); return []; }
    const ctx = { target, pageUrl };
    // Only servers the site itself shows; download-only rows reuse the same tokens as OPlayer/VidSrc.
    const seen = {}, sources = (watch.sources || []).filter(s => s && s.show_embed && s.embed && !seen[s.embed] && (seen[s.embed] = 1));
    sources.sort((a, b) => (a.rank_embed ?? 999) - (b.rank_embed ?? 999));
    const resolved = await Promise.all(sources.map(s => adResolveSource(s, ctx).then(list => list.map(r => ({ r, s }))).catch(() => [])));
    const label = target.tv ? target.titles[0] + ' · S' + target.season + ' E' + target.episode : target.titles[0] + (target.year ? ' (' + target.year + ')' : '');
    const out = [], urls = {};
    for (const { r, s } of resolved.flat()) {
      if (urls[r.url]) continue; urls[r.url] = 1;
      const server = String(s.server || 'Server').replace(/-(?:480|720|1080|2160)p$/i, '');
      const siteAudio = String(s.quality || ''); // the API puts the audio in "quality" and the resolution in "language"
      const tracks = r.tracks || [];
      // Abyss/rumble/HLS without audio groups carry one (Hindi) track; MKV files keep every dub.
      const multi = tracks.length > 1 || (r.type === 'mkv' && (/multi/i.test(siteAudio) || /multi[\s.-]*audio/i.test(r.fileTitle || '')));
      let audio = multi ? 'Hindi (multi-audio)' : 'Hindi';
      if (tracks.length > 1) audio = 'Hindi (multi-audio: ' + tracks.map(t => t.label).join(', ') + ')';
      if (tracks.length && !tracks.some(t => t.language === 'hi')) continue; // advertised Hindi but the stream has none
      // Prefer what the file itself reports, then the server's own suffix (OPlayer-720p), then the API field.
      const suffix = (String(s.server || '').match(/-(\d{3,4}p)$/i) || [])[1];
      const quality = r.quality && r.quality !== 'Auto' ? r.quality : suffix || (/^\d{3,4}p$/.test(s.language || '') ? s.language : 'Auto');
      const via = r.via ? ' via ' + r.via : '';
      const size = r.size ? ' · ' + (r.size / 1048576 >= 1024 ? (r.size / 1073741824).toFixed(2) + ' GB' : Math.round(r.size / 1048576) + ' MB') : '';
      out.push({
        name: AD_NAME + ' | ' + server + via + ' · ' + quality + ' [' + audio + ']',
        title: label + (epName && target.tv ? ' — ' + epName : '') + (r.fileTitle ? '\n' + r.fileTitle : '') + size,
        url: r.url,
        quality,
        type: r.type,
        language: 'hi',
        headers: r.headers && Object.keys(r.headers).length ? r.headers : undefined,
        subtitles: (r.subtitles || []).map(t => ({ url: t.url, lang: t.lang || 'und', label: t.label || 'Subtitles', headers: t.headers })),
        provider: 'animedekho'
      });
    }
    return out;
  } catch (error) {
    console.error('[' + AD_NAME + '] ' + (error && error.message || error));
    return [];
  }
}

module.exports = { getStreams };
globalThis.getStreams = getStreams;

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
