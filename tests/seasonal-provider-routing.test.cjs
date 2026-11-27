const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadHelpers(filename, context, names) {
  const sandbox = vm.createContext({ module: { exports: {} }, URL, console });
  sandbox.MORROW_MEDIA_CONTEXT = context;
  const source = fs.readFileSync(path.join(root, 'providers', filename), 'utf8');
  vm.runInContext(`${source}\nglobalThis.__test = { ${names.join(', ')} };`, sandbox, { filename });
  return sandbox.__test;
}

test('AnimeHeaven does not mistake an AniList installment episode for a franchise episode', async () => {
  const helpers = loadHelpers('animeheaven.js', {
    anilistId: '189046',
    animeTitle: 'Re:ZERO -Starting Life in Another World- Season 4',
    animeEpisodeNumbering: 'anilist-entry',
    animeSeason: '4',
    animeSeasonEpisode: '3',
    animeEpisode: '3',
  }, ['ahIdentity', 'ahStreamTitle']);

  const identity = await helpers.ahIdentity('anilist:189046', 'tv', 4, 3);
  assert.equal(identity.ep, 3);
  assert.equal(identity.absoluteEp, null);
  assert.equal(helpers.ahStreamTitle('Re:ZERO Season 4', identity, 'RT'), 'Re:ZERO Season 4 • S4E3 • RT');
});

test('AnimeHeaven uses only an explicit verified absolute crosswalk for flat later-season pages', async () => {
  const helpers = loadHelpers('animeheaven.js', {
    anilistId: '189046',
    animeTitle: 'Re:ZERO -Starting Life in Another World- Season 4',
    animeEpisodeNumbering: 'anilist-entry',
    animeSeason: '4',
    animeSeasonEpisode: '3',
    animeEpisode: '3',
    animeEpisodeAbsolute: '69',
  }, ['ahIdentity']);

  const identity = await helpers.ahIdentity('anilist:189046', 'tv', 4, 3);
  assert.equal(identity.ep, 3);
  assert.equal(identity.absoluteEp, 69);
});

test('HiAnime checks later-season Zoko streams against the installment MAL ID', () => {
  const helpers = loadHelpers('hianime-site.js', {}, ['hiExpectedMal']);
  const context = {
    animeMalId: '31240',
    animeEpisodeMalId: '61316',
    originalId: 'mal:31240',
  };

  assert.equal(helpers.hiExpectedMal(context, 4), 61316);
});

test('HiAnime does not compare a later-season stream to the franchise MAL ID when installment mapping is absent', () => {
  const helpers = loadHelpers('hianime-site.js', {}, ['hiExpectedMal']);

  assert.equal(helpers.hiExpectedMal({ animeMalId: '31240', originalId: 'mal:31240' }, 4), null);
});

test('HiAnime retains the base MAL fallback for season 1', () => {
  const helpers = loadHelpers('hianime-site.js', {}, ['hiExpectedMal']);

  assert.equal(helpers.hiExpectedMal({ animeMalId: '31240' }, 1), 31240);
});
