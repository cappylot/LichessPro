/**
 * What the game panel works out for itself, kept free of the DOM so it can be
 * tested in Node.
 *
 * Lichess is the source of truth. The moves, both clocks, whose turn it is,
 * offers and the result all arrive from its Board API and are used as they
 * come. Three things are derived here because the API does not expose them
 * while a game is being played:
 *
 *   - the position and legal moves. FEN is only offered three moves late.
 *   - SAN for the move list. The stream carries UCI only; once the game is over
 *     Lichess's own SAN (`match.official`) replaces it.
 *   - the clock between two updates. Lichess reports time left per event, so
 *     the running clock counts on from the last report.
 */
import { Chess } from './vendor/chess.js';

const ONGOING = new Set(['created', 'started']);
export const isOngoing = (match) => match.status === 'live' && ONGOING.has(match.gameStatus ?? 'created');

const KING_TAKES_ROOK = { e1h1: 'e1g1', e1a1: 'e1c1', e8h8: 'e8g8', e8a8: 'e8c8' };

/** Lichess may write castling as king-takes-rook; chess.js wants king-moves-two. */
function normaliseCastling(chess, uci) {
  const target = KING_TAKES_ROOK[uci];
  return target && chess.get(uci.slice(0, 2))?.type === 'k' ? target : uci;
}

const toMove = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

function snapshot(chess, move) {
  const pieces = new Map();
  let checked = null;
  const inCheck = chess.inCheck();
  for (const cell of chess.board().flat()) {
    if (!cell) continue;
    pieces.set(cell.square, cell.color + cell.type.toUpperCase());
    if (inCheck && cell.type === 'k' && cell.color === chess.turn()) checked = cell.square;
  }
  return { pieces, lastMove: move ? [move.from, move.to] : null, check: checked, san: move?.san ?? null, capture: Boolean(move?.captured) };
}

/**
 * Turns the move list from Lichess into positions, one per half-move, reusing
 * earlier work when moves were only added.
 */
export class Replay {
  #source = null;
  #tokens = [];
  #chess = new Chess();

