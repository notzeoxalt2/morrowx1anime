const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadProvider(filename, context, fetchImpl) {
  const sandbox = vm.createContext({
    module: { exports: {} },
    fetch: fetchImpl,
    URL,
    setTimeout,
    clearTimeout,
    console,
  });
  sandbox.MORROW_MEDIA_CONTEXT = context;
  vm.runInContext(fs.readFileSync(path.join(root, 'providers', filename), 'utf8'), sandbox, { filename });
  return sandbox.module.exports;
}

for (const filename of ['zokoanime.js', 'anihosts.js', 'anigato.js', 'shonen.js']) {
  test(`${filename} does not guess a season when the selected AniList installment is missing`, async () => {
    const requests = [];
    const provider = loadProvider(filename, {
      animeTitle: 'Example Anime Season 4',
      animeEpisodeNumbering: 'anilist-entry',
      animeSeason: '4',
      animeEpisode: '3',
    }, async url => {
      requests.push(String(url));
      throw new Error('unexpected network request');
    });

    const result = await provider.getStreams('anilist:123', 'tv', 4, 3);

    assert.deepEqual(Array.from(result), []);
    assert.deepEqual(requests, []);
  });
}

test('Shonen does not fall back to a base-series title for a later installment', async () => {
  const requests = [];
  const provider = loadProvider('shonen.js', {
    animeTitle: 'Example Anime Season 4',
    animeTitleAliases: '["Example Anime Season 4","Example Anime"]',
    animeEpisodeNumbering: 'anilist-entry',
    animeSeason: '4',
    animeEpisode: '3',
    anilistId: '123',
  }, async url => {
    requests.push(String(url));
    return {
      ok: true,
      text: async () => '<a class="card" href="/anime/99"><div class="ct">Example Anime</div></a>',
    };
  });

  const result = await provider.getStreams('anilist:123', 'tv', 4, 3);

  assert.deepEqual(Array.from(result), []);
  assert.ok(requests.length > 0);
  assert.ok(requests.every(url => url.includes('/browse?')));
});

test('AniHosts requests the selected AniList installment and its local episode', async () => {
  const requests = [];
  const provider = loadProvider('anihosts.js', {
    animeTitle: 'Example Anime Season 4',
    animeEpisodeNumbering: 'anilist-entry',
    animeSeason: '4',
    animeEpisode: '3',
    anilistId: '189046',
  }, async url => {
    requests.push(String(url));
    return { ok: false, status: 404 };
  });

  await provider.getStreams('anilist:21355', 'tv', 4, 3);

  assert.ok(requests.some(url => url.includes('/p/home/embed/anilist/189046/3')));
});

test('AniGato requests the selected AniList installment and its local episode', async () => {
  const requests = [];
  const provider = loadProvider('anigato.js', {
    animeTitle: 'Example Anime Season 4',
    animeEpisodeNumbering: 'anilist-entry',
    animeSeason: '4',
    animeEpisode: '3',
    anilistId: '189046',
  }, async url => {
    requests.push(String(url));
    return { ok: false, status: 404 };
  });

  await provider.getStreams('anilist:21355', 'tv', 4, 3);

  assert.ok(requests.some(url => url.endsWith('/api/watch/189046/sub/3')));
  assert.ok(requests.some(url => url.endsWith('/api/watch/189046/dub/3')));
});

test('Shonen requests the exact selected installment title and local episode', async () => {
  const requests = [];
  const provider = loadProvider('shonen.js', {
    animeTitle: 'Example Anime Season 4',
    animeTitleAliases: '["Example Anime Season 4","Example Anime"]',
    animeEpisodeNumbering: 'anilist-entry',
    animeSeason: '4',
    animeEpisode: '3',
    anilistId: '189046',
  }, async url => {
    const value = String(url);
    requests.push(value);
    if (value.includes('/browse?')) {
      return {
        ok: true,
        text: async () => '<a class="card" href="/anime/99"><div class="ct">Example Anime Season 4</div></a>',
      };
    }
    return {
      ok: true,
      json: async () => ({ data: { provider: 'shonen', sources: [] } }),
    };
  });

  await provider.getStreams('anilist:21355', 'tv', 4, 3);

  assert.ok(requests.some(url => url.includes('/sources/shonen?id=99&episode=3&')));
});
