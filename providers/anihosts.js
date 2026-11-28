/**
 * Morrow Standalone Anime Scraper: AniHosts (anihosts.xyz)
 * AniList ID -> /p/home/embed/anilist/{id}/{ep} -> state-data -> Dean-Edwards Unpack -> HLS
 */
const AHO_ORIGIN = 'https://anihosts.xyz';
const AHO_UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36';

async function ahoFetch(url, opts = {}, timeoutMs = 8000) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, { ...opts, headers: { 'User-Agent': AHO_UA, ...(opts.headers || {}) } }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('AniHosts timeout')), timeoutMs); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

function ahoUnpack(html) {
  const m = String(html).match(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/);
  if (!m) return '';
  const radix = Number(m[2]), count = Number(m[3]);
  const unesc = s => s.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  const dict = unesc(m[4]).split('|');
  const alpha = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const tok = n => n < radix ? alpha[n] : tok(Math.floor(n / radix)) + alpha[n % radix];
  const lut = {};
  for (let i = 0; i < count; i++) if (dict[i]) lut[tok(i)] = dict[i];
  return unesc(m[1]).replace(/\b\w+\b/g, w => lut[w] || w);
}

async function ahoResolveId(id, mediaType) {
  const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
  let anilistId = Number(ctx.anilistId) || null;
  let title = String(ctx.animeTitle || '').trim();
  if (!anilistId && /^anilist:(\d+)$/i.test(String(id))) anilistId = Number(RegExp.$1);
  if (!title && globalThis.TMDB_API_KEY && /^\d+$/.test(String(id).replace(/^tmdb:/, ''))) {
    try {
      const r = await ahoFetch(`https://api.themoviedb.org/3/${mediaType === 'movie' ? 'movie' : 'tv'}/${String(id).replace(/^tmdb:/, '')}?api_key=${globalThis.TMDB_API_KEY}`);
      if (r.ok) { const j = await r.json(); title = j.name || j.title || j.original_name || ''; }
    } catch (_) {}
  }
  if (!anilistId && title) {
    try {
      const r = await ahoFetch('https://graphql.anilist.co', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: 'query($s:String){Media(search:$s,type:ANIME){id title{english romaji}}}', variables: { s: title } })
      });
      if (r.ok) {
        const j = await r.json();
        anilistId = j?.data?.Media?.id || null;
        title = title || j?.data?.Media?.title?.english || j?.data?.Media?.title?.romaji || '';
      }
    } catch (_) {}
  }
  return { anilistId, title: title || 'Anime' };
}

async function getStreams(id, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    if (mediaType !== 'movie' && Number(season) > 1 &&
        (ctx.animeEpisodeNumbering !== 'anilist-entry' || !Number(ctx.anilistId) || !Number(ctx.animeEpisode))) return [];
    const { anilistId, title } = await ahoResolveId(id, mediaType);
    if (!anilistId) return [];
    const ep = mediaType === 'movie' ? 1 : Math.max(1, parseInt(ctx.animeEpisode || episode, 10) || 1);
    const embedUrl = `${AHO_ORIGIN}/p/home/embed/anilist/${anilistId}/${ep}`;

    const r = await ahoFetch(embedUrl, { headers: { Referer: AHO_ORIGIN + '/' } });
    if (!r.ok) return [];
    const html = await r.text();
    const sm = html.match(/<script[^>]*id=["']state-data["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!sm) return [];
    const state = JSON.parse(sm[1]);
    if (state?.status !== 'ready' || !state?.src?.startsWith('https://')) return [];

    let fileUrl = /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(state.src) ? state.src : '';
    let subs = [];
    let hostRef = AHO_ORIGIN + '/';

    if (!fileUrl) {
      hostRef = state.src;
      const hr = await ahoFetch(state.src, { headers: { Referer: embedUrl } });
      if (!hr.ok) return [];
      const hhtml = await hr.text();
      const unpacked = ahoUnpack(hhtml) || hhtml;
      fileUrl = unpacked.match(/https?:\/\/[^"'\s<>]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?/i)?.[0] || '';
      const subRe = /\{[^{}]*file\s*:\s*["']([^"']+\.(?:vtt|srt|ass)[^"']*)["'][^{}]*label\s*:\s*["']([^"']+)["'][^{}]*\}/gi;
      let m;
      while ((m = subRe.exec(unpacked))) {
        if (!/empty\.srt|upload captions/i.test(m[1] + m[2])) {
          subs.push({ url: m[1].startsWith('http') ? m[1] : new URL(m[1], state.src).href, language: m[2], name: m[2] });
        }
      }
    }
    if (!fileUrl) return [];

    return [{
      provider: 'AniHosts',
      name: 'AniHosts [Multi-Audio] • Auto',
      title: `${title} • Episode ${ep} | AniHosts`,
      url: fileUrl.replace(/&amp;/gi, '&'),
      type: /\.mp4(?:[?#]|$)/i.test(fileUrl) ? 'mp4' : 'm3u8',
      quality: 'Auto',
      language: 'multi',
      headers: { Referer: hostRef, Origin: new URL(hostRef).origin, 'User-Agent': AHO_UA },
      subtitles: subs
    }];
  } catch (_) {
    return [];
  }
}

globalThis.getStreams = getStreams;
module.exports = { getStreams };
