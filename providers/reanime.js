// Decode the public FlixCloud player metadata and its base64/XOR HLS transport.
// Does not evaluate site scripts. The restricted byte routine supports the host's
// published three small i32 functions, allowing it to run in Morrow without WASM.
function fcLiteral(text, start) {
  let p=start;
  function ws(){while (/\s/.test(text[p]||'')&&p<text.length)p++;}
  function value(depth){
    if(depth>40)throw new Error('Metadata nesting');ws();const c=text[p];
    if(c==='"') {const begin=p++;let escaped=false;while(p<text.length){const x=text[p++];if(escaped)escaped=false;else if(x==='\\')escaped=true;else if(x==='"')return JSON.parse(text.slice(begin,p));}throw new Error('Metadata string');}
    if(c==='{'){p++;const o={};ws();while(text[p]!=='}'){let key;if(text[p]==='"')key=value(depth+1);else{const m=/^[A-Za-z_$][\w$]*/.exec(text.slice(p));if(!m)throw new Error('Metadata key');key=m[0];p+=key.length;}ws();if(text[p++]!==':')throw new Error('Metadata colon');if(key==='__proto__'||key==='constructor'||key==='prototype')throw new Error('Metadata key');o[key]=value(depth+1);ws();if(text[p]===','){p++;ws();}else if(text[p]!=='}')throw new Error('Metadata comma');}p++;return o;}
    if(c==='['){p++;const a=[];ws();while(text[p]!==']'){a.push(value(depth+1));ws();if(text[p]===','){p++;ws();}else if(text[p]!==']')throw new Error('Metadata array');}p++;return a;}
    const m=/^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(p));if(!m)throw new Error('Metadata literal');p+=m[0].length;return JSON.parse(m[0]);
  }
  return value(0);
}
function fcBytes(s){const raw=atob(s),a=new Uint8Array(raw.length);for(let i=0;i<a.length;i++)a[i]=raw.charCodeAt(i);return a;}
function fcBase64(a){let s='';for(let i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);return btoa(s);}
function fcRoutine(payload){
  const bytes=fcBytes(payload);if(bytes.length>4096||bytes[0]!==0||bytes[1]!==97||bytes[2]!==115||bytes[3]!==109)throw new Error('Unknown player routine');
  let p=8;const memory=new Uint8Array(65536),funcs=[],exports={};
  function leb(signed){let out=0,shift=0,b;do{if(shift>35||p>=bytes.length)throw new Error('Routine integer');b=bytes[p++];out|=(b&127)<<shift;shift+=7;}while(b&128);if(signed&&shift<32&&(b&64))out|=(-1)<<shift;return out;}
  function name(){const n=leb();let s='';for(let i=0;i<n;i++)s+=String.fromCharCode(bytes[p++]);return s;}
  while(p<bytes.length){const section=bytes[p++],length=leb(),end=p+length;if(end>bytes.length)throw new Error('Routine section');
    if(section===7){const count=leb();for(let i=0;i<count;i++){const n=name(),kind=bytes[p++],index=leb();if(kind===0)exports[n]=index;}}
    else if(section===10){const count=leb();if(count!==3)throw new Error('Routine functions');for(let i=0;i<count;i++){const bodyLength=leb(),bodyEnd=p+bodyLength,groups=leb();let locals=0;for(let j=0;j<groups;j++){locals+=leb();if(bytes[p++]!==127)throw new Error('Routine local type');}const code=[],blocks=[];while(p<bodyEnd){const op=bytes[p++],item={op};
      if([32,33,35,36,12,13].includes(op))item.a=leb();
      else if(op===65)item.a=leb(true);
      else if(op===45||op===58){item.a=leb();item.b=leb();}
      else if(op===2||op===3){if(bytes[p++]!==64)throw new Error('Routine block type');blocks.push(code.length);}
      else if(op===11){if(blocks.length){const begin=blocks.pop();code[begin].end=code.length;}}
      else if(![106,107,108,113,114,115,116,117,118,79].includes(op))throw new Error('Routine opcode '+op);
      code.push(item);
    }if(blocks.length)throw new Error('Routine blocks');funcs.push({locals,code});}}
    else if(section===11){const count=leb();for(let i=0;i<count;i++){if(leb()!==0||bytes[p++]!==65)throw new Error('Routine data');const offset=leb(true);if(bytes[p++]!==11)throw new Error('Routine data offset');const n=leb();if(offset<0||offset+n>memory.length)throw new Error('Routine memory');memory.set(bytes.slice(p,p+n),offset);p+=n;}}
    p=end;
  }
  let seed=0;
  function run(n,args){const f=funcs[exports[n]];if(!f)throw new Error('Missing routine export');const locals=args.concat(Array(f.locals).fill(0)),stack=[],control=[];let pc=0,steps=0;
    const pop=()=>{if(!stack.length)throw new Error('Routine stack');return stack.pop()|0;};
    while(pc<f.code.length){if(++steps>25000)throw new Error('Routine instruction limit');const x=f.code[pc];
      if(x.op===2||x.op===3)control.push({start:pc,end:x.end,loop:x.op===3});
      else if(x.op===11){if(control.length&&control[control.length-1].end===pc)control.pop();}
      else if(x.op===12||x.op===13){const branch=x.op===12||pop()!==0;if(branch){const idx=control.length-1-x.a,label=control[idx];if(!label)throw new Error('Routine branch');control.length=idx+(label.loop?1:0);pc=label.loop?label.start+1:label.end+1;continue;}}
      else if(x.op===32)stack.push(locals[x.a]);else if(x.op===33)locals[x.a]=pop();
      else if(x.op===35){if(x.a!==0)throw new Error('Routine global');stack.push(seed);}else if(x.op===36){if(x.a!==0)throw new Error('Routine global');seed=pop();}
      else if(x.op===65)stack.push(x.a);
      else if(x.op===45){const a=(pop()>>>0)+x.b;if(a>=memory.length)throw new Error('Routine load');stack.push(memory[a]);}
      else if(x.op===58){const v=pop(),a=(pop()>>>0)+x.b;if(a>=memory.length)throw new Error('Routine store');memory[a]=v&255;}
      else {const b=pop(),a=pop();if(x.op===106)stack.push((a+b)|0);else if(x.op===107)stack.push((a-b)|0);else if(x.op===108)stack.push(Math.imul(a,b));else if(x.op===113)stack.push(a&b);else if(x.op===114)stack.push(a|b);else if(x.op===115)stack.push(a^b);else if(x.op===116)stack.push(a<<(b&31));else if(x.op===117)stack.push(a>>(b&31));else if(x.op===118)stack.push(a>>>(b&31));else if(x.op===79)stack.push((a>>>0)>=(b>>>0)?1:0);}
      pc++;
    }return stack.length?pop():0;
  }
  return {mix(a,b,c,s){if(a.length!==32||b.length!==32||c.length!==32)throw new Error('Routine key size');memory.set(a,1000);memory.set(b,1032);memory.set(c,1064);run('_s',[s]);run('_r',[1000,1032,1064,1096,32]);return memory.slice(1096,1128);},playlistKey(){const offset=run('_c',[]);if(offset<0||offset+32>memory.length)throw new Error('Routine playlist key');return memory.slice(offset,offset+32);}};
}
async function fcSha(s){const a=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));return Array.from(a).map(b=>b.toString(16).padStart(2,'0')).join('');}
async function fcExtract(embed, referer){
  const origin=new URL(embed).origin;
  if(!/^https:\/\/flixcloud\.cc$/.test(origin))return null;
  const headers={Referer:referer||origin+'/',Origin:origin};
  const response=await fetch(embed,{headers});if(!response.ok)return null;const html=await response.text();
  const marker=/data:\s*\[null,null,\{type:"data",data:/.exec(html);if(!marker)return null;
  const data=fcLiteral(html,marker.index+marker[0].length);
  if(!data.obfuscation_seed||!data.obfuscated_crypto_data||!data.w_payload||data.isLive)return null;
  const seed=data.obfuscation_seed;let digest=seed;for(let i=0;i<3;i++)digest=await fcSha(digest+i);let second=digest;for(let i=0;i<3;i++)second=await fcSha(second+i);
  const obj=data.obfuscated_crypto_data['cd_'+digest.slice(24,32)]['ad_'+digest.slice(32,40)][0]['od_'+digest.slice(40,48)];
  const token=data[digest.slice(48,64)+'_'+digest.slice(56,64)];if(!token||!obj)return null;
  const tokenResponse=await fetch(origin+'/api/m3u8/'+encodeURIComponent(token),{headers:{Referer:embed,Origin:origin}});if(!tokenResponse.ok)return null;
  const tokens=await tokenResponse.json(),encrypted=tokens[(await fcSha(token+'vid')).slice(0,10)],fragment=tokens[(await fcSha(token+'key')).slice(0,10)];if(!encrypted||!fragment)return null;
  const routine=fcRoutine(data.w_payload),raw=routine.mix(fcBytes(obj['kf_'+digest.slice(8,16)]),fcBytes(data[second.slice(0,16)+'_'+second.slice(16,24)]),fcBytes(fragment),parseInt(seed.slice(0,8),16));
  const pb=await crypto.subtle.importKey('raw',raw,{name:'PBKDF2'},false,['deriveBits']);
  const derived=new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(seed),iterations:1000,hash:'SHA-256'},pb,256));
  for(let i=0;i<32;i++)derived[i]^=seed.charCodeAt(i%seed.length);
  const hashed=await crypto.subtle.digest('SHA-256',derived),key=await crypto.subtle.importKey('raw',hashed,{name:'AES-CBC'},false,['decrypt']);
  const url=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-CBC',iv:fcBytes(obj['ivf_'+digest.slice(16,24)])},key,fcBytes(encrypted)));
  // v=1 hosts embed the video id in the path; v=2 (_v8) hosts use an opaque per-session path segment.
  if(!/^https:\/\//.test(url))return null;
  if(!url.includes('.m3u8')||!(url.includes('/'+data.video_id+'/')||/\/_v\d+\/[\w-]{16,}\/master\.m3u8(?:[?#]|$)/.test(url)))return null;
  const xor=routine.playlistKey(),mediaHeaders={Referer:origin+'/',Origin:origin};
  const media=await fetch(url,{headers:mediaHeaders});if(!media.ok)return null;let playlist=await media.text();
  if(!playlist.trimStart().startsWith('#EXTM3U')){const bytes=fcBytes(playlist.trim());for(let i=0;i<bytes.length;i++)bytes[i]^=xor[i%32];playlist=new TextDecoder().decode(bytes);}
  if(!playlist.trimStart().startsWith('#EXTM3U'))return null;
  mediaHeaders['X-Morrow-Playlist-Xor']=fcBase64(xor);
  return {url,headers:mediaHeaders,subtitles:(data.subtitles||[]).filter(s=>s.url&&!/^(?:sup|pgs)$/i.test(s.format||'')).map(s=>({url:s.url,name:s.language||'Subtitle',language:/^english/i.test(s.language||'')?'en':'und',headers:{Referer:origin+'/'}})),audioType:data.audio_type,videoTitle:data.video_title,playlist};
}

// Genuine Re:Anime catalog and current FlixCloud hosts. Media context supplies anime-relative episodes.
// reanime.to now 301s to reanime.cz (Dec 2026).
const RE_ROOT='https://reanime.cz';
// Latin titles only: native (Japanese) titles normalize down to their Latin fragments
// ("NARUTO -ナルト- 疾風伝" -> "naruto"), which made every Naruto spin-off an exact match.
function reTitles(t){return [t&&t.english,t&&t.romaji].filter(Boolean);}
function reNorm(s){return String(s||'').replace(/^\s*(?:\[[^\]]+\]\s*)+/,'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
async function reJson(url){const r=await fetch(url,{headers:{Referer:RE_ROOT+'/',Accept:'application/json'}});if(!r.ok)throw new Error('ReAnime HTTP '+r.status);return r.json();}
async function getStreams(id,mediaType='tv',season=1,episode=1){
  try{
    const context=globalThis.MORROW_MEDIA_CONTEXT||{};
    if(!context.anilistId&&Number(season)>1)return [];
    let aliases=[context.animeTitle].filter(Boolean);
    if(!aliases.length){const lookup=String(id).replace(/^tmdb:/,'');if(!/^\d+$/.test(lookup)||!globalThis.TMDB_API_KEY)return [];const meta=await reJson('https://api.themoviedb.org/3/'+(mediaType==='movie'?'movie':'tv')+'/'+lookup+'?api_key='+globalThis.TMDB_API_KEY);aliases=[meta.name,meta.title,meta.original_name,meta.original_title].filter(Boolean);}
    const number=mediaType==='movie'?1:Number(context.animeEpisode||episode||1);
    if(!Number.isInteger(number)||number<1)return [];
    const hits=new Map();
    for(const title of [...new Set(aliases)].slice(0,3)){
      const search=await reJson(RE_ROOT+'/api/v1/search?q='+encodeURIComponent(title)+'&limit=40&offset=0');
      for(const row of search.results||[]){
        const rowAniListId=Number(row.anilist_id)||0;
        const exactId=context.anilistId&&rowAniListId===Number(context.anilistId);
        const exactTitle=reTitles(row.title).some(t=>aliases.some(a=>reNorm(t)===reNorm(a)));
        const missingIdTitleMatch=!!context.anilistId&&!rowAniListId&&exactTitle;
        if((context.anilistId?(exactId||missingIdTitleMatch):exactTitle)&&((mediaType==='movie')===String(row.format).toUpperCase().includes('MOVIE')))hits.set(row.anime_id,row);
      }
    }
    if(hits.size!==1)return [];
    const show=[...hits.values()][0],resolvedAniListId=Number(show.anilist_id)||Number(context.anilistId)||0;
    if(!resolvedAniListId)return [];
    const watch=RE_ROOT+'/watch/'+encodeURIComponent(show.anime_id)+'?ep='+number;
    const data=await reJson(RE_ROOT+'/api/v1/watch/'+encodeURIComponent(show.anime_id)+'?ep='+number);
    const responseAniListId=Number(data.anime&&data.anime.anilist_id)||0;
    if(!data.anime||data.anime.anime_id!==show.anime_id||(responseAniListId&&responseAniListId!==resolvedAniListId))return [];
    const catalog=await reJson(RE_ROOT+'/api/v1/anime/'+encodeURIComponent(show.anime_id)+'/episodes?number='+number+'&limit=1');
    const selected=(catalog.data||[]).filter(e=>Number(e.episode_number)===number);
    if(selected.length!==1||selected[0].playable===false)return [];
    const options=await reJson(RE_ROOT+'/api/flix/'+resolvedAniListId+'/'+number);
    if(!options.success)return [];
    const servers=new Map();
    for(const item of options.servers||[])if(item.dataLink&&item.serverName&&!servers.has(item.dataLink))servers.set(item.dataLink,item);
    const streams=await Promise.all([...servers.values()].map(async server=>{
      try{
        const source=await fcExtract(server.dataLink,watch);if(!source)return null;
        const hostTitle = reNorm(source.videoTitle);
        const titleAliases = [...new Set(reTitles(show.title).concat(aliases).filter(Boolean).flatMap(value=>{
          const normalized=reNorm(value);
          return [normalized,normalized.replace(/\b(?:season|cour|part)\s+\d+\b/g,' ').replace(/\s+/g,' ').trim()];
        }))].sort((a,b)=>b.length-a.length);
        // Release filenames often collapse punctuation inside names (Re:ZERO -> ReZERO).
        // Compare normalized compact prefixes so title spelling does not hide the episode tag.
        const compactHostTitle=hostTitle.replace(/\s/g,'');
        // Some uploads are named only by episode ("S01E01-Ryomen_Sukuna_[hash].mkv"); the ReAnime
        // catalog row already pins the show, so accept a bare leading SxxEyy tag as well.
        let matchedAlias = titleAliases.find(alias => compactHostTitle.startsWith(alias.replace(/\s/g,'')));
        // When the catalog row was pinned by its exact AniList id, the host file only has to carry an
        // explicit SxxEyy tag (arc releases: "Demon_Slayer:_Entertainment_District_Arc_-_S03E02").
        const pinnedById = !!context.anilistId && Number(show.anilist_id) === Number(context.anilistId);
        if (matchedAlias == null && (/^s\s*\d{1,2}\s*e\s*\d+\b/.test(hostTitle) || (pinnedById && /\bs\s*\d{1,2}\s*e\s*\d+\b/.test(hostTitle)))) matchedAlias = '';
        if (matchedAlias == null) return null;
        const aliasLength = matchedAlias.replace(/\s/g,'').length;
        let consumed=0, hostIndex=0;
        while(hostIndex<hostTitle.length&&consumed<aliasLength){if(/[a-z0-9]/.test(hostTitle[hostIndex]))consumed++;hostIndex++;}
        // Release names often carry the airing year right after the title: "Jujutsu Kaisen (2023) - 03".
        const hostRemainder = hostTitle.slice(hostIndex).trimStart().replace(/^(?:19|20)\d{2}\s+(?=\S)/,'');
        const seasonEpisode = hostRemainder.match(/\bs\s*0*(\d{1,2})\s*e\s*0*(\d+)\b/);
        const episodeOnly = hostRemainder.match(/(?:^|\s)(?:episode\s*|ep\s*|e\s*)0*(\d+)(?:\s|$)/);
        // Fansub style "Naruto - 005 (v4) [480p ...].mkv": the number directly after the title.
        const leadingNumber = hostRemainder.match(/^0*(\d{1,4})(?:\s|$)/);
        const hostEpisode = seasonEpisode ? Number(seasonEpisode[2]) : Number((episodeOnly&&episodeOnly[1])||(leadingNumber&&leadingNumber[1]));
        const requestedSeason = Math.max(1,Number(season)||1);
        // With AniList-entry numbering the catalog row already pins the season (cour), and releases
        // of a later entry are often tagged S01; accept S01 or the requested season there.
        const entryNumbering = context.animeEpisodeNumbering === 'anilist-entry';
        const seasonOk = !seasonEpisode || Number(seasonEpisode[1]) === requestedSeason || (entryNumbering && Number(seasonEpisode[1]) === 1);
        if (mediaType !== 'movie' && (!hostEpisode || hostEpisode !== number || !seasonOk)) return null;
        const multi=source.audioType==='dual'||/#EXT-X-MEDIA:.*TYPE=AUDIO/.test(source.playlist);
        // One published dual-audio manifest represents both site SUB and DUB options.
        // Keep its native tracks instead of calling the Japanese default an English dub.
        const language=multi?'und':server.dataType==='dub'?'en':'ja';
        return {provider:'ReAnime',name:'ReAnime | '+server.serverName+' ['+(multi?'Multi audio':server.dataType==='dub'?'DUB':'SUB')+']',title:(show.title.english||show.title.romaji||aliases[0])+' • S'+requestedSeason+' E'+number+' • '+server.serverName,url:source.url,type:'m3u8',quality:'Auto',language,headers:source.headers,subtitles:source.subtitles};
      }catch(_){return null;}
    }));
    return streams.filter(Boolean);
  }catch(_){return [];}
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
