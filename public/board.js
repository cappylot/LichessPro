/**
 * An interactive chess board: click or drag to move, Lichess-style.
 *
 * It knows squares and pieces, not rules. The caller supplies the legal
 * destinations and decides what a move means.
 */

const FILES = 'abcdefgh';
const DRAG_THRESHOLD_PX = 4;
const PROMOTIONS = [
  ['q', 'Queen'],
  ['n', 'Knight'],
  ['r', 'Rook'],
  ['b', 'Bishop'],
];

const make = (className, tag = 'div') => {
  const node = document.createElement(tag);
  node.className = className;
  return node;
};

/**
 * @param {object} opts
 * @param {(uci: string) => void} opts.onMove
 * @param {(from: string, to: string) => boolean} opts.isPromotion
 */
export function createBoard({ onMove, isPromotion }) {
  const marks = make('board-layer');
  const pieceLayer = make('board-layer');
  const coords = make('board-coords');
  const root = make('board');
  root.append(marks, coords, pieceLayer);

  let orientation = 'white';
  let position = { pieces: new Map(), lastMove: null, check: null };
  let dests = new Map();
  let nodes = new Map(); // square -> { node, piece }
  let selected = null;
  let press = null; // { from, x, y, dragging, wasSelected }
  let chooser = null;

  const column = (square) => (orientation === 'white' ? FILES.indexOf(square[0]) : 7 - FILES.indexOf(square[0]));
  const row = (square) => (orientation === 'white' ? 8 - Number(square[1]) : Number(square[1]) - 1);
  const place = (node, square) => {
    node.style.transform = `translate(${column(square) * 100}%, ${row(square) * 100}%)`;
  };

  function squareAt(event) {
    const box = root.getBoundingClientRect();
    const x = Math.floor(((event.clientX - box.left) / box.width) * 8);
    const y = Math.floor(((event.clientY - box.top) / box.height) * 8);
    if (x < 0 || x > 7 || y < 0 || y > 7) return null;
    return orientation === 'white' ? `${FILES[x]}${8 - y}` : `${FILES[7 - x]}${y + 1}`;
  }

  function drawMarks() {
    const mark = (square, className) => {
      const node = make(`square ${className}`);
      place(node, square);
      return node;
    };
    marks.replaceChildren(
      ...(position.lastMove ?? []).map((square) => mark(square, 'last-move')),
      ...(position.check ? [mark(position.check, 'check')] : []),
      ...(selected ? [mark(selected, 'selected')] : []),
      ...(selected
        ? [...(dests.get(selected) ?? [])].map((to) => mark(to, position.pieces.has(to) ? 'dest capture' : 'dest'))
        : []),
    );
  }

  function drawCoords() {
    const ranks = [...'87654321'];
    const files = [...FILES];
    if (orientation === 'black') {
      ranks.reverse();
      files.reverse();
    }
    const axis = (className, labels) => {
      const node = make(className);
      node.append(...labels.map((label) => Object.assign(document.createElement('span'), { textContent: label })));
      return node;
    };
    coords.replaceChildren(axis('ranks', ranks), axis('files', files));
  }

  /** Move existing piece elements where possible, so CSS can animate them. */
  function drawPieces() {
    const next = new Map();
    const spare = [];
    for (const [square, entry] of nodes) {
      if (position.pieces.get(square) === entry.piece) next.set(square, entry);
      else spare.push([square, entry]);
    }
    const distance = (a, b) => Math.abs(column(a) - column(b)) + Math.abs(row(a) - row(b));

    for (const [square, piece] of position.pieces) {
      if (!next.has(square)) {
        const candidates = spare.filter(([, entry]) => entry.piece === piece);
        candidates.sort((a, b) => distance(a[0], square) - distance(b[0], square));
        const [reused] = candidates;
        if (reused) {
          spare.splice(spare.indexOf(reused), 1);
          next.set(square, reused[1]);
        } else {
          const node = make(`piece ${piece}`);
          pieceLayer.append(node);
          next.set(square, { node, piece });
        }
      }
      place(next.get(square).node, square);
    }
    for (const [, { node }] of spare) node.remove();
    nodes = next;
  }

  function release() {
    const node = press && nodes.get(press.from)?.node;
    if (node) {
      node.classList.remove('dragging');
      place(node, press.from);
    }
    press = null;
  }

  const onEscape = (event) => {
    if (event.key === 'Escape') closeChooser();
  };

  function closeChooser() {
    document.removeEventListener('keydown', onEscape);
    chooser?.remove();
    chooser = null;
  }

  function select(square) {
    selected = square;
    drawMarks();
  }

  function attempt(from, to) {
    select(null);
    if (isPromotion(from, to)) choosePromotion(from, to);
    else onMove(from + to);
  }

  function choosePromotion(from, to) {
    const color = position.pieces.get(from)[0];
    chooser = make('promotion');
    chooser.setAttribute('role', 'dialog');
    chooser.setAttribute('aria-label', 'Promote to');
    PROMOTIONS.forEach(([letter, name], index) => {
      const button = make(`promotion-choice piece ${color}${letter.toUpperCase()}`, 'button');
      button.type = 'button';
      button.setAttribute('aria-label', name);
      // Stack from the promotion square towards the middle of the board.
      const y = row(to) === 0 ? index : 7 - index;
      button.style.transform = `translate(${column(to) * 100}%, ${y * 100}%)`;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        closeChooser();
        onMove(from + to + letter);
      });
      chooser.append(button);
    });
    chooser.addEventListener('click', closeChooser);
    // On the document: the press that opened this leaves focus on the page body.
    document.addEventListener('keydown', onEscape);
    root.append(chooser);
  }

  root.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary || chooser) return;
    const square = squareAt(event);
    if (!square) return;
    if (selected && dests.get(selected)?.has(square)) return attempt(selected, square);
    if (!dests.has(square)) return select(null);

    event.preventDefault();
    root.setPointerCapture(event.pointerId);
    press = { from: square, x: event.clientX, y: event.clientY, dragging: false, wasSelected: selected === square };
    select(square);
  });

  root.addEventListener('pointermove', (event) => {
    if (!press || !event.isPrimary) return;
    if (!press.dragging && Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD_PX) return;
    const { node } = nodes.get(press.from);
    press.dragging = true;
    node.classList.add('dragging');
    const box = root.getBoundingClientRect();
    const half = box.width / 16;
    node.style.transform = `translate(${event.clientX - box.left - half}px, ${event.clientY - box.top - half}px)`;
  });

  root.addEventListener('pointerup', (event) => {
    if (!press || !event.isPrimary) return;
    const { from, dragging, wasSelected } = press;
    const to = squareAt(event);
    release();
    if (dragging && to && dests.get(from)?.has(to)) attempt(from, to);
    else if (!dragging && wasSelected) select(null);
  });

  root.addEventListener('pointercancel', release);

  drawCoords();

  return {
    root,
    /**
     * Callers should only call this when something changed: it drops any
     * selection or drag in progress, since those belong to the old position.
     */
    set(next) {
      release();
      closeChooser();
      selected = null;
      if (next.orientation !== orientation) {
        orientation = next.orientation;
        drawCoords();
      }
      position = next.position;
      dests = next.dests;
      root.classList.toggle('is-movable', dests.size > 0);
      drawPieces();
      drawMarks();
    },
  };
}
