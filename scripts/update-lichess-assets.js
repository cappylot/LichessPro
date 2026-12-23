/**
 * Refresh the Lichess artwork and sounds from a checkout of lichess-org/lila.
 *
 *   node scripts/update-lichess-assets.js ../lila
 *
 * Freely licensed files are copied into public/assets. For everything else only
 * the source path and checksum are recorded, in src/asset-manifest.json; the
 * local server downloads those from that exact commit when they are first used.
 * What counts as free is decided in public/catalog.js, from lila's COPYING.md.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOARDS, PIECES, PIECE_CODES, SOUNDS, SOUND_NAMES } from '../public/catalog.js';

const lila = fs.realpathSync(process.argv[2] ?? '../lila');
const project = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = {};

function add(free, target, source) {
  // Lichess symlinks shared sounds. Raw downloads do not follow links, so
  // record where the link leads.
  const real = fs.realpathSync(path.join(lila, 'public', source));
  if (free) {
    const destination = path.join(project, 'public/assets', target);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(real, destination);
    return;
  }
  files[target] = {
    source: path.relative(lila, real).split(path.sep).join('/'),
    sha256: crypto.createHash('sha256').update(fs.readFileSync(real)).digest('hex'),
  };
}

for (const { free, file, thumbnail } of BOARDS) {
  for (const name of new Set([file, thumbnail])) add(free, `board/${name}`, `images/board/${name}`);
}
for (const { free, id, extension } of PIECES) {
  if (id === 'cburnett') continue; // already here, from a BSD-licensed copy
  for (const code of PIECE_CODES) add(free, `piece/${id}/${code}.${extension}`, `piece/${id}/${code}.${extension}`);
}
for (const { free, id } of SOUNDS) {
  if (id === 'silent') continue;
  for (const name of SOUND_NAMES) add(free, `sound/${id}/${name}.mp3`, `sound/${id}/${name}.mp3`);
}

const commit = execFileSync('git', ['-C', lila, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
fs.writeFileSync(path.join(project, 'src/asset-manifest.json'), `${JSON.stringify({ commit, files }, null, 1)}\n`);
console.log(`${Object.keys(files).length} files to download on demand from lila ${commit.slice(0, 10)}`);
