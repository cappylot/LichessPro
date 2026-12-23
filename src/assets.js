import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const manifest = JSON.parse(readFileSync(new URL('./asset-manifest.json', import.meta.url), 'utf8'));

const DOWNLOAD_TIMEOUT_MS = 15_000;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** Where Lichess publishes the files, pinned to the commit the checksums are from. */
export const ASSET_SOURCE = `https://raw.githubusercontent.com/lichess-org/lila/${manifest.commit}`;

/**
 * Lichess artwork and sounds that this project may not redistribute.
 *
 * Each is downloaded from Lichess's repository once, the first time it is asked
 * for, and served from disk after that. Only files named in the manifest can be
 * fetched, and only with the exact contents it records.
 */
export class LichessAssets {
  #downloads = new Map();

  constructor({ cacheDir, source = ASSET_SOURCE, files = manifest.files }) {
    this.cacheDir = cacheDir;
    this.source = source;
    this.files = files;
  }

  /** @returns {Promise<Buffer|null>} null if there is no such asset */
  async get(name) {
    if (!Object.hasOwn(this.files, name)) return null;
    const entry = this.files[name];
    const file = path.join(this.cacheDir, name);

    const cached = await fs.readFile(file).catch(() => null);
    if (cached && sha256(cached) === entry.sha256) return cached;

    // The board asks for a whole piece set at once; share one download per file.
    if (!this.#downloads.has(name)) {
      this.#downloads.set(
        name,
        this.#download(entry, file).finally(() => this.#downloads.delete(name)),
      );
    }
    return this.#downloads.get(name);
  }

  async #download({ source, sha256: expected }, file) {
    const res = await fetch(`${this.source}/${source}`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (sha256(bytes) !== expected) throw new Error(`${source}: contents do not match the recorded checksum`);

    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, bytes);
    await fs.rename(`${file}.tmp`, file);
    return bytes;
  }
}
