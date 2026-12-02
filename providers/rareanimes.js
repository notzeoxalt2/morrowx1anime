// RareAnimes / Rare Toons India (https://www.rareanimes.foo) - Hindi dubbed anime & cartoons. Morrow provider, 2026-12.
//
// Chain:
//   WP REST search -> season post ("<Show> Season N ... Hindi ...") -> "Episode NN" block
//   -> animetoonhindi.com/zipper/?url=..  (WatchNow / WatchMultiQuality links 302 straight to
//      animetoonhindi.com/streambeta/?url=<file id>; HubCloud links go zipper step1 -> step2 -> hubcloud)
//   -> streambeta page: window.STREAMBETA_PLAYER_CONFIG has tmdbId / tmdbSeasonNo / tmdbEpNo
//      (used to verify the exact episode) and playerSourcesB64 = workers.dev URL whose path is
//      base64 JSON {url: video-downloads.googleusercontent.com/...} (full .mkv).
//   HubCloud fallback: hubcloud drive page -> gamerxyt -> 10Gbps (pixel.hubcloud -> workers.dev ->
//      ?link=googleusercontent) / FSL / pixeldrain, each link-checked before being listed.

const RA_BASE = "https://www.rareanimes.foo";
const RA_ZIP_ORIGIN = "https://animetoonhindi.com";
const RA_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const RA_TMDB_KEY = (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) || "439c478a771f35c05022f9feabcca01c";
const RA_TIMEOUT = 10000;
const RA_CHECK_TIMEOUT = 6000;

function raFetch(url, options, timeoutMs) {
  const ms = timeoutMs || RA_TIMEOUT;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout " + url)), ms + 500); });
  const opts = Object.assign({ timeoutMs: ms }, options || {});
  opts.headers = Object.assign({ "User-Agent": RA_UA }, (options && options.headers) || {});
  return Promise.race([fetch(url, opts), timeout]).finally(() => clearTimeout(timer));
}

async function raText(url, referer, timeoutMs) {
  try {
    const res = await raFetch(url, { headers: referer ? { Referer: referer } : {} }, timeoutMs);
    if (!res.ok) return "";
    return await res.text();
  } catch (e) { return ""; }
}

async function raJson(url) {
  try {
    const res = await raFetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) { return null; }
}

function raDecode(s) {
  return String(s || "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ");
}

