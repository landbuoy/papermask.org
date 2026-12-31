// The Turner Gallery building, traced from the floor plan on the "img floor layout"
// layer of turner gallery.3dm. Units are Rhino inches: x east, y north, z up.
// The plan shows one floor; the stair, elevator and their lobbies repeat upstairs.

import { createBuilder } from '../assets/js/additions.js?v=7';

const UP = 132;       // catwalk and cube gallery floor
const TOP = 288;      // gallery ceiling
const CORE = 252;     // top of the stair and elevator core
const LOBBY = 180;    // lobby ceiling
const DOOR = 84;

export function build() {
  const wall = '#f2f1ee';       // gallery white
  const concrete = '#77726e';   // matches the floor layer in puppet-dance/index.html
  const b = createBuilder({
    wall: { color: wall },
    nearWall: { color: wall, walkOnly: true },
    floor: { color: concrete, concrete: true },
    roof: { color: wall, walkOnly: true, collide: false },
    beam: { color: wall, roughness: 0.6, walkOnly: true, collide: false },
    upper: { color: '#6f6a66', roughness: 0.7 },
    door: { color: '#5d5048', roughness: 0.6 },
    steel: { color: wall, roughness: 0.6 },
    rail: { color: '#f4f4f2', roughness: 0.45, collide: false },
    glass: { color: '#cfe0e2', glass: true },
    frame: { color: '#8e9092', roughness: 0.5 },
    stair: { color: '#8a827a', collide: false },
    cube: { color: wall },
    cubeFloor: { color: '#6a6664', roughness: 0.7 },
    bridge: { color: concrete, concrete: true },
    cab: { color: '#8d8a86', roughness: 0.5 },
    cabDoor: { color: '#a3a19d', roughness: 0.4, metalness: 0.3 },
  });

  const hole = (from, to, z = 0, h = DOOR) => ({ from, to, z0: z, z1: z + h });
  const both = (from, to, h = DOOR) => [hole(from, to, 0, h), hole(from, to, UP, h)];
  const floors = [0, UP];

  // ---------- catwalk enclosure ----------
  // Seen from the upstairs doors, the wall runs down the left side and around
  // the outside of the catwalk. Railings guard the edges over the gallery.
  // Glass faces the cube gallery's entrance and wraps the far end of the catwalk.
  b.glaze('glass', 'frame', [-562, -870], [-562, -548], UP, TOP);
  b.box('wall', -564, -870, 120, -508, -864, TOP);
  b.box('wall', -514, -1037, 120, -508, -870, TOP);
  b.box('wall', -1592, -1037, 120, -514, -1031, TOP);
  b.glaze('glass', 'frame', [-1588, -1031], [-1588, -902], UP, TOP, { light: 'e', reach: 260 });
  b.box('bridge', -1592, -1031, 120, -1585, -902, UP);
  b.box('roof', -1592, -1037, TOP, -508, -896, TOP + 12);
  const edge = (x0, y0, x1, y1) => b.rail('rail', [x0, y0, UP], [x1, y1, UP]);
  edge(-634, -550, -634, -661);
  edge(-634, -759, -634, -875);
  edge(-634, -875, -1584, -875);

  // ---------- exhibition hall ----------
  // North wall, shared with the core. Its only door is upstairs, onto the catwalk.
  b.wall('nearWall', -1592, -548, -510, -540, 0, TOP, [hole(-616, -566, UP)]);
  // West and south facades. Most of the modeled catwalk lies outside the south
  // facade, so that wall stops under the catwalk to keep it walkable.
  // The west wall is glass from the catwalk up.
  b.box('wall', -1592, -902, 0, -1586, -548, UP);
  b.glaze('glass', 'frame', [-1588, -902], [-1588, -548], UP, TOP, { light: 'e', reach: 420 });
  b.box('wall', -1592, -902, 0, -510, -896, 120);
  // East wall with the double doors to the lobby: glass where it meets the lobby.
  b.glaze('glass', 'frame', [-512, -896], [-512, -548], 0, LOBBY, { openings: [hole(-752, -668, 0, 96)] });
  b.box('wall', -514, -896, LOBBY, -510, -548, TOP);
  b.glassLeaf('glass', 'frame', -510, -669, 1, 0, 41, 0, 96);
  b.glassLeaf('glass', 'frame', -510, -751, 1, 0, 41, 0, 96);
  // Closed exterior door in the northwest corner.
  b.leaf('door', -1585, -556, 0, -1, 36, 0);
  // Steel columns along the south facade.
  for (const x of [-1553, -1304, -1055, -806, -557]) b.ibeam('steel', x, -876, 0, 120);
  // Ceiling I-beams on the outline of the model's "hanging hardware" grid.
  // The north beam is shifted off the wall so its full width shows.
  const bays = [-1566, -1440, -1314, -1188, -1062], north = -553, south = -874;
  b.beam('beam', [bays[0] - 5, north], [bays[4] + 5, north], TOP);
  b.beam('beam', [bays[0] - 5, south], [bays[4] + 5, south], TOP);
  for (const x of bays) b.beam('beam', [x, south + 5], [x, north - 5], TOP);

  // ---------- lobby and south vestibule ----------
  b.box('floor', -514, -896, -12, -310, -350, 0);
  b.box('roof', -510, -896, LOBBY, -310, -350, LOBBY + 8);
  b.box('wall', -510, -358, 0, -310, -350, LOBBY);          // the plan is cut off here
  b.box('wall', -310, -902, 0, -298, -350, LOBBY);
  b.box('wall', -510, -902, 0, -310, -896, LOBBY);
  b.column('wall', -310, -630, 8, 0, LOBBY);
  b.wall('wall', -510, -796, -310, -792, 0, LOBBY, [hole(-444, -358, 0, 96)]);
  b.leaf('door', -443, -796, 0, -1, 42, 0, 96);
  b.leaf('door', -359, -796, 0, -1, 42, 0, 96);
  b.leaf('door', -444, -895, 1, 0, 42.5, 0, 96);            // closed entrance doors
  b.leaf('door', -358, -895, -1, 0, 42.5, 0, 96);
  b.light(-410, -480, 160, 7, 450);
  b.light(-410, -700, 160, 7, 450);

  // ---------- stair and elevator core ----------
  // Ground slab and roof.
  b.box('floor', -950, -548, -12, -510, -360, 0);
  b.box('roof', -950, -540, CORE, -510, -360, CORE + 8);
  b.box('wall', -510, -540, LOBBY, -504, -360, CORE);

  // Stair shell.
  b.box('wall', -950, -540, 0, -942, -374, CORE);
  b.box('wall', -942, -382, 0, -724, -374, CORE);
  b.box('wall', -942, -540, 0, -772, -528, CORE);
  // Wall between stair and vestibule.
  b.wall('wall', -724, -438, -718, -362, 0, CORE, both(-434, -396));

  // Vestibule and elevator lobby.
  b.box('wall', -724, -368, 0, -564, -362, CORE);
  b.wall('wall', -636, -438, -630, -368, 0, CORE, both(-424, -386));
  b.box('wall', -570, -436, 0, -510, -358, CORE);           // closed service closet
  // The elevator lobby opens to the main lobby downstairs and to the catwalk upstairs.
  b.wall('wall', -514, -528, -510, -436, 0, CORE, [hole(-524, -440, 0, 96)]);
  b.wall('wall', -630, -540, -510, -528, 0, CORE, [hole(-616, -566, UP)]);

  // Elevator shaft.
  b.box('wall', -772, -540, 0, -764, -438, CORE);
  b.box('wall', -764, -446, 0, -630, -438, CORE);
  b.box('wall', -764, -540, 0, -630, -532, CORE);
  b.wall('wall', -640, -532, -630, -446, 0, CORE, both(-522, -474));

  // Upper floor of the vestibule and elevator lobby.
  b.box('upper', -724, -438, UP - 12, -630, -368, UP);
  b.box('upper', -630, -528, UP - 12, -514, -368, UP);
  b.box('upper', -616, -552, UP - 12, -566, -528, UP);

  for (const z of floors) {
    b.leaf('door', -718, -433, 1, 0, 37, z);                 // stair -> vestibule
    b.leaf('door', -630, -387, 1, 0, 37, z);                 // vestibule -> elevator lobby
    b.light(-590, -470, z + 105, 3, 200);
    b.light(-677, -400, z + 105, 2.5, 160);
  }
  b.leaf('door', -615, -548, 0, -1, 24, UP);                // doors onto the catwalk
  b.leaf('door', -567, -548, 0, -1, 24, UP);
  b.light(-857, -455, 235, 10, 360);

  // ---------- Stair A, winding around its central well ----------
  const X = [-942, -900, -814, -772], Y = [-528, -486, -424, -382];
  const runs = [86, 62, 86, 62], total = 296;
  const zs = [0];
  for (const r of runs) zs.push(zs[zs.length - 1] + (UP * r) / total);
  zs[4] = UP;
  const entry = [-724, -434, -690, -396];
  const landing = [X[2], Y[2], -772, Y[3]];
  const hall = [-772, -438, -724, Y[3]];
  b.route('stair', 'rail', [
    { area: entry, z: 0, draw: false },
    { area: hall, z: 0, draw: false },
    { area: landing, z: 0, draw: false },
    { area: [X[1], Y[2], X[2], Y[3]], z: [zs[0], zs[1]], up: 'w', rail: 's' },
    { area: [X[0], Y[2], X[1], Y[3]], z: zs[1] },
    { area: [X[0], Y[1], X[1], Y[2]], z: [zs[1], zs[2]], up: 's', rail: 'e' },
    { area: [X[0], Y[0], X[1], Y[1]], z: zs[2] },
    { area: [X[1], Y[0], X[2], Y[1]], z: [zs[2], zs[3]], up: 'e', rail: 'n' },
    { area: [X[2], Y[0], X[3], Y[1]], z: zs[3] },
    { area: [X[2], Y[1], X[3], Y[2]], z: [zs[3], zs[4]], up: 'n', rail: 'w' },
    { area: landing, z: UP },
    { area: hall, z: UP },
    { area: entry, z: UP, draw: false },
  ]);
  b.rail('rail', [X[2] + 1.5, Y[2], UP], [X[2] + 1.5, Y[3], UP]);
  // Close off the space under the stairs.
  b.keepOut([X[0], Y[0], X[3], Y[2]], 0);
  b.keepOut([X[0], Y[2], X[2], Y[3]], 0);

  // ---------- elevator ----------
  b.lift({ cab: [-756, -528, -644, -450], door: [-644, -522, -600, -474], stops: floors, style: 'cab', doorStyle: 'cabDoor' });
  for (const z of floors) {
    b.keepOut([-764, -532, -636, -446], z);
    b.box('cabDoor', -630, -526, z, -629, -522, z + 88);
    b.box('cabDoor', -630, -474, z, -629, -470, z + 88);
    b.box('cabDoor', -630, -526, z + 84, -629, -470, z + 88);
  }

  // ---------- cube gallery ----------
  const [cx0, cy0, cx1, cy1] = [-936, -851, -656, -570];
  b.box('cube', cx0, cy0, 120, cx1, cy1, UP - 1);
  b.box('cubeFloor', cx0 + 1, cy0 + 1, UP - 1, cx1 - 1, cy1 - 1, UP);
  b.box('cube', cx0, cy0, UP - 1, cx1, cy0 + 1, UP);
  b.box('cube', cx0, cy1 - 1, UP - 1, cx1, cy1, UP);
  b.box('cube', cx0, cy0, UP - 1, cx0 + 1, cy1, UP);
  b.box('cube', cx1 - 1, cy0, UP - 1, cx1, cy1, UP);
  b.box('roof', cx0, cy0, TOP - 6, cx1, cy1, TOP);
  b.box('cube', cx0, cy0, UP, cx0 + 6, cy1, TOP - 6);
  b.box('cube', cx0 + 6, cy0, UP, cx1, cy0 + 6, TOP - 6);
  b.box('cube', cx0 + 6, cy1 - 6, UP, cx1, cy1, TOP - 6);
  b.wall('cube', cx1 - 6, cy0 + 6, cx1, cy1 - 6, UP, TOP - 6, [hole(-759, -661, UP, 96)]);
  b.box('bridge', cx1, -759, 120, -634, -661, UP);
  b.rail('rail', [cx1, -759, UP], [-634, -759, UP]);
  b.rail('rail', [cx1, -661, UP], [-634, -661, UP]);
  b.light(-796, -710, 250, 9, 400);

  // ---------- daylight through the west glazing ----------
  b.daylight({
    sun: [1, 0.35, -0.55],
    color: '#ffeed6',
    strength: 4,
    glow: 0.8,
    ambient: 1.15,
    shafts: 0.16,
    inside: [-1590, -1034, -5, -512, -546, TOP + 2],
    shade: [cx0 + 3, cy0 + 3, 126, cx1 - 3, cy1 - 3, TOP + 5],
    shelter: [-1600, -1040, -10, -500, -874, 126],
  });

  return b.finish();
}
