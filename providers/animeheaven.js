// Genuine AnimeHeaven adapter: exact catalog title, exact episode key, site-published MP4 sources.
const AH_ROOT = 'https://animeheaven.me';
const AH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
function ahText(s) {
  return String(s || '').replace(/<[^>]*>/g, '').replace(/&#(\d+);/g, (_,n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_,n) => String.fromCharCode(parseInt(n,16)))
    .replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#039;|&apos;/g,"'").replace(/&nbsp;/g,' ').trim();
}
function ahNorm(s) {
  return ahText(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/\b(\d+)(st|nd|rd|th)\s+season\b/g,'season $1')
    .replace(/\bpart\s+(iii|ii|iv|i|v)\b/g,(_,roman)=>'part '+({i:1,ii:2,iii:3,iv:4,v:5}[roman]))
    .replace(/\bthe\s+final\s+season\b/g,'final season')
    .replace(/[^a-z0-9]+/g,' ').trim();
}
function ahSeasonNumber(s) {
  const title=ahNorm(s);
  const match=title.match(/\bseason\s+(\d+)\b/);
  return match?Number(match[1]):null;
}
function ahPartNumber(s) {
  const match=ahNorm(s).match(/\bpart\s+(\d+)\b/);
  return match?Number(match[1]):null;
}
function ahHasInstallmentMarker(s) { return /\b(?:season|final|part|cour|arc|hen)\b|\b\d+(?:st|nd|rd|th)\s+season\b/i.test(ahText(s)); }
async function ahFetch(url, options) {
  let timer;
  try {
    const r = await Promise.race([
      fetch(url, { ...options, headers: { 'User-Agent': AH_UA, Referer: AH_ROOT+'/', ...(options && options.headers || {}) } }),
      new Promise((_,reject) => { timer=setTimeout(() => reject(new Error('AnimeHeaven request timed out')),(options&&options.timeoutMs)||7000); })
    ]);
    if (!r.ok) throw new Error('AnimeHeaven HTTP '+r.status);
    return r;
  } finally { if(timer!==undefined)clearTimeout(timer); }
}
async function ahIdentity(id, mediaType, season, episode) {
  const context = globalThis.MORROW_MEDIA_CONTEXT || {};
  if (!context.anilistId && Number(season)>1) return null;
  // AnimeHeaven's catalog mixes whole-series pages with separate installment
  // pages. Keep both coordinates so the selected site's page determines which
  // one is used instead of assuming every title uses one numbering scheme.
  const seasonEpisode = Number(context.animeSeasonEpisode || episode || 1);
  const entryEpisode = Number(context.animeEpisode || episode || seasonEpisode);
  // AnimeHeaven mixes one flat franchise page with separate AniList installment
  // pages. Use AniList's verified installment episode on split pages; retain the
  // flat absolute coordinate as a fallback when the site only has one page.
  const ep = mediaType==='movie' ? 1 : (
    context.animeEpisodeNumbering==='anilist-entry'&&Number.isInteger(entryEpisode)&&entryEpisode>0
      ? entryEpisode : seasonEpisode
  );
  // `animeEpisode` is the episode within the selected AniList installment.
  // It is not a whole-franchise coordinate. A single flat AnimeHeaven page
  // can only be addressed for later seasons when Morrow supplies its verified
  // absolute episode crosswalk.
  const absoluteEp = Number(context.animeEpisodeAbsolute);
  if (!Number.isInteger(ep) || ep<1) return null;
  let title=context.animeTitle, aliases=[];
  if (title) {
    aliases=typeof globalThis.morrowAnimeTitleAliases==='function'
      ? globalThis.morrowAnimeTitleAliases(context)
      : [title];
  }
  if (!title) {
    const tmdb=String(id).replace(/^tmdb:/,'');
    if (!/^\d+$/.test(tmdb) || !globalThis.TMDB_API_KEY) return null;
    const meta=await (await ahFetch('https://api.themoviedb.org/3/'+(mediaType==='movie'?'movie':'tv')+'/'+tmdb+'?api_key='+globalThis.TMDB_API_KEY)).json();
    aliases=[meta.title,meta.name,meta.original_title,meta.original_name].filter(Boolean);
    title=aliases[0];
  }
  return title ? {title,aliases,ep,absoluteEp:Number.isInteger(absoluteEp)&&absoluteEp>0?absoluteEp:null,season:Number(context.animeSeason||season||1)} : null;
}
function ahStreamTitle(title, identity, server) {
  // Keep the displayed/filterable coordinate canonical even when the source
  // page itself uses a whole-series absolute episode number.
  return title+' • S'+identity.season+'E'+identity.ep+' • '+server;
}
async function getStreams(id, mediaType='tv', season=1, episode=1) {
  try {
    const identity=await ahIdentity(id,mediaType,season,episode);
    if (!identity) return [];
    const expected=identity.aliases.map(ahNorm);
    const preferred=ahNorm(identity.title);
    const candidates=new Map();
    // The site search finds nothing for typographic apostrophes ("Frieren: Beyond Journey’s End"),
    // so also send the ASCII spelling. Searches are independent: run them together.
    const queries=[];
    for (const alias of identity.aliases.slice(0,3)) for (const q of [alias,String(alias).replace(/[\u2018\u2019\u02bc]/g,"'")])
      if (q&&!queries.includes(q)) queries.push(q);
    // A search occasionally fails or comes back without its result list; ask once more before giving up.
    const searchOnce=q=>ahFetch(AH_ROOT+'/search.php?s='+encodeURIComponent(q)).then(r=>r.text()).catch(()=>'');
    const pages=await Promise.all(queries.slice(0,4).map(async q=>{
      const html=await searchOnce(q);
      if(/similarname/i.test(html))return html;
      await new Promise(resolve=>setTimeout(resolve,400));
      return searchOnce(q);
    }));
    for (const html of pages) {
      const re=/<div\b[^>]*class=['"][^'"]*similarname[^'"]*['"][^>]*>\s*<a\b[^>]*href=['"](anime\.php\?[^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m=re.exec(html))) {
        const catalogTitle=ahText(m[2]);
        const base=catalogTitle.replace(/\s*\((?:English\s+)?Dub(?:bed)?\)\s*$/i,'');
        const normalized=ahNorm(base),catalogSeason=ahSeasonNumber(base);
        const requestedPart=ahPartNumber(identity.title),catalogPart=ahPartNumber(base);
        const partMatches=requestedPart===catalogPart;
        const installment=identity.season>1&&partMatches&&(
          (catalogSeason!==null&&catalogSeason===identity.season) ||
          (catalogSeason===null&&ahHasInstallmentMarker(base)&&(
            normalized===preferred || expected.some(alias=>alias!==normalized&&normalized.startsWith(alias+' '))
          ))
        );
        if (normalized===preferred || expected.includes(normalized) || installment) {
          candidates.set(m[1],{path:m[1],title:catalogTitle,dub:base!==catalogTitle,installment});
        }
      }
    }
    // Prefer the requested installment title over a same-franchise base page.
    // Search results include labels such as "2nd Season" while AniList/TMDB
    // uses "Season 2"; ahNorm canonicalizes those without fuzzy title matching.
    const selected=[false,true].map(dub=>{
      let matches=[...candidates.values()].filter(s=>s.dub===dub&&s.installment&&ahNorm(s.title.replace(/\s*\((?:English\s+)?Dub(?:bed)?\)\s*$/i,''))===preferred);
      if(!matches.length)matches=[...candidates.values()].filter(s=>s.dub===dub&&s.installment);
      if(!matches.length)matches=[...candidates.values()].filter(s=>s.dub===dub&&!s.installment&&expected.includes(ahNorm(s.title)));
      if(identity.season<=1){
        // Aliases can name sibling series ("Naruto: Shippuden" under Naruto, "... Season 2" under
        // Frieren), so the page named exactly like the requested title wins; other aliases are a fallback.
        const unDub=s=>ahNorm(s.title.replace(/\s*\((?:English\s+)?Dub(?:bed)?\)\s*$/i,''));
        matches=[...candidates.values()].filter(s=>s.dub===dub&&unDub(s)===preferred);
        if(!matches.length)matches=[...candidates.values()].filter(s=>s.dub===dub&&expected.includes(unDub(s)));
      }
      return matches.length===1?matches[0]:null;
    }).filter(Boolean);
    const result=[];
    for (const show of selected) {
      const watch=AH_ROOT+'/'+show.path;
      const page=await (await ahFetch(watch)).text();
      const declared=/<div\b[^>]*class=['"][^'"]*infotitle[^'"]*['"][^>]*>([\s\S]*?)<\/div>/i.exec(page);
      if (!declared || ahNorm(declared[1])!==ahNorm(show.title)) continue;
      const keys=[];
      const epRe=/<a\b[^>]*\bid\s*=\s*['"]([a-f0-9]{32})['"][^>]*>\s*<div\b[^>]*class=['"][^'"]*trackep0\s+watch[^'"]*['"][\s\S]*?<div\b[^>]*class\s*=\s*['"][^'"]*watch2[^'"]*['"]\s*>\s*(\d+)/gi;
      let match;
      const pageEpisodes=[];
      while ((match=epRe.exec(page))) {
        const siteEpisode=Number(match[2]);
        pageEpisodes.push({key:match[1],episode:siteEpisode});
      }
      const installmentPage=show.installment;
      const requestedPageEpisode=installmentPage?identity.ep:(identity.season>1?identity.absoluteEp:identity.ep);
      if(!requestedPageEpisode)return result;
      for(const item of pageEpisodes)if(item.episode===requestedPageEpisode)keys.push(item.key);
      if ([...new Set(keys)].length!==1) continue;
      const key=keys[0];
      // This cookie is how the site's normal episode links select their gate page.
      const gate=await (await ahFetch(AH_ROOT+'/gate.php',{headers:{Referer:watch,Cookie:'key='+key}})).text();
      const sourceRe=/<source\b[^>]*src=['"]([^'"]+)['"][^>]*type=['"]video\/mp4['"]/gi;
      const urls=[];
      while ((match=sourceRe.exec(gate))) {
        const url=ahText(match[1]);
        if (/^https:\/\/[^/]+\.animeheaven\.me\/video\.mp4\?/.test(url) && new URL(url).search.slice(1).split('&')[0]===key && !urls.includes(url)) urls.push(url);
      }
      const mediaHeaders={Referer:AH_ROOT+'/gate.php','User-Agent':AH_UA};
      // Probe each published host with a 2-byte range request (no playback) and keep only hosts
      // that serve a full-length MP4; the site lists dead fallback hosts and "&error" copies.
      const live=(await Promise.all(urls.map(async url=>{
        try{
          const r=await ahFetch(url,{headers:{...mediaHeaders,Range:'bytes=0-1'},timeoutMs:6000});
          const total=Number((r.headers.get('content-range')||'').split('/')[1])||Number(r.headers.get('content-length'))||0;
          return /^video\//i.test(r.headers.get('content-type')||'')&&total>20e6?{url,total}:null;
        }catch(_){return null;}
      }))).filter(Boolean);
      const seenFiles=new Set();
      for(const {url,total} of live){
        const fileKey=new URL(url).hostname+'|'+total;
        if(seenFiles.has(fileKey))continue;
        seenFiles.add(fileKey);
        const server=new URL(url).hostname.split('.')[0].toUpperCase();
        result.push({provider:'AnimeHeaven',name:'AnimeHeaven | '+server+' ['+(show.dub?'DUB':'SUB')+']',
          title:ahStreamTitle(show.title,identity,server),url,type:'mp4',quality:'Auto',language:show.dub?'en':'ja',headers:mediaHeaders});
      }
    }
    return result;
  } catch (_) { return []; }
}
globalThis.getStreams=getStreams;
module.exports={getStreams};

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
