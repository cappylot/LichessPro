/**
 * The game itself: board, a clock on either side of it, and the move list, laid
 * out like Lichess.
 *
 * Nothing the player does changes the game state here. A move is shown as
 * pending, sent to Lichess, and becomes real when Lichess reports it back.
 */
import { createBoard } from './board.js';
import { api, clear, el, fill, setClass, setText } from './dom.js';
import {
  LowTimeAlarm,
  Replay,
  clockNow,
  describeResult,
  formatClock,
  isOngoing,
  lowTimeMs,
  resultSound,
  runningClock,
  soundsFor,
} from './play.js';
import { prefs } from './prefs.js';
import { loadSounds, play } from './sound.js';

const FIRST_MOVE_WARNING_MS = 8_000;
// Keeps the result jingle clear of the checkmate sound, as Lichess does.
const MATE_JINGLE_DELAY_MS = 600;
const CONFIRM_MS = 5_000;
const capital = (word) => word[0].toUpperCase() + word.slice(1);
const opposite = (color) => (color === 'white' ? 'black' : 'white');

function buildPlayerBar(position) {
  const clock = el('div', { className: 'clock', role: 'timer' });
  const swatch = el('span');
  const title = el('span', { className: 'clock-title' });
  const name = el('span', { className: 'clock-name' });
  const rating = el('span', { className: 'clock-rating' });
  const root = el(
    'div',
    { className: `player-bar at-${position}` },
    clock,
    el('div', { className: 'clock-user' }, swatch, title, name, rating),
  );
  return {
    root,
    update(match, color) {
      const player = match.players?.[color];
      swatch.className = `swatch ${color}`;
      setText(title, player?.title ?? '');
      title.hidden = !player?.title;
      setText(name, player?.username ?? capital(color));
      setText(rating, player?.rating ? `${player.rating}${player.provisional ? '?' : ''}` : '');
    },
    tick(match, color, elapsed) {
      const ms = clockNow(match, color, elapsed);
      setText(clock, formatClock(ms));
      setClass(clock, 'is-running', runningClock(match) === color);
      setClass(clock, 'is-low', ms !== null && ms < lowTimeMs(match.spec.base));
    },
  };
}

function buildMoveList(onSelect) {
  const list = el('div', { className: 'moves', role: 'group', 'aria-label': 'Moves' });
  const result = el('div', { className: 'result' });
  let buttons = [];
  let sans = [];

  return {
    root: list,
    /** @param {string[]} next SAN per half-move */
    setMoves(next) {
      let keep = 0;
      while (keep < sans.length && sans[keep] === next[keep]) keep += 1;
      for (const button of buttons.splice(keep)) button.remove();
      for (const index of [...list.querySelectorAll('.index')].slice(Math.ceil(keep / 2))) index.remove();
      result.remove();
      next.slice(keep).forEach((san, offset) => {
        const ply = keep + offset + 1;
        if (ply % 2 === 1) list.append(el('span', { className: 'index', textContent: (ply + 1) / 2 }));
        const button = el('button', { className: 'move', type: 'button', textContent: san });
        button.addEventListener('click', () => onSelect(ply));
        buttons.push(button);
        list.append(button);
      });
      sans = next;
    },
    setResult(outcome) {
      if (!outcome) return result.remove();
      fill(result, outcome.score ? el('strong', { textContent: outcome.score }) : null, outcome.text);
      if (!result.isConnected) {
        list.append(result);
        list.scrollTop = list.scrollHeight;
      }
    },
    setCurrent(ply) {
      buttons.forEach((button, index) => setClass(button, 'is-current', index + 1 === ply));
      const current = buttons[ply - 1];
      if (!current || ply === buttons.length) list.scrollTop = ply === 0 ? 0 : list.scrollHeight;
      else list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2;
    },
  };
}

