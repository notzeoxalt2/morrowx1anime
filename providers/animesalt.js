const SALT_CONFIG = {"name":"AnimeSalt","base":"https://animesalt.cx","search":"wp"};
/* Morrow: actual catalog pages and ordinary media hosts; no embed-as-media fallback. */
const SALT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SALT_LANGUAGE = {english:'en',eng:'en',en:'en',japanese:'ja',jpn:'ja',ja:'ja',hindi:'hi',hin:'hi',hi:'hi',tamil:'ta',tam:'ta',ta:'ta',telugu:'te',tel:'te',te:'te',kannada:'kn',kan:'kn',kn:'kn',malayalam:'ml',mal:'ml',ml:'ml',bengali:'bn',ben:'bn',bn:'bn',marathi:'mr',mar:'mr',mr:'mr'};
const SALT_LANGUAGE_LABEL = {en:'English',ja:'Japanese',hi:'Hindi',ta:'Tamil',te:'Telugu',kn:'Kannada',ml:'Malayalam',bn:'Bengali',mr:'Marathi'};
function saltText(s) { return String(s || '').replace(/<[^>]*>/g,' ').replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n)=>String.fromCharCode(n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n))).replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#0?39;|&apos;/g,"'").replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim(); }
function saltNorm(s) { return saltText(s).toLowerCase().replace(/[^a-z0-9]/g,''); }
function saltUploadTitlePrefix(title,episodeIndex) {
  return saltNorm(String(title||'').slice(0,episodeIndex)
    .replace(/\[[^\]]*\]/g,' ')
    .replace(/\((?:19|20)\d{2}\)/g,' ')
    .replace(/[\s._:-]+$/,''));
}
function saltTitleVariants(titles) {
  const out=[];
  const add=value=>{const clean=saltText(value);if(clean&&!out.some(existing=>saltNorm(existing)===saltNorm(clean)))out.push(clean);};
  for(const title of titles){
    add(title);
    const root=String(title||'').replace(/\s+(?:(?:season\s+\d+(?:\s+part\s+\d+)?)|(?:(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth)\s+season(?:\s+part\s+\d+)?)|(?:(?:the\s+)?final\s+season(?:\s+part\s+\d+)?))$/i,'').trim();
    if(root&&saltNorm(root)!==saltNorm(title))add(root);
    // These catalogs index the franchise under its short display name.
    if(/^demon\s+slayer\s*:\s*kimetsu\s+no\s+yaiba\b/i.test(title))add('Demon Slayer');
    // AnimeSalt's original-series catalog is displayed as "Ben 10: Classic"
    // even though search and the canonical series slug are simply "Ben 10".
    if(/^ben\s*10$/i.test(title.trim()))add('Ben 10: Classic');
  }
  return out;
}
function saltUrl(s,base) { try { const u=new URL(saltText(s).replace(/\\\//g,'/'),base); return /^https?:$/.test(u.protocol)?u.toString():null; } catch(_) {return null;} }
function saltBase64(s) { s=String(s).replace(/-/g,'+').replace(/_/g,'/'); while(s.length%4)s+='='; if(typeof atob==='function')return atob(s); const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',bytes=[];let bits=0,value=0;for(const c of s){const n=chars.indexOf(c);if(n<0)continue;value=(value<<6)|n;bits+=6;if(bits>=8){bits-=8;bytes.push(String.fromCharCode((value>>bits)&255));}}return bytes.join(''); }
async function saltFetch(url,options) {
  /* Morrow's native fetch gives up after 5 s unless told otherwise; on a busy phone the mirror hosts need longer. */
  options=Object.assign({timeoutMs:10000},options||{});
  /* Morrow bounds native fetches. Retry one transient transport/edge failure; do not retry client errors. */
  if(globalThis.SCRAPER_ID) {
    for(let attempt=0;attempt<2;attempt++) {
      const started=Date.now();
      try {
        const response=await fetch(url,options);
        /* A status-0 response that took seconds is a timeout: the host is stalled, so retrying just doubles the wait. */
        if(attempt===1||(response.status!==0&&response.status!==429&&response.status<500)||(response.status===0&&Date.now()-started>3000))return response;
      } catch(error) { if(attempt===1||Date.now()-started>3000)throw error; }
      await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));
    }
  }
  let timer; try { return await Promise.race([fetch(url,options),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('request timeout')),12000);})]); } finally {if(timer)clearTimeout(timer);}
}
function saltHeaders(referer) { const u=new URL(referer);return {'User-Agent':SALT_UA,Referer:referer,Origin:u.origin}; }
function saltLiteral(s) { return s.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|([\\'"/nrt]))/gi,(_,x,u,c)=>x||u?String.fromCharCode(parseInt(x||u,16)):({n:'\n',r:'\r',t:'\t'}[c]||c)); }
function saltUnpack(html) { return html.replace(/}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g,(_,p,radix,count,words)=>{const table=saltLiteral(words).split('|'),r=Number(radix);if(r<2||r>62||Number(count)>10000)return '';const num=s=>{let n=0;for(const c of s){const v=c>='a'&&c<='z'?c.charCodeAt(0)-87:c>='A'&&c<='Z'?c.charCodeAt(0)-29:Number(c);if(!Number.isFinite(v)||v>=r)return -1;n=n*r+v;}return n;};return saltLiteral(p).replace(/\b[0-9a-zA-Z]+\b/g,t=>{const n=num(t);return n>=0&&table[n]?table[n]:t;});}); }
function saltHostIdentity(html,target) {
  const match=html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);if(!match)return true;
  const title=saltText(match[1]).replace(/\+/g,' ').replace(/\[[^\]]*\]/g,'').trim();
  // File titles are independent evidence. A site's wrongly attached upload must never play.
  const ep=title.match(/(?:\bS(\d{1,3})E(\d{1,5})\b|\b(?:episode|ep)\s*[-.:]?\s*(\d{1,5})\b|\b(\d{1,3})x(\d{1,5})\b)/i);
  if(!ep)return true;
  const uploadTitle=saltUploadTitlePrefix(title,ep.index);
  const uploadNorm=saltNorm(uploadTitle);
  const exactTitle=target.titles.some(t=>saltNorm(t)&&saltNorm(t)===uploadNorm);
  // When a site uses a canonical catalog slug and a longer franchise label in
  // file titles (Ben 10 -> Ben 10: Classic), accept only the selected catalog's
  // own prefix. The requested season/episode and exact catalog backlink are
  // still checked below and after resolving the episode page.
  const catalogNorm=saltNorm(target.catalogSlug||'');
  const catalogTitleAlias=catalogNorm&&uploadNorm.startsWith(catalogNorm)&&uploadNorm.length-catalogNorm.length<=24;
  if(!exactTitle&&!catalogTitleAlias)return false;
  const uploadEpisode=Number(ep[2]||ep[3]||ep[5]);
  if(uploadEpisode!==target.sourceEpisode&&uploadEpisode!==target.relativeEpisode)return false;
  if((ep[1]||ep[4])&&Number(ep[1]||ep[4])!==target.sourceSeason)return false;
  return true;
}
async function saltMetadata(id,type,episode) {
  const context=globalThis.MORROW_MEDIA_CONTEXT||{},titles=[];
  const aliases=typeof globalThis.morrowAnimeTitleAliases==='function'
    ? globalThis.morrowAnimeTitleAliases(context) : [context.animeTitle].filter(Boolean);
  titles.push(...aliases);
  const raw=String(id).replace(/^tmdb:/,'');
  if(!/^\d+$/.test(raw)&&!/^tt\d+$/.test(raw)) {if(!/^(?:anilist|mal|kitsu|tmdb):/i.test(raw))titles.push(raw);}
  else {
    const key=globalThis.TMDB_API_KEY;
    if(key){const endpoint=/^tt/.test(raw)?'find/'+raw:'/'+(type==='movie'?'movie':'tv')+'/'+raw;try{const r=await saltFetch('https://api.themoviedb.org/3/'+endpoint.replace(/^\//,'')+'?api_key='+encodeURIComponent(key)+(/^tt/.test(raw)?'&external_source=imdb_id':''));if(r.ok){let j=await r.json();if(/^tt/.test(raw)){const list=type==='movie'?j.movie_results:j.tv_results;if(!list||list.length!==1)return null;j=list[0];}for(const t of [j.name,j.title,j.original_name,j.original_title])if(t&&!titles.includes(t))titles.push(t);}}catch(_) {}}
  }
  if(!titles.length)return null;
  const providerTitles=saltTitleVariants(titles);
  const absolute=String(context.animeEpisodeNumbering||'season-local').toLowerCase()==='absolute'
    ? Number(context.animeEpisodeAbsolute) : NaN;
  const mappedAbsolute=Number(context.animeEpisodeAbsolute);
  const relative=Number(context.animeSeasonEpisode||episode);
  return {titles:providerTitles,tv:type!=='movie',absolute:Number.isInteger(absolute)&&absolute>0?absolute:null,
    mappedAbsolute:Number.isInteger(mappedAbsolute)&&mappedAbsolute>0?mappedAbsolute:null,
    relativeEpisode:Number.isInteger(relative)&&relative>0?relative:Math.max(1,parseInt(episode,10)||1)};
}
function saltPageLinks(html,base,category) { const out=[];for(const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)){const u=saltUrl(m[1],base);if(!u)continue;const path=new URL(u).pathname;if(!new RegExp('^/(?:'+category+')/[^/]+/?$').test(path))continue;const slug=path.split('/')[2];if(!out.some(v=>v.url===u))out.push({url:u,slug,label:saltText(m[2])});}return out; }
function saltCatalogTitleMatches(value,target) {
  const wanted=new Set(target.titles.map(saltNorm).filter(Boolean));
  return saltTitleVariants([value]).some(title=>wanted.has(saltNorm(title)));
}
function saltSearchQueries(titles) {
  const queries=[];
  for(const title of titles.filter(t=>saltNorm(t)).slice(0,6)) {
    const plain=String(title).replace(/[^a-z0-9]+/gi,' ').replace(/\s+/g,' ').trim();
    for(const query of [title,plain])
      if(query&&!queries.some(value=>value.toLowerCase()===query.toLowerCase()))queries.push(query);
  }
  return queries;
}
async function saltCatalog(target) {
  // Try the preferred installment title first. Search aliases only help find the
  // catalog; the result must still match the title and the selected episode.
  for(const title of saltSearchQueries(target.titles)) {
    const search=SALT_CONFIG.base+(SALT_CONFIG.search==='php'?'/search.php?search=':'/?s=')+encodeURIComponent(title);
    try {
      const response=await saltFetch(search,{headers:saltHeaders(SALT_CONFIG.base+'/')});
      if(!response.ok)continue;
      const searchHtml=await response.text();
      const matches=saltPageLinks(searchHtml,response.url||search,target.tv?'series|anime':'movie|movies')
        .filter(link=>saltCatalogTitleMatches(link.slug,target)||saltCatalogTitleMatches(link.label,target));
      /* Aliases can name another installment (Naruto lists "Naruto: Shippuden"), so a search can match
         several series. Keep the one that is the main title itself; never guess between the rest. */
      if(matches.length>1){
        const main={titles:saltTitleVariants([target.titles[0]])};
        const exact=matches.filter(link=>saltCatalogTitleMatches(link.slug,main)||saltCatalogTitleMatches(link.label,main));
        if(exact.length===1)matches.splice(0,matches.length,exact[0]);
      }
      if(matches.length!==1)continue;

      const candidate=matches[0];
      const page=await saltFetch(candidate.url,{headers:saltHeaders(response.url||search)});
      if(!page.ok)continue;
      const url=page.url||candidate.url;
      if(new URL(url).origin!==new URL(SALT_CONFIG.base).origin)continue;
      if(!new RegExp('^/(?:'+(target.tv?'series|anime':'movie|movies')+')/[^/]+/?$').test(new URL(url).pathname))continue;
      const html=await page.text();
      const heading=html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
      if(heading&&!saltCatalogTitleMatches(heading[1],target))continue;
      return {url,html,slug:new URL(url).pathname.split('/')[2]||candidate.slug};
    } catch(_) {}
  }
  return null;
}
function saltChooseEpisode(links,target,season) {
  const unique=[];
  for(const link of links)if(link&&link.sourceSeason===season&&!unique.some(v=>v.sourceEpisode===link.sourceEpisode))unique.push(link);
  unique.sort((a,b)=>a.sourceEpisode-b.sourceEpisode);
  if(!unique.length)return null;
  // Season-local catalogs start at 1; never shift an omitted episode by its position.
  if(unique[0].sourceEpisode===1)return unique.find(v=>v.sourceEpisode===target.relativeEpisode)||null;
  // Some catalogs encode the franchise absolute episode in the route even when
  // their own season split differs from AniList/AniZip (e.g. Naruto Shippuden
  // S22E42 is route 22x500, while the provider's season 22 starts at 22x480).
  // Prefer that exact mapped absolute episode. If it is absent, a catalog may
  // simply omit early local episodes; accept the exact local coordinate rather
  // than shifting by list position or rejecting a valid later-season route.
  const absolute=target.mappedAbsolute||target.absolute;
  if(Number.isInteger(absolute)&&absolute>0){
    const mapped=unique.find(v=>v.sourceEpisode===absolute);
    if(mapped)return mapped;
  }
  return unique.find(v=>v.sourceEpisode===target.relativeEpisode)||null;
}
function saltEpisodeRouteMatchesCatalog(routeSlug,catalogSlug) {
  const route=saltText(routeSlug).toLowerCase();
  const catalog=saltText(catalogSlug).toLowerCase();
  // Some AnimeSalt franchises use a display-series alias in episode URLs
  // while keeping the shorter canonical catalog slug (e.g. /series/ben-10/
  // contains /episode/ben-10-classic-4x13/). The episode page is checked
  // against its exact parent catalog again before any source is returned.
  return route===catalog||route.startsWith(catalog+'-');
}
function saltEpisode(catalog,target,season) {
  if(!target.tv)return {url:catalog.url,sourceSeason:0,sourceEpisode:0};
  const links=saltPageLinks(catalog.html,catalog.url,'episode').map(v=>{const m=v.slug.match(/^(.*)-(\d+)x(\d+)$/);return m&&saltEpisodeRouteMatchesCatalog(m[1],catalog.slug)?{url:v.url,sourceSeason:Number(m[2]),sourceEpisode:Number(m[3])}:null;}).filter(Boolean);
  return saltChooseEpisode(links,target,season);
}
async function saltFindEpisode(catalog,target,season) {
  if(!target.tv)return saltEpisode(catalog,target,season);
  const choices=[];
  for(const m of catalog.html.matchAll(/<a\b([^>]*)>/gi)) {
    const post=m[1].match(/data-post\s*=\s*["'](\d+)/i),number=m[1].match(/data-season\s*=\s*["'](\d+)/i);
    if(post&&number&&Number(number[1])===season&&!choices.some(c=>c.season===Number(number[1])))choices.push({post:post[1],season:Number(number[1])});
  }
  if(!choices.length)return saltEpisode(catalog,target,season);
  for(const choice of choices) {
    const url=new URL('/wp-admin/admin-ajax.php',catalog.url);
    url.searchParams.set('action','action_select_season');url.searchParams.set('season',String(choice.season));url.searchParams.set('post',choice.post);
    try {
      const response=await saltFetch(url.origin+url.pathname+'?'+url.searchParams.toString(),{headers:saltHeaders(catalog.url)});
      if(!response.ok)continue;
      const result=saltEpisode(Object.assign({},catalog,{html:await response.text()}),target,choice.season);
      if(result)return result;
    }catch(_){}
  }
  return null;
}
function saltAbyssWrapper(url,page) {
  try {
    const wrapper=new URL(url),origin=new URL(page).origin;
    if(wrapper.origin!==origin||!/(?:multi-lang-plyr|player)\.php$/i.test(wrapper.pathname))return null;
    const encoded=wrapper.searchParams.get('data');if(!encoded)return null;
    const raw=saltBase64(encoded.replace(/ /g,'+'));
    const decoded=typeof TextDecoder==='undefined'?raw:new TextDecoder().decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));
    const items=JSON.parse(decoded);if(!Array.isArray(items))return null;
    const safe=items.filter(item=>{try{return typeof item.language==='string'&&/(?:^|\.)(?:abyssplayer\.com|abyss\.to)$/i.test(new URL(saltUrl(item.link,page)).hostname);}catch(_){return false;}});
    if(!safe.length)return null;
    const hindi=safe.find(item=>SALT_LANGUAGE[String(item.language).trim().toLowerCase()]==='hi');
    const ordered=hindi?[hindi,...safe.filter(item=>item!==hindi)]:safe;
    const json=JSON.stringify(ordered),bytes=new TextEncoder().encode(json);let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);
    wrapper.searchParams.set('data',btoa(binary));
    const selected=ordered[0],language=SALT_LANGUAGE[String(selected.language).trim().toLowerCase()]||'und';
    return {url:wrapper.href,validationUrl:saltUrl(selected.link,page),language,label:'Abyss · '+(language==='hi'?'Hindi default':'Site player')+' (opens in browser)',external:true};
  }catch(_){return null;}
}
function saltVerifiedAbyssIdentity(html,target) {
  const match=html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);if(!match)return false;
  const title=saltText(match[1]).replace(/\+/g,' ').replace(/\[[^\]]*\]/g,'').trim();
  if(!target.tv){const name=title.replace(/\.[a-z0-9]{2,4}$/i,'').replace(/[\s._-]+(?:hin|hindi|eng|english|jpn|japanese|dub)$/i,'');return target.titles.some(t=>saltNorm(t)&&saltNorm(t)===saltNorm(name));}
  const ep=title.match(/(?:\bS(\d{1,3})E(\d{1,5})\b|\b(?:episode|ep)\s*[-.:]?\s*(\d{1,5})\b|\b(\d{1,3})x(\d{1,5})\b)/i);
  if(!ep||!saltHostIdentity(html,target))return false;
  if(target.sourceSeason>1&&!ep[1]&&!ep[4])return target.sourceEpisode!==target.relativeEpisode&&Number(ep[3])===target.sourceEpisode;
  return true;
}
// --- Abyss / Hydrax (player.abyssplayer.com) direct MP4 ---
// The player page embeds `const datas = "<base64 JSON>"`; its `media` field is
// AES-256-CTR encrypted (key = ASCII md5hex(user_id:slug:md5_id), counter =
// first 16 key bytes). The decrypted sources list each rendition's size, res_id
// and storage host. Abyss's own native (Safari/no-service-worker) mode plays
// https://<host>/sora/<size>/<token> directly, where token is
// btoa(btoa(AES-CTR('/mp4/<md5_id>/<res_id>/<size>?v=<slug>'))) keyed by md5 of
// the size *number*. The player's md5 library hashes numbers as raw digit values
// (1,3,0,...) rather than ASCII, which is why naive tokens 404. That URL serves a
// plain, byte-range capable video/mp4 that needs the player Referer and must
// not carry an Origin header (the redirect edge 404s on it).
const ABYSS_REFERER='https://player.abyssplayer.com/';
const ABYSS_HOST_RE=/(?:^|\.)(?:abyssplayer\.com|abyss\.to)$/i;
function abyssCrypto() { try { return require('crypto-js'); } catch(_) { return globalThis.CryptoJS||null; } }
function abyssWordArray(C,bytes) { const words=[];for(let i=0;i<bytes.length;i++)words[i>>>2]|=bytes[i]<<(24-(i%4)*8);return C.lib.WordArray.create(words,bytes.length); }
function abyssWordBytes(wa) { const out=new Uint8Array(wa.sigBytes);for(let i=0;i<wa.sigBytes;i++)out[i]=(wa.words[i>>>2]>>>(24-(i%4)*8))&255;return out; }
function abyssMd5(C,value) {
  // Mirrors the player's md5 package: strings hash as UTF-8, numbers as digit values.
  if(typeof value==='number')return C.MD5(abyssWordArray(C,String(value).split('').map(Number))).toString();
  return C.MD5(String(value)).toString();
}
function abyssCtr(C,keySource,bytes) {
  const keyHex=abyssMd5(C,keySource),keyBytes=Array.from(keyHex,ch=>ch.charCodeAt(0));
  const counter=keyBytes.slice(0,16),blocks=Math.ceil(bytes.length/16),stream=[];
  for(let b=0;b<blocks;b++){stream.push(...counter);for(let i=15;i>=0;i--){counter[i]=(counter[i]+1)&255;if(counter[i])break;}}
  const key=abyssWordArray(C,keyBytes);
  const keystream=abyssWordBytes(C.AES.encrypt(abyssWordArray(C,stream),key,{mode:C.mode.ECB,padding:C.pad.NoPadding}).ciphertext);
  const out=new Uint8Array(bytes.length);for(let i=0;i<bytes.length;i++)out[i]=bytes[i]^keystream[i];return out;
}
function abyssLatin1(bytes) { let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode.apply(null,Array.from(bytes.subarray(i,i+8192)));return s; }
function abyssUtf8(bytes) { if(typeof TextDecoder!=='undefined')return new TextDecoder().decode(bytes);return decodeURIComponent(escape(abyssLatin1(bytes))); }
function abyssBtoa(s) { return btoa(s).replace(/=+$/,''); }
function abyssPlayerData(html) {
  const C=abyssCrypto();if(!C)return null;
  const match=String(html).match(/(?:const|let|var)\s+datas\s*=\s*["']([A-Za-z0-9+/=_-]+)["']/);if(!match)return null;
  const data=JSON.parse(saltBase64(match[1]));
  if(typeof data.media==='string'){
    const raw=Uint8Array.from(data.media,ch=>ch.charCodeAt(0)&255);
    data.media=JSON.parse(abyssUtf8(abyssCtr(C,data.user_id+':'+data.slug+':'+data.md5_id,raw)));
  }
  return data;
}
function abyssSoraUrl(C,data,source,host) {
  const path='/mp4/'+data.md5_id+'/'+source.res_id+'/'+source.size+'?v='+data.slug;
  return 'https://'+host+'/sora/'+source.size+'/'+abyssBtoa(abyssBtoa(abyssLatin1(abyssCtr(C,source.size,Array.from(new TextEncoder().encode(path))))));
}
async function abyssDirectStreams(html,target,embed) {
  try {
    if(!saltVerifiedAbyssIdentity(html,target))return [];
    const C=abyssCrypto(),data=abyssPlayerData(html),mp4=data&&data.media&&data.media.mp4;
    if(!C||!mp4||!Array.isArray(mp4.sources)||!Array.isArray(mp4.domains)||!data.md5_id||!data.slug)return [];
    const usable=mp4.sources.filter(s=>s&&Number(s.size)>0&&s.res_id!=null&&s.label);
    // Some uploads list an AV1 encode twice (once mislabelled h264, same size), so
    // treat any size that also appears as AV1 as AV1 and prefer real H.264 files.
    const av1Sizes=usable.filter(s=>String(s.codec).toLowerCase()==='av1').map(s=>Number(s.size));
    const h264=usable.filter(s=>String(s.codec||'h264').toLowerCase()==='h264'&&!av1Sizes.includes(Number(s.size))),pool=h264.length?h264:usable;
    const byLabel={};
    for(const s of pool){const prev=byLabel[s.label];if(!prev||(!!s.status>!!prev.status)||(!!s.status===!!prev.status&&Number(s.size)>Number(prev.size)))byLabel[s.label]=s;}
    const height=label=>parseInt(String(label).replace(/\D/g,''),10)||0;
    let picks=Object.values(byLabel).sort((a,b)=>height(b.label)-height(a.label));
    // Every Abyss link is a single-audio file; keep all renditions for the Hindi
    // default and only the best one for the other dubs.
    picks=embed.language==='hi'?picks.filter(s=>height(s.label)>=480).slice(0,3):picks.slice(0,1);
    const headers={Referer:ABYSS_REFERER,'User-Agent':SALT_UA};
    const results=await Promise.all(picks.map(async source=>{
      const host=mp4.domains.find(d=>String(d).includes(source.sub))||mp4.domains[Number(source.size)%mp4.domains.length];if(!host)return null;
      const url=abyssSoraUrl(C,data,{size:Number(source.size),res_id:source.res_id},host);
      // Busy hosts 302 to a rotating trycloudflare.com edge that also checks the
      // Referer (and 404s when an Origin header is present), so follow it by hand.
      // Those edges are occasionally slow; one retry picks a fresh edge.
      const rangeHeaders=Object.assign({},headers,{Range:'bytes=0-15'});
      let playable=false;
      for(let attempt=0;attempt<2&&!playable;attempt++){
        try {
          let probe=await saltFetch(url,{headers:rangeHeaders,redirect:'manual',timeoutMs:8000});
          for(let hop=0;hop<3&&probe.status>=300&&probe.status<400;hop++){
            const next=probe.headers.get('location');if(!next)break;
            probe=await saltFetch(new URL(next,url).href,{headers:rangeHeaders,redirect:'manual',timeoutMs:8000});
          }
          playable=(probe.status===206||probe.status===200)&&/^video\//i.test(probe.headers.get('content-type')||'');
        }catch(_){}
      }
      if(!playable)return null;
      const language=SALT_LANGUAGE_LABEL[embed.language]||'Audio';
      return {url,type:'mp4',quality:source.label,language:embed.language,label:'Abyss · '+language+' · '+source.label,headers,subtitles:[],abyssDirect:true};
    }));
    return results.filter(Boolean);
  }catch(_){return [];}
}
function saltEmbeds(html,page) {
  const out=[];
  const audioFor=url=>{const path=new URL(url).pathname.toLowerCase();return /\/(?:dub)(?:\/|$)/.test(path)?'en':/\/(?:sub)(?:\/|$)/.test(path)?'ja':'und';};
  // ToroFilm's current wrapper moved to public/plyr/player.php. Keep every audio entry.
  for(const m of html.matchAll(/(?:multi-lang-plyr|(?:public\/plyr\/)?player)\.php\?data=([^"'\s<>]+)/gi)){try{const items=JSON.parse(saltBase64(decodeURIComponent(saltText(m[1]).split('&')[0])));if(!Array.isArray(items))continue;for(const item of items){const url=saltUrl(item.link,page);if(url)out.push({url,language:SALT_LANGUAGE[String(item.language||'').trim().toLowerCase()]||'und',label:(/abyss/i.test(new URL(url).hostname)?'Abyss':'Server')+' · '+(item.language||'Unknown audio')});}}catch(_) {}}
  for(const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)){const src=m[1].match(/data-src\s*=\s*["']([^"']+)/i);if(src){const url=saltUrl(src[1],page);if(url)out.push({url,language:'und',label:saltText(m[2])||'Server'});}}
  for(const m of html.matchAll(/<iframe\b[^>]*\b(?:data-src|src)\s*=\s*["']([^"']+)/gi)){const url=saltUrl(m[1],page);if(!url)continue;if(/(?:multi-lang-plyr|player)\.php\?data=/i.test(url)){const wrapper=saltAbyssWrapper(url,page);if(wrapper)out.push(wrapper);continue;}out.push({url,language:audioFor(url),label:/as-cdn|ravok/i.test(new URL(url).hostname)?'MyStream':/megaplay\./i.test(new URL(url).hostname)?'MegaPlay · '+(audioFor(url)==='en'?'DUB':audioFor(url)==='ja'?'SUB':'Auto'):new URL(url).hostname});}
  return out.filter((v,i,list)=>list.findIndex(x=>x.url===v.url&&x.language===v.language)===i);
}
async function saltMedia(url,headers) {
  try {
    if(/\.mp4(?:[?#]|$)/i.test(url)){const r=await saltFetch(url,{method:'HEAD',headers});return r.ok&&/^video\//i.test(r.headers.get('content-type')||'')?{url:r.url||url,type:'mp4',quality:'Auto'}:null;}
    const r=await saltFetch(url,{headers});if(!r.ok)return null;const mime=r.headers.get('content-type')||'';
    if(/^video\//i.test(mime))return {url:r.url||url,type:'mp4',quality:'Auto'};
    const body=(await r.text()).trim();
    if(body.startsWith('#EXTM3U'))return {url:r.url||url,type:'m3u8',quality:'Auto'};
    if(/<MPD\b/.test(body)&&!/<ContentProtection\b/.test(body))return {url:r.url||url,type:'mpd',quality:'Auto'};
  }catch(_) {}return null;
}
async function saltResolve(embed,target,page,depth,seen) {
  if(depth>3||seen[embed.url])return [];seen[embed.url]=true;
  const host=new URL(embed.url).hostname;
  if(embed.external) {
    try {
      const player=await saltFetch(embed.validationUrl,{headers:saltHeaders(embed.url),timeoutMs:10000});
      if(!player.ok||!/(?:^|\.)(?:abyssplayer\.com|abyss\.to)$/i.test(new URL(player.url||embed.validationUrl).hostname)||!saltVerifiedAbyssIdentity(await player.text(),target))return [];
      const wrapper=await saltFetch(embed.url,{headers:saltHeaders(page),timeoutMs:10000});
      if(!wrapper.ok||new URL(wrapper.url||embed.url).origin!==new URL(page).origin)return [];
      const wrapperHtml=await wrapper.text();if(!/<iframe\b/i.test(wrapperHtml)||!wrapperHtml.includes(new URL(embed.validationUrl).hostname))return [];
      return [{url:embed.url,type:'external',quality:'Site player',language:embed.language,label:embed.label,headers:{},subtitles:[]}];
    }catch(_){return [];}
  }
  // Abyss player pages resolve to their native-mode /sora/ MP4 (abyssDirectStreams);
  // the browser wrapper above is kept only as a fallback when that fails.
  const headers=saltHeaders(page);
  if(/\.(?:m3u8|mpd|mp4)(?:[?#]|$)/i.test(embed.url)){const direct=await saltMedia(embed.url,headers);return direct?[Object.assign(direct,{language:embed.language,label:embed.label,headers,subtitles:[]})]:[];}
  try {
    const r=await saltFetch(embed.url,{headers});if(!r.ok)return [];const actual=r.url||embed.url,html=await r.text();if(!saltHostIdentity(html,target))return [];
    if(ABYSS_HOST_RE.test(new URL(actual).hostname))return abyssDirectStreams(html,target,embed);
    if(/filesforever\.link$/.test(host)){
      const sid=html.match(/const sid\s*=\s*["']([^"']+)/);if(!sid)return [];
      const endpoint=new URL('/embedhelper2.php',actual).toString();
      const api=await saltFetch(endpoint,{method:'POST',headers:Object.assign(saltHeaders(actual),{'Content-Type':'application/x-www-form-urlencoded'}),body:'sid='+encodeURIComponent(sid[1])+'&UserFavSite=&currentDomain='+encodeURIComponent(JSON.stringify([new URL(page).hostname,new URL(actual).hostname]))});
      if(!api.ok)return [];const j=await api.json();if(j.domain_blocked||!j.sources||!j.mresult)return [];
      const ids=JSON.parse(saltBase64(j.mresult)),results=[];
      for(const key of Object.keys(j.sources)){const src=j.sources[key];if(!ids[key]||!src.siteUrl)continue;const url=saltUrl(src.siteUrl+ids[key]+(src.embed_suffix||''),actual);if(url)results.push(...await saltResolve({url,language:embed.language,label:embed.label+' / '+(src.friendlyName||key)},target,actual,depth+1,seen));}return results;
    }
    const myStream=await saltMyStream(html,actual,page,target,embed);if(myStream!==null)return myStream;
    const mega=await saltMegaSource(actual,html,embed);if(mega!==null)return mega;
    let content=saltUnpack(html);
    // Byse's public details identify the upload independently of the source site's label.
    if(/byse[^.]*\.com$/.test(new URL(actual).hostname)&&/\/e\/([^/]+)$/.test(new URL(actual).pathname)){
      const code=new URL(actual).pathname.split('/').pop(),detail=await saltFetch(new URL('/api/videos/'+code+'/embed/details',actual).toString(),{headers:saltHeaders(actual)});
      if(!detail.ok)return [];const j=await detail.json();if(j.title&&!saltHostIdentity('<title>'+j.title+'</title>',target))return [];
      if(j.embed_frame_url)return saltResolve({url:saltUrl(j.embed_frame_url,actual),language:embed.language,label:embed.label},target,actual,depth+1,seen);
    }
    const sourceUrls=[];
    for(const m of content.matchAll(/(?:file|src|hls|hlsUrl|video_url)\s*[:=]\s*["']((?:\\.|[^"'\\])+)["']/gi)){const url=saltUrl(saltLiteral(m[1]),actual);if(url&&/\.(?:m3u8|mp4|mpd)(?:[?#]|$)/i.test(url)&&!sourceUrls.includes(url))sourceUrls.push(url);}
    for(const m of content.matchAll(/<source\b[^>]*\bsrc\s*=\s*["']([^"']+)/gi)){const url=saltUrl(m[1],actual);if(url&&!sourceUrls.includes(url))sourceUrls.push(url);}
    const mediaHeaders=saltHeaders(actual),subtitles=[];
    for(const m of content.matchAll(/file\s*:\s*["']([^"']+\.vtt(?:\?[^"']*)?)["'][\s\S]{0,180}?label\s*:\s*["']([^"']+)/gi)){const url=saltUrl(m[1],actual);if(url)subtitles.push({url,name:saltText(m[2]),language:SALT_LANGUAGE[m[2].toLowerCase()]||'und',headers:mediaHeaders});}
    const results=[];for(const url of sourceUrls){const media=await saltMedia(url,mediaHeaders);if(media)results.push(Object.assign(media,{language:embed.language,label:embed.label,headers:mediaHeaders,subtitles}));}
    if(!results.length){for(const m of html.matchAll(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)/gi)){const url=saltUrl(m[1],actual);if(url)results.push(...await saltResolve({url,language:embed.language,label:embed.label},target,actual,depth+1,seen));}}
    return results;
  }catch(_) {return [];}
}
async function saltMegaSource(actual,html,embed) {
  if(!/megaplay\./i.test(new URL(actual).hostname)||!/\/stream\/s-2\/\d+\/(?:sub|dub)(?:\/|\?|$)/i.test(new URL(actual).pathname+new URL(actual).search))return null;
  try {
    const origin=new URL(actual).origin;
    const fileId=(html.match(/data-id=["']([^"']+)/i)||[])[1];
    const clientPath=(html.match(/<script\b[^>]*src=["']([^"']*newclient[^"']+)/i)||[])[1];
    if(!fileId||!clientPath)return [];
    const clientResponse=await saltFetch(new URL(clientPath,origin).href,{headers:{Referer:actual,Accept:'*/*'}});
    if(!clientResponse.ok)return [];
    const client=await clientResponse.text();
    const keyText=(client.match(/trustAesKey[^\n]+?\],"([^"]+)"/)||[])[1];
    const ivText=(client.match(/trustAesIv[^\n]+?\],"([^"]+)"/)||[])[1];
    const route=(client.match(/["'](stream\/getSourcesNew)["']/)||[])[1];
    if(!keyText||!ivText||!route||!globalThis.crypto?.subtle||typeof TextEncoder==='undefined'||typeof TextDecoder==='undefined')return [];
    const response=await saltFetch(origin+'/'+route+'?id='+encodeURIComponent(fileId)+'&id='+encodeURIComponent(fileId),{headers:{Referer:actual,'X-Requested-With':'XMLHttpRequest'}});
    if(!response.ok)return [];
    const data=await response.json();
    let source=data.sources?.file;
    if(!source&&data.enc){
      const keyBytes=new Uint8Array(32),ivBytes=new Uint8Array(16);
      keyBytes.set(new TextEncoder().encode(keyText).subarray(0,32));ivBytes.set(new TextEncoder().encode(ivText).subarray(0,16));
      const key=await crypto.subtle.importKey('raw',keyBytes,{name:'AES-CBC'},false,['decrypt']);
      const raw=saltBase64(String(data.enc).replace(/-/g,'+').replace(/_/g,'/'));
      const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
      const decoded=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-CBC',iv:ivBytes},key,bytes)));
      source=decoded.file||decoded.url;
    }
    const url=saltUrl(source,actual);if(!url)return [];
    const headers={'Referer':origin+'/','Origin':origin,'User-Agent':SALT_UA};
    const media=await saltMedia(url,headers);if(!media||media.type!=='m3u8')return [];
    const master=await saltFetch(media.url,{headers});if(!master.ok)return [];
    const masterBody=(await master.text()).trim();if(!masterBody.startsWith('#EXTM3U')||!await saltValidateHls(master.url||media.url,headers,masterBody))return [];
    const subtitles=(data.tracks||[]).filter(track=>(track.kind==='captions'||track.kind==='subtitles')&&track.file).map(track=>({url:saltUrl(track.file,actual),name:track.label||'Subtitles',language:/^english/i.test(track.label||'')?'en':'und',headers})).filter(track=>track.url);
    return [Object.assign(media,{url:master.url||media.url,language:embed.language,label:embed.label,headers,subtitles})];
  }catch(_){return [];}
}
/* Some player hosts take ~18 s to prepare a video the first time it is asked for. Once one server has
   links, give the rest a short grace and return instead of waiting on the slowest (it used to miss
   the app's time limit and only show up after a refresh). */
function saltSettle(promises,graceMs=4000,capMs=14000) {
  return new Promise(resolve=>{
    const results=promises.map(()=>[]);let pending=promises.length,graceTimer=null,done=false;
    const finish=()=>{if(done)return;done=true;clearTimeout(capTimer);if(graceTimer)clearTimeout(graceTimer);resolve(results.slice());};
    const capTimer=setTimeout(finish,capMs);
    if(!pending)return finish();
    promises.forEach((p,i)=>Promise.resolve(p).then(v=>{results[i]=Array.isArray(v)?v:[];},()=>{}).then(()=>{
      pending--;if(!pending)return finish();
      if(!graceTimer&&results[i].length)graceTimer=setTimeout(finish,graceMs);
    }));
  });
}
async function getStreams(id,mediaType='tv',season=1,episode=1) {
  try {const target=await saltMetadata(id,mediaType,episode);if(!target)return [];target.requestedSeason=Math.max(1,parseInt(season,10)||1);target.requestedEpisode=Math.max(1,parseInt(episode,10)||1);const catalog=await saltCatalog(target);if(!catalog)return [];target.catalogSlug=catalog.slug;const ep=await saltFindEpisode(catalog,target,target.requestedSeason);if(!ep)return [];Object.assign(target,ep);const r=await saltFetch(ep.url,{headers:saltHeaders(catalog.url)});if(!r.ok)return [];const actual=r.url||ep.url;if(new URL(actual).pathname.replace(/\/$/,'')!==new URL(ep.url).pathname.replace(/\/$/,''))return [];const html=await r.text();if(target.tv&&!saltPageLinks(html,actual,'series|anime').some(v=>saltNorm(v.slug)===saltNorm(catalog.slug)))return [];const embeds=saltEmbeds(html,actual),settled=await saltSettle(embeds.map(v=>saltResolve(v,target,actual,0,{}).catch(()=>[]))),out=[];const resolved=settled.flat(),abyssDirect=resolved.some(v=>v.abyssDirect);for(const src of resolved){if(abyssDirect&&src.type==='external')continue;if(out.some(v=>v.url===src.url&&v.language===src.language))continue;const audio=/multi-audio/i.test(src.label)?'Multi-Audio':src.language==='ja'?'SUB':src.language==='en'?'DUB':src.language==='und'?'Audio unspecified':src.language.toUpperCase();out.push({name:SALT_CONFIG.name+' | '+src.label+' ['+audio+']',title:target.titles[0]+(target.tv?' · S'+target.requestedSeason+' E'+target.requestedEpisode:''),url:src.url,type:src.type,quality:src.quality,language:src.language,provider:SALT_CONFIG.name,headers:src.headers,subtitles:src.subtitles});}return out;
  }catch(error){console.error('['+SALT_CONFIG.name+'] '+(error&&error.message||error));return [];}
}
module.exports={getStreams};globalThis.getStreams=getStreams;

async function saltValidateHls(url,headers,initialBody) {
  async function inspect(playlistUrl,suppliedBody,depth) {
    if(depth>4)return false;
    try {
      const response=suppliedBody==null?await saltFetch(playlistUrl,{headers,timeoutMs:10000}):null;
      if(response&&!response.ok)return false;
      const base=response&&response.url||playlistUrl;
      const body=(suppliedBody==null?await response.text():suppliedBody).trim();
      if(!body.startsWith('#EXTM3U'))return false;
      const lines=body.split(/\r?\n/).map(l=>l.trim()),variants=[];
      for(let i=0;i<lines.length;i++)if(lines[i].startsWith('#EXT-X-STREAM-INF:')) {
        const uri=lines.slice(i+1).find(l=>l&&!l.startsWith('#'));
        const size=/RESOLUTION=(\d+)x(\d+)/i.exec(lines[i]),bandwidth=/(?:^|,)BANDWIDTH=(\d+)/i.exec(lines[i].slice(18));
        if(uri)variants.push({uri,area:size?Number(size[1])*Number(size[2]):0,bandwidth:Number(bandwidth&&bandwidth[1])||0});
      }
      if(variants.length) {
        variants.sort((a,b)=>b.area-a.area||b.bandwidth-a.bandwidth);
        // CDN renditions fail independently. Check each candidate in order so
        // one failed rendition does not discard the whole master playlist.
        for(const variant of variants.slice(0,4))if(await inspect(new URL(variant.uri,base).href,null,depth+1))return true;
        return false;
      }
      const segments=lines.filter(l=>l&&!l.startsWith('#')).slice(0,2);
      if(!segments.length)return false;
      for(const uri of segments) {
        try {
          let segment=await saltFetch(new URL(uri,base).href,{headers:Object.assign({},headers,{Range:'bytes=0-1023'}),timeoutMs:10000});
          if(segment.status===400||segment.status===405||segment.status===416)
            segment=await saltFetch(new URL(uri,base).href,{headers,timeoutMs:10000});
          if(segment.ok&&!/text\/html|application\/json/i.test(segment.headers.get('content-type')||''))return true;
        }catch(_){}
      }
      return false;
    }catch(_){return false;}
  }
  return inspect(url,initialBody,0);
}
function saltHlsAudioTracks(playlist) {
  const tracks=[];
  for(const match of String(playlist||'').matchAll(/^#EXT-X-MEDIA:(.*)$/gim)) {
    const attrs=match[1],read=key=>{const found=attrs.match(new RegExp('(?:^|,)'+key+'="([^"]*)"','i'))||attrs.match(new RegExp('(?:^|,)'+key+'=([^,]*)','i'));return found&&found[1]?found[1].trim():'';};
    if(read('TYPE').toUpperCase()!=='AUDIO')continue;
    const name=read('NAME'),rawLanguage=read('LANGUAGE'),code=value=>SALT_LANGUAGE[value.toLowerCase().split(/[-_]/)[0]],language=code(rawLanguage)||code(name)||'und';
    const label=SALT_LANGUAGE_LABEL[language]||name||rawLanguage;
    if(label&&!tracks.some(track=>track.language===language&&track.label.toLowerCase()===label.toLowerCase()))tracks.push({language,label});
  }
  return tracks;
}
async function saltMyStream(html,actual,page,target,embed) {
  const content=saltUnpack(html);
  const match=content.match(/(?:VPlayer|FirePlayer)\(\s*["']([a-z0-9]+)["']\s*,\s*(\{[\s\S]*?\})\s*,\s*(?:true|false)/i);
  if(!match)return null;
  let config;try{config=JSON.parse(match[2]);}catch(_){return [];}
  if(!config.title||!saltHostIdentity('<title>'+config.title+'</title>',target))return [];
  const endpoint=new URL('/player/index.php?data='+encodeURIComponent(match[1])+'&do=getVideo',actual).href;
  const headers=Object.assign(saltHeaders(actual),{'Content-Type':'application/x-www-form-urlencoded','X-Requested-With':'XMLHttpRequest'});
  const r=await saltFetch(endpoint,{method:'POST',headers,body:'hash='+encodeURIComponent(match[1])+'&r='+encodeURIComponent(page)});
  if(!r.ok)return [];const data=await r.json(),url=saltUrl(data.securedLink||data.videoSource,actual);if(!url)return [];
  const mediaHeaders=saltHeaders(actual),master=await saltFetch(url,{headers:mediaHeaders});if(!master.ok)return [];
  const masterBody=(await master.text()).trim();if(!masterBody.startsWith('#EXTM3U'))return [];
  const media={url:master.url||url,type:'m3u8',quality:'Auto'};
  if(!await saltValidateHls(media.url,mediaHeaders,masterBody))return [];
  const subtitles=[];
  for(const track of config.tracks||[])if(track.kind==='captions'&&track.file){
    const trackUrl=saltUrl(track.file,actual);if(!trackUrl)continue;
    const sr=await saltFetch(trackUrl,{headers:mediaHeaders});
    if(sr.ok&&(await sr.text()).trimStart().startsWith('WEBVTT'))subtitles.push({url:trackUrl,name:track.label||track.language||'Subtitles',language:SALT_LANGUAGE[String(track.label||'').toLowerCase()]||track.language||'und',headers:mediaHeaders});
  }
  let language=embed.language,label=embed.label;
  if(media.type==='m3u8'){
    const tracks=saltHlsAudioTracks(masterBody),server=/FirePlayer\(/i.test(content)?'FirePlayer':'MyStream';
    // Keep the full multi-audio label while exposing Hindi as the preferred track when present.
    if(tracks.length>1){language=tracks.some(track=>track.language==='hi')?'hi':'und';label=server+' · Multi-Audio ('+tracks.map(track=>track.label).join(', ')+')';}
    else if(tracks.length===1){language=tracks[0].language;label=server+' · '+tracks[0].label;}
  }
  return [Object.assign(media,{language,label,headers:mediaHeaders,subtitles})];
}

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
