/** The board, piece and sound menu, opened from the top bar. */
import { BOARDS, PIECES, SOUNDS, boardUrl, pieceUrl } from './catalog.js';
import { clear, el, fill, setClass } from './dom.js';
import { loadBoard, loadPieces, prefs, savePrefs, showBoard, showPieces } from './prefs.js';
import { loadSounds, play } from './sound.js';

const DOWNLOADED = 'Downloaded from Lichess the first time it is used';

export function mountSettings(topbar) {
  const feedback = el('div', { className: 'feedback', role: 'status' });
  const fail = (what) => fill(feedback, el('div', { className: 'notice bad', textContent: `Could not load ${what}. Check your connection and try again.` }));

  /**
   * A group of choices. A set is loaded in full before it is chosen, so one that
   * cannot be loaded leaves the current one in place. Only the last of several
   * quick clicks counts, whichever finishes loading first.
   */
  function choices(key, items, className, content, load, show) {
    let latest = 0;
    const buttons = items.map((item) => {
      const button = el(
        'button',
        { type: 'button', className: `choice ${className}`, title: item.free ? item.name : `${item.name}. ${DOWNLOADED}`, 'aria-label': item.name },
        content(item),
      );
      button.addEventListener('click', async () => {
        const mine = (latest += 1);
        clear(feedback);
        setClass(button, 'is-loading', true);
        try {
          await load(item.id);
          if (mine !== latest) return;
          savePrefs({ [key]: item.id });
          show(item.id);
        } catch {
          if (mine === latest) fail(item.name);
        } finally {
          setClass(button, 'is-loading', false);
          mark();
        }
      });
      return button;
    });
    const mark = () =>
      buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(items[index].id === prefs[key])));
    mark();
    return el('div', { className: `choices ${className}-choices` }, buttons);
  }

  const thumbnail = (src) => el('img', { src, alt: '', loading: 'lazy', decoding: 'async', draggable: false });

  const volume = el('input', { type: 'range', id: 'volume', min: '0', max: '100', value: String(Math.round(prefs.volume * 100)) });
  volume.addEventListener('change', () => {
    savePrefs({ volume: Number(volume.value) / 100 });
    play('Move');
  });

  const build = () => [
    el('h2', { textContent: 'Board' }),
    choices('board', BOARDS, 'board-choice', (item) => thumbnail(boardUrl(item.thumbnail)), loadBoard, showBoard),
    el('h2', { textContent: 'Pieces' }),
    choices('pieces', PIECES, 'piece-choice', (item) => thumbnail(pieceUrl(item, 'wN')), loadPieces, showPieces),
    el('h2', { textContent: 'Sound' }),
    choices('sound', SOUNDS, 'sound-choice', (item) => item.name, loadSounds, () => play('GenericNotify')),
    el('div', { className: 'volume-row' }, el('label', { htmlFor: 'volume', textContent: 'Volume' }), volume),
  ];

  const panel = el('div', { className: 'settings', id: 'settings', role: 'dialog', 'aria-label': 'Board, pieces and sound', hidden: true });
  const toggle = el('button', {
    type: 'button',
    className: 'btn ghost settings-toggle',
    textContent: 'Board & sound',
    'aria-expanded': 'false',
    'aria-controls': 'settings',
  });

  const setOpen = (open) => {
    // Built on first opening, so thumbnails are only fetched if someone looks.
    if (open && !panel.firstChild) fill(panel, build(), feedback);
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || panel.hidden) return;
    setOpen(false);
    toggle.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!panel.hidden && !panel.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
  });

  topbar.append(toggle, panel);
}
