# LichessPro

Play games on Lichess with **multi-period, FIDE-style time controls** — the kind
Lichess itself does not offer.

The canonical example is the FIDE classical control:

> **90 minutes for the first 40 moves, then +30 minutes, with a 30-second
> increment from move one.**

Lichess challenges only accept `base + increment`. This app fills the gap: it
starts a normal 90+30 game between you and a friend, watches it live, and hands
each player their extra 30 minutes the instant they complete move 40.

The host plays **right here in the app**, on a board with both clocks beside it and
the move list between them, as on Lichess. The opponent plays on Lichess as usual.
The host can switch to the Lichess site or mobile app at any point, since both show
the same game.

---

## How it works

```
   host signs in ── OAuth (PKCE) ───┐        ┌─ streams game state ──┐
                                    ├ LichessPro                     ▼
  opponent's token ── pasted in ────┘  (the app) ─ POST add-time ► lichess.org
                                                                     │
      host plays in LichessPro (or on Lichess), opponent on Lichess ◄─┘
```

Only the **host** runs the app. Their opponent installs nothing.

1. The host creates a match and signs in with Lichess.
2. The host sends their opponent a link that opens Lichess's token page with the
   right permissions pre-selected. The opponent creates a token and sends it
   back; the host pastes it in. The opponent never opens this app.
3. The host hits **Create the game**. LichessPro creates the challenge as the
   host and auto-accepts it with the opponent's token, so nobody has to click a
   popup within the 20-second challenge expiry.
4. The arbiter opens the Board API game stream and counts half-moves.
5. When a player completes the control move, the arbiter delivers their bonus and
   verifies it landed on the clock.

---

## Where each thing on the board comes from

Lichess is the source of truth. A move you make is sent to Lichess and shown as
pending until Lichess reports it back; if Lichess refuses it, it is taken back.

| From Lichess | Worked out locally, because the API does not expose it |
| --- | --- |
| Moves, and the time left on both clocks | The countdown between two Lichess updates |
| Result, draw and takeback offers, first-move timer, opponent left | Legal-move dots, check highlight and the board itself |
| Move notation once the game is over | Move notation during the game |

During a game Lichess offers notation and positions only three moves late, as an
anti-cheating measure, so those are derived from its live move list instead.

---

## Boards, pieces and sounds

**Board & sound** in the top bar offers the same 2D boards, piece sets and sounds
as Lichess. Sounds play when Lichess would play them: moves, captures, checks,
low time and the result.

Sets with an open license ship with the app. The rest, including Lichess's
default "Standard" sounds, may not be redistributed here. The app downloads those
from [Lichess's repository](https://github.com/lichess-org/lila) on GitHub the
first time they are needed, checks them against a recorded checksum, and keeps
them in its data folder. Opening the menu fetches their thumbnails the same way.

To pick up newer versions, run `node scripts/update-lichess-assets.js <lila checkout>`.

---

## Third-party code and artwork

- `public/vendor/chess.js`: [chess.js](https://github.com/jhlywa/chess.js), BSD-2-Clause
- `public/assets/`: Lichess's boards, piece sets and sounds, each under its own
  license. See [`public/assets/LICENSES.md`](public/assets/LICENSES.md); the MIT
  license of this project does not cover them.
