import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BOARDS, PIECES, PIECE_CODES, SOUNDS, SOUND_NAMES, boardUrl, pieceUrl, soundUrl } from '../public/catalog.js';
import { DEFAULTS, parsePrefs } from '../public/prefs.js';
import { LichessAssets } from '../src/assets.js';
import { startServer } from '../src/server.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const manifest = JSON.parse(await fs.readFile(new URL('../src/asset-manifest.json', import.meta.url), 'utf8'));
const exists = (file) => fs.access(file).then(() => true, () => false);
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

const tmpDir = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lichesspro-assets-'));
  after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};

/** A stand-in for Lichess's repository. */
async function source(contents) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const body = contents[req.url.slice(1)];
    res.writeHead(body === undefined ? 404 : 200);
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

describe('the catalogue', () => {
  test('every choice is either shipped or downloadable, and non-free files are never shipped', async () => {
    const urls = [
      ...BOARDS.flatMap((b) => [b.file, b.thumbnail].map((file) => [b.free, boardUrl(file)])),
      ...PIECES.flatMap((p) => PIECE_CODES.map((code) => [p.free, pieceUrl(p, code)])),
      ...SOUNDS.filter((s) => s.id !== 'silent').flatMap((s) => SOUND_NAMES.map((name) => [s.free, soundUrl(s.id, name)])),
    ];
    for (const [free, url] of urls) {
      assert.equal(await exists(path.join(PUBLIC, url)), free, `${url} shipped`);
      assert.equal(Object.hasOwn(manifest.files, url.slice('/assets/'.length)), !free, `${url} in manifest`);
    }
  });
});

describe('LichessAssets', () => {
  const files = { 'sound/a/Move.mp3': { source: 'public/x.mp3', sha256: hash('tick') } };

  test('downloads once, then serves from disk', async () => {
    const lichess = await source({ 'public/x.mp3': 'tick' });
    const cacheDir = await tmpDir();
    const assets = new LichessAssets({ cacheDir, source: lichess.url, files });
    const both = await Promise.all([assets.get('sound/a/Move.mp3'), assets.get('sound/a/Move.mp3')]);
    assert.deepEqual(both.map(String), ['tick', 'tick']);

    const restarted = new LichessAssets({ cacheDir, source: lichess.url, files });
    assert.equal(String(await restarted.get('sound/a/Move.mp3')), 'tick');
    assert.equal(lichess.requests.length, 1);
  });

  test('refuses contents that do not match, and keeps nothing', async () => {
    const lichess = await source({ 'public/x.mp3': 'tampered' });
    const cacheDir = await tmpDir();
    const assets = new LichessAssets({ cacheDir, source: lichess.url, files });
    await assert.rejects(() => assets.get('sound/a/Move.mp3'), /checksum/);
    assert.deepEqual(await fs.readdir(cacheDir), []);
  });

  test('replaces a damaged cached file', async () => {
    const lichess = await source({ 'public/x.mp3': 'tick' });
    const cacheDir = await tmpDir();
    await fs.mkdir(path.join(cacheDir, 'sound/a'), { recursive: true });
    await fs.writeFile(path.join(cacheDir, 'sound/a/Move.mp3'), 'ti');
    const assets = new LichessAssets({ cacheDir, source: lichess.url, files });
    assert.equal(String(await assets.get('sound/a/Move.mp3')), 'tick');
  });

  test('only fetches files it knows', async () => {
    const lichess = await source({});
    const assets = new LichessAssets({ cacheDir: await tmpDir(), source: lichess.url, files });
    for (const name of ['sound/b/Move.mp3', '../matches.json', 'constructor']) assert.equal(await assets.get(name), null);
    assert.equal(lichess.requests.length, 0);
  });
});

describe('serving assets', () => {
  test('shipped files work offline; the others say why they are missing', async () => {
    const lichess = await source({}); // answers 404 to everything
    const server = await startServer({ port: 0, dataDir: await tmpDir(), assetSource: lichess.url });

    const piano = await fetch(`${server.url}/assets/sound/piano/Move.mp3`);
    assert.equal(piano.status, 200);
    assert.equal(piano.headers.get('content-type'), 'audio/mpeg');
    assert.equal(lichess.requests.length, 0);

    assert.equal((await fetch(`${server.url}/assets/sound/standard/Move.mp3`)).status, 502);
    assert.equal((await fetch(`${server.url}/assets/sound/nonsense/Move.mp3`)).status, 404);
    await server.close();
  });
});

describe('preferences', () => {
  const cookie = (value) => `other=1; lp_prefs=${encodeURIComponent(JSON.stringify(value))}`;

  test('round-trip through the cookie', () => {
    const chosen = { board: 'blue', pieces: 'merida', sound: 'nes', volume: 0 };
    assert.deepEqual(parsePrefs(cookie(chosen)), chosen);
  });

  test('anything unusable falls back to the Lichess defaults', () => {
    assert.deepEqual(parsePrefs(''), DEFAULTS);
    assert.deepEqual(parsePrefs('lp_prefs=%7Bbroken'), DEFAULTS);
    assert.deepEqual(parsePrefs(cookie(null)), DEFAULTS);
    assert.deepEqual(parsePrefs(cookie({ board: '../x', pieces: 7, sound: null, volume: 9 })), DEFAULTS);
  });
});
