import { LichessError } from './lichess.js';
import { logger } from './log.js';
import { COLORS, chunkBonus, countPlies, duePeriods, opposite, plannedTotal, sideToMove } from './timecontrol.js';

// Lichess keep-alives arrive every ~7s. Two missed ones means the socket is dead,
// and someone may be playing off this stream with their clock running.
const STREAM_IDLE_TIMEOUT_MS = 16_000;
const MOVE_RETRY_DELAYS_MS = [250, 500, 1000, 2000];
const MAX_CHUNK_ATTEMPTS = 20;

const sleepDefault = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error('aborted'));
    }, { once: true });
  });

/** A move or action refused here, before it reached Lichess. */
export class PlayError extends Error {}

const playerInfo = (player, seat) => ({
  username: player.name ?? player.id,
  title: player.title ?? null,
  rating: player.rating ?? null,
  provisional: Boolean(player.provisional),
  seat,
});

/**
 * Watches one Lichess game, hands out bonus time at the configured moves, and
 * relays the host's own moves when they play from this app.
 *
 * Two facts drive the whole design:
 *
 *  1. `POST /api/round/{id}/add-time/{s}` adds time to the *opponent's* clock,
 *     so giving White 30 minutes requires Black's token, and vice versa. Both
 *     players must therefore have authorised the app.
 *  2. Lichess clamps every add-time call to 60 seconds server-side and still
 *     answers 200 OK. A 30-minute bonus is 30 calls, paced to stay inside the
 *     API rate limit.
 *
 * Those two facts together give the delivery its shape. Because add-time
 * credits the *opponent*, White's bonus is paid with Black's token and Black's
 * with White's: the two colours never share a rate-limit bucket, so they are
 * delivered on independent lanes that run concurrently. Within a lane the
 * calls stay strictly serial — Lichess asks for one request at a time per
 * token. A both-players bonus therefore costs one delivery window, not two.
 *
 * Delivery is idempotent and resumable: progress is recorded per
 * (colour, move) key after every single chunk, so a crash mid-bonus resumes
 * where it left off instead of double-paying.
 */
export class Arbiter {
  /**
   * Pending deliveries, keyed by the colour whose token pays for them.
   * Each lane is drained strictly one call at a time; separate lanes run
   * concurrently because they spend different tokens.
   */
  #lanes = new Map();
  /**
   * Keys currently being delivered. A delivery is off the queue but not yet
   * `done` for the ~15s it takes to make 30 calls, and every one of those
   * calls pushes a fresh gameState — without this guard, reconciling on those
   * events would queue the same bonus again and pay it twice.
   */
  #inFlight = new Set();
  /**
   * token -> moves and other player actions currently in flight on it. The
   * host's token both plays their moves and pays their opponent's bonus, and
   * Lichess wants one request at a time per token, so the bonus lane gives way.
   */
  #urgent = new Map();
  /** Seat whose token carries the current stream; `opponentGone` is relative to it. */
  #streamSeat = null;

  /**
   * @param {object} opts
   * @param {import('./lichess.js').LichessClient} opts.client
   * @param {string} opts.gameId
   * @param {object} opts.spec              normalised time-control spec
   * @param {object} opts.seats             { a: {token,userId,username}, b: {...} }
   * @param {object} opts.record            mutable persisted record (see server/store)
   * @param {() => void} opts.onChange      called whenever `record` changes
   * @param {number} [opts.intervalMs]      pacing between add-time calls
   */
  constructor({ client, gameId, spec, seats, record, onChange, intervalMs = 200, sleep = sleepDefault }) {
    this.client = client;
    this.gameId = gameId;
    this.spec = spec;
    this.seats = seats;
    this.record = record;
    this.onChange = onChange ?? (() => {});
    this.intervalMs = intervalMs;
    this.sleep = sleep;
    this.log = logger(`arbiter:${gameId}`);

    /** colour -> seat key ('a' | 'b'), learned from the gameFull event. */
    this.colorSeat = record.colorSeat ?? null;
    this.plies = 0;
    this.clocks = { white: null, black: null };
    this.finished = false;
  }

