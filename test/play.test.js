import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import {
  LowTimeAlarm,
  Replay,
  clockNow,
  describeResult,
  formatClock,
  lowTimeMs,
  resultSound,
  runningClock,
  soundsFor,
} from '../public/play.js';

const sans = (replay) => replay.positions.slice(1).map((p) => p.san);

describe('Replay', () => {
  test('derives SAN and positions from the UCI list', () => {
    const replay = new Replay();
    replay.sync({ moves: 'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5c6 d7c6' });
    assert.deepEqual(sans(replay), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Bxc6', 'dxc6']);
    assert.equal(replay.positions[1].pieces.get('e4'), 'wP');
    assert.deepEqual(replay.positions[8].lastMove, ['d7', 'c6']);
    assert.ok(replay.destinations().get('e1').has('g1'), 'castling is offered');
  });

  test('accepts castling in either notation Lichess uses', () => {
    const opening = 'e2e4 e7e5 g1f3 b8c6 f1c4 f8c5';
    for (const castle of ['e1g1', 'e1h1']) {
      const replay = new Replay();
      replay.sync({ moves: `${opening} ${castle}` });
      assert.equal(sans(replay).at(-1), 'O-O');
      assert.equal(replay.positions.at(-1).pieces.get('f1'), 'wR');
    }
  });

  test('extends, follows a takeback, and ignores repeats', () => {
    const replay = new Replay();
    assert.equal(replay.sync({ moves: 'e2e4 e7e5' }), true);
    assert.equal(replay.sync({ moves: 'e2e4 e7e5' }), false);
    replay.sync({ moves: 'e2e4 e7e5 g1f3' });
    assert.equal(replay.ply, 3);
    replay.sync({ moves: 'e2e4' });
    assert.deepEqual(sans(replay), ['e4']);
    replay.sync({ moves: 'e2e4 c7c5' });
    assert.deepEqual(sans(replay), ['e4', 'c5']);
  });

  test('prefers the official SAN from Lichess once it is available', () => {
    const replay = new Replay();
    replay.sync({ moves: 'f2f3 e7e5 g2g4 d8h4' });
    replay.sync({ moves: 'f2f3 e7e5 g2g4 d8h4', official: { moves: 'f3 e5 g4 Qh4#' } });
    assert.deepEqual(sans(replay), ['f3', 'e5', 'g4', 'Qh4#']);
    assert.equal(replay.positions.at(-1).check, 'e1');
  });

  test('stops, rather than guessing, at a move it cannot replay', () => {
    const replay = new Replay();
    replay.sync({ moves: 'e2e4 e2e4' });
    assert.equal(replay.broken, true);
    assert.equal(replay.ply, 1);
    assert.equal(replay.destinations().size, 0);
    replay.sync({ moves: 'e2e4 e7e5' });
    assert.equal(replay.broken, false);
  });

  test('previews a promotion without changing the game', () => {
    const replay = new Replay();
    replay.sync({ moves: 'a2a4 b7b5 a4b5 a7a6 b5a6 h7h6 a6a7 h6h5' });
    assert.equal(replay.isPromotion('a7', 'b8'), true);
    assert.equal(replay.preview('a7b8n').pieces.get('b8'), 'wN');
    assert.equal(replay.positions.at(-1).pieces.get('a7'), 'wP');
  });
});

describe('clocks', () => {
  const match = {
    status: 'live',
    gameStatus: 'started',
    plies: 2,
    sideToMove: 'white',
    clocks: { white: 60_000, black: 50_000 },
    clockAgeMs: 1000,
  };

  test('only the side to move counts down, from the last report', () => {
    assert.equal(clockNow(match, 'white', 2000), 57_000);
    assert.equal(clockNow(match, 'black', 2000), 50_000);
    assert.equal(clockNow(match, 'white', 999_999), 0);
  });

  test('nothing runs before both first moves, or after the end', () => {
    assert.equal(runningClock({ ...match, plies: 1, sideToMove: 'black' }), null);
    assert.equal(runningClock({ ...match, gameStatus: 'mate' }), null);
    assert.equal(runningClock({ ...match, status: 'finished' }), null);
  });

  test('formats like Lichess', () => {
    assert.equal(formatClock(5_400_000), '1:30:00');
    assert.equal(formatClock(299_999), '04:59');
    assert.equal(formatClock(9_450), '00:09.4');
    assert.equal(formatClock(null), '–:–');
  });
});

describe('describeResult', () => {
  test('words the outcome Lichess reported', () => {
    assert.equal(describeResult({ gameStatus: 'started' }), null);
    assert.deepEqual(describeResult({ gameStatus: 'resign', winner: 'white' }), {
      score: '1-0',
      text: 'Black resigned • White is victorious',
    });
    assert.deepEqual(describeResult({ gameStatus: 'stalemate' }), { score: '½-½', text: 'Stalemate • Draw' });
    assert.equal(describeResult({ gameStatus: 'aborted' }).score, null);
  });
});

describe('sounds', () => {
  const heard = (moves) => {
    const replay = new Replay();
    replay.sync({ moves });
    return soundsFor(replay.positions.at(-1));
  };

  test('a move sounds like what it does', () => {
    assert.deepEqual(heard(''), []);
    assert.deepEqual(heard('e2e4'), ['Move']);
    assert.deepEqual(heard('e2e4 d7d5 e4d5'), ['Capture']);
    assert.deepEqual(heard('e2e4 a7a6 e4e5 d7d5 e5d6'), ['Capture'], 'en passant');
    assert.deepEqual(heard('e2e4 f7f6 d1h5'), ['Move', 'Check']);
    assert.deepEqual(heard('f2f3 e7e5 g2g4 d8h4'), ['Move', 'Checkmate']);
  });

  test('the result is heard from the player\'s side, and only by a player', () => {
    const over = { gameStatus: 'mate', winner: 'white', plies: 30 };
    assert.equal(resultSound(over, 'white'), 'Victory');
    assert.equal(resultSound(over, 'black'), 'Defeat');
    assert.equal(resultSound({ gameStatus: 'draw', plies: 30 }, 'white'), 'Draw');
    assert.equal(resultSound(over, null), null);
    assert.equal(resultSound({ gameStatus: 'aborted', plies: 1 }, 'white'), null);
    assert.equal(resultSound({ gameStatus: 'started', plies: 30 }, 'white'), null);
  });

  test('low time follows the Lichess threshold', () => {
    assert.deepEqual([5400, 180, 60, 30].map(lowTimeMs), [60_000, 22_500, 10_000, 6_000]);
  });

  test('the low-time alarm rings once, and again only after a real recovery', () => {
    const alarm = new LowTimeAlarm();
    assert.equal(alarm.check(61_000, 60_000, 0), false);
    assert.equal(alarm.check(59_000, 60_000, 1000), true);
    assert.equal(alarm.check(58_000, 60_000, 2000), false);
    assert.equal(alarm.check(80_000, 60_000, 3000), false); // an increment is not a recovery
    assert.equal(alarm.check(59_000, 60_000, 30_000), false);
    assert.equal(alarm.check(1_800_000, 60_000, 31_000), false); // a bonus is
    assert.equal(alarm.check(59_000, 60_000, 60_000), true);
  });
});
