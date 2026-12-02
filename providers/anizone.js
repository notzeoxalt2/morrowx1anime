// AniZone (anizone.to) - anime with its own HLS CDN (*.vid-cdn.xyz). Morrow provider, 2026-12.
// AniZone is a Laravel/Livewire site that names shows by their AniDB main title
// ("Kimetsu no Yaiba: Yuukaku Hen", "Jujutsu Kaisen (2023)"), and exposes no AniList/MAL ids.
// We therefore pin the AniList entry (titles, start year, episode count, format) from AniList and
// match AniZone catalog rows on title + start year. Episode pages (/anime/{slug}/{n}) embed a
// vidstack config: master.m3u8 (multi-audio: Japanese / English / ... tracks) plus ASS subtitles.
const AZ_BASE = 'https://anizone.to';
const AZ_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AZ_LANG = { ja: 'Japanese', en: 'English', de: 'German', es: 'Spanish', fr: 'French', it: 'Italian', pt: 'Portuguese', hi: 'Hindi', ko: 'Korean', zh: 'Chinese', ru: 'Russian', ar: 'Arabic' };

async function azFetch(url, options, ms) {
  let timer;
  try {
    return await Promise.race([
      fetch(url, Object.assign({ timeoutMs: ms || 10000 }, options || {})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms || 10000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

function azNorm(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
// "Jujutsu Kaisen 2nd Season", "Season 2", "Part 2", "(2023)" -> franchise base title.
function azBase(s) {
  return String(s || '')
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ')
    .replace(/\b(?:season|part|cour)\s*\d+\b/gi, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\s+(?:season|part|cour)\b/gi, ' ')
    .replace(/\b(?:second|third|fourth|fifth|final)\s+season\b/gi, ' ')
    .replace(/[\s:–-]+$/g, '');
}
function azHtml(s) { return String(s || '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); }
function azJsString(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    if (n === 'u') { out += String.fromCharCode(parseInt(s.substr(i + 1, 4), 16)); i += 4; }
    else if (n === 'x') { out += String.fromCharCode(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
    else out += ({ n: '\n', r: '\r', t: '\t' })[n] || n;
  }
  return out;
}
// Alpine x-data attributes carry JSON.parse('<js string>') payloads.
function azPayloads(html) {
  const out = [];
  for (const m of azHtml(html).matchAll(/JSON\.parse\('((?:[^'\\]|\\.)*)'\)/g)) {
    try { out.push(JSON.parse(azJsString(m[1]))); } catch (_) {}
  }
  return out;
}

async function azAniList(ctx) {
  const id = Number(ctx.anilistId) || 0;
  const mal = Number(ctx.animeEpisodeMalId || ctx.animeMalId) || 0;
  if (!id && !mal) return null;
  const query = 'query($id:Int,$mal:Int){Media(id:$id,idMal:$mal,type:ANIME){id format episodes startDate{year} title{romaji english native} synonyms}}';
  const res = await azFetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: id ? { id } : { mal } })
  }, 8000);
  if (!res.ok) return null;
  const media = ((await res.json()).data || {}).Media;
  return media || null;
}

async function azSearch(query) {
  try {
    const res = await azFetch(AZ_BASE + '/anime?search=' + encodeURIComponent(query), { headers: { 'User-Agent': AZ_UA, Referer: AZ_BASE + '/' } });
    if (!res.ok) return [];
    const rows = [];
    for (const payload of azPayloads(await res.text())) {
      const list = Array.isArray(payload) ? payload : null;
      if (list) for (const row of list) if (row && row.slug && row.main_title) rows.push(row);
    }
    return rows;
  } catch (_) { return []; }
}

function azPick(rows, media, isMovie) {
  const year = media.startDate && media.startDate.year;
  const titles = [media.title.romaji, media.title.english, media.title.native].concat(media.synonyms || []).filter(Boolean);
  const full = new Set(titles.map(azNorm).filter(Boolean));
  const base = new Set(titles.map(t => azNorm(azBase(t))).filter(v => v.length > 2));
  const scored = [];
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.slug)) continue; seen.add(row.slug);
    if (isMovie !== /movie/i.test(row.type || '')) continue;
    const names = [row.main_title].concat(Object.values(row.title_list || {})).filter(Boolean);
    const rowYear = Number(row.start_year) || 0;
    const exact = names.some(n => full.has(azNorm(n)) || full.has(azNorm(String(n).replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ''))));
    const baseHit = names.some(n => base.has(azNorm(azBase(n))));
    const yearEq = !!year && rowYear === year;
    const yearNear = !year || !rowYear || Math.abs(rowYear - year) <= 1;
    let score = 0;
    if (exact && yearEq) score = 4;
    else if (exact && yearNear) score = 3;
    // Later seasons: AniDB names them "<Base> (YYYY)" or by arc; base title + same start year pins it.
    else if (baseHit && yearEq) score = 2;
    if (score && media.episodes && row.episode_count && Math.abs(row.episode_count - media.episodes) > Math.max(2, media.episodes * 0.25)) score -= 1;
    if (score > 0) scored.push({ row, score });
  }
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[1].score === scored[0].score) return null; // ambiguous
  return scored[0].row;
}