  get deliveries() {
    this.record.deliveries ??= {};
    return this.record.deliveries;
  }

  /** The lane that pays `giver`'s token, created on first use. */
  #lane(giver) {
    let lane = this.#lanes.get(giver);
    if (!lane) {
      lane = { queue: [], pumping: false };
      this.#lanes.set(giver, lane);
    }
    return lane;
  }

  /** Token belonging to the player of `color`. */
  #tokenFor(color) {
    const seat = this.colorSeat?.[color];
    return seat ? this.seats[seat]?.token : null;
  }

  #touch(patch) {
    Object.assign(this.record, patch);
    this.onChange();
  }

  #note(level, message, extra) {
    this.log[level](message, extra);
    this.record.events ??= [];
    this.record.events.push({ at: new Date().toISOString(), level, message, ...extra });
    if (this.record.events.length > 300) this.record.events.splice(0, this.record.events.length - 300);
    this.onChange();
  }

  /**
   * Connect to the game stream and keep it alive until the game ends or
   * `signal` aborts. Reconnects with backoff; on every reconnect the fresh
   * `gameFull` event re-synchronises state, so a bonus missed while
   * disconnected is delivered as soon as the stream is back.
   *
   * The host's token (the first seat) carries the stream for as long as Lichess
   * accepts it. An open Board stream is what marks a player as present, so
   * streaming as the opponent while the host plays in this app would make the
   * host look gone and let their opponent claim the win. The other seat is only
   * a fallback for a token Lichess refuses outright.
   */
  async run(signal) {
    let attempt = 0;
    let seatIndex = 0;
    const seatKeys = Object.keys(this.seats);

    while (!this.finished && !signal.aborted) {
      const seatKey = seatKeys[seatIndex % seatKeys.length];
      const token = this.seats[seatKey]?.token;
      if (!token) throw new Error(`No token for seat ${seatKey}`);

      try {
        this.#streamSeat = seatKey;
        await this.#consumeStream(token, signal, () => {
          attempt = 0;
        });
        if (this.finished || signal.aborted) break;
        throw new Error('closed by Lichess');
      } catch (err) {
        if (signal.aborted) break;
        if (this.finished) break;
        if (err instanceof LichessError && !err.isRateLimit && err.status < 500) seatIndex += 1;
        attempt += 1;
        const wait = Math.min(30_000, 1000 * 2 ** Math.min(attempt - 1, 5));
        this.record.stream = 'reconnecting';
        this.record.opponentGone = null;
        this.#note('warn', `Game stream dropped (${err.message}); reconnecting in ${Math.round(wait / 1000)}s`, {
          attempt,
        });
        try {
          await this.sleep(wait, signal);
        } catch {
          break;
        }
      }
    }
  }

  async #consumeStream(token, signal, onSynced) {
    const streamAbort = new AbortController();
    const onOuterAbort = () => streamAbort.abort(signal.reason);
    signal.addEventListener('abort', onOuterAbort, { once: true });

    // Watchdog: Lichess sends a newline every ~7s. Silence means a dead socket
    // that would otherwise hang forever without an error.
    let idleTimer = null;
    const kick = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => streamAbort.abort(new Error('stream idle')), STREAM_IDLE_TIMEOUT_MS);
    };
    kick();

    try {
      const events = this.client.streamGame(token, this.gameId, {
        signal: streamAbort.signal,
        onActivity: kick,
      });
      for await (const event of events) {
        kick();
        if (event.type === 'gameFull') onSynced();
        await this.#onEvent(event);
        if (this.finished) break;
      }
    } finally {
      clearTimeout(idleTimer);
      signal.removeEventListener('abort', onOuterAbort);
      streamAbort.abort(new Error('stream closed'));
    }
  }

  async #onEvent(event) {
    switch (event.type) {
      case 'gameFull':
        this.record.stream = 'live';
        this.#learnColors(event);
        this.#applyState(event.state);
        break;
      case 'gameState':
        this.#applyState(event);
        break;
      case 'opponentGone':
        this.#onOpponentGone(event);
        return;
      default:
        return; // chatLine is not our business
    }
    await this.#reconcile();
  }

  /** Only meaningful to the host, so ignored when streaming as their opponent. */
  #onOpponentGone(event) {
    if (this.#streamSeat !== Object.keys(this.seats)[0]) return;
    this.#touch({
      opponentGone: event.gone
        ? {
            // An absolute time, so a page opened later still counts down right.
            claimAt:
              typeof event.claimWinInSeconds === 'number' ? Date.now() + event.claimWinInSeconds * 1000 : null,
          }
        : null,
    });
  }

  /** Map colours to seats using the immutable player info in `gameFull`. */
  #learnColors(full) {
    const mapping = {};
    for (const color of COLORS) {
      const playerId = full[color]?.id;
      const seat = Object.keys(this.seats).find((k) => this.seats[k]?.userId === playerId);
      if (seat) mapping[color] = seat;
    }
    if (Object.keys(mapping).length !== 2) {
      this.#note('error', 'Could not match both Lichess players to authorised seats', {
        white: full.white?.id,
        black: full.black?.id,
      });
      return;
    }
    this.colorSeat = mapping;
    this.#touch({
      colorSeat: mapping,
      players: {
        white: playerInfo(full.white, mapping.white),
        black: playerInfo(full.black, mapping.black),
      },
    });
  }

  #applyState(state) {
    if (!state) return;
    this.plies = countPlies(state.moves);
    this.clocks = { white: state.wtime ?? null, black: state.btime ?? null };

    const offer = (kind) => (state[`w${kind}`] ? 'white' : state[`b${kind}`] ? 'black' : null);

    this.#touch({
      moves: state.moves ?? '',
      plies: this.plies,
      movesCompleted: { white: Math.ceil(this.plies / 2), black: Math.floor(this.plies / 2) },
      sideToMove: sideToMove(this.plies),
      clocks: this.clocks,
      // Lichess reports time left as of now; the page counts on from here.
      clocksAt: Date.now(),
      firstMoveMs: state.expiration ? state.expiration.millisToMove - state.expiration.idleMillis : null,
      drawOffer: offer('draw'),
      takebackOffer: offer('takeback'),
      gameStatus: state.status ?? this.record.gameStatus,
      winner: state.winner ?? null,
    });

    // Verify deliveries against the clock. A player who is not to move has a
    // frozen clock, so while the ply count is unchanged any increase is
    // exactly what we added.
    //
    // This is recomputed on every state rather than once at the end of a
    // delivery: the 200 OK for the final add-time call can arrive before the
    // gameState it triggered, so the last chunk is often still unobserved at
    // the moment delivery finishes.
    for (const rec of Object.values(this.deliveries)) {
      if (rec.baselinePlies === undefined) continue;
      if (rec.baselinePlies === this.plies && rec.baselineFrozen) {
        // Recomputed from the baseline, not accumulated, so a coalesced or
        // missed event self-corrects on the next one.
        rec.observedGainMs = (this.clocks[rec.color] ?? 0) - rec.baselineClockMs;
        if (rec.done && !rec.verified) rec.verified = rec.observedGainMs >= rec.planned * 1000 * 0.95;
      } else if (rec.baselinePlies !== this.plies && rec.verified !== true) {
        rec.observable = false; // a move was played; the clock is no longer frozen
      }
    }

    if (state.status && state.status !== 'started' && state.status !== 'created') {
      this.finished = true;
      this.record.opponentGone = null;
      this.#note('info', `Game finished: ${state.status}${state.winner ? ` (${state.winner} wins)` : ''}`);
    }
  }

  /** Run `work` ahead of any bonus being paid with the same token. */
  async #urgently(token, work) {
    const active = this.#urgent.get(token) ?? new Set();
    this.#urgent.set(token, active);
    const promise = work();
    active.add(promise);
    try {
      return await promise;
    } finally {
      active.delete(promise);
    }
  }

  async #yieldToPlayer(token) {
    const active = this.#urgent.get(token);
    while (active?.size) await Promise.allSettled([...active]);
  }

  #playerToken(seat) {
    if (this.finished) throw new PlayError('The game is over');
    if (!this.colorSeat) throw new PlayError('Still connecting to the game on Lichess');
    return this.seats[seat].token;
  }

  /**
   * Play `uci` for `seat`. Lichess alone decides whether it is legal; the board
   * changes when the move comes back on the stream, not when this resolves.
   *
   * @param {number} ply half-moves already played in the position the player was
   *        looking at. Rejecting a mismatch keeps a stale page, or a retry of a
   *        move that did land, from playing into a different position.
   */
  async play(seat, uci, ply) {
    const token = this.#playerToken(seat);
    if (ply !== this.plies) throw new PlayError('The position has changed since you made that move');

    await this.#urgently(token, async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await this.client.boardMove(token, this.gameId, uci);
        } catch (err) {
          // After a lost response the move may have been played all the same, in
          // which case the retry is refused. The stream has the truth.
          if (this.plies > ply) return undefined;
          const transient = !(err instanceof LichessError) || err.isRateLimit || err.status >= 500;
          const canRetry = transient && attempt < MOVE_RETRY_DELAYS_MS.length;
          if (!canRetry && attempt === 0) throw err;
          await this.sleep(MOVE_RETRY_DELAYS_MS[Math.min(attempt, MOVE_RETRY_DELAYS_MS.length - 1)]);
          if (this.plies > ply) return undefined;
          if (!canRetry || this.finished) throw err;
        }
      }
    });
  }

  /** Resign, offer or answer a draw, and so on. See `BOARD_ACTIONS`. */
  async act(seat, action) {
    const token = this.#playerToken(seat);
    await this.#urgently(token, () => this.client.boardAction(token, this.gameId, action));
  }

  /** Queue any bonus that is now owed and not yet fully delivered. */
  async #reconcile() {
    if (this.finished || !this.colorSeat) return;

    const doneKeys = new Set(Object.entries(this.deliveries).filter(([, r]) => r.done).map(([k]) => k));
    for (const due of duePeriods(this.spec, this.plies, doneKeys)) {
      this.#enqueue({
        key: due.key,
        color: due.color,
        target: due.bonus,
        reason: `move ${due.afterMove}`,
      });
    }
    this.#startPumps();
  }

  /** Manually give a player extra time outside the schedule. */
  requestTopUp(color, seconds, reason = 'manual top-up') {
    const key = `${color}:manual:${Date.now()}`;
    this.#enqueue({ key, color, target: seconds, reason });
    this.#startPumps();
    return key;
  }

  /**
   * Kick every lane that has work, without blocking the stream reader.
   * Deliveries take tens of seconds; the stream must keep flowing meanwhile so
   * clock observations and game-over detection stay live.
   */
  #startPumps() {
    for (const [giver, lane] of this.#lanes) {
      if (lane.pumping || lane.queue.length === 0) continue;
      this.#pump(lane).catch((err) => this.#note('error', `Delivery queue crashed (${giver} token): ${err.message}`));
    }
  }

  #enqueue(job) {
    // The giver spends the token, so it picks the lane: a White bonus is paid
    // by Black and queues behind Black's other calls, not behind White's.
    const lane = this.#lane(opposite(job.color));
    if (this.#inFlight.has(job.key) || lane.queue.some((queued) => queued.key === job.key)) return;

    const rec = (this.deliveries[job.key] ??= {
      color: job.color,
      target: job.target,
      planned: plannedTotal(job.target),
      reason: job.reason,
      deliveredSeconds: 0,
      calls: 0,
      done: false,
      observable: null,
      error: null,
    });
    if (rec.done) return;
    lane.queue.push(job);
    this.#note('info', `Bonus owed: ${job.color} +${job.target}s (${job.reason})`, { key: job.key });
  }

  /**
   * Drain one lane, a single delivery at a time — never parallel calls on the
   * same token. Other lanes pump concurrently; they spend a different one.
   */
  async #pump(lane) {
    if (lane.pumping) return;
    lane.pumping = true;
    try {
      while (lane.queue.length > 0 && !this.finished) {
        const job = lane.queue.shift();
        this.#inFlight.add(job.key);
        try {
          await this.#deliver(job);
        } catch (err) {
          const rec = this.deliveries[job.key];
          if (rec) {
            rec.error = err.message;
            this.onChange();
          }
          this.#note('error', `Failed to deliver ${job.color} bonus: ${err.message}`, { key: job.key });
        } finally {
          this.#inFlight.delete(job.key);
        }
      }
    } finally {
      lane.pumping = false;
    }
  }

  async #deliver(job) {
    const rec = this.deliveries[job.key];
    if (!rec || rec.done) return;

    const giverToken = this.#tokenFor(opposite(job.color));
    if (!giverToken) throw new Error(`No token for ${opposite(job.color)} to give time with`);

    // Baseline for verification. The clock of a player who is NOT to move is
    // frozen, so any increase while the ply count is unchanged is exactly what
    // we added. That is the normal case: a bonus fires as the player completes
    // their move, handing the turn over.
    if (rec.baselinePlies === undefined) {
      rec.baselinePlies = this.plies;
      rec.baselineClockMs = this.clocks[job.color] ?? 0;
      rec.baselineFrozen = sideToMove(this.plies) !== job.color;
      rec.observable = rec.baselineFrozen;
      rec.startedAt = new Date().toISOString();
      this.onChange();
    }

    const allChunks = chunkBonus(rec.target);
    const alreadyPaid = rec.calls;
    const remaining = allChunks.slice(alreadyPaid);

    this.#note('info', `Adding ${rec.target}s to ${job.color} in ${remaining.length} calls of <=60s`, {
      key: job.key,
    });

    for (const seconds of remaining) {
      if (this.finished) {
        this.#note('warn', `Game ended mid-bonus; ${job.color} received ${rec.deliveredSeconds}s of ${rec.target}s`, {
          key: job.key,
        });
        this.onChange();
        return;
      }
      await this.#yieldToPlayer(giverToken);
      await this.#addTimeWithRetry(giverToken, seconds, job);
      rec.calls += 1;
      rec.deliveredSeconds += seconds;
      this.onChange();
      if (rec.calls < allChunks.length) await this.sleep(this.intervalMs);
    }

    rec.done = true;
    rec.finishedAt = new Date().toISOString();
    // May still flip to true when the gameState for the final call arrives.
    rec.verified = rec.observable === true && (rec.observedGainMs ?? 0) >= rec.planned * 1000 * 0.95;
    this.onChange();

    this.#note('info', `Delivered ${rec.deliveredSeconds}s to ${job.color} in ${rec.calls} calls`, { key: job.key });
  }

  async #addTimeWithRetry(token, seconds, job) {
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        await this.client.addTime(token, this.gameId, seconds);
        return;
      } catch (err) {
        const rateLimited = err instanceof LichessError && err.isRateLimit;
        const transient = rateLimited || !(err instanceof LichessError);

        if (!transient) {
          // 4xx other than 429 means Lichess refuses: game over, time odds not
          // allowed, token revoked. Retrying will not help.
          throw new Error(`add-time rejected (${err.status}): ${JSON.stringify(err.body)}`);
        }
        if (attempt >= MAX_CHUNK_ATTEMPTS) throw new Error(`add-time failed after ${attempt} attempts: ${err.message}`);

        const wait = rateLimited
          ? Math.min(60_000, 2000 * 2 ** Math.min(attempt - 1, 4))
          : Math.min(10_000, 500 * 2 ** Math.min(attempt - 1, 4));
        this.#note('warn', `add-time ${rateLimited ? 'rate limited' : 'failed'}, retrying in ${wait}ms`, {
          key: job.key,
          attempt,
        });
        await this.sleep(wait);
      }
    }
  }
}
