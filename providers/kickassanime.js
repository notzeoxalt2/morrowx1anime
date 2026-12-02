// Morrow adapter for the actual kaa.lt catalog and its published HLS player manifests.
const KAA_ROOT = 'https://kaa.lt';
const KAA_TMDB_KEY = '439c478a771f35c05022f9feabcca01c';
// Players publish absolute, triple-slash ("https:///host/...") or protocol-relative ("//host/...") manifests.
function kaaManifestUrl(value, base) {
  try {
    const url = new URL(String(value || '').replace(/^https?:\/{3,}/, 'https://'), base);
    return /^https?:$/.test(url.protocol) && /\.m3u8$/i.test(url.pathname) ? url.toString() : null;
  } catch (_) { return null; }
}
const kaaNorm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
async function kaaJson(url, options) {
  const r = await fetch(url, options);
  if (!r.ok) throw new Error('KAA request failed: ' + r.status);
  return r.json();
}
function kaaAstro(value) {
  if (Array.isArray(value)) {
    if (value[0] === 1) return (value[1] || []).map(kaaAstro);
    if (value[0] === 0) return kaaAstro(value[1]);
    return value.map(kaaAstro);
  }
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value)) result[key] = kaaAstro(value[key]);
    return result;
  }
  return value;
}
async function getStreams(id, mediaType = 'tv', season = 1, episode = 1) {
  try {
    const context = globalThis.MORROW_MEDIA_CONTEXT || {};
    if (!context.anilistId && Number(season) > 1) return [];
    let title = context.animeTitle;
    if (!title) {
      const lookup = String(id).replace(/^tmdb:/, '');
      if (!/^\d+$/.test(lookup)) return [];
      const meta = await kaaJson('https://api.themoviedb.org/3/' + (mediaType === 'movie' ? 'movie' : 'tv') + '/' + lookup + '?api_key=' + KAA_TMDB_KEY);
      title = meta.name || meta.title || meta.original_name || meta.original_title;
    }
    const kaaSearch = async query => (await kaaJson(KAA_ROOT + '/api/fsearch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 1, query }),
    })).result || [];
    const typeOk = show => mediaType === 'movie' ? show.type === 'movie' : show.type !== 'movie';
    const named = (show, names) => [show.title, show.title_en].some(t => names.some(n => kaaNorm(t) === kaaNorm(n)));
    let matches = (await kaaSearch(title)).filter(show => typeOk(show) && named(show, [title]));
    if (!matches.length) {
      // The primary TMDB title can miss (kaa.lt lists S1 of "Demon Slayer: Kimetsu no Yaiba" as
      // "Kimetsu no Yaiba" / "Demon Slayer"). Try a few Latin aliases; aliases also name later
      // arcs, so only accept the single earliest-year entry among the exact alias matches.
      let aliases = [];
      try { aliases = JSON.parse(context.animeTitleAliases || '[]'); } catch (_) {}
      const seen = new Set([kaaNorm(title)]);
      aliases = aliases.filter(a => typeof a === 'string' && /^[ -~]+$/.test(a) && kaaNorm(a) && !seen.has(kaaNorm(a)) && seen.add(kaaNorm(a))).slice(0, 5);
      const found = new Map();
      for (const list of await Promise.all(aliases.map(a => kaaSearch(a).catch(() => []))))
        for (const show of list) if (typeOk(show) && named(show, aliases)) found.set(show.slug, show);
      const years = [...found.values()].map(show => Number(show.year) || 9999);
      const earliest = Math.min(...years);
      matches = [...found.values()].filter(show => (Number(show.year) || 9999) === earliest);
    }
    if (matches.length !== 1) return [];
    const show = matches[0];
    const ep = mediaType === 'movie' ? 1 : Number(context.animeEpisode || episode);
    if (!Number.isInteger(ep) || ep < 1) return [];
    const catalog = await kaaJson(KAA_ROOT + '/api/show/' + show.slug + '/episodes?ep=' + ep + '&lang=ja-JP');
    const selected = (catalog.result || []).find(item => Number(item.episode_number) === ep);
    if (!selected) return [];
    const detail = await kaaJson(KAA_ROOT + '/api/show/' + show.slug + '/episode/ep-' + ep + '-' + selected.slug);
    if (detail.show_slug !== show.slug || Number(detail.episode_number) !== ep) return [];
    const streams = await Promise.all((detail.servers || []).map(async server => {
      try {
        const embed = await fetch(server.src, { headers: { Referer: KAA_ROOT + '/' } });
        if (!embed.ok) return null;
        const html = await embed.text();
        const props = /<astro-island\b[^>]*\bprops="([^"]+)"/i.exec(html);
        if (!props) return null;
        const decoded = props[1].replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
        const player = kaaAstro(JSON.parse(decoded));
        const manifest = kaaManifestUrl(player.manifest, server.src);
        if (!manifest) return null;
        const headers = { Referer: new URL(server.src).origin + '/', Origin: new URL(server.src).origin };
        const response = await fetch(manifest, { headers });
        if (!response.ok) return null;
        const playlist = await response.text();
        if (!playlist.trimStart().startsWith('#EXTM3U')) return null;
        const multiAudio = /#EXT-X-MEDIA:.*TYPE=AUDIO/.test(playlist);
        return {
          name: server.name + (multiAudio ? ' [Multi audio]' : ' [SUB]'),
          title: title + ' • Episode ' + ep + ' • ' + server.name,
          provider: 'KickAssAnime', url: manifest, type: 'm3u8', quality: 'Auto',
          language: multiAudio ? 'und' : 'ja', headers,
          subtitles: (player.subtitles || []).filter(s => s.src).map(s => ({ url: s.src, language: s.language || 'und', name: s.name })),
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
