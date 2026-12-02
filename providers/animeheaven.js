// Genuine AnimeHeaven adapter: exact catalog title, exact episode key, site-published MP4 sources.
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
      new Promise((_,reject) => { timer=setTimeout(() => reject(new Error('AnimeHeaven request timed out')),(options&&options.timeoutMs)||3500); })
    ]);
    if (!r.ok) throw new Error('AnimeHeaven HTTP '+r.status);
    return r;
  } finally { if(timer!==undefined)clearTimeout(timer); }
}
// Speed (2026-12): per-session cache (search pages, show pages with their episode lists).
const AH_CACHE={};
function ahCached(key,make){const hit=AH_CACHE[key];if(hit&&Date.now()-hit.at<30*60*1000)return hit.value;const value=Promise.resolve().then(make);AH_CACHE[key]={at:Date.now(),value};value.then(v=>{if(!v)delete AH_CACHE[key];},()=>{delete AH_CACHE[key];});return value;}
// Start make() now and again after delayMs; the first answer that passes ok() wins (else the last one).
function ahHedged(make,delayMs,ok){return new Promise(resolve=>{let left=2,done=false,timer;const finish=v=>{if(done)return;if(ok(v)||--left===0){done=true;clearTimeout(timer);resolve(v);}};const run=()=>Promise.resolve().then(make).then(finish,()=>finish(''));run();timer=setTimeout(run,delayMs);});}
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
    // Speed: the second attempt starts after 1 s instead of after the first one failed.
    const searchOnce=q=>ahFetch(AH_ROOT+'/search.php?s='+encodeURIComponent(q),{timeoutMs:3000}).then(r=>r.text()).catch(()=>'');
    const pages=await Promise.all(queries.slice(0,4).map(q=>ahCached('search:'+q,()=>ahHedged(()=>searchOnce(q),1000,html=>/similarname/i.test(html||'')))));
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
    // Sub and dub pages are handled in parallel.
    await Promise.all(selected.map(async show=>{
      const watch=AH_ROOT+'/'+show.path;
      const page=await ahCached('page:'+show.path,()=>ahHedged(()=>ahFetch(watch).then(r=>r.text()),1200,t=>!!t));
      if(!page)return;
      const declared=/<div\b[^>]*class=['"][^'"]*infotitle[^'"]*['"][^>]*>([\s\S]*?)<\/div>/i.exec(page);
      if (!declared || ahNorm(declared[1])!==ahNorm(show.title)) return;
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
      if(!requestedPageEpisode)return;
      for(const item of pageEpisodes)if(item.episode===requestedPageEpisode)keys.push(item.key);
      if ([...new Set(keys)].length!==1) return;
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
          const r=await ahFetch(url,{headers:{...mediaHeaders,Range:'bytes=0-1'},timeoutMs:2500});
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
    }));
    // Sub before dub, as before.
    return result.sort((a,b)=>(a.language==='ja'?0:1)-(b.language==='ja'?0:1));
  } catch (_) { return []; }
}
globalThis.getStreams=getStreams;
module.exports={getStreams};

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