function raNorm(s) {
  return raDecode(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function raB64(s) {
  s = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  if (typeof atob === "function") {
    const bin = atob(s);
    try { return decodeURIComponent(bin.split("").map(c => "%" + ("0" + c.charCodeAt(0).toString(16)).slice(-2)).join("")); } catch (e) { return bin; }
  }
  return "";
}

function raQuality(text) {
  const t = String(text || "");
  if (/2160p|\b4k\b/i.test(t)) return "2160p";
  if (/1080p/i.test(t)) return "1080p";
  if (/720p/i.test(t)) return "720p";
  if (/480p/i.test(t)) return "480p";
  if (/360p/i.test(t)) return "360p";
  return "";
}

async function raTitles(tmdbId, isMovie) {
  const titles = [];
  const add = t => { if (t && /[a-z]/i.test(t) && !/[^\x00-ɏ]/.test(t) && titles.indexOf(t) < 0) titles.push(t); };
  const ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
  const j = await raJson("https://api.themoviedb.org/3/" + (isMovie ? "movie/" : "tv/") + tmdbId + "?api_key=" + RA_TMDB_KEY);
  let year = null;
  if (j) {
    [j.name, j.title].forEach(add);
    const date = j.first_air_date || j.release_date || "";
    year = date ? Number(date.slice(0, 4)) : null;
  }
  add(ctx.animeTitle);
  let aliases = [];
  try { aliases = JSON.parse(ctx.animeTitleAliases || "[]"); } catch (e) {}
  if (Array.isArray(aliases)) aliases.slice(0, 4).forEach(add);
  if (j) [j.original_name, j.original_title].forEach(add);
  // Site names franchises by their short display title ("Demon Slayer Season 1", "Shinchan Season 9").
  titles.slice().forEach(t => {
    const root = t.split(/\s*[:–]\s*/)[0].trim();
    if (root.length >= 4) add(root);
    if (/shin[\s-]?chan/i.test(t)) add("Shinchan");
  });
  return { titles, year };
}

// Words that may follow the show title in a post title without it being a different show.
const RA_TITLE_TAIL = /^(?:season|s\d|episodes?|hindi|tamil|telugu|english|complete|all|movie|the movie|\(?\d{4}\)?|$)/;

function raMatchPost(item, titles, isMovie, season, year) {
  const t = raNorm(item.title);
  if (!t) return -1;
  if (!isMovie && /\bmovie\b|\bspin off\b|\bspecial\b/.test(t)) return -1;
  if (isMovie && /\bseason\b|\bepisodes\b/.test(t)) return -1;
  let best = -1;
  titles.forEach(title => {
    const n = raNorm(title);
    if (!n || t.indexOf(n) !== 0) return;
    const tail = t.slice(n.length).trim();
    if (!RA_TITLE_TAIL.test(tail)) return;
    let score = n.length;
    if (!isMovie) {
      const m = t.match(/\bseason (\d+)\b/);
      const s = m ? Number(m[1]) : 1;
      if (s !== season) return;
      if (m) score += 50;
    } else if (year) {
      const y = t.match(/\b(19|20)\d{2}\b/);
      if (y && Math.abs(Number(y[0]) - year) > 1) return;
    }
    if (score > best) best = score;
  });
  return best;
}

async function raFindPosts(titles, isMovie, season, year) {
  // Short display titles first ("Demon Slayer" before "Demon Slayer: Kimetsu no Yaiba").
  const queries = [];
  titles.forEach(t => {
    const root = t.split(/\s*[:–]\s*/)[0].trim();
    [root, t].forEach(q => { if (q.length >= 3 && queries.indexOf(q) < 0) queries.push(q); });
  });
  const seen = {};
  const scored = [];
  const collect = lists => lists.forEach(list => (list || []).forEach(item => {
    if (!item || !item.url || seen[item.url]) return;
    seen[item.url] = true;
    const score = raMatchPost(item, titles, isMovie, season, year);
    if (score >= 0) scored.push({ url: item.url, title: raDecode(item.title), score });
  }));
  const search = q => raJson(RA_BASE + "/wp-json/wp/v2/search?per_page=30&search=" + encodeURIComponent(q));
  collect(await Promise.all(queries.slice(0, 3).map(q => search(isMovie ? q : q + " season " + season))));
  if (!scored.length) collect(await Promise.all(queries.slice(0, 3).map(search)));
  scored.sort((a, b) => b.score - a.score);
  raLog("posts " + JSON.stringify(scored.slice(0, 3).map(p => p.title)));
  return scored.slice(0, 3);
}

function raLog(msg) {
  if (typeof globalThis !== "undefined" && globalThis.RA_DEBUG) console.log("[RareAnimes] " + msg);
}

// Returns [{label, links:[{text, href}]}] for the requested episode (or the whole movie page).
function raEpisodeLines(html, isMovie, episodeNumbers) {
  const body = html.slice(Math.max(0, html.indexOf("entry-content")));
  const lines = [];
  if (isMovie) {
    lines.push({ label: "", html: body });
  } else {
    const re = /Episode\s*0*(\d+)\b/gi;
    const marks = [];
    let m;
    while ((m = re.exec(body)) !== null) marks.push({ ep: Number(m[1]), at: m.index });
    for (let i = 0; i < marks.length; i++) {
      if (episodeNumbers.indexOf(marks[i].ep) < 0) continue;
      const end = i + 1 < marks.length ? marks[i + 1].at : Math.min(body.length, marks[i].at + 6000);
      const block = body.slice(marks[i].at, end);
      if (block.indexOf("zipper") < 0) continue;
      // Each <p> line is one dub ("New Sony Dub - [WatchNow] [HubCloud] ...").
      block.split(/<\/p>|<br\s*\/?>/i).forEach(part => {
        if (part.indexOf("zipper") < 0) return;
        const label = raDecode(part.replace(/<a\b[\s\S]*$/i, "").replace(/<[^>]+>/g, " ")).replace(/Episode\s*\d+.*$/i, "").replace(/[\[\]|:–—\-→➤►]+/g, " ").replace(/\s+/g, " ").trim();
        lines.push({ label, html: part, ep: marks[i].ep });
      });
      break;
    }
  }
  return lines.map(line => {
    const links = [];
    const aRe = /<a\b[^>]*href="(https?:\/\/[^"]*\/zipper\/\?url=[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let a;
    while ((a = aRe.exec(line.html)) !== null) links.push({ href: raDecode(a[1]), text: raDecode(a[2].replace(/<[^>]+>/g, "")).trim() });
    return { label: line.label, ep: line.ep, links };
  }).filter(l => l.links.length);
}

// Older season posts link a "WatchMultiQuality" archive page on store.animetoonhindi.com that lists
// one zipper link per episode ("Naruto S01E05").
async function raStoreLines(html, season, episodeNumbers) {
  const archives = [];
  const re = /<a\b[^>]*href="(https:\/\/store\.animetoonhindi\.com\/archives\/\d+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (/watch/i.test(m[2]) && archives.indexOf(m[1]) < 0) archives.push(m[1]);
  }
  const pages = await Promise.all(archives.slice(0, 2).map(u => raText(u, RA_BASE + "/")));
  const lines = [];
  pages.forEach(page => {
    const links = [];
    const aRe = /<a\b[^>]*href="(https?:\/\/[^"]*\/zipper\/\?url=[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let a;
    while ((a = aRe.exec(page)) !== null) {
      const text = raDecode(a[2].replace(/<[^>]+>/g, "")).trim();
      const se = text.match(/S(\d{1,2})\s*E(\d{1,4})\b/i) || text.match(/()Episode\s*0*(\d+)\b/i);
      if (!se || episodeNumbers.indexOf(Number(se[2])) < 0) continue;
      if (se[1] && Number(se[1]) !== season) continue;
      links.push({ href: raDecode(a[1]), text: "WatchMultiQuality" });
    }
    if (links.length) lines.push({ label: "", links: links.slice(0, 2) });
  });
  return lines;
}

// zipper link -> {streambeta} or {hubcloud}
async function raZipper(href) {
  try {
    const res = await raFetch(href, { redirect: "manual", headers: { Referer: RA_BASE + "/" } });
    const loc = res.headers && res.headers.get && res.headers.get("location");
    if (loc) {
      const abs = new URL(loc, href).toString();
      if (/\/streambeta\/\?/.test(abs)) return { streambeta: abs };
      if (/hubcloud\.[a-z]+\/drive\//i.test(abs)) return { hubcloud: abs };
      return null;
    }
    if (!res.ok) return null;
    const html = await res.text();
    const direct = html.match(/nextHref\s*=\s*"(https?:\/\/[^"]+)"/);
    if (direct && /hubcloud/i.test(direct[1])) return { hubcloud: direct[1] };
    const step2 = html.match(/href="(\/zipper\/\?[^"]*ad_step=2[^"]*)"/);
    if (!step2) return null;
    const html2 = await raText(new URL(raDecode(step2[1]), RA_ZIP_ORIGIN).toString(), href);
    const next = html2.match(/nextHref\s*=\s*"(https?:\/\/[^"]+)"/) || html2.match(/href="(https?:\/\/hubcloud\.[a-z]+\/drive\/[^"]+)"/i);
    if (!next) return null;
    if (/\/streambeta\/\?/.test(next[1])) return { streambeta: next[1] };
    return /hubcloud/i.test(next[1]) ? { hubcloud: next[1] } : null;
  } catch (e) {
    return null;
  }
}

// "ok" = serves video bytes, "dead" = definite refusal / HTML, "unknown" = check itself timed out.
async function raCheckLink(url, headers) {
  const isVideo = res => {
    if (!res || !(res.status === 200 || res.status === 206)) return false;
    const ct = String(res.headers.get("content-type") || "").toLowerCase();
    return !/text\/|json|html/.test(ct);
  };
  // HEAD first: some hosts ignore Range and would stream the whole file to a GET.
  try {
    const head = await raFetch(url, { method: "HEAD", headers: headers || {} }, RA_CHECK_TIMEOUT);
    if (isVideo(head)) return "ok";
    if (!head || !head.status) return "unknown";
    if (head.status === 403 || head.status === 404 || head.status === 410 || head.status >= 500) return "dead";
  } catch (e) {
    return "unknown";
  }
  try {
    const res = await raFetch(url, { headers: Object.assign({}, headers || {}, { Range: "bytes=0-1" }) }, RA_CHECK_TIMEOUT);
    if (!res || !res.status) return "unknown";
    return isVideo(res) ? "ok" : "dead";
  } catch (e) {
    return "unknown";
  }
}

// Slice one balanced {...} JSON object starting at `start` (string-aware).
function raJsonObjectAt(text, start) {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return "";
}

async function raStreambeta(url, target) {
  const html = await raText(url, RA_BASE + "/");
  const key = "window.STREAMBETA_PLAYER_CONFIG = ";
  const i = html.indexOf(key);
  if (i < 0) return [];
  let cfg;
  try { cfg = JSON.parse(raJsonObjectAt(html, i + key.length)); } catch (e) { return []; }
  // Exact identity check: the page states which TMDB title/season/episode the file is.
  raLog("streambeta " + url + " tmdb=" + cfg.tmdbId + " S" + cfg.tmdbSeasonNo + "E" + cfg.tmdbEpNo);
  if (cfg.tmdbId && String(cfg.tmdbId) !== target.tmdbId) return [];
  if (target.isMovie) {
    if (cfg.isMovie === false) return [];
  } else if (cfg.tmdbSeasonNo != null && cfg.tmdbEpNo != null) {
    if (Number(cfg.tmdbSeasonNo) !== target.season || Number(cfg.tmdbEpNo) !== target.episode) return [];
  } else if (target.siteEpisodeOnly) {
    return [];
  }
  let sources = [];
  try { sources = JSON.parse(raB64(cfg.playerSourcesB64 || "")); } catch (e) {}
  const lang = String(cfg.currentLangNative || cfg.lang || "");
  const hindi = /हिंदी|हिन्दी|hindi/i.test(lang) || target.postHindi;
  const out = [];
  for (const src of sources || []) {
    if (!src || !src.url || !/^https:\/\//.test(src.url)) continue;
    let google = "";
    try {
      const seg = new URL(src.url).pathname.split("/").pop();
      const inner = JSON.parse(raB64(seg));
      if (inner && /^https:\/\/video-downloads\.googleusercontent\.com\//.test(inner.url)) google = inner.url;
    } catch (e) {}
    const candidates = google ? [google, src.url] : [src.url];
    for (const candidate of candidates) {
      const state = await raCheckLink(candidate, { "User-Agent": RA_UA });
      if (state === "dead") continue;
      out.push({
        url: candidate,
        server: google && candidate === google ? "GDrive" : (src.label || src.name || "WatchNow"),
        quality: cfg.currentQuality || raQuality(cfg.downloadQualityLabel) || "",
        language: hindi ? "hi" : "",
        fileName: String(cfg.sourceUrl || "").split("/").pop() || "",
        showTitle: cfg.title || "",
        mkv: !!cfg.isMKV
      });
      break; // one working URL per source is enough
    }
  }
  return out;
}

function raIsTenGbps(url) {
  try { const u = new URL(url); return /(^|\.)hubcloud\.[a-z]+$/i.test(u.hostname) && /^(pixel|gpdl|fsl|10gbps)/i.test(u.hostname); } catch (e) { return false; }
}

async function raResolveTenGbps(url) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let res;
    try { res = await raFetch(current, { redirect: "manual", headers: { Referer: "https://hubcloud.mov/" } }, RA_CHECK_TIMEOUT); } catch (e) { return null; }
    const loc = res && res.headers && res.headers.get("location");
    if (!loc) return null;
    current = new URL(loc, current).toString();
    try {
      const link = new URL(current).searchParams.get("link");
      if (link && /googleusercontent\.com|workers\.dev/i.test(link)) return link;
    } catch (e) {}
    if (/video-downloads\.googleusercontent\.com/i.test(current)) return current;
  }
  return null;
}

// HubCloud drive page -> gamerxyt -> direct links (only working ones are kept).
async function raHubCloud(driveUrl) {
  const page = await raText(driveUrl, RA_BASE + "/");
  const next = page.match(/var\s+url\s*=\s*'([^']+)'/);
  if (!next) return [];
  const html = await raText(next[1], driveUrl, 12000);
  if (!html) return [];
  const title = ((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "").trim();
  const size = ((html.match(/id="size">([^<]*)</) || [])[1] || "").trim();
  const jobs = [];
  const aRe = /<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let a;
  const seen = {};
  while ((a = aRe.exec(html)) !== null) {
    const href = raDecode(a[1]);
    const text = a[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (seen[href] || /\/tg\/go|telegram|\.zip(\?|$)/i.test(href)) continue;
    seen[href] = true;
    if (raIsTenGbps(href) && /^(pixel|gpdl|10gbps)/i.test(new URL(href).hostname)) {
      jobs.push(raResolveTenGbps(href).then(u => u && { url: u, server: "10Gbps" }));
    } else if (/pixeldrain\.[a-z]+\/u\/([A-Za-z0-9]+)/i.test(href)) {
      const pid = href.match(/pixeldrain\.[a-z]+\/u\/([A-Za-z0-9]+)/i)[1];
      jobs.push(raJson("https://pixeldrain.dev/api/file/" + pid + "/info").then(j => j && j.id ? { url: "https://pixeldrain.dev/api/file/" + pid + "?download", server: "Pixeldrain" } : null));
    } else if (/fsl/i.test(text) || /\.r2\.dev\/|r2\.cloudflarestorage\.com|workers\.dev/i.test(href)) {
      jobs.push(Promise.resolve({ url: href, server: /fslv2/i.test(text) ? "FSLv2" : "FSL" }));
    }
  }
  const found = (await Promise.all(jobs.map(j => j.catch(() => null)))).filter(Boolean);
  const checked = await Promise.all(found.map(f => raCheckLink(f.url, { "User-Agent": RA_UA }).then(state => state === "dead" ? null : f)));
  return checked.filter(Boolean).map(f => Object.assign(f, { fileName: title, size, quality: raQuality(title) }));
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const raw = String(tmdbId || "").replace(/^tmdb:/i, "");
    if (!/^\d+$/.test(raw)) return [];
    const isMovie = mediaType === "movie" || (mediaType === "anime" && season == null && episode == null);
    const s = Math.max(1, parseInt(season, 10) || 1);
    const e = Math.max(1, parseInt(episode, 10) || 1);
    const meta = await raTitles(raw, isMovie);
    if (!meta.titles.length) return [];
    const posts = await raFindPosts(meta.titles, isMovie, s, meta.year);
    if (!posts.length) return [];

    const ctx = (typeof globalThis !== "undefined" && globalThis.MORROW_MEDIA_CONTEXT) || {};
    const episodeNumbers = [e];
    const absolute = Number(ctx.animeEpisodeAbsolute);
    if (!isMovie && Number.isInteger(absolute) && absolute > 0 && absolute !== e) episodeNumbers.push(absolute);

    const target = { tmdbId: raw, isMovie, season: s, episode: e };
    const results = await Promise.all(posts.map(async post => {
      const html = await raText(post.url, RA_BASE + "/");
      if (!html) return [];
      let lines = raEpisodeLines(html, isMovie, episodeNumbers).slice(0, 4);
      if (!lines.length && !isMovie) lines = await raStoreLines(html, s, episodeNumbers);
      raLog("lines " + JSON.stringify(lines.map(l => [l.label, l.ep, l.links.map(x => x.text)])));
      const postHindi = /hindi/i.test(post.title);
      const perLine = await Promise.all(lines.map(async line => {
        // WatchNow / WatchMultiQuality land on streambeta directly; HubCloud is the fallback.
        const watch = line.links.filter(l => /watch/i.test(l.text)).slice(0, isMovie ? 4 : 2);
        const hub = line.links.filter(l => /hubcloud/i.test(l.text)).slice(0, isMovie ? 2 : 1);
        const out = [];
        const resolved = await Promise.all(watch.concat(hub).map(l => raZipper(l.href)));
        raLog("zipper " + JSON.stringify(resolved));
        const streambetas = {};
        const hubs = {};
        resolved.forEach(r => {
          if (r && r.streambeta) streambetas[r.streambeta] = true;
          if (r && r.hubcloud) hubs[r.hubcloud] = true;
        });
        const sbResults = await Promise.all(Object.keys(streambetas).map(u => raStreambeta(u, Object.assign({ postHindi }, target)).catch(() => [])));
        sbResults.flat().forEach(r => out.push(Object.assign(r, { dub: line.label })));
        if (!out.length) {
          const hubResults = await Promise.all(Object.keys(hubs).map(u => raHubCloud(u).catch(() => [])));
          hubResults.flat().forEach(r => {
            // File names carry SxxEyy; reject an upload for a different episode.
            const m = (r.fileName || "").match(/S(\d{1,2})E(\d{1,4})/i);
            if (!isMovie && m && Number(m[2]) !== e && Number(m[2]) !== absolute) return;
            out.push(Object.assign(r, { dub: line.label, language: postHindi || /hindi/i.test(r.fileName) ? "hi" : "" }));
          });
        }
        return out;
      }));
      return perLine.flat().map(r => Object.assign(r, { postTitle: post.title }));
    }));

    const seen = {};
    const streams = [];
    results.flat().forEach(r => {
      if (!r || !r.url || seen[r.url]) return;
      seen[r.url] = true;
      const quality = r.quality || raQuality(r.fileName) || "HD";
      const dub = r.dub && !/^hindi$/i.test(r.dub) ? r.dub + " · " : "";
      const audio = r.language === "hi" ? "Hindi" : "Multi";
      streams.push({
        name: "RareAnimes | " + r.server + " " + quality + " [" + audio + "]",
        title: (r.fileName || r.postTitle) + "\n" + dub + (isMovie ? "" : "S" + s + " E" + e) + (r.size ? " · " + r.size : ""),
        url: r.url,
        quality,
        language: r.language || undefined,
        type: "url",
        headers: { "User-Agent": RA_UA }
      });
    });
    return streams;
  } catch (err) {
    console.error("[RareAnimes] " + (err && err.message || err));
    return [];
  }
}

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
