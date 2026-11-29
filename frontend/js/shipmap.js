// The ship. One character per tile.
//
//   ' ' void (space outside the hull)   #  hull / wall
//   .   corridor                        +  doorway
//   1 reactor      2 storage bay   3 crew log    4 admin       5 database
//   6 comms relay  7 observatory   8 vault       9 bridge
//
// The void is what makes this read as a ship rather than a floor plan: nothing is drawn
// there, so the starfield shows through and the hull has an outline. It is not in
// WALKABLE, so every hull-edge tile already autotiles as solid without special cases.
//
// The layout was generated from room and corridor rectangles and checked by flood fill,
// because hand-drawing thirty-four rows of forty-six characters is how you ship a deck
// nobody can walk to.

export const TILE = 32;
export const VOID = ' ';

export const MAP = [
  '                                              ',
  '                                              ',
  '                ##############                ',
  '                #999999999999#                ',
  '                #999999999999#                ',
  '                #999999999999#                ',
  '                #999999999999#                ',
  '                #999999999999#                ',
  '           ###########++###########           ',
  '           #......................#           ',
  '  ##########...################...##########  ',
  '  #11111111#...#44444444444444#...#33333333#  ',
  '  #11111111+...+44444444444444+...+33333333#  ',
  '  #11111111+...+44444444444444+...+33333333#  ',
  '  #11111111#...#44444444444444#...#33333333#  ',
  '  #11111111#...#44444444444444#...#33333333#  ',
  '  ##########...################...##########  ',
  '           #......................#           ',
  '           #......................#           ',
  '  ##########...################...##########  ',
  '  #66666666#...#22222222222222#...#88888888#  ',
  '  #66666666+...+22222222222222+...+88888888#  ',
  '  #66666666+...+22222222222222+...+88888888#  ',
  '  #66666666#...#22222222222222#...#88888888#  ',
  '  #66666666#...#22222222222222#...#88888888#  ',
  '  ##########...################...##########  ',
  '           #......................#           ',
  '           #......................#           ',
  '        ######++##############++######        ',
  '        #777777777777#  #555555555555#        ',
  '        #777777777777#  #555555555555#        ',
  '        #777777777777#  #555555555555#        ',
  '        #777777777777#  #555555555555#        ',
  '        ##############  ##############        ',
];

export const WIDTH = 46;
export const HEIGHT = MAP.length;

// All nine decks are fitted. `sealed` stays supported end to end -- hatch art, dimmed
// prop, no deck light, faded arrow, and a real collider -- for whenever a deck needs
// to be closed off again.
export const ROOMS = {
  1: {
    id: 'reactor',
    name: 'REACTOR',
    service: 'Cloud Run',
    colour: 0x35d6f0,
    prop: 'reactor_core',
    sealed: false,
  },
  2: {
    id: 'storage_bay',
    name: 'STORAGE BAY',
    service: 'Cloud Storage',
    colour: 0xffb454,
    prop: 'shelf_unit',
    sealed: false,
  },
  3: {
    id: 'crew_log',
    name: 'CREW LOG',
    service: 'Firestore',
    colour: 0x7ee787,
    prop: 'terminal_holo',
    sealed: false,
  },
  4: {
    id: 'admin',
    name: 'ADMIN',
    service: 'IAM',
    colour: 0x8b7bd8,
    prop: 'badge_desk',
    sealed: false,
  },
  5: {
    id: 'database',
    name: 'DATABASE',
    service: 'Cloud SQL',
    colour: 0xff6b6b,
    prop: 'server_rack',
    sealed: false,
  },
  6: {
    id: 'comms',
    name: 'COMMS RELAY',
    service: 'Pub/Sub',
    colour: 0x4fd1c5,
    prop: 'prop_desk',
    sealed: false,
  },
  7: {
    id: 'observatory',
    name: 'OBSERVATORY',
    service: 'BigQuery',
    colour: 0x6c9ef8,
    prop: 'gauge',
    sealed: false,
  },
  8: {
    id: 'vault',
    name: 'VAULT',
    service: 'Secret Manager',
    colour: 0xe07be0,
    prop: 'hatch_sealed',
    sealed: false,
  },
  9: {
    id: 'bridge',
    name: 'BRIDGE',
    service: 'Cloud Logging',
    colour: 0xa8c0e8,
    prop: 'console_desk',
    sealed: false,
  },
};

export const WALKABLE = new Set(['.', '+', '1', '2', '3', '4', '5', '6', '7', '8', '9']);

/** Midships, where the two spines cross. */
export const SPAWN = { tx: 22, ty: 17 };

/** Tile centre in pixels. */
export const centre = (tx, ty) => ({ x: tx * TILE + TILE / 2, y: ty * TILE + TILE / 2 });

/** Bounding box of a room's floor tiles, in pixels. */
export function roomBounds(digit) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let ty = 0; ty < HEIGHT; ty++) {
    for (let tx = 0; tx < WIDTH; tx++) {
      if (MAP[ty][tx] === digit) {
        x0 = Math.min(x0, tx); y0 = Math.min(y0, ty);
        x1 = Math.max(x1, tx); y1 = Math.max(y1, ty);
      }
    }
  }
  return {
    left: x0 * TILE, top: y0 * TILE,
    width: (x1 - x0 + 1) * TILE, height: (y1 - y0 + 1) * TILE,
    cx: ((x0 + x1 + 1) / 2) * TILE, cy: ((y0 + y1 + 1) / 2) * TILE,
  };
}

/** Every tile of one kind, as tile coords. Used for dust and for the minimap. */
export function tilesOf(predicate) {
  const out = [];
  for (let ty = 0; ty < HEIGHT; ty++) {
    for (let tx = 0; tx < WIDTH; tx++) {
      if (predicate(MAP[ty][tx], tx, ty)) out.push({ tx, ty });
    }
  }
  return out;
}
