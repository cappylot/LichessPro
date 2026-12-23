import crypto from 'node:crypto';
import { readNdjson } from './ndjson.js';

export class LichessError extends Error {
  constructor(status, body, message) {
    super(message || `Lichess API ${status}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
    this.name = 'LichessError';
    this.status = status;
    this.body = body;
  }

  get isRateLimit() {
    return this.status === 429;
  }
}

/**
 * In-game actions a Board API player can take, mapped to their endpoint path.
 * "yes" both makes an offer and accepts the opponent's; "no" declines.
 */
export const BOARD_ACTIONS = {
  abort: 'abort',
  resign: 'resign',
  'draw-yes': 'draw/yes',
  'draw-no': 'draw/no',
  'takeback-yes': 'takeback/yes',
  'takeback-no': 'takeback/no',
  'claim-victory': 'claim-victory',
  'claim-draw': 'claim-draw',
};

/** A move or resignation must fail visibly, not hang on a dead socket. */
const PLAY_TIMEOUT_MS = 8_000;

function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Generate a PKCE verifier/challenge pair (RFC 7636, S256). */
export function createPkcePair() {
  const verifier = base64url(crypto.randomBytes(48));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function randomToken(bytes = 24) {
  return base64url(crypto.randomBytes(bytes));
}

export class LichessClient {
  /**
   * @param {object} opts
   * @param {string} opts.host        e.g. https://lichess.org
   * @param {string} opts.clientId    arbitrary OAuth client identifier
   * @param {string} opts.redirectUri absolute callback URL
   * @param {typeof fetch} [opts.fetchImpl] injectable for tests
   */
  constructor({ host, clientId, redirectUri, fetchImpl = fetch }) {
    this.host = host.replace(/\/+$/, '');
    this.clientId = clientId;
    this.redirectUri = redirectUri;
    this.fetch = fetchImpl;
  }

  authorizeUrl({ challenge, state, scopes }) {
    const url = new URL(`${this.host}/oauth`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirectUri);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('scope', scopes.join(' '));
    url.searchParams.set('state', state);
    return url.toString();
  }

  async #request(path, { token, method = 'GET', form, text, signal, stream = false } = {}) {
    const headers = { Accept: stream ? 'application/x-ndjson' : 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    } else if (text !== undefined) {
      headers['Content-Type'] = 'text/plain';
      body = text;
    }

    const res = await this.fetch(`${this.host}${path}`, { method, headers, body, signal });

    if (!res.ok) {
      let payload;
      try {
        payload = await res.json();
      } catch {
        payload = await res.text().catch(() => '');
      }
      throw new LichessError(res.status, payload);
    }
    return res;
  }

  /** Exchange an authorization code for an access token. */
  async exchangeCode({ code, verifier }) {
    const res = await this.#request('/api/token', {
      method: 'POST',
      form: {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: this.redirectUri,
        client_id: this.clientId,
      },
    });
    return res.json();
  }

  /**
   * Inspect a token without using it: returns `{ userId, scopes, expires }`,
   * or null if Lichess does not recognise it.
   *
   * Unauthenticated, so a token pasted with the wrong permissions is caught
   * here rather than at move 40 when the add-time call is refused.
   */
  async testToken(token) {
    const res = await this.#request('/api/token/test', { method: 'POST', text: token });
    const body = await res.json();
    return body?.[token] ?? null;
  }

  async revokeToken(token) {
    await this.#request('/api/token', { method: 'DELETE', token });
  }

  /** The profile of the token's owner. */
  async account(token) {
    const res = await this.#request('/api/account', { token });
    return res.json();
  }

  /**
   * Challenge `username`. Returns the challenge object; its `id` is also the
   * game id once the challenge is accepted.
   */
  async createChallenge(token, username, { base, increment, rated, color, variant = 'standard' }) {
    const res = await this.#request(`/api/challenge/${encodeURIComponent(username)}`, {
      method: 'POST',
      token,
      form: {
        'clock.limit': String(base),
        'clock.increment': String(increment),
        rated: rated ? 'true' : 'false',
        color,
        variant,
      },
    });
    return res.json();
  }

  async acceptChallenge(token, challengeId) {
    await this.#request(`/api/challenge/${encodeURIComponent(challengeId)}/accept`, { method: 'POST', token });
  }

  async cancelChallenge(token, challengeId) {
    await this.#request(`/api/challenge/${encodeURIComponent(challengeId)}/cancel`, { method: 'POST', token });
  }

  /**
   * Add `seconds` to the OPPONENT's clock.
   *
   * Requires the `challenge:write` scope. Lichess clamps the value server-side
   * to [5, 60] seconds and still answers 200, so callers must chunk larger
   * bonuses themselves — see `chunkBonus`.
   */
  async addTime(token, gameId, seconds, { signal } = {}) {
    await this.#request(`/api/round/${encodeURIComponent(gameId)}/add-time/${seconds}`, {
      method: 'POST',
      token,
      signal,
    });
  }

  /**
   * Stream a game's state as it is played. Yields `gameFull`, `gameState`,
   * `chatLine` and `opponentGone` events. Requires the `board:play` scope.
   */
  async *streamGame(token, gameId, { signal, onActivity } = {}) {
    const res = await this.#request(`/api/board/game/stream/${encodeURIComponent(gameId)}`, {
      token,
      signal,
      stream: true,
    });
    yield* readNdjson(res.body, { onActivity });
  }

  /** Play a move, in UCI, as the owner of `token`. */
  async boardMove(token, gameId, uci) {
    await this.#request(`/api/board/game/${encodeURIComponent(gameId)}/move/${encodeURIComponent(uci)}`, {
      method: 'POST',
      token,
      signal: AbortSignal.timeout(PLAY_TIMEOUT_MS),
    });
  }

  /** @param {keyof typeof BOARD_ACTIONS} action */
  async boardAction(token, gameId, action) {
    await this.#request(`/api/board/game/${encodeURIComponent(gameId)}/${BOARD_ACTIONS[action]}`, {
      method: 'POST',
      token,
      signal: AbortSignal.timeout(PLAY_TIMEOUT_MS),
    });
  }

  /**
   * Lichess's own record of a game, whose `moves` are in SAN.
   *
   * Only useful once the game is over: for ongoing games Lichess withholds the
   * last three moves here, as an anti-cheating measure.
   */
  async exportGame(token, gameId) {
    const res = await this.#request(`/game/export/${encodeURIComponent(gameId)}?moves=true&clocks=false&evals=false`, {
      token,
    });
    return res.json();
  }
}
