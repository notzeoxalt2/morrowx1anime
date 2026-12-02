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
const RA_SEEK_TIMEOUT = 4000;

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

// Can the player seek in this file? "seek" = a Range read past the first MB answers 206, "noseek" = the server
// sends the whole file instead (Google video-downloads does), "dead" = refused / not media, "unknown" = no answer.
// HEAD first so a server that ignores Range is never asked for the whole file; some workers refuse HEAD (403)
// but serve ranges, so only a 404/410 HEAD counts as dead.
async function raSeekCheck(url, headers) {
  const isMedia = res => !/text\/|json|html/i.test(String(res.headers.get("content-type") || ""));
  const get = range => raFetch(url, { headers: Object.assign({}, headers || {}, { Range: range }) }, RA_SEEK_TIMEOUT);
  let headRanges = false;
  try {
    const head = await raFetch(url, { method: "HEAD", headers: headers || {} }, RA_SEEK_TIMEOUT);
    if (head && (head.status === 404 || head.status === 410)) return "dead";
    if (head && head.status >= 200 && head.status < 300) {
      if (!isMedia(head)) return "dead";
      if (!/bytes/i.test(head.headers.get("accept-ranges") || "")) return "noseek";
      headRanges = true;
    }
  } catch (e) {}
  try {
    const res = await get("bytes=1048576-1048577");
    if (!res || !res.status) return "unknown";
    if (res.status === 200) return isMedia(res) ? "noseek" : "dead";
    if (res.status !== 206) return res.status >= 400 && res.status !== 429 ? "dead" : "unknown";
    if (!isMedia(res)) return "dead";
    // Some HubCloud "Download File" workers refuse HEAD and every request over ~2-4 MB (403), including the
    // open-ended "bytes=N-" a player sends, so they cannot play at all. A host that refused HEAD (other than
    // R2/Pixeldrain, which never cap) must also serve a 6 MB slice.
    if (headRanges || /(^|\.)(r2\.cloudflarestorage\.com|r2\.dev|pixeldrain\.[a-z]+)$/i.test(new URL(url).hostname)) return "seek";
    const span = await get("bytes=1048576-7340031");
    return span && span.status === 206 ? "seek" : span && span.status >= 400 ? "dead" : "unknown";
  } catch (e) {
    return "unknown";
  }
}

function raIsGoogle(url) { return /(^|\.)googleusercontent\.com$/i.test((url.match(/^https?:\/\/([^/?#]+)/i) || [])[1] || ""); }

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
        fileId: raFileId(url),
        seek: google && candidate === google ? "noseek" : "",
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

// streambeta "?url=<id>" and hubcloud "/drive/<id>" use the same file id.
function raFileId(url) {
  try {
    const u = new URL(url);
    return u.searchParams.get("url") || (u.pathname.match(/\/drive\/([A-Za-z0-9_-]+)/) || [])[1] || "";
  } catch (e) { return ""; }
}

// HubCloud drive page -> gamerxyt -> direct links (only working ones are kept). Each link carries
// `seek` ("seek"/"noseek"/"unknown"). With skipGoogle the 10Gbps button (a Google video-downloads file that
// cannot seek) is not resolved: the caller already has that file from streambeta and only wants other servers.
async function raHubCloud(driveUrl, skipGoogle) {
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
      if (!skipGoogle) jobs.push(raResolveTenGbps(href).then(u => u && { url: u, server: "10Gbps" }));
    } else if (/pixeldrain\.[a-z]+\/u\/([A-Za-z0-9]+)/i.test(href)) {
      const pid = href.match(/pixeldrain\.[a-z]+\/u\/([A-Za-z0-9]+)/i)[1];
      jobs.push(raJson("https://pixeldrain.dev/api/file/" + pid + "/info").then(j => j && j.id ? { url: "https://pixeldrain.dev/api/file/" + pid + "?download", server: "Pixeldrain" } : null));
    } else if (/fsl/i.test(text) || /\.r2\.dev\/|r2\.cloudflarestorage\.com|workers\.dev/i.test(href)) {
      // FSL file names keep their spaces and brackets; the player needs them escaped.
      jobs.push(Promise.resolve({ url: /\s/.test(href) ? encodeURI(href) : href, server: /fslv2/i.test(text) ? "FSLv2" : "FSL" }));
    }
  }
  const found = (await Promise.all(jobs.map(j => j.catch(() => null)))).filter(Boolean);
  const checked = await Promise.all(found.map(async f => {
    if (raIsGoogle(f.url)) return (await raCheckLink(f.url, { "User-Agent": RA_UA })) === "dead" ? null : Object.assign(f, { seek: "noseek" });
    const seek = await raSeekCheck(f.url, { "User-Agent": RA_UA });
    return seek === "dead" ? null : Object.assign(f, { seek });
  }));
  return checked.filter(Boolean).map(f => Object.assign(f, { fileName: title, size, quality: raQuality(title), fileId: raFileId(driveUrl) }));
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
        // A streambeta file id is also that file's HubCloud drive id. The drive page can offer servers that
        // seek (FSL, Pixeldrain), unlike the Google file streambeta plays, so it is read alongside; its links are
        // used only for files streambeta matched to the requested title/episode.
        const hubById = {};
        Object.keys(hubs).forEach(h => { if (raFileId(h)) hubById[raFileId(h)] = h; });
        const sbIds = Object.keys(streambetas).map(raFileId).filter((id, i, all) => id && all.indexOf(id) === i);
        const [sbResults, extraResults] = await Promise.all([
          Promise.all(Object.keys(streambetas).map(u => raStreambeta(u, Object.assign({ postHindi }, target)).catch(() => []))),
          Promise.all(sbIds.map(id => raHubCloud(hubById[id] || "https://hubcloud.mov/drive/" + id, true).catch(() => [])))
        ]);
        const matched = {};
        sbResults.flat().forEach(r => {
          if (r.fileId) matched[r.fileId] = r;
          out.push(Object.assign(r, { dub: line.label }));
        });
        extraResults.flat().forEach(r => {
          const sb = matched[r.fileId];
          if (!sb || r.seek === "noseek") return;
          out.push(Object.assign(r, { dub: line.label, language: sb.language, quality: sb.quality || r.quality }));
        });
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

    // Seekable servers first, Google video-downloads files (no byte ranges, so no seeking) last; a Google
    // file is dropped when the same file (same id) has a server that seeks.
    const all = results.flat().filter(r => r && r.url);
    const seekableFile = {};
    all.forEach(r => { if (r.seek === "seek" && r.fileId) seekableFile[r.fileId] = true; });
    const tier = r => r.seek === "seek" ? 0 : raIsGoogle(r.url) || r.seek === "noseek" ? 2 : 1;
    const ordered = all
      .filter(r => !(raIsGoogle(r.url) && r.fileId && seekableFile[r.fileId]))
      .map((r, i) => ({ r, i }))
      .sort((a, b) => tier(a.r) - tier(b.r) || a.i - b.i)
      .map(x => x.r);
    const seen = {};
    const streams = [];
    ordered.forEach(r => {
      if (seen[r.url]) return;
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
        headers: { "User-Agent": RA_UA },
        behaviorHints: tier(r) === 2 ? { seekable: false } : undefined
      });
    });
    return streams;
  } catch (err) {
    console.error("[RareAnimes] " + (err && err.message || err));
    return [];
  }
}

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