/** A button that asks once more before doing something that cannot be undone. */
function confirmButton(label, question, onConfirm) {
  const button = el('button', { className: 'btn ghost', type: 'button', textContent: label });
  let timer = null;
  const disarm = () => {
    clearTimeout(timer);
    timer = null;
    setText(button, label);
    setClass(button, 'danger', false);
  };
  button.addEventListener('click', () => {
    if (timer) {
      disarm();
      onConfirm();
      return;
    }
    setText(button, question);
    setClass(button, 'danger', true);
    timer = setTimeout(disarm, CONFIRM_MS);
  });
  button.addEventListener('blur', disarm);
  return button;
}

export function buildPlayPanel(matchId) {
  const replay = new Replay();
  let state = null;
  let receivedAt = 0;
  let viewed = 0; // ply on the board
  let flipped = false;
  let pending = null; // { uci, position, moves, sentAt }, sent but not yet reported by Lichess
  let failure = null; // { text, moves }
  let drawnKey = null;
  const lowTime = new LowTimeAlarm();
  let warnedFirstMove = false;

  const board = createBoard({ onMove: sendMove, isPromotion: (from, to) => replay.isPromotion(from, to) });
  const bars = { top: buildPlayerBar('top'), bottom: buildPlayerBar('bottom') };
  const moves = buildMoveList(view);

  // --- Navigation ----------------------------------------------------------

  const navButton = (label, text, onClick) => {
    const button = el('button', { type: 'button', textContent: text, title: label, 'aria-label': label });
    button.addEventListener('click', onClick);
    return button;
  };
  const nav = {
    flip: navButton('Flip board', '⇅', () => {
      flipped = !flipped;
      render();
    }),
    first: navButton('First move', '⏮︎', () => view(0)),
    previous: navButton('Previous move', '◀︎', () => view(viewed - 1)),
    next: navButton('Next move', '▶︎', () => view(viewed + 1)),
    last: navButton('Latest move', '⏭︎', () => view(replay.ply)),
  };

  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.('input, select, textarea')) return;
    const target = { ArrowLeft: viewed - 1, ArrowRight: viewed + 1, ArrowUp: 0, ArrowDown: replay.ply }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    view(target);
  });

  function view(ply) {
    const from = viewed;
    viewed = Math.min(Math.max(ply, 0), replay.ply);
    if (viewed === from + 1) soundsFor(replay.positions[viewed]).forEach(play);
    render();
  }

  // --- Playing -------------------------------------------------------------

  async function sendMove(uci) {
    const { match } = state;
    const mine = { uci, position: replay.preview(uci), moves: match.moves, sentAt: Date.now() };
    pending = mine;
    failure = null;
    play(mine.position.capture ? 'Capture' : 'Move');
    render();
    try {
      await api(`/api/matches/${matchId}/move`, {
        method: 'POST',
        body: JSON.stringify({ uci, ply: match.plies }),
      });
      // Stays pending: the board follows the stream, not this response.
    } catch (err) {
      if (pending !== mine) return; // Lichess has already moved the game on
      pending = null;
      failure = { text: `Move not played. ${err.message}`, moves: state.match.moves };
      render();
    }
  }

  async function act(action) {
    failure = null;
    try {
      await api(`/api/matches/${matchId}/action`, { method: 'POST', body: JSON.stringify({ action }) });
    } catch (err) {
      failure = { text: err.message, moves: state.match.moves };
    }
    render();
  }

  const actionButton = (label, action, className = 'btn secondary') => {
    const button = el('button', { className, type: 'button', textContent: label });
    button.addEventListener('click', () => act(action));
    return button;
  };

  const status = el('div', { className: 'game-status', role: 'status' });
  const offer = el('div', { className: 'game-offer', role: 'status' });
  const abort = confirmButton('Abort', 'Abort game?', () => act('abort'));
  const takeback = actionButton('Takeback', 'takeback-yes', 'btn ghost');
  const draw = confirmButton('Draw', 'Offer draw?', () => act('draw-yes'));
  const resign = confirmButton('Resign', 'Resign?', () => act('resign'));
  const actions = el('div', { className: 'game-actions btn-row' }, abort, takeback, draw, resign);
  let offerKey = null;

  function currentOffer() {
    const { match, playAs } = state;
    if (!playAs || !isOngoing(match)) return null;
    if (match.drawOffer === opposite(playAs)) return 'draw';
    if (match.takebackOffer === opposite(playAs)) return 'takeback';
    if (match.opponentGone && match.opponentGone.claimInMs !== null) return claimIn() > 0 ? 'gone' : 'claim';
    return null;
  }

  const claimIn = () => (state.match.opponentGone?.claimInMs ?? 0) - (performance.now() - receivedAt);

  /** The buttons are only rebuilt when the offer changes, so a click always lands. */
  function drawOffer() {
    const key = currentOffer();
    if (key === offerKey) return;
    offerKey = key;
    offer.hidden = !key;
    const row = (...buttons) => el('div', { className: 'btn-row' }, buttons);
    if (key === 'draw') {
      fill(offer, 'Your opponent offers a draw.', row(actionButton('Accept', 'draw-yes'), actionButton('Decline', 'draw-no')));
    } else if (key === 'takeback') {
      fill(
        offer,
        'Your opponent proposes a takeback.',
        row(actionButton('Accept', 'takeback-yes'), actionButton('Decline', 'takeback-no')),
      );
    } else if (key === 'gone') {
      fill(offer, 'Your opponent left the game. You can claim the win if they do not come back.');
    } else if (key === 'claim') {
      fill(
        offer,
        'Your opponent left the game.',
        row(actionButton('Claim victory', 'claim-victory'), actionButton('Call draw', 'claim-draw')),
      );
    } else {
      clear(offer);
    }
  }

  function describeStatus(elapsed) {
    const { match, playAs } = state;
    if (failure) return { text: failure.text, tone: 'is-bad' };
    if (replay.broken) {
      return { text: 'This position cannot be shown here. Continue on Lichess.', tone: 'is-bad' };
    }
    if (!isOngoing(match)) {
      // The move list already carries the result.
      return { text: describeResult(match) ? '' : 'Not watching this game any more' };
    }
    if (match.stream === 'reconnecting') return { text: 'Reconnecting to Lichess…', tone: 'is-bad' };
    if (!match.players) return { text: 'Connecting to the game…' };
    if (pending && Date.now() - pending.sentAt > 700) return { text: 'Sending your move to Lichess…' };

    const yours = match.sideToMove === playAs;
    let text = playAs ? (yours ? 'Your turn' : 'Waiting for your opponent') : `${capital(match.sideToMove)} to play`;
    if (match.firstMoveMs !== null) {
      const seconds = Math.max(0, Math.ceil((match.firstMoveMs - match.clockAgeMs - elapsed) / 1000));
      text += ` · ${seconds}s to play the first move`;
    }
    return { text, tone: yours ? 'is-you' : null };
  }

  // --- Layout --------------------------------------------------------------

  const root = el(
    'section',
    { className: 'game' },
    bars.top.root,
    board.root,
    el(
      'div',
      { className: 'game-panel' },
      el('div', { className: 'move-nav' }, Object.values(nav)),
      moves.root,
      status,
      offer,
      actions,
    ),
    bars.bottom.root,
  );
  offer.hidden = true;

  const orientation = () => {
    const natural = state.playAs ?? 'white';
    return flipped ? opposite(natural) : natural;
  };

  function soundClockWarnings(elapsed) {
    const { match, playAs } = state;
    if (!playAs) return;
    if (runningClock(match) === playAs) {
      const ms = clockNow(match, playAs, elapsed);
      if (ms !== null && lowTime.check(ms, lowTimeMs(match.spec.base), performance.now())) play('LowTime');
    } else if (isOngoing(match) && match.firstMoveMs !== null && match.sideToMove === playAs && !warnedFirstMove) {
      if (match.firstMoveMs - match.clockAgeMs - elapsed >= FIRST_MOVE_WARNING_MS) return;
      warnedFirstMove = true;
      play('LowTime');
    }
  }

  /** Only for what happened while this page was open, never for catching up. */
  function soundUpdate(before, match, wasPending) {
    const mate = match.gameStatus === 'mate';
    if (before.moves !== match.moves && match.plies > before.plies) {
      const sounds = soundsFor(replay.positions[replay.ply]);
      // Our own move was already heard when it was made.
      sounds.slice(wasPending && match.plies === before.plies + 1 ? 1 : 0).forEach(play);
    }
    const jingle = isOngoing(before) ? resultSound(match, state.playAs) : null;
    if (jingle) setTimeout(play, mate ? MATE_JINGLE_DELAY_MS : 0, jingle);
  }

  function tick() {
    if (!state) return;
    const elapsed = performance.now() - receivedAt;
    soundClockWarnings(elapsed);
    bars.top.tick(state.match, opposite(orientation()), elapsed);
    bars.bottom.tick(state.match, orientation(), elapsed);
    drawOffer();
    const { text, tone } = describeStatus(elapsed);
    setText(status, text);
    setClass(status, 'is-you', tone === 'is-you');
    setClass(status, 'is-bad', tone === 'is-bad');
  }
  setInterval(tick, 100);
  loadSounds(prefs.sound).catch((err) => console.warn(`Sounds unavailable: ${err.message}`));

  function render() {
    const { match, playAs } = state;
    const live = isOngoing(match);
    const latest = viewed === replay.ply;
    const canMove = live && latest && !pending && playAs !== null && playAs === match.sideToMove && !replay.broken;

    // Bonus delivery pushes an update every ~200ms. Only touch the board when
    // it would look different, so a piece being dragged stays in hand.
    const key = [viewed, replay.ply, match.moves, orientation(), canMove, pending?.uci].join('|');
    if (key !== drawnKey) {
      drawnKey = key;
      board.set({
        position: pending && latest ? pending.position : replay.positions[viewed],
        dests: canMove ? replay.destinations() : new Map(),
        orientation: orientation(),
      });
      moves.setCurrent(viewed);
    }

    bars.top.update(match, opposite(orientation()));
    bars.bottom.update(match, orientation());

    nav.first.disabled = nav.previous.disabled = viewed === 0;
    nav.next.disabled = nav.last.disabled = latest;

    actions.hidden = !live || !playAs;
    abort.hidden = match.plies >= 2;
    resign.hidden = draw.hidden = takeback.hidden = match.plies < 2;
    draw.disabled = match.drawOffer === playAs;
    takeback.disabled = match.takebackOffer === playAs;
    draw.title = draw.disabled ? 'Draw offered' : '';
    takeback.title = takeback.disabled ? 'Takeback proposed' : '';

    const yours = live && playAs && playAs === match.sideToMove;
    document.title = `${yours ? 'Your turn' : live ? 'Playing' : 'Game over'} — LichessPro`;
    tick();
  }

  return {
    root,
    update(next) {
      const wasLatest = viewed === replay.ply;
      const before = state?.match;
      const previousMoves = before?.moves;
      const wasPending = pending !== null;
      state = next;
      receivedAt = performance.now();

      const { match } = next;
      if (pending && (match.moves !== pending.moves || !isOngoing(match))) pending = null;
      if (failure && match.moves !== failure.moves) failure = null;

      if (replay.sync(match)) {
        moves.setMoves(replay.positions.slice(1).map((position) => position.san));
        drawnKey = null;
      }
      // A new move always brings the board back to the game, as on Lichess.
      if (wasLatest || match.moves !== previousMoves) viewed = replay.ply;
      viewed = Math.min(viewed, replay.ply);
      moves.setResult(describeResult(match));
      if (before) soundUpdate(before, match, wasPending);
      render();
    },
  };
}
