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

const laterSeasonContext = {
  animeRequest: 'true',
  animeEpisodeNumbering: 'anilist-entry',
  animeSeason: '4',
  animeSeasonEpisode: '3',
  animeEpisode: '3',
  animeEpisodeAbsolute: '69',
  animeEpisodeMalId: '61316',
  malId: '31240',
  anilistId: '189046',
  animeTitle: 'Re:ZERO -Starting Life in Another World- Season 4',
};

for (const [filename, expectedRequest] of [
  ['zokoanime.js', '/stream/mal/61316/3/'],
  ['animetvplus.js', '/home/api/v1/resolve?mal=61316&ep=3'],
]) {
  test(`${filename} uses the selected season installment MAL ID`, async () => {
    const requests = [];
    const provider = loadProvider(filename, laterSeasonContext, async url => {
      requests.push(String(url));
      return { ok: false, status: 404 };
    });

    await provider.getStreams('anilist:189046', 'tv', 4, 3);

    assert.ok(requests.some(url => url.includes(expectedRequest)), requests.join('\n'));
    assert.ok(requests.every(url => !url.includes('/mal/31240/') && !url.includes('?mal=31240&')));
  });
}

test('a missing episode MAL crosswalk resolves from the selected AniList installment', async () => {
  const requests = [];
  const provider = loadProvider('animetvplus.js', {
    ...laterSeasonContext,
    animeEpisodeMalId: '',
  }, async (url, options = {}) => {
    const value = String(url);
    requests.push(value);
    if (value === 'https://graphql.anilist.co') {
      const query = JSON.parse(options.body);
      assert.deepEqual(query.variables, { id: 189046 });
      return {
        ok: true,
        json: async () => ({ data: { Media: { idMal: 61316, title: { english: 'Re:ZERO Season 4' } } } }),
      };
    }
    return { ok: false, status: 404 };
  });

  await provider.getStreams('anilist:189046', 'tv', 4, 3);

  assert.ok(requests.some(url => url.includes('/home/api/v1/resolve?mal=61316&ep=3')));
  assert.ok(requests.every(url => !url.includes('?mal=31240&')));
});

test('AniTVPlus fails closed instead of fuzzy-searching a later installment after AniList fails', async () => {
  const requests = [];
  const provider = loadProvider('animetvplus.js', {
    ...laterSeasonContext,
    animeEpisodeMalId: '',
  }, async url => {
    requests.push(String(url));
    return { ok: false, status: 503 };
  });

  const result = await provider.getStreams('anilist:189046', 'tv', 4, 3);

  assert.deepEqual(Array.from(result), []);
  assert.ok(requests.includes('https://graphql.anilist.co'));
  assert.ok(requests.every(url => !url.includes('/v1/search?')));
  assert.ok(requests.every(url => !url.includes('?mal=31240&')));
});