  constructor() {
    /** positions[n] is the board after n half-moves. */
    this.positions = [snapshot(this.#chess, null)];
    /** Set if a move could not be replayed; positions stop before it. */
    this.broken = false;
  }

  /** @returns {boolean} whether anything changed */
  sync(match) {
    const official = match.official?.moves;
    const list = official || match.moves || '';
    if (list === this.#source) return false;
    this.#source = list;

    const next = list.split(/\s+/).filter(Boolean);
    const extends_ = !this.broken && this.#tokens.every((token, i) => token === next[i]);
    if (!extends_) {
      this.#chess = new Chess();
      this.positions = [snapshot(this.#chess, null)];
      this.broken = false;
    }

    for (const token of next.slice(this.positions.length - 1)) {
      try {
        const move = this.#chess.move(official ? token : toMove(normaliseCastling(this.#chess, token)));
        // Keep Lichess's own spelling of the move where it gives one.
        this.positions.push({ ...snapshot(this.#chess, move), san: official ? token : move.san });
      } catch {
        this.broken = true;
        break;
      }
    }
    this.#tokens = next;
    return true;
  }

  get ply() {
    return this.positions.length - 1;
  }

  /** Legal moves in the latest position: from -> Set of destinations. */
  destinations() {
    const dests = new Map();
    if (this.broken) return dests;
    for (const { from, to } of this.#chess.moves({ verbose: true })) {
      if (!dests.has(from)) dests.set(from, new Set());
      dests.get(from).add(to);
    }
    return dests;
  }

  isPromotion(from, to) {
    return this.#chess.get(from)?.type === 'p' && /[18]$/.test(to);
  }

  /** The board as it will look if Lichess accepts `uci`. */
  preview(uci) {
    const chess = new Chess(this.#chess.fen());
    return snapshot(chess, chess.move(toMove(uci)));
  }
}

/**
 * Colour whose clock is running, if any. On Lichess neither clock starts until
 * both players have made their first move.
 */
export function runningClock(match) {
  return isOngoing(match) && match.gameStatus === 'started' && match.plies >= 2 ? match.sideToMove : null;
}

/** Time left for `color`, `elapsedMs` after the browser received `match`. */
export function clockNow(match, color, elapsedMs) {
  const reported = match.clocks?.[color];
  if (typeof reported !== 'number') return null;
  if (runningClock(match) !== color) return reported;
  return Math.max(0, reported - match.clockAgeMs - elapsedMs);
}

/** Sounds for reaching `position`, as Lichess plays them: the move, then what it did. */
export function soundsFor(position) {
  if (!position.lastMove) return [];
  const sounds = [position.capture ? 'Capture' : 'Move'];
  if (position.san.includes('#')) sounds.push('Checkmate');
  else if (position.check) sounds.push('Check');
  return sounds;
}

/** The jingle for a finished game, or null if none is due. */
export function resultSound(match, playAs) {
  if (!playAs || match.plies < 2 || !describeResult(match)) return null;
  if (!match.winner) return 'Draw';
  return match.winner === playAs ? 'Victory' : 'Defeat';
}

/** Lichess's threshold: an eighth of the base time, but between 10s and 60s. */
export function lowTimeMs(baseSeconds) {
  const seconds = baseSeconds < 60 ? Math.max(2, baseSeconds * 0.2) : Math.max(10, baseSeconds * 0.125);
  return Math.min(60, seconds) * 1000;
}

/**
 * Rings once when the clock runs low, and not again until it has recovered well
 * clear of the threshold, so an increment does not set it off every move.
 */
export class LowTimeAlarm {
  #armed = true;
  #quietUntil = 0;

  /** @returns {boolean} whether to ring now */
  check(ms, thresholdMs, now) {
    if (!this.#armed) {
      if (ms > 1.5 * thresholdMs) this.#armed = true;
      return false;
    }
    if (ms >= thresholdMs || now < this.#quietUntil) return false;
    this.#armed = false;
    this.#quietUntil = now + 20_000;
    return true;
  }
}

/** 1:30:00 · 05:00 · 00:09.4 — tenths in the last ten seconds, as on Lichess. */
export function formatClock(ms) {
  if (ms === null || ms === undefined) return '–:–';
  const pad = (n) => String(n).padStart(2, '0');
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = pad(Math.floor((total % 3600) / 60));
  const s = pad(total % 60);
  if (h > 0) return `${h}:${m}:${s}`;
  return ms < 10_000 ? `${m}:${s}.${Math.floor((ms % 1000) / 100)}` : `${m}:${s}`;
}

const REASONS = {
  mate: 'Checkmate',
  stalemate: 'Stalemate',
  draw: 'Draw',
  outoftime: 'Time out',
  cheat: 'Cheat detected',
  noStart: 'No first move',
  insufficientMaterialClaim: 'Insufficient material',
};

/** @returns {{score: string|null, text: string}|null} null while the game is on */
export function describeResult(match) {
  const { gameStatus: status, winner } = match;
  if (!status || ONGOING.has(status)) return null;
  if (status === 'aborted') return { score: null, text: 'Game aborted' };

  const loser = winner === 'white' ? 'Black' : 'White';
  let reason = REASONS[status] ?? 'Game over';
  if (status === 'resign') reason = `${loser} resigned`;
  if (status === 'timeout') reason = winner ? `${loser} left the game` : 'A player left the game';

  if (winner) {
    const name = winner === 'white' ? 'White' : 'Black';
    return { score: winner === 'white' ? '1-0' : '0-1', text: `${reason} • ${name} is victorious` };
  }
  if (status === 'noStart' || status === 'unknownFinish') return { score: null, text: reason };
  return { score: '½-½', text: status === 'draw' ? 'Draw' : `${reason} • Draw` };
}
