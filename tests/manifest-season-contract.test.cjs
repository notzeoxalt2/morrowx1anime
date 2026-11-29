const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('every enabled anime provider has a source file and an explicit episode-numbering contract', () => {
  const enabled = manifest.scrapers.filter(scraper => scraper.enabled);
  assert.equal(enabled.length, 17, 'update the Morrow app coordinate matrix when enabling providers');

  for (const scraper of enabled) {
    assert.ok(scraper.supportedTypes.includes('anime'), `${scraper.id} is not on the anime route`);
    assert.ok(
      ['anilist-entry', 'season-local', 'absolute'].includes(scraper.animeEpisodeNumbering),
      `${scraper.id} must declare how later-season episodes are numbered`,
    );
    const sourcePath = path.resolve(root, scraper.filename);
    assert.ok(sourcePath.startsWith(path.join(root, 'providers') + path.sep), `${scraper.id} source escapes providers/`);
    assert.ok(fs.existsSync(sourcePath), `${scraper.id} source file is missing`);
    const source = fs.readFileSync(sourcePath, 'utf8');
    assert.ok(/globalThis\.getStreams\s*=\s*getStreams/.test(source) || /module\.exports\s*=\s*\{\s*getStreams\s*\}/.test(source),
      `${scraper.id} does not expose the plugin entrypoint`);
  }
});
