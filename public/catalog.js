/**
 * The boards, piece sets and sound sets on offer: the 2D menus of lichess.org.
 *
 * `free: true` means the licence lets this project redistribute the files, so
 * they ship in public/assets. The rest (non-commercial, or with no licence at
 * all, which includes Lichess's default "Standard" sounds) are fetched by the
 * local server from Lichess's own repository the first time they are used.
 * See public/assets/LICENSES.md and scripts/update-lichess-assets.js.
 */

/** `light` and `dark` colour the coordinates, and are Lichess's own values. */
const board = (id, name, file, light, dark, free = true) => ({
  id,
  name,
  light,
  dark,
  free,
  file,
  thumbnail: file.endsWith('.svg') ? file : file.replace(/\.(\w+)$/, '.thumbnail.$1'),
});

export const BOARDS = [
  board('brown', 'Brown', 'brown.png', '#f0d9b5', '#946f51'),
  board('wood', 'Wood', 'wood.jpg', '#d8a45b', '#9b4d0f'),
  board('wood2', 'Wood 2', 'wood2.jpg', '#a38b5d', '#6c5017'),
  board('wood3', 'Wood 3', 'wood3.jpg', '#d0ceca', '#755839'),
  board('wood4', 'Wood 4', 'wood4.jpg', '#caaf7d', '#7b5330'),
  board('maple', 'Maple', 'maple.jpg', '#e8ceab', '#bc7944'),
  board('maple2', 'Maple 2', 'maple2.jpg', '#e2c89f', '#996633'),
  board('horsey', 'Horsey', 'horsey.jpg', '#f0d9b5', '#946f51'),
  board('leather', 'Leather', 'leather.jpg', '#d1d1c9', '#c28e16'),
  board('blue', 'Blue', 'blue.png', '#dee3e6', '#788a94'),
  board('blue2', 'Blue 2', 'blue2.jpg', '#97b2c7', '#546f82'),
  board('blue3', 'Blue 3', 'blue3.jpg', '#d9e0e6', '#315991'),
  board('canvas', 'Canvas', 'canvas2.jpg', '#d7daeb', '#547388'),
  board('blue-marble', 'Blue marble', 'blue-marble.jpg', '#eae6dd', '#7c7f87'),
  board('ic', 'IC', 'ic.png', '#ececec', '#c1c18e'),
  board('green', 'Green', 'green.png', '#ffffdd', '#6d8753'),
  board('marble', 'Marble', 'marble.jpg', '#93ab91', '#4f644e'),
  board('green-plastic', 'Green plastic', 'green-plastic.png', '#f2f9bb', '#59935d'),
  board('olive', 'Olive', 'olive.jpg', '#b8b19f', '#6d6655'),
  board('grey', 'Grey', 'grey.jpg', '#b8b8b8', '#7d7d7d'),
  board('metal', 'Metal', 'metal.jpg', '#c9c9c9', '#727272'),
  board('newspaper', 'Newspaper', 'svg/newspaper.svg', '#ffffff', '#8d8d8d'),
  board('chessboart', 'ChessboArt', 'svg/chessboart.svg', '#dfe5e8', '#7d94a3', false),
  board('purple', 'Purple', 'purple.png', '#9f90b0', '#7d4a8d'),
  board('purple-diag', 'Purple diagonal', 'purple-diag.png', '#e5daf0', '#957ab0'),
  board('pink', 'Pink', 'pink-pyramid.png', '#e8e9b7', '#ed7272'),
];

const FREE_PIECES = new Set(
  'cburnett merida pirouetti chessnut fantasy spatial celtic pixel firi rhosgfx papercut mpchess kiwen-suwi totoy shapes letter'.split(' '),
);

const PIECE_NAMES = {
  mpchess: 'MPChess',
  rhosgfx: 'RhosGFX',
  icpieces: 'IC pieces',
  xkcd: 'xkcd',
  chessboart: 'ChessboArt',
  'shahi-ivory-brown': 'Shahi',
};

/** Menu order is Lichess's. */
export const PIECES = (
  'cburnett merida alpha pirouetti chessnut chess7 reillycraig companion riohacha kosal leipzig fantasy spatial celtic ' +
  'california caliente pixel firi rhosgfx maestro fresca cardinal gioco tatiana staunty cooke monarchy papercut ' +
  'minimal-warmth governor dubrovny shahi-ivory-brown icpieces mpchess kiwen-suwi totoy chessboart horsey anarcandy ' +
  'xkcd shapes letter disguised'
)
  .split(' ')
  .map((id) => ({
    id,
    name: PIECE_NAMES[id] ?? (id[0].toUpperCase() + id.slice(1)).replace(/-/g, ' '),
    free: FREE_PIECES.has(id),
    extension: id === 'monarchy' ? 'webp' : 'svg',
  }));

export const PIECE_CODES = [...'wb'].flatMap((color) => [...'KQRBNP'].map((role) => color + role));

export const SOUNDS = [
  { id: 'silent', name: 'Silent', free: true },
  { id: 'standard', name: 'Standard', free: false },
  { id: 'piano', name: 'Piano', free: true },
  { id: 'nes', name: 'NES', free: true },
  { id: 'sfx', name: 'SFX', free: true },
  { id: 'futuristic', name: 'Futuristic', free: true },
  { id: 'lisp', name: 'Lisp', free: false },
  { id: 'thud', name: 'Thud', free: false },
  { id: 'woodland', name: 'WoodLand', free: false },
  { id: 'robot', name: 'Robot', free: false },
];

/** The sounds Lichess plays during a game. */
export const SOUND_NAMES = [
  'Move',
  'Capture',
  'Check',
  'Checkmate',
  'LowTime',
  'GenericNotify',
  'Victory',
  'Defeat',
  'Draw',
];

export const boardUrl = (file) => `/assets/board/${file}`;
export const pieceUrl = (set, code) => `/assets/piece/${set.id}/${code}.${set.extension}`;
export const soundUrl = (set, name) => `/assets/sound/${set}/${name}.mp3`;
