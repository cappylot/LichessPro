/**
 * Appearance and sound preferences.
 *
 * Kept in a cookie, not localStorage: the desktop app serves itself from a new
 * port on every launch, and localStorage belongs to a port while cookies do not.
 */
import { BOARDS, PIECES, PIECE_CODES, SOUNDS, boardUrl, pieceUrl } from './catalog.js';

const COOKIE = 'lp_prefs';
const YEAR_SECONDS = 31_536_000;

/** Lichess's own defaults. */
export const DEFAULTS = { board: 'brown', pieces: 'cburnett', sound: 'standard', volume: 0.7 };

const known = (list, id, fallback) => (list.some((item) => item.id === id) ? id : fallback);

/** Read preferences out of a cookie header, replacing anything unrecognised. */
export function parsePrefs(cookies) {
  let stored = {};
  try {
    const raw = cookies.split('; ').find((part) => part.startsWith(`${COOKIE}=`));
    if (raw) stored = JSON.parse(decodeURIComponent(raw.slice(COOKIE.length + 1))) ?? {};
  } catch {
    // unreadable: use the defaults
  }
  return {
    board: known(BOARDS, stored.board, DEFAULTS.board),
    pieces: known(PIECES, stored.pieces, DEFAULTS.pieces),
    sound: known(SOUNDS, stored.sound, DEFAULTS.sound),
    volume: stored.volume >= 0 && stored.volume <= 1 ? stored.volume : DEFAULTS.volume,
  };
}

export const prefs = { ...DEFAULTS };

export function savePrefs(patch = {}) {
  Object.assign(prefs, patch);
  const value = encodeURIComponent(JSON.stringify(prefs));
  document.cookie = `${COOKIE}=${value}; Path=/; Max-Age=${YEAR_SECONDS}; SameSite=Lax`;
}

/** Resolves once every image is loaded, so a new look appears in one go. */
const loadImages = (urls) =>
  Promise.all(
    urls.map(
      (url) =>
        new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = resolve;
          image.onerror = () => reject(new Error(`Could not load ${url}`));
          image.src = url;
        }),
    ),
  );

const setVar = (name, value) => document.documentElement.style.setProperty(name, value);

const find = (list, id) => list.find((item) => item.id === id);

export const loadBoard = (id) => loadImages([boardUrl(find(BOARDS, id).file)]);
export function showBoard(id) {
  const board = find(BOARDS, id);
  setVar('--board-image', `url("${boardUrl(board.file)}")`);
  setVar('--coord-light', board.light);
  setVar('--coord-dark', board.dark);
}

export const loadPieces = (id) => loadImages(PIECE_CODES.map((code) => pieceUrl(find(PIECES, id), code)));
export function showPieces(id) {
  for (const code of PIECE_CODES) setVar(`--piece-${code}`, `url("${pieceUrl(find(PIECES, id), code)}")`);
}

/**
 * Apply the saved look at startup. The stylesheet already has the defaults, so
 * a set that cannot be downloaded leaves a playable board, not a blank one.
 */
export function applySavedPrefs() {
  Object.assign(prefs, parsePrefs(document.cookie));
  savePrefs(); // push the expiry out
  const { board, pieces } = prefs;
  const warn = (err) => console.warn(err.message);
  if (board !== DEFAULTS.board) loadBoard(board).then(() => showBoard(board), warn);
  if (pieces !== DEFAULTS.pieces) loadPieces(pieces).then(() => showPieces(pieces), warn);
}