async function azMaster(url, headers) {
  const res = await azFetch(url, { headers }, 8000);
  if (!res.ok) return null;
  const body = (await res.text()).trim();
  if (!body.startsWith('#EXTM3U')) return null;
  const audio = [];
  for (const m of body.matchAll(/^#EXT-X-MEDIA:([^\n]*TYPE=AUDIO[^\n]*)$/gm)) {
    const lang = (m[1].match(/LANGUAGE="([^"]+)"/) || [])[1] || '';
    const name = (m[1].match(/NAME="([^"]+)"/) || [])[1] || AZ_LANG[lang] || lang;
    if (name && !audio.some(a => a.name === name)) audio.push({ name, lang: lang.toLowerCase() });
  }
  const heights = [...body.matchAll(/RESOLUTION=\d+x(\d+)/g)].map(m => Number(m[1]));
  // Make sure at least one variant playlist is reachable (drop dead links).
  const firstVariant = (body.split(/\r?\n/).find(l => l && !l.startsWith('#')) || '').trim();
  if (firstVariant) {
    const v = await azFetch(new URL(firstVariant, url).href, { headers }, 8000);
    if (!v.ok || !(await v.text()).trim().startsWith('#EXTM3U')) return null;
  }
  return { audio, maxHeight: heights.length ? Math.max(...heights) : 0 };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const ctx = globalThis.MORROW_MEDIA_CONTEXT || {};
    const media = await azAniList(ctx);
    if (!media) return [];
    const isMovie = mediaType === 'movie' || /MOVIE/.test(media.format || '');
    const ep = isMovie ? 1 : Number(ctx.animeEpisode || episode || 1);
    if (!Number.isInteger(ep) || ep < 1) return [];
    // AniZone search is a phrase match ("Kimetsu no Yaiba: Yuukaku-hen" finds nothing while the row is
    // "Kimetsu no Yaiba: Yuukaku Hen"), so also search the franchise prefix before ':' / ' - '.
    const prefix = s => String(s || '').split(/\s*[:：]\s*|\s+[-–]\s+/)[0];
    const queries = [...new Set([media.title.romaji, media.title.english, azBase(media.title.romaji), prefix(media.title.romaji), prefix(media.title.english)]
      .filter(Boolean).map(s => s.trim()).filter(s => s.length > 2))].slice(0, 5);
    const rows = (await Promise.all(queries.map(azSearch))).flat();
    const show = azPick(rows, media, isMovie);
    if (!show) return [];
    if (show.episode_count && ep > show.episode_count) return [];

    const pageUrl = AZ_BASE + '/anime/' + show.slug + '/' + ep;
    const res = await azFetch(pageUrl, { headers: { 'User-Agent': AZ_UA, Referer: AZ_BASE + '/anime/' + show.slug } });
    if (!res.ok) return [];
    const html = await res.text();
    const pageTitle = azHtml((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '');
    const pageEp = pageTitle.match(/Episode\s+(\d+)/i);
    if (!isMovie && (!pageEp || Number(pageEp[1]) !== ep)) return [];

    const players = azPayloads(html).filter(p => p && !Array.isArray(p) && typeof p.src === 'string' && /\.m3u8(?:\?|$)/.test(p.src));
    const headers = { 'User-Agent': AZ_UA, Referer: AZ_BASE + '/', Origin: AZ_BASE };
    const streams = await Promise.all(players.map(async (player, index) => {
      try {
        const info = await azMaster(player.src, headers);
        if (!info) return null;
        const subtitles = (player.subtitles || [])
          .filter(s => s && /^https?:\/\//.test(s.file || ''))
          .sort((a, b) => (a.forced === 'yes') - (b.forced === 'yes') || (b.default === true) - (a.default === true))
          .map(s => ({ url: s.file, name: s.title || AZ_LANG[s.language] || s.language || 'Subtitles', language: s.language || 'und', format: s.format || 'ass', headers }));
        const names = info.audio.map(a => a.name);
        const multi = info.audio.length > 1;
        const onlyLang = info.audio.length === 1 ? info.audio[0].lang : 'ja';
        const tag = multi ? 'Multi audio' : onlyLang === 'en' ? 'DUB' : 'SUB';
        return {
          name: 'AniZone' + (players.length > 1 ? ' ' + (index + 1) : '') + ' [' + tag + ']',
          title: show.main_title + ' · E' + ep + (names.length ? ' · Audio: ' + names.join(', ') : '') + (subtitles.length ? ' · ' + subtitles.length + ' subs' : ''),
          url: player.src,
          type: 'm3u8',
          quality: info.maxHeight ? info.maxHeight + 'p' : 'Auto',
          language: multi ? 'und' : onlyLang,
          headers,
          subtitles,
          provider: 'AniZone'
        };
      } catch (_) { return null; }
    }));
    return streams.filter(Boolean);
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
